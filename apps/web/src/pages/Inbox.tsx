// Unified Inbox page — Phase 8.
//
// Threaded UI: comments/messages from all connected Pages/Instagram in
// one list, with reply, assign, mark done, tags and saved replies.
// Demo mode: labelled demo threads from localStorage + a "simulate
// comment" box that runs the real rule engine (mock send — the DM is
// only shown inside the demo thread, never sent anywhere).
// Live mode: reads the Supabase inbox_messages table (migration 0004).
// Manual replies are recorded in the thread and marked replied; the
// reply itself reaches the platform only once the Worker /reply route
// exists (Phase 9) — the UI says this plainly.
//
// AI reply: drafts with the user's own Gemini key (BYOK). The draft
// sits in the thread until a human approves it — Approve only puts the
// text into the reply box; nothing is ever auto-sent.
import { useMemo, useState } from "react";
import {
  classifySentiment,
  classifySentimentKeyword,
  type SentimentLabel,
  type SentimentResult,
} from "@social-hub/core";
import { appMode } from "../lib/supabase";
import { useAi } from "../lib/ai";
import { useInbox, useInboxUserId, type InboxThread } from "../lib/inbox";
import { useSettings } from "../lib/settings";
import { Card } from "../components/ui";
import type { Strings } from "../i18n";
import type { AutoReplyReason } from "@social-hub/core";

function reasonLabel(reason: AutoReplyReason, strings: Strings): string {
  switch (reason) {
    case "test_mode":
      return strings.autoReply.reasonTestMode;
    case "live_not_enabled":
      return strings.autoReply.reasonLiveNotEnabled;
    case "daily_cap":
      return strings.autoReply.reasonDailyCap;
    case "dedupe":
      return strings.autoReply.reasonDedupe;
    case "opted_out":
    case "opted_out_now":
      return strings.autoReply.reasonOptedOut;
    case "window_closed":
      return strings.autoReply.reasonWindowClosed;
    case "per_user_limit":
      return strings.autoReply.reasonPerUserLimit;
    case "send_failed":
      return strings.autoReply.reasonSendFailed;
    case "no_match":
      return strings.autoReply.reasonNoMatch;
    default:
      return strings.autoReply.reasonMatched;
  }
}

/** Small sentiment badge: label + which path produced it (Gemini / keyword). */
function SentimentBadge({
  result,
  positive,
  neutral,
  negative,
  sourceGemini,
  sourceKeyword,
}: {
  result: SentimentResult;
  positive: string;
  neutral: string;
  negative: string;
  sourceGemini: string;
  sourceKeyword: string;
}) {
  const label: SentimentLabel = result.label;
  const text = label === "positive" ? positive : label === "negative" ? negative : neutral;
  const color =
    label === "positive"
      ? "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200"
      : label === "negative"
        ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200"
        : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200";
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${color}`}>
      {text} · {result.source === "gemini" ? sourceGemini : sourceKeyword}
    </span>
  );
}

export function InboxPage() {
  const { strings } = useSettings();
  const {
    threads,
    rules,
    autoReplyLog,
    liveAutoReplies,
    setLiveAutoReplies,
    savedReplies,
    reply,
    assign,
    markDone,
    addTag,
    setAiDraft,
    addSavedReply,
    deleteSavedReply,
    simulateComment,
  } = useInbox();
  const { client: aiClient, hasKey } = useAi();
  const myId = useInboxUserId();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [tagText, setTagText] = useState("");
  const [filter, setFilter] = useState<"all" | "new" | "done">("all");
  const [simBody, setSimBody] = useState("LINK please!");
  const [simName, setSimName] = useState("Demo User");
  const [simResult, setSimResult] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");
  // Phase 11: sentiment — Gemini results per message id (in-memory
  // only, computed on the fly); anything without an override shows
  // the keyword result, labelled as such.
  const [aiSentiments, setAiSentiments] = useState<Record<string, SentimentResult>>({});
  const [sentimentBusy, setSentimentBusy] = useState(false);
  const [sentimentError, setSentimentError] = useState("");

  // Keyword sentiment for every inbound message, recomputed when
  // threads change (cheap, synchronous, no key needed).
  const keywordSentiments = useMemo(() => {
    const map = new Map<string, SentimentResult>();
    for (const t of threads) {
      for (const m of t.messages) {
        if (m.direction === "in") map.set(m.id, classifySentimentKeyword(m.body));
      }
    }
    return map;
  }, [threads]);

  const sentimentFor = (messageId: string): SentimentResult | undefined =>
    aiSentiments[messageId] ?? keywordSentiments.get(messageId);

  const analyzeThreadSentiment = async (thread: InboxThread) => {
    if (sentimentBusy) return;
    setSentimentBusy(true);
    setSentimentError("");
    try {
      const inbound = thread.messages.filter((m) => m.direction === "in");
      const next: Record<string, SentimentResult> = {};
      for (const m of inbound) {
        next[m.id] = await classifySentiment(m.body, async (prompt) => {
          const res = await aiClient.generateText(prompt);
          return res.text;
        });
      }
      setAiSentiments((prev) => ({ ...prev, ...next }));
    } catch {
      // classifySentiment already falls back to keyword per message;
      // reaching here means something else failed — keyword badges
      // stay visible, and the note says so.
      setSentimentError(strings.sentiment.aiError);
    } finally {
      setSentimentBusy(false);
    }
  };
  const [newReplyTitle, setNewReplyTitle] = useState("");
  const [newReplyBody, setNewReplyBody] = useState("");
  // Phase 11 — two-step live enable: the first click only shows the
  // warning + confirm button; nothing is enabled until confirmed.
  const [confirmingLive, setConfirmingLive] = useState(false);
  const [liveMsg, setLiveMsg] = useState("");

  const todayKey = new Date().toISOString().slice(0, 10);
  const sentToday = (ruleId: string) =>
    autoReplyLog.filter(
      (e) => e.ruleId === ruleId && e.status === "sent" && e.createdAt.slice(0, 10) === todayKey,
    ).length;
  const wouldSendToday = (ruleId: string) =>
    autoReplyLog.filter(
      (e) => e.ruleId === ruleId && e.status === "would_send" && e.createdAt.slice(0, 10) === todayKey,
    ).length;
  const ruleName = (ruleId: string | null) =>
    rules.find((r) => r.id === ruleId)?.name ?? ruleId ?? "—";

  const visible = useMemo(
    () =>
      threads.filter((t) =>
        filter === "all" ? true : filter === "new" ? t.status !== "done" : t.status === "done",
      ),
    [threads, filter],
  );
  const selected: InboxThread | null =
    threads.find((t) => t.id === (selectedId ?? visible[0]?.id)) ?? visible[0] ?? null;

  const sendReply = async () => {
    if (!selected || !replyText.trim()) return;
    await reply(selected.id, replyText.trim());
    setReplyText("");
  };

  const draftWithAi = async () => {
    if (!selected) return;
    setAiBusy(true);
    setAiError("");
    try {
      const lastIn = [...selected.messages].reverse().find((m) => m.direction === "in");
      const res = await aiClient.generateText(
        `Write a short, friendly reply (max 2 sentences) to this customer message on ${selected.provider}: "${lastIn?.body ?? ""}". Reply in the same language as the customer. Do not promise anything we cannot do.`,
      );
      if (res.text) setAiDraft(selected.id, res.text);
      else setAiError(strings.inbox.aiError);
    } catch {
      setAiError(strings.inbox.aiError);
    } finally {
      setAiBusy(false);
    }
  };

  const runSimulation = () => {
    const r = simulateComment(simBody.trim() || "LINK please!", simName.trim() || "Demo User");
    setSimResult(
      r.wouldSend
        ? `${strings.autoReply.wouldSend}: ${r.replyText ?? ""}`
        : r.dmSent
          ? strings.inbox.simDmSent
          : `${strings.inbox.simNoDm}: ${r.reason}`,
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.inbox.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.inbox.subtitle}</p>
        {appMode === "demo" && (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
            {strings.demoDataLabel} — {strings.inbox.demoNote}
          </p>
        )}
      </div>

      {appMode === "demo" && (
        <Card title={strings.inbox.simulateTitle} subtitle={strings.inbox.simulateSubtitle}>
          <div className="mt-3 flex flex-wrap gap-2">
            <input
              type="text"
              value={simName}
              onChange={(e) => setSimName(e.target.value)}
              aria-label={strings.inbox.simName}
              placeholder={strings.inbox.simName}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <input
              type="text"
              value={simBody}
              onChange={(e) => setSimBody(e.target.value)}
              aria-label={strings.inbox.simBody}
              placeholder={strings.inbox.simBody}
              className="min-w-48 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={runSimulation}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              {strings.inbox.simulate}
            </button>
          </div>
          {simResult && (
            <p role="status" className="mt-2 text-sm text-slate-700 dark:text-slate-200">
              {simResult}
            </p>
          )}
        </Card>
      )}

      <div className="flex gap-2">
        {(["all", "new", "done"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-lg px-3 py-1 text-sm ${
              filter === f
                ? "bg-blue-600 text-white"
                : "border border-slate-300 dark:border-slate-600 dark:text-slate-200"
            }`}
          >
            {strings.inbox[`filter_${f}` as "filter_all" | "filter_new" | "filter_done"]}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.empty.inbox}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-[280px_1fr]">
          <ul className="space-y-2">
            {visible.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(t.id)}
                  className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${
                    selected?.id === t.id
                      ? "border-blue-500 bg-blue-50 dark:bg-slate-800"
                      : "border-slate-200 dark:border-slate-700"
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {t.senderName || t.senderId}
                    </span>
                    <span className="text-xs text-slate-500">
                      {t.provider} · {t.status === "done" ? strings.inbox.done : t.status === "replied" ? strings.inbox.replied : strings.inbox.new}
                    </span>
                  </span>
                  <span className="mt-1 block truncate text-slate-600 dark:text-slate-300">
                    {t.messages[t.messages.length - 1]?.body}
                  </span>
                  {(() => {
                    const lastIn = [...t.messages].reverse().find((m) => m.direction === "in");
                    const s = lastIn ? sentimentFor(lastIn.id) : undefined;
                    return s ? (
                      <span className="mt-1 block">
                        <SentimentBadge
                          result={s}
                          positive={strings.sentiment.positive}
                          neutral={strings.sentiment.neutral}
                          negative={strings.sentiment.negative}
                          sourceGemini={strings.sentiment.sourceGemini}
                          sourceKeyword={strings.sentiment.sourceKeyword}
                        />
                      </span>
                    ) : null;
                  })()}
                  {t.assignedTo && (
                    <span className="mt-1 block text-xs text-slate-500">
                      {strings.inbox.assigned}: {t.assignedTo === myId ? strings.inbox.assignedToMe : t.assignedTo}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>

          {selected && (
            <Card
              title={`${selected.senderName || selected.senderId} · ${selected.provider}`}
              subtitle={`${selected.channel === "comment" ? strings.inbox.comment : strings.inbox.message}${selected.postExternalId ? ` · ${strings.inbox.onPost}: ${selected.postExternalId}` : ""}`}
            >
              <div className="mt-3 space-y-2">
                {selected.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                      m.direction === "in"
                        ? "bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100"
                        : "ml-auto bg-blue-600 text-white"
                    }`}
                  >
                    <p className="text-xs opacity-70">{m.senderName}</p>
                    <p>{m.body}</p>
                    {m.direction === "in" &&
                      (() => {
                        const s = sentimentFor(m.id);
                        return s ? (
                          <p className="mt-1">
                            <SentimentBadge
                              result={s}
                              positive={strings.sentiment.positive}
                              neutral={strings.sentiment.neutral}
                              negative={strings.sentiment.negative}
                              sourceGemini={strings.sentiment.sourceGemini}
                              sourceKeyword={strings.sentiment.sourceKeyword}
                            />
                          </p>
                        ) : null;
                      })()}
                    {m.demo && (
                      <p className="mt-1 text-xs opacity-70">{strings.demoDataLabel}</p>
                    )}
                  </div>
                ))}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void analyzeThreadSentiment(selected)}
                  disabled={sentimentBusy || !hasKey}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-600 dark:text-slate-200 disabled:opacity-50"
                >
                  {sentimentBusy ? strings.sentiment.analyzing : strings.sentiment.analyzeWithAi}
                </button>
                {!hasKey && (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {strings.sentiment.aiNeedsKey}
                  </span>
                )}
                {sentimentError && (
                  <span role="alert" className="text-xs text-red-700 dark:text-red-300">
                    {sentimentError}
                  </span>
                )}
              </div>

              {selected.tags.length > 0 && (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                  {selected.tags.map((t) => `#${t}`).join(" ")}
                </p>
              )}

              {selected.aiDraft && (
                <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
                  <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
                    {strings.inbox.aiDraftTitle}
                  </p>
                  <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">{selected.aiDraft}</p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setReplyText(selected.aiDraft ?? "");
                        setAiDraft(selected.id, null);
                      }}
                      className="rounded-lg bg-amber-600 px-3 py-1 text-xs font-medium text-white hover:bg-amber-700"
                    >
                      {strings.inbox.aiApprove}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAiDraft(selected.id, null)}
                      className="rounded-lg border border-slate-300 px-3 py-1 text-xs dark:border-slate-600 dark:text-slate-200"
                    >
                      {strings.inbox.aiDiscard}
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-2">
                <textarea
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={strings.inbox.replyPlaceholder}
                  aria-label={strings.inbox.replyPlaceholder}
                  rows={3}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void sendReply()}
                    disabled={!replyText.trim()}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {strings.inbox.sendReply}
                  </button>
                  <button
                    type="button"
                    onClick={() => void draftWithAi()}
                    disabled={aiBusy}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
                  >
                    {aiBusy ? strings.common.loading : strings.inbox.draftWithAi}
                  </button>
                  {!hasKey && (
                    <span className="self-center text-xs text-slate-500 dark:text-slate-400">
                      {strings.inbox.aiNeedsKey}
                    </span>
                  )}
                </div>
                {aiError && (
                  <p role="alert" className="text-sm text-red-700 dark:text-red-300">{aiError}</p>
                )}
                <p className="text-xs text-slate-500 dark:text-slate-400">{strings.inbox.replyNote}</p>
                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label={strings.inbox.savedReplies}
                    defaultValue=""
                    onChange={(e) => {
                      const r = savedReplies.find((x) => x.id === e.target.value);
                      if (r) setReplyText(r.body);
                      e.target.value = "";
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                  >
                    <option value="">{strings.inbox.savedReplies}</option>
                    {savedReplies.map((r) => (
                      <option key={r.id} value={r.id}>{r.title}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void assign(selected.id, selected.assignedTo ? null : myId)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
                  >
                    {selected.assignedTo ? strings.inbox.unassign : strings.inbox.assignToMe}
                  </button>
                  <button
                    type="button"
                    onClick={() => void markDone(selected.id)}
                    disabled={selected.status === "done"}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:text-slate-200 disabled:opacity-50"
                  >
                    {strings.inbox.markDone}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={tagText}
                    onChange={(e) => setTagText(e.target.value)}
                    placeholder={strings.inbox.addTag}
                    aria-label={strings.inbox.addTag}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      void addTag(selected.id, tagText);
                      setTagText("");
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
                  >
                    {strings.inbox.addTagButton}
                  </button>
                </div>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* Phase 11 — AI auto-replies: test-mode log + live opt-in. */}
      <Card title={strings.autoReply.title} subtitle={strings.autoReply.subtitle}>
        <div className="mt-3 space-y-3">
          <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              {strings.autoReply.liveTitle}
            </p>
            <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">
              {liveAutoReplies ? strings.autoReply.liveOn : strings.autoReply.liveOff}
            </p>
            {!liveAutoReplies && !confirmingLive && (
              <button
                type="button"
                onClick={() => setConfirmingLive(true)}
                className="mt-2 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
              >
                {strings.autoReply.enableLive}
              </button>
            )}
            {!liveAutoReplies && confirmingLive && (
              <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
                <p className="text-sm text-amber-800 dark:text-amber-200">
                  {strings.autoReply.liveWarning}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void setLiveAutoReplies(true);
                      setConfirmingLive(false);
                      setLiveMsg(strings.autoReply.liveEnabled);
                    }}
                    className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
                  >
                    {strings.autoReply.confirmLive}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingLive(false)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
                  >
                    {strings.autoReply.cancelConfirm}
                  </button>
                </div>
              </div>
            )}
            {liveAutoReplies && (
              <button
                type="button"
                onClick={() => {
                  void setLiveAutoReplies(false);
                  setLiveMsg(strings.autoReply.liveDisabled);
                }}
                className="mt-2 rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
              >
                {strings.autoReply.disableLive}
              </button>
            )}
            {liveMsg && (
              <p role="status" className="mt-2 text-sm text-green-700 dark:text-green-300">
                {liveMsg}
              </p>
            )}
          </div>

          {rules.length > 0 && (
            <ul className="space-y-2">
              {rules.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
                >
                  <span className="text-slate-700 dark:text-slate-200">
                    <strong>{r.name}</strong>
                    {r.aiReply ? ` · ${strings.autoReply.aiReply}` : ""} ·{" "}
                    {(r.autoReplyMode ?? "live") === "test"
                      ? strings.autoReply.modeTest
                      : strings.autoReply.modeLive}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {strings.autoReply.sentToday}: {sentToday(r.id)} {strings.autoReply.capOf}{" "}
                    {r.dailyCap ?? 20} · {strings.autoReply.wouldSendToday}: {wouldSendToday(r.id)}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div>
            <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.autoReply.logTitle}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {strings.autoReply.logSubtitle}
              {appMode === "demo" ? ` ${strings.autoReply.demoNote}` : ""}
            </p>
            {autoReplyLog.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                {strings.autoReply.noLog}
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {[...autoReplyLog].reverse().slice(0, 50).map((e) => (
                  <li
                    key={e.id}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
                  >
                    <span className="text-slate-700 dark:text-slate-200">
                      <strong>
                        {e.status === "would_send"
                          ? strings.autoReply.wouldSend
                          : e.status === "sent"
                            ? strings.autoReply.sent
                            : strings.autoReply.blocked}
                      </strong>{" "}
                      — {e.replyText ?? reasonLabel(e.reason, strings)}
                    </span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">
                      {e.recipientName || e.recipientId} · {e.provider} · {ruleName(e.ruleId)} ·{" "}
                      {e.mode === "test" ? strings.autoReply.modeTest : strings.autoReply.modeLive}{" "}
                      · {reasonLabel(e.reason, strings)} · {new Date(e.createdAt).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      <Card title={strings.inbox.savedRepliesTitle} subtitle={strings.inbox.savedRepliesSubtitle}>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            type="text"
            value={newReplyTitle}
            onChange={(e) => setNewReplyTitle(e.target.value)}
            placeholder={strings.inbox.replyTitle}
            aria-label={strings.inbox.replyTitle}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <input
            type="text"
            value={newReplyBody}
            onChange={(e) => setNewReplyBody(e.target.value)}
            placeholder={strings.inbox.replyBody}
            aria-label={strings.inbox.replyBody}
            className="min-w-48 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <button
            type="button"
            onClick={() => {
              if (newReplyTitle.trim() && newReplyBody.trim()) {
                addSavedReply(newReplyTitle.trim(), newReplyBody.trim());
                setNewReplyTitle("");
                setNewReplyBody("");
              }
            }}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.inbox.saveReply}
          </button>
        </div>
        <ul className="mt-3 space-y-2">
          {savedReplies.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
              <span className="text-slate-700 dark:text-slate-200">
                <strong>{r.title}</strong> — {r.body}
              </span>
              <button
                type="button"
                onClick={() => deleteSavedReply(r.id)}
                className="text-red-700 dark:text-red-300"
                aria-label={strings.composer.delete}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
