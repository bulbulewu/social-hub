// Automations page — Bulk CSV import + RSS auto-post (Phase 3, Prompt 3.4).
//
// Demo mode (no Supabase/Worker yet): CSV rows import as scheduled
// posts in the local post store, and RSS feeds live in localStorage
// with a "Fetch now" button (the browser may block cross-origin feed
// fetches — CORS — the Worker does the live fetching in production).
// Live mode: the same feed configs are read by the RSS Worker
// (backend/workers/rss) from the rss_feeds table.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_DAILY_CAP,
  csvTemplate,
  parseCsv,
  rowsToScheduledPosts,
  parseRss,
  processRssItems,
  DEFAULT_RSS_TEMPLATE,
  type AutoReplyMode,
  type AutomationRule,
  type CsvParseResult,
  type RssFeedConfig,
  type RuleAction,
} from "@social-hub/core";
import { DEMO_PLATFORMS, newId, type DemoPlatform, type PostMediaItem } from "../lib/demo";
import { useAuth } from "../lib/auth";
import { usePosts } from "../lib/posts";
import { useSettings } from "../lib/settings";
import { useInbox } from "../lib/inbox";
import { useAi } from "../lib/ai";
import { appMode } from "../lib/supabase";
import { Card } from "../components/ui";
import {
  browserStorage as rssStorage,
  createRssFeedToStore,
  loadRssFeeds,
  saveRssFeeds,
  type StoredFeed,
} from "../lib/rssFeeds";

const SEEN_KEY = "sh_rss_seen_v1";

function loadSeen(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

export function AutomationsPage() {
  const { strings } = useSettings();
  const { currentWorkspace } = useAuth();
  const { createPost, approvalRequired } = usePosts();
  const { rules, runs, addRule, toggleRule, deleteRule, setRuleMode } = useInbox();
  const fileRef = useRef<HTMLInputElement>(null);

  // RSS feeds are per workspace (lib/rssFeeds.ts): the list is
  // reloaded on every workspace switch, and a feed added here is
  // stamped with the current workspace — the old code kept one
  // global list with no workspace id at all.
  const workspaceId = currentWorkspace?.id ?? "demo";
  const feedStorage = useMemo(() => rssStorage(), []);

  // -- Automation rules (Phase 8) ----------------------------------------
  const [ruleName, setRuleName] = useState("");
  const [ruleKeyword, setRuleKeyword] = useState("link");
  const [rulePlatform, setRulePlatform] = useState<"" | "facebook" | "instagram">("");
  const [ruleDmText, setRuleDmText] = useState("Hi {name}, here is the link: https://example.com/shop");
  const [ruleTag, setRuleTag] = useState("");
  const [ruleCap, setRuleCap] = useState(DEFAULT_DAILY_CAP);
  const [ruleMsg, setRuleMsg] = useState("");
  // Phase 11 — auto-reply mode (test is the default) + AI-drafted text.
  const [ruleMode, setRuleModeState] = useState<AutoReplyMode>("test");
  const [ruleAi, setRuleAi] = useState(false);
  const [ruleAiBusy, setRuleAiBusy] = useState(false);
  const [ruleAiError, setRuleAiError] = useState("");
  const { client: aiClient, hasKey } = useAi();

  const draftRuleDmWithAi = async () => {
    if (!ruleKeyword.trim()) {
      setRuleAiError(strings.rules.fillAll);
      return;
    }
    setRuleAiBusy(true);
    setRuleAiError("");
    try {
      const res = await aiClient.generateText(
        `Write a short, friendly DM reply (max 2 sentences) for a customer who commented with the keyword "${ruleKeyword.trim()}" on our ${rulePlatform || "Facebook/Instagram"} post (${ruleName.trim() || "shop link"}). Use {name} for the customer's name. Reply in the same language as the keyword. Do not promise anything we cannot do.`,
      );
      if (res.text) {
        setRuleDmText(res.text);
        setRuleAi(true);
      } else {
        setRuleAiError(strings.inbox.aiError);
      }
    } catch {
      setRuleAiError(strings.inbox.aiError);
    } finally {
      setRuleAiBusy(false);
    }
  };

  const saveRule = () => {
    if (!ruleName.trim() || !ruleKeyword.trim() || !ruleDmText.trim()) {
      setRuleMsg(strings.rules.fillAll);
      return;
    }
    const actions: RuleAction[] = [{ kind: "send_dm", text: ruleDmText.trim() }];
    if (ruleTag.trim()) actions.push({ kind: "add_tag", tag: ruleTag.trim() });
    void addRule({
      name: ruleName.trim(),
      trigger: "keyword_comment",
      keyword: ruleKeyword.trim(),
      conditions: rulePlatform ? { platform: rulePlatform } : {},
      actions,
      enabled: true,
      dailyCap: Number.isFinite(ruleCap) && ruleCap >= 0 ? ruleCap : DEFAULT_DAILY_CAP,
      autoReplyMode: ruleMode,
      aiReply: ruleAi,
    });
    setRuleName("");
    setRuleTag("");
    setRuleAi(false);
    setRuleMsg(strings.rules.saved);
  };

  // -- Bulk CSV ------------------------------------------------------------
  const [csvResult, setCsvResult] = useState<CsvParseResult | null>(null);
  const [csvMsg, setCsvMsg] = useState("");

  const onCsvFile = async (file: File) => {
    const text = await file.text();
    setCsvResult(parseCsv(text));
    setCsvMsg("");
  };

  const downloadTemplate = () => {
    const blob = new Blob([csvTemplate()], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "social-hub-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const importCsv = async () => {
    if (!csvResult) return;
    const drafts = rowsToScheduledPosts(csvResult.validRows);
    let imported = 0;
    for (const d of drafts) {
      const media: PostMediaItem[] = d.media.map((m) => ({
        id: newId("media"),
        name: m.url.split("/").pop() ?? "media",
        kind: m.kind,
        size: 0,
        dataUrl: m.kind === "image" ? m.url : undefined,
        storagePath: m.kind === "video" ? m.url : undefined,
      }));
      const post = await createPost(
        { body: d.body, platforms: d.platforms, media, scheduledAt: d.scheduledAt },
        approvalRequired,
      );
      if (post) imported += 1;
    }
    setCsvMsg(`${strings.bulk.imported}: ${imported}`);
  };

  const errorByLine = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const e of csvResult?.errors ?? []) {
      const list = map.get(e.line) ?? [];
      list.push(e.message);
      map.set(e.line, list);
    }
    return map;
  }, [csvResult]);

  // -- RSS ------------------------------------------------------------------
  const [feeds, setFeeds] = useState<StoredFeed[]>(() =>
    loadRssFeeds(feedStorage, workspaceId, workspaceId),
  );
  useEffect(() => {
    setFeeds(loadRssFeeds(feedStorage, workspaceId, workspaceId));
  }, [feedStorage, workspaceId]);
  const [feedUrl, setFeedUrl] = useState("");
  const [feedTemplate, setFeedTemplate] = useState(DEFAULT_RSS_TEMPLATE);
  const [feedFrequency, setFeedFrequency] = useState<StoredFeed["frequency"]>("daily");
  const [feedMode, setFeedMode] = useState<StoredFeed["mode"]>("draft");
  const [feedPlatforms, setFeedPlatforms] = useState<DemoPlatform[]>(["facebook"]);
  const [rssMsg, setRssMsg] = useState("");

  const saveFeeds = (next: StoredFeed[]) => {
    setFeeds(next);
    saveRssFeeds(feedStorage, workspaceId, next);
  };

  const addFeed = () => {
    let url: URL;
    try {
      url = new URL(feedUrl.trim());
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("protocol");
    } catch {
      setRssMsg(strings.rss.invalidUrl);
      return;
    }
    saveFeeds([
      ...feeds,
      createRssFeedToStore(
        {
          url: url.toString(),
          template: feedTemplate,
          frequency: feedFrequency,
          platforms: feedPlatforms,
          mode: feedMode,
        },
        workspaceId,
      ),
    ]);
    setFeedUrl("");
    setRssMsg("");
  };

  const fetchFeedNow = async (feed: StoredFeed) => {
    setRssMsg("");
    let xml: string;
    try {
      const res = await fetch(feed.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      xml = await res.text();
    } catch {
      setRssMsg(strings.rss.fetchError);
      return;
    }
    let items;
    try {
      items = parseRss(xml);
    } catch {
      setRssMsg(strings.rss.fetchError);
      return;
    }
    const seenMap = loadSeen();
    const seen = new Set<string>(seenMap[feed.id] ?? []);
    const config: RssFeedConfig = {
      id: feed.id,
      url: feed.url,
      template: feed.template,
      frequency: feed.frequency,
      platforms: feed.platforms,
      mode: feed.mode,
      scheduleDelayMinutes: 60,
    };
    const result = processRssItems(config, items, seen);
    for (const draft of result.created) {
      await createPost(
        {
          body: draft.body,
          platforms: draft.platforms,
          media: [],
          scheduledAt: draft.scheduledAt,
        },
        false,
      );
    }
    seenMap[feed.id] = [...seen];
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(seenMap));
    } catch {
      // Ignore.
    }
    setRssMsg(`${strings.rss.created}: ${result.created.length} · ${strings.rss.skipped}: ${result.skipped.length}`);
  };

  const togglePlatform = (p: DemoPlatform) => {
    setFeedPlatforms((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p],
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.automations.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.automations.subtitle}</p>
      </div>

      <Card title={strings.bulk.title} subtitle={strings.bulk.subtitle}>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{strings.bulk.columns}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            aria-label={strings.bulk.upload}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onCsvFile(f);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.bulk.upload}
          </button>
          <button
            type="button"
            onClick={downloadTemplate}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
          >
            {strings.bulk.downloadTemplate}
          </button>
        </div>
        {csvResult && (
          <div className="mt-4">
            <p className="text-sm text-slate-700 dark:text-slate-200">
              {strings.bulk.validRows}: {csvResult.validRows.length} · {strings.bulk.errorRows}:{" "}
              {new Set(csvResult.errors.map((e) => e.line)).size}
            </p>
            {csvResult.headerErrors.length > 0 && (
              <p role="alert" className="mt-1 text-sm text-red-700 dark:text-red-300">
                {csvResult.headerErrors.join(" ")}
              </p>
            )}
            <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700">
                    <th className="px-2 py-1">{strings.bulk.row}</th>
                    <th className="px-2 py-1">date/time</th>
                    <th className="px-2 py-1">platforms</th>
                    <th className="px-2 py-1">text</th>
                    <th className="px-2 py-1">{strings.bulk.errors}</th>
                  </tr>
                </thead>
                <tbody>
                  {csvResult.rows.slice(0, 50).map((row) => (
                    <tr key={row.line} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="px-2 py-1">{row.line}</td>
                      <td className="px-2 py-1">
                        {row.date} {row.time}
                      </td>
                      <td className="px-2 py-1">{row.platforms}</td>
                      <td className="max-w-48 truncate px-2 py-1">{row.text}</td>
                      <td className="px-2 py-1 text-red-700 dark:text-red-300">
                        {(errorByLine.get(row.line) ?? []).join(" ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              type="button"
              onClick={() => void importCsv()}
              disabled={csvResult.validRows.length === 0}
              className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {strings.bulk.import} ({csvResult.validRows.length})
            </button>
            {csvMsg && (
              <p role="status" className="mt-2 text-sm text-green-700 dark:text-green-300">
                {csvMsg}
              </p>
            )}
          </div>
        )}
        {!csvResult && <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{strings.bulk.empty}</p>}
      </Card>

      <Card title={strings.rss.title} subtitle={strings.rss.subtitle}>
        <div className="mt-3 space-y-2">
          <input
            type="url"
            value={feedUrl}
            onChange={(e) => setFeedUrl(e.target.value)}
            placeholder={strings.rss.feedUrl}
            aria-label={strings.rss.feedUrl}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <input
            type="text"
            value={feedTemplate}
            onChange={(e) => setFeedTemplate(e.target.value)}
            placeholder={strings.rss.template}
            aria-label={strings.rss.template}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <p className="text-xs text-slate-500 dark:text-slate-400">{strings.rss.templateHint}</p>
          <div className="flex flex-wrap gap-2">
            <select
              value={feedFrequency}
              onChange={(e) => setFeedFrequency(e.target.value as StoredFeed["frequency"])}
              aria-label={strings.rss.frequency}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="hourly">{strings.rss.hourly}</option>
              <option value="daily">{strings.rss.daily}</option>
              <option value="weekly">{strings.rss.weekly}</option>
            </select>
            <select
              value={feedMode}
              onChange={(e) => setFeedMode(e.target.value as StoredFeed["mode"])}
              aria-label={strings.rss.mode}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="draft">{strings.rss.draft}</option>
              <option value="scheduled">{strings.rss.scheduled}</option>
            </select>
          </div>
          <fieldset>
            <legend className="text-xs text-slate-500 dark:text-slate-400">{strings.rss.targetAccounts}</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {DEMO_PLATFORMS.map((p) => (
                <label key={p} className="flex items-center gap-1 text-sm text-slate-700 dark:text-slate-200">
                  <input type="checkbox" checked={feedPlatforms.includes(p)} onChange={() => togglePlatform(p)} />
                  {p}
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="button"
            onClick={addFeed}
            disabled={feedPlatforms.length === 0}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {strings.rss.addFeed}
          </button>
        </div>
        <h3 className="mt-5 text-sm font-medium text-slate-700 dark:text-slate-200">
          {strings.rss.feeds} ({feeds.length})
        </h3>
        {feeds.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{strings.rss.noFeeds}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {feeds.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
                <span className="min-w-0 flex-1 break-all text-slate-700 dark:text-slate-200">
                  {f.url} · {f.frequency} · {f.mode} · {f.platforms.join(", ")}
                </span>
                <span className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void fetchFeedNow(f)}
                    className="rounded-lg border border-slate-300 px-3 py-1 text-xs dark:border-slate-600 dark:text-slate-200"
                  >
                    {strings.rss.fetchNow}
                  </button>
                  <button
                    type="button"
                    onClick={() => saveFeeds(feeds.filter((x) => x.id !== f.id))}
                    className="rounded-lg border border-slate-300 px-3 py-1 text-xs text-red-700 dark:border-slate-600 dark:text-red-300"
                    aria-label={strings.composer.delete}
                  >
                    ✕
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {rssMsg && (
          <p role="status" className="mt-2 text-sm text-slate-700 dark:text-slate-200">
            {rssMsg}
          </p>
        )}
      </Card>

      <Card title={strings.rules.title} subtitle={strings.rules.subtitle}>
        <div className="mt-3 space-y-2">
          <input
            type="text"
            value={ruleName}
            onChange={(e) => setRuleName(e.target.value)}
            placeholder={strings.rules.name}
            aria-label={strings.rules.name}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <input
            type="text"
            value={ruleKeyword}
            onChange={(e) => setRuleKeyword(e.target.value)}
            placeholder={strings.rules.keyword}
            aria-label={strings.rules.keyword}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <select
            value={rulePlatform}
            onChange={(e) => setRulePlatform(e.target.value as "" | "facebook" | "instagram")}
            aria-label={strings.rules.platform}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="">{strings.rules.allPlatforms}</option>
            <option value="facebook">Facebook</option>
            <option value="instagram">Instagram</option>
          </select>
          <textarea
            value={ruleDmText}
            onChange={(e) => setRuleDmText(e.target.value)}
            placeholder={strings.rules.dmText}
            aria-label={strings.rules.dmText}
            rows={2}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <p className="text-xs text-slate-500 dark:text-slate-400">{strings.rules.dmTextHint}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void draftRuleDmWithAi()}
              disabled={ruleAiBusy}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
            >
              {ruleAiBusy ? strings.common.loading : strings.autoReply.draftWithAi}
            </button>
            {!hasKey && (
              <span className="self-center text-xs text-slate-500 dark:text-slate-400">
                {strings.autoReply.aiNeedsKey}
              </span>
            )}
          </div>
          {ruleAiError && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">{ruleAiError}</p>
          )}
          <p className="text-xs text-slate-500 dark:text-slate-400">{strings.autoReply.aiDraftHint}</p>
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            {strings.autoReply.mode}
            <select
              value={ruleMode}
              onChange={(e) => setRuleModeState(e.target.value as AutoReplyMode)}
              aria-label={strings.autoReply.mode}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="test">{strings.autoReply.modeTest}</option>
              <option value="live">{strings.autoReply.modeLive}</option>
            </select>
          </label>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {ruleMode === "test" ? strings.autoReply.modeTestHint : strings.autoReply.modeLiveHint}
          </p>
          <input
            type="text"
            value={ruleTag}
            onChange={(e) => setRuleTag(e.target.value)}
            placeholder={strings.rules.tagOptional}
            aria-label={strings.rules.tagOptional}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            {strings.rules.dailyCap}
            <input
              type="number"
              min={0}
              value={ruleCap}
              onChange={(e) => setRuleCap(Number(e.target.value))}
              aria-label={strings.rules.dailyCap}
              className="w-20 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </label>
          <p className="text-xs text-slate-500 dark:text-slate-400">{strings.rules.triggerNote}</p>
          <button
            type="button"
            onClick={saveRule}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.rules.saveRule}
          </button>
          {ruleMsg && (
            <p role="status" className="text-sm text-green-700 dark:text-green-300">{ruleMsg}</p>
          )}
        </div>
        <h3 className="mt-5 text-sm font-medium text-slate-700 dark:text-slate-200">
          {strings.rules.rules} ({rules.length})
        </h3>
        {rules.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{strings.rules.noRules}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {rules.map((r: AutomationRule) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
                <span className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">
                  <strong>{r.name}</strong> — “{r.keyword}” → DM · {strings.rules.dailyCap}: {r.dailyCap ?? DEFAULT_DAILY_CAP}
                  {r.conditions.platform ? ` · ${r.conditions.platform}` : ""}
                  {r.aiReply ? ` · ${strings.autoReply.aiReply}` : ""} ·{" "}
                  {(r.autoReplyMode ?? "live") === "test"
                    ? strings.autoReply.modeTest
                    : strings.autoReply.modeLive}
                </span>
                <span className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void setRuleMode(r.id, (r.autoReplyMode ?? "live") === "test" ? "live" : "test")
                    }
                    title={strings.autoReply.setMode}
                    className="rounded-lg border border-slate-300 px-3 py-1 text-xs dark:border-slate-600 dark:text-slate-200"
                  >
                    {(r.autoReplyMode ?? "live") === "test"
                      ? strings.autoReply.modeLive
                      : strings.autoReply.modeTest}
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleRule(r.id, !r.enabled)}
                    className="rounded-lg border border-slate-300 px-3 py-1 text-xs dark:border-slate-600 dark:text-slate-200"
                  >
                    {r.enabled ? strings.rules.disable : strings.rules.enable}
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteRule(r.id)}
                    className="rounded-lg border border-slate-300 px-3 py-1 text-xs text-red-700 dark:border-slate-600 dark:text-red-300"
                    aria-label={strings.composer.delete}
                  >
                    ✕
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={strings.rules.runLogTitle} subtitle={strings.rules.runLogSubtitle}>
        {runs.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{strings.rules.noRuns}</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {runs.slice(0, 50).map((run) => (
              <li key={run.id} className="rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
                <span className="text-slate-700 dark:text-slate-200">
                  <strong>{run.action}</strong> — {run.result}
                </span>
                <span className="block text-xs text-slate-500 dark:text-slate-400">
                  {new Date(run.createdAt).toLocaleString()} · {run.triggerRef}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={strings.rules.setupTitle} subtitle={strings.rules.setupSubtitle}>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-200">
          {strings.rules.setupSteps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
        {appMode === "demo" && (
          <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">
            {strings.demoDataLabel} — {strings.rules.setupDemoNote}
          </p>
        )}
      </Card>
    </div>
  );
}
