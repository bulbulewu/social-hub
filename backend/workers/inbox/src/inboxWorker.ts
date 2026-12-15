// Inbox Worker — environment-agnostic core (Phase 8, Phase 11).
//
// Runs against any InboxStore (Supabase REST in production, an
// in-memory store in tests) and any DmSender lookup (Meta provider
// adapters in production, a recording mock in tests). The Cloudflare
// Worker entry point (index.ts) wires the real ones.
//
// Flow for one incoming comment/message:
//   1. Store it in inbox_messages (dedupe on external id — a webhook
//      delivered twice stores one row and stops here).
//   2. Load the workspace's enabled rules + opt-outs + recent DM
//      history + the auto-reply settings (Phase 11), and let the
//      @social-hub/core rule engine decide. At most ONE DM per
//      comment; opt-out / dedupe / daily cap / messaging window are
//      all enforced by the engine.
//   3. Phase 11 — test mode is the default: a rule whose
//      autoReplyMode is "test" never sends. The reply that WOULD have
//      been sent is written to auto_reply_log (status "would_send")
//      and to the run log, and the sender is never called. A "live"
//      rule sends ONLY when the workspace opted in
//      (live_auto_replies_enabled); without the opt-in the evaluation
//      is logged as "blocked" (reason live_not_enabled) and nothing
//      is sent.
//   4. If the decision is "send", send it through the provider adapter
//      (idempotency key = the run id) and log the run + the auto-reply
//      log entry (status "sent"). If the send fails, both are logged
//      as failed/blocked — and a failed send is NOT treated as
//      "already sent", so a later redelivery can retry.
//   5. Log every decision that matched a rule (or opted a user out)
//      in automation_runs. Plain non-keyword comments log nothing —
//      otherwise every comment would flood the run log.
//
// The engine never sends anything itself, and this module never
// invents an account: if no DM sender is registered for the
// provider, the decision is logged as "no_sender" and nothing is sent.
import {
  applyDecision,
  buildAutoReplyLog,
  buildRunRecord,
  defaultAutoReplySettings,
  emptyRuleEngineState,
  evaluateAutoReply,
  evaluateComment,
  type AutoReplyDecision,
  type AutoReplyLogEntry,
  type AutomationRule,
  type AutomationRun,
  type DmDecision,
  type IncomingComment,
  type InboxProvider,
  type RuleEngineState,
  type WebhookNotifier,
} from "@social-hub/core";
import type { DirectMessageInput, DirectMessageResult } from "@social-hub/providers";

export interface InboxStore {
  /** Store the message. False = this external id is already stored (dedupe). */
  insertMessage(msg: IncomingComment): Promise<boolean>;
  listRules(workspaceId: string): Promise<AutomationRule[]>;
  /** Opt-out keys as "provider:senderId" (see core optOutKey). */
  listOptOuts(workspaceId: string): Promise<string[]>;
  /** True when a DM was already SENT for this comment (not merely attempted). */
  hasDmForComment(workspaceId: string, commentId: string): Promise<boolean>;
  /** DMs sent since `sinceIso` (for the per-user 24 h limit). */
  listSentDmsSince(
    workspaceId: string,
    sinceIso: string,
  ): Promise<{ provider: InboxProvider; senderId: string; sentAt: string }[]>;
  /** DMs sent on one UTC date (for the daily cap). */
  countDmsOnDay(workspaceId: string, day: string): Promise<number>;
  recordOptOut(workspaceId: string, provider: InboxProvider, senderId: string): Promise<void>;
  logRun(run: Omit<AutomationRun, "id">): Promise<void>;
  /** Mark an inbox message replied (after a manual reply was delivered). */
  markReplied(messageId: string): Promise<void>;
  /** Phase 11 — workspace live auto-reply opt-in. Optional: when the
   *  store does not implement it, live is treated as NOT opted in
   *  (defaultAutoReplySettings), so nothing can ever auto-send. */
  getAutoReplySettings?(workspaceId: string): Promise<{ liveEnabled: boolean; liveConfirmedAt?: string | null }>;
  /** Phase 11 — write one auto-reply log row. Optional: a store
   *  without the auto_reply_log table simply skips the log. */
  logAutoReply?(entry: Omit<AutoReplyLogEntry, "id">): Promise<void>;
}

export interface DmSender {
  sendDm(dm: DirectMessageInput): Promise<DirectMessageResult>;
}

export interface DmSenderLookup {
  /** Resolve the sender for THIS workspace + account (v0.4.0
   *  Phase 1: per-workspace encrypted Meta token). Undefined =
   *  no sender for that workspace; never another workspace's. */
  get(
    provider: InboxProvider,
    context: { workspaceId: string; accountId: string },
  ): Promise<DmSender | undefined> | DmSender | undefined;
}

export interface HandleResult {
  stored: boolean;
  decision: DmDecision;
  /** Phase 11 auto-reply decision (test log / live send / blocked). */
  autoReply: AutoReplyDecision;
  /** True when a DM was actually sent through a provider adapter. */
  dmSent: boolean;
  dmExternalId?: string;
  error?: string;
}

function stateFromStore(
  optedOut: string[],
  recent: { provider: InboxProvider; senderId: string; sentAt: string }[],
  todayCount: number,
  now: Date,
): RuleEngineState {
  const state = emptyRuleEngineState();
  state.optedOut = [...optedOut];
  // The engine's dedupe needs comment ids of sent DMs; those come
  // from hasDmForComment per comment, so recent rows only feed the
  // per-user limit (sender + sentAt are enough for that).
  state.sentDms = recent.map((r) => ({
    commentId: "",
    ruleId: "",
    provider: r.provider,
    senderId: r.senderId,
    sentAt: r.sentAt,
  }));
  state.dailyCounts[now.toISOString().slice(0, 10)] = todayCount;
  return state;
}

export async function handleIncoming(
  store: InboxStore,
  senders: DmSenderLookup,
  comment: IncomingComment,
  now: Date = new Date(),
  // Outbound webhooks (Phase 11): notified once per NEW message
  // (inbox.message_received). A webhook failure never throws into
  // this flow — the message is stored and the rules run regardless.
  // The production notifier resolves as soon as the dispatch is
  // queued (ctx.waitUntil), so a slow receiver never delays Meta's
  // 200; tests pass a notifier that awaits the real dispatch.
  webhooks?: WebhookNotifier,
): Promise<HandleResult> {
  const stored = await store.insertMessage(comment);
  if (!stored) {
    return {
      stored: false,
      decision: { outcome: "no_dm", reason: "dedupe" },
      autoReply: { outcome: "no_send", reason: "dedupe" },
      dmSent: false,
    };
  }

  if (webhooks) {
    try {
      await webhooks.notify("inbox.message_received", comment.workspaceId, {
        messageId: comment.id,
        workspaceId: comment.workspaceId,
        provider: comment.provider,
        senderId: comment.senderId,
        senderName: comment.senderName ?? null,
        body: comment.body,
        channel: comment.channel,
        receivedAt: comment.receivedAt,
      });
    } catch {
      // A webhook must never fail or block the inbox flow.
    }
  }

  const [rules, optedOut, recent, todayCount, settings] = await Promise.all([
    store.listRules(comment.workspaceId),
    store.listOptOuts(comment.workspaceId),
    store.listSentDmsSince(
      comment.workspaceId,
      new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    ),
    store.countDmsOnDay(comment.workspaceId, now.toISOString().slice(0, 10)),
    // No settings method (old store) = not opted in: nothing live.
    store.getAutoReplySettings
      ? store.getAutoReplySettings(comment.workspaceId)
      : Promise.resolve(defaultAutoReplySettings()),
  ]);

  // Per-comment dedupe lives in the run log (a sent DM is a run row
  // with result "dm_sent..."), so seed it into the engine state.
  const state = stateFromStore(optedOut, recent, todayCount, now);
  if (await store.hasDmForComment(comment.workspaceId, comment.id)) {
    state.sentDms.push({
      commentId: comment.id,
      ruleId: "",
      provider: comment.provider,
      senderId: comment.senderId,
      sentAt: now.toISOString(),
    });
  }

  // The Phase 8 decision (kept for the run log + back-compat) and the
  // Phase 11 auto-reply decision (test log / live send / blocked).
  const decision = evaluateComment(comment, rules, state, now);
  const autoReply = evaluateAutoReply(comment, rules, state, settings, now);
  const matchedRule = rules.find((r) => r.id === autoReply.ruleId);
  // The auto-reply log records every matched evaluation — what would
  // have been sent, what was sent, and what was blocked — so the UI
  // can show exactly what happened. No-match comments log nothing.
  const logAutoReply = async (overrides: Partial<Omit<AutoReplyLogEntry, "id">> = {}) => {
    if (!store.logAutoReply || !autoReply.ruleId) return;
    await store.logAutoReply({
      ...buildAutoReplyLog(autoReply, comment, matchedRule, now),
      ...overrides,
    });
  };
  applyDecision(state, decision, comment, now);

  if (decision.reason === "opted_out_now") {
    await store.recordOptOut(comment.workspaceId, comment.provider, comment.senderId);
    await store.logRun(buildRunRecord(decision, comment, now));
    await logAutoReply();
    return { stored: true, decision, autoReply, dmSent: false };
  }

  // Plain non-keyword comments: nothing matched, nothing to log.
  if (decision.reason === "no_match") {
    return { stored: true, decision, autoReply, dmSent: false };
  }

  // Phase 11 — test mode: log what WOULD have been sent, send nothing.
  if (autoReply.outcome === "would_send") {
    await logAutoReply();
    await store.logRun({
      ruleId: autoReply.ruleId ?? null,
      workspaceId: comment.workspaceId,
      triggerRef: comment.id,
      action: "auto_reply_test",
      result: `would_send (rule ${autoReply.ruleId}, test mode — nothing sent): ${autoReply.replyText ?? ""}`,
      createdAt: now.toISOString(),
    });
    return { stored: true, decision, autoReply, dmSent: false };
  }

  // Phase 11 — live rule blocked (no opt-in / cap / dedupe / window):
  // log the block in both logs, send nothing.
  if (autoReply.outcome === "no_send") {
    await logAutoReply();
    await store.logRun(buildRunRecord(decision, comment, now));
    return { stored: true, decision, autoReply, dmSent: false };
  }

  if (decision.outcome === "dm" && decision.ruleId && decision.dmText) {
    const sender = await senders.get(comment.provider, {
      workspaceId: comment.workspaceId,
      accountId: comment.accountId,
    });
    if (!sender) {
      await store.logRun({
        ...buildRunRecord(decision, comment, now),
        action: "send_dm",
        result: `no_dm: no_sender for ${comment.provider} — connect a Page/IG account first`,
      });
      await logAutoReply({ status: "blocked", reason: "send_failed" });
      return { stored: true, decision, autoReply, dmSent: false, error: `no DM sender for ${comment.provider}` };
    }
    const runId = `run_${comment.workspaceId}_${comment.id}`;
    const sent = await sender.sendDm({
      id: runId,
      accountId: comment.accountId,
      recipientId: comment.senderId,
      text: decision.dmText,
    });
    if (sent.ok) {
      await store.logRun(buildRunRecord(decision, comment, now));
      await logAutoReply();
      return { stored: true, decision, autoReply, dmSent: true, dmExternalId: sent.externalId };
    }
    await store.logRun({
      ...buildRunRecord(decision, comment, now),
      action: "send_dm",
      result: `dm_failed: ${sent.error?.kind ?? "unknown"}: ${sent.error?.message ?? "send failed"}`,
    });
    await logAutoReply({ status: "blocked", reason: "send_failed" });
    return {
      stored: true,
      decision,
      autoReply,
      dmSent: false,
      error: sent.error?.message ?? "DM send failed",
    };
  }

  // A rule matched but the DM was refused (dedupe / cap / window /
  // per-user limit): log it so the run log shows why nothing was sent.
  await logAutoReply();
  await store.logRun(buildRunRecord(decision, comment, now));
  return { stored: true, decision, autoReply, dmSent: false };
}
