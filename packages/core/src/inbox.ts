// Unified Inbox + Automation Rules engine (Phase 8).
//
// Pure TypeScript — no browser APIs, no network, no secrets — so the
// web UI, the Cloudflare inbox Worker and the tests all share exactly
// the same safety rules. The engine NEVER sends a DM itself; it only
// DECIDES whether one may be sent. The caller (Worker / UI) performs
// the send through the Meta provider adapters and then records the
// outcome with applyDecision().
//
// Safety rules enforced here (PRD: no bulk unsolicited messaging):
//  - At most ONE DM per incoming comment (first matching rule, first
//    send_dm action of that rule).
//  - Opt-out: a sender who wrote STOP / UNSUBSCRIBE is never messaged
//    again (recorded in state.optedOut; the Worker persists it in the
//    inbox_opt_outs table, migration 0004).
//  - Dedupe: the same external comment id never triggers a second DM,
//    and a sender gets at most one DM per 24 h (per-user rate limit).
//  - Daily cap: default 20 DMs/day per workspace (configurable per
//    rule via dailyCap); over the cap nothing is sent.
//  - Messaging window: a DM reply to a *message* needs the sender's
//    last inbound message within 24 h (Meta's 24-hour messaging
//    window). A DM reply to a *comment* is a Meta "private reply",
//    allowed within 7 days of the comment.
//  - Human approval for AI replies is a UI/Worker concern: the engine
//    only ever produces a *draft* text; nothing is auto-sent.

export type InboxProvider = "facebook" | "instagram";

export type InboxChannel = "comment" | "message";

/** One incoming comment or direct message, as stored in inbox_messages. */
export interface IncomingComment {
  /** External comment/message id — the dedupe key. */
  id: string;
  workspaceId: string;
  provider: InboxProvider;
  /** Page id (Facebook) or IG user id (Instagram). */
  accountId: string;
  /** Sender's Page-scoped id (PSID). Never a token. */
  senderId: string;
  senderName: string;
  body: string;
  channel: InboxChannel;
  /** External id of the post the comment is on (comments only). */
  postExternalId?: string;
  /** When the comment/message arrived (ISO). */
  receivedAt: string;
  /** When the sender last messaged the Page (ISO). Used for the
   *  24-hour messaging window on message replies; omit for comments. */
  lastInboundAt?: string;
}

export type RuleTrigger = "keyword_comment" | "new_post" | "schedule";

export type RuleAction =
  | { kind: "send_dm"; text: string }
  | { kind: "add_tag"; tag: string }
  | { kind: "notify"; note: string }
  | { kind: "queue_repost" };

/**
 * Phase 11 — auto-reply mode of one rule.
 *  - "test": the rule is evaluated against incoming messages and the
 *    reply that WOULD have been sent is logged — nothing is ever sent.
 *    This is the default for every rule created after Phase 11.
 *  - "live": the rule may really send, but ONLY when the workspace
 *    has explicitly opted in (AutoReplySettings.liveEnabled).
 *  - undefined: a legacy rule from before Phase 11. Those were live
 *    Comment-to-DM rules, so they behave as "live" — but they still
 *    need the workspace opt-in before anything is sent (migration
 *    0014 backfills the column to 'live' for those rows).
 */
export type AutoReplyMode = "test" | "live";

export interface RuleConditions {
  platform?: InboxProvider;
  accountId?: string;
  /** Extra substring the comment text must contain. */
  textContains?: string;
}

export interface AutomationRule {
  id: string;
  workspaceId: string;
  name: string;
  trigger: RuleTrigger;
  /** Keyword for trigger=keyword_comment (case-insensitive substring). */
  keyword?: string;
  conditions: RuleConditions;
  actions: RuleAction[];
  enabled: boolean;
  /** Max DMs this rule may send per day (workspace cap is the sum;
   *  default DEFAULT_DAILY_CAP when unset). */
  dailyCap?: number;
  /** Phase 11 — auto-reply mode. Undefined = legacy pre-Phase 11
   *  rule (behaves as "live", see AutoReplyMode). New rules are
   *  created with "test" unless the user switches them live. */
  autoReplyMode?: AutoReplyMode;
  /** Phase 11 — true when the rule's DM text was drafted by Gemini
   *  (BYOK) rather than typed by hand. */
  aiReply?: boolean;
}

/** One row of the automation run log (automation_runs table). */
export interface AutomationRun {
  id: string;
  ruleId: string | null;
  workspaceId: string;
  triggerRef: string;
  action: string;
  result: string;
  createdAt: string;
}

/** A saved reply template for the inbox (stored with the workspace). */
export interface SavedReply {
  id: string;
  title: string;
  body: string;
}

/** Mutable engine state. The Worker persists the durable parts
 *  (optedOut, sentDms) in Supabase; the web demo keeps them in
 *  localStorage. Serialize with JSON — all fields are plain data. */
export interface RuleEngineState {
  /** Sender ids (provider + sender, joined as "facebook:<psid>") that opted out. */
  optedOut: string[];
  /** DMs already sent — the dedupe + per-user-limit record. */
  sentDms: {
    commentId: string;
    ruleId: string;
    provider: InboxProvider;
    senderId: string;
    sentAt: string;
  }[];
  /** DMs sent per UTC date ("YYYY-MM-DD") — the daily-cap counter. */
  dailyCounts: Record<string, number>;
}

export function emptyRuleEngineState(): RuleEngineState {
  return { optedOut: [], sentDms: [], dailyCounts: {} };
}

/** Default daily DM cap per workspace (PRD + Phase 8 prompt). */
export const DEFAULT_DAILY_CAP = 20;
/** Meta 24-hour messaging window for message replies. */
export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Meta private-reply window for comment replies. */
export const COMMENT_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** A sender gets at most one rule-triggered DM per 24 h. */
export const PER_USER_DM_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Opt-out keywords (case-insensitive, whole-word). */
export const OPT_OUT_KEYWORDS = ["STOP", "UNSUBSCRIBE"];

export type DmReason =
  | "matched"
  | "no_match"
  | "opted_out"
  | "opted_out_now"
  | "dedupe"
  | "daily_cap"
  | "window_closed"
  | "per_user_limit";

export interface DmDecision {
  outcome: "dm" | "no_dm";
  ruleId?: string;
  /** DM text with {name} filled in from the sender. */
  dmText?: string;
  reason: DmReason;
}

function optOutKey(provider: InboxProvider, senderId: string): string {
  return `${provider}:${senderId}`;
}

function containsWord(text: string, word: string): boolean {
  return new RegExp(`\\b${word}\\b`, "i").test(text);
}

export function isOptOutText(body: string): boolean {
  return OPT_OUT_KEYWORDS.some((w) => containsWord(body, w));
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Does this rule's trigger + conditions match the comment? Pure. */
export function matchRule(comment: IncomingComment, rule: AutomationRule): boolean {
  if (!rule.enabled) return false;
  if (rule.trigger !== "keyword_comment") return false;
  // Keyword rules match comments (private-reply DM) and incoming
  // direct messages (reply inside the 24-hour messaging window).
  if (comment.channel !== "comment" && comment.channel !== "message") return false;
  const keyword = (rule.keyword ?? "").trim();
  if (!keyword) return false;
  if (!comment.body.toLowerCase().includes(keyword.toLowerCase())) return false;
  const c = rule.conditions ?? {};
  if (c.platform && c.platform !== comment.provider) return false;
  if (c.accountId && c.accountId !== comment.accountId) return false;
  if (c.textContains && !comment.body.toLowerCase().includes(c.textContains.toLowerCase())) {
    return false;
  }
  return true;
}

/** Fill {name} in a DM template with the sender's name. */
export function renderDmText(template: string, comment: IncomingComment): string {
  return template.replaceAll("{name}", comment.senderName || "");
}

/**
 * Decide whether this comment may trigger at most one DM.
 * Pure: reads state, never mutates it — call applyDecision() with the
 * returned decision to record an opt-out or a sent DM.
 */
export function evaluateComment(
  comment: IncomingComment,
  rules: AutomationRule[],
  state: RuleEngineState,
  now: Date = new Date(),
): DmDecision {
  // 1. Opt-out keyword in THIS message: never message again, and
  //    record the opt-out (applyDecision does the recording).
  if (isOptOutText(comment.body)) {
    return { outcome: "no_dm", reason: "opted_out_now" };
  }
  // 2. Already opted out.
  if (state.optedOut.includes(optOutKey(comment.provider, comment.senderId))) {
    return { outcome: "no_dm", reason: "opted_out" };
  }
  // 3. First matching enabled rule (at most one DM per comment).
  const rule = rules.find((r) => matchRule(comment, r));
  if (!rule) return { outcome: "no_dm", reason: "no_match" };
  const dmAction = rule.actions.find((a) => a.kind === "send_dm");
  if (!dmAction) return { outcome: "no_dm", reason: "no_match" };

  // 4. Dedupe: this exact comment already triggered a DM.
  if (state.sentDms.some((s) => s.commentId === comment.id)) {
    return { outcome: "no_dm", ruleId: rule.id, reason: "dedupe" };
  }
  // 5. Per-user rate limit: one DM per sender per 24 h (per provider —
  //    a Facebook PSID and an Instagram scoped id are different people).
  const senderKey = optOutKey(comment.provider, comment.senderId);
  const recent = state.sentDms.find(
    (s) =>
      optOutKey(s.provider, s.senderId) === senderKey &&
      now.getTime() - new Date(s.sentAt).getTime() < PER_USER_DM_WINDOW_MS,
  );
  if (recent) {
    return { outcome: "no_dm", ruleId: rule.id, reason: "per_user_limit" };
  }
  // 6. Daily cap (per workspace, counted across rules).
  const cap = rule.dailyCap ?? DEFAULT_DAILY_CAP;
  if ((state.dailyCounts[dayKey(now)] ?? 0) >= cap) {
    return { outcome: "no_dm", ruleId: rule.id, reason: "daily_cap" };
  }
  // 7. Messaging window.
  if (comment.channel === "message") {
    const last = comment.lastInboundAt ? new Date(comment.lastInboundAt).getTime() : NaN;
    if (Number.isNaN(last) || now.getTime() - last > MESSAGING_WINDOW_MS) {
      return { outcome: "no_dm", ruleId: rule.id, reason: "window_closed" };
    }
  } else {
    const received = new Date(comment.receivedAt).getTime();
    if (Number.isNaN(received) || now.getTime() - received > COMMENT_REPLY_WINDOW_MS) {
      return { outcome: "no_dm", ruleId: rule.id, reason: "window_closed" };
    }
  }

  return {
    outcome: "dm",
    ruleId: rule.id,
    dmText: renderDmText(dmAction.text, comment),
    reason: "matched",
  };
}

/**
 * Record the outcome of evaluateComment() in state. Call after the
 * caller has actually sent (or skipped) the DM — the engine itself
 * never sends anything.
 */
export function applyDecision(
  state: RuleEngineState,
  decision: DmDecision,
  comment: IncomingComment,
  now: Date = new Date(),
): void {
  if (decision.reason === "opted_out_now") {
    const key = optOutKey(comment.provider, comment.senderId);
    if (!state.optedOut.includes(key)) state.optedOut.push(key);
    return;
  }
  if (decision.outcome === "dm" && decision.ruleId) {
    state.sentDms.push({
      commentId: comment.id,
      ruleId: decision.ruleId,
      provider: comment.provider,
      senderId: comment.senderId,
      sentAt: now.toISOString(),
    });
    const day = dayKey(now);
    state.dailyCounts[day] = (state.dailyCounts[day] ?? 0) + 1;
  }
}

/** Build the run-log record for one evaluation (automation_runs row). */
export function buildRunRecord(
  decision: DmDecision,
  comment: IncomingComment,
  now: Date = new Date(),
): Omit<AutomationRun, "id"> {
  return {
    ruleId: decision.ruleId ?? null,
    workspaceId: comment.workspaceId,
    triggerRef: comment.id,
    action: decision.outcome === "dm" ? "send_dm" : "skip",
    result:
      decision.outcome === "dm"
        ? `dm_sent (rule ${decision.ruleId})`
        : `no_dm: ${decision.reason}`,
    createdAt: now.toISOString(),
  };
}

// ===========================================================================
// Phase 11 — AI auto-replies with TEST MODE as the default.
//
// An auto-reply rule is an AutomationRule whose send_dm action text was
// drafted by Gemini (BYOK) or typed by hand. The engine NEVER sends
// anything itself; it only DECIDES. The decision has three outcomes:
//
//   "would_send" — test mode: the rule matched and every safety check
//     passed, so this reply WOULD have been sent. The caller logs it
//     in auto_reply_log and sends NOTHING. Test evaluations never
//     touch RuleEngineState: they consume no daily cap, record no
//     dedupe and impose no per-user limit, so testing can repeat
//     freely and can never block a later live send.
//   "send" — live mode AND the workspace opted in: the caller may
//     send the reply through the provider adapter, then records it
//     with applyAutoReplyDecision().
//   "no_send" — nothing may be sent: no match, opt-out, dedupe, cap,
//     closed window, or live mode blocked because the workspace has
//     NOT opted in (reason "live_not_enabled") or the rule is still
//     in test mode (reason "test_mode" — reported as would_send, not
//     no_send; see below).
//
// Safety: a live send requires ALL of (a) the rule's autoReplyMode
// is "live" (or unset = legacy live rule), (b) the workspace's
// liveEnabled opt-in is true, (c) the Phase 8 checks — opt-out,
// dedupe, per-user 24 h limit, daily cap, messaging window — which
// evaluateComment() already enforces. There is no path that sends
// without the explicit opt-in.
// ===========================================================================

/** Workspace-level live auto-reply opt-in. Off by default. */
export interface AutoReplySettings {
  /** Explicit opt-in: live auto-replies may be sent only when true.
   *  The UI turns this on only through a deliberate two-step enable
   *  (toggle + confirm with a warning). Default false. */
  liveEnabled: boolean;
  /** When the opt-in was confirmed (ISO), or null when never enabled. */
  liveConfirmedAt?: string | null;
}

export function defaultAutoReplySettings(): AutoReplySettings {
  return { liveEnabled: false, liveConfirmedAt: null };
}

export type AutoReplyOutcome = "would_send" | "send" | "no_send";

export type AutoReplyReason = DmReason | "test_mode" | "live_not_enabled" | "send_failed";

export interface AutoReplyDecision {
  outcome: AutoReplyOutcome;
  ruleId?: string;
  /** Reply text with {name} filled in from the sender. */
  replyText?: string;
  reason: AutoReplyReason;
}

/** One row of the auto-reply log (auto_reply_log table, migration 0014). */
export interface AutoReplyLogEntry {
  id: string;
  workspaceId: string;
  ruleId: string | null;
  /** External comment/message id that triggered the evaluation. */
  triggerRef: string;
  /** Who would have received (or received) the reply. */
  recipientId: string;
  recipientName: string;
  provider: InboxProvider;
  replyText: string | null;
  /** The rule's mode at evaluation time ("test" | "live"). */
  mode: AutoReplyMode;
  /** "would_send" (test — logged, never sent) | "sent" | "blocked". */
  status: "would_send" | "sent" | "blocked";
  reason: AutoReplyReason;
  createdAt: string;
}

/** The rule's effective mode: unset (legacy) behaves as "live". */
export function effectiveAutoReplyMode(rule: AutomationRule): AutoReplyMode {
  return rule.autoReplyMode ?? "live";
}

/**
 * Decide whether this comment may trigger an auto-reply.
 * Pure: reads state, never mutates it. Callers record a "send"
 * outcome with applyAutoReplyDecision() only AFTER the reply was
 * actually sent; "would_send" outcomes are never recorded in state.
 */
export function evaluateAutoReply(
  comment: IncomingComment,
  rules: AutomationRule[],
  state: RuleEngineState,
  settings: AutoReplySettings,
  now: Date = new Date(),
): AutoReplyDecision {
  const base = evaluateComment(comment, rules, state, now);
  if (base.outcome !== "dm" || !base.ruleId || !base.dmText) {
    return { outcome: "no_send", ruleId: base.ruleId, reason: base.reason };
  }
  const rule = rules.find((r) => r.id === base.ruleId);
  const mode = rule ? effectiveAutoReplyMode(rule) : "live";
  if (mode === "test") {
    return { outcome: "would_send", ruleId: base.ruleId, replyText: base.dmText, reason: "test_mode" };
  }
  if (!settings.liveEnabled) {
    return { outcome: "no_send", ruleId: base.ruleId, replyText: base.dmText, reason: "live_not_enabled" };
  }
  return { outcome: "send", ruleId: base.ruleId, replyText: base.dmText, reason: "matched" };
}

/**
 * Record an auto-reply decision in engine state. A "send" outcome is
 * recorded (dedupe, per-user limit, daily cap) — call only after the
 * reply was really sent. An "opted_out_now" outcome is always
 * recorded, in every mode: a sender who wrote STOP must never be
 * messaged again, and the test-mode log must not hide that. Test-mode
 * ("would_send") and other blocked decisions change nothing.
 */
export function applyAutoReplyDecision(
  state: RuleEngineState,
  decision: AutoReplyDecision,
  comment: IncomingComment,
  now: Date = new Date(),
): void {
  if (decision.reason === "opted_out_now") {
    applyDecision(state, { outcome: "no_dm", reason: "opted_out_now" }, comment, now);
    return;
  }
  if (decision.outcome !== "send" || !decision.ruleId || !decision.replyText) return;
  applyDecision(
    state,
    { outcome: "dm", ruleId: decision.ruleId, dmText: decision.replyText, reason: "matched" },
    comment,
    now,
  );
}

/**
 * Build the auto_reply_log record for one auto-reply evaluation.
 * Pass the matched rule when known so the log shows the rule's real
 * mode ("test" | "live"); without a rule the mode is "test" (a
 * no-match evaluation never sends either way).
 */
export function buildAutoReplyLog(
  decision: AutoReplyDecision,
  comment: IncomingComment,
  rule?: AutomationRule,
  now: Date = new Date(),
): Omit<AutoReplyLogEntry, "id"> {
  const status =
    decision.outcome === "would_send"
      ? "would_send"
      : decision.outcome === "send"
        ? "sent"
        : "blocked";
  return {
    workspaceId: comment.workspaceId,
    ruleId: decision.ruleId ?? null,
    triggerRef: comment.id,
    recipientId: comment.senderId,
    recipientName: comment.senderName,
    provider: comment.provider,
    replyText: decision.replyText ?? null,
    mode: rule ? effectiveAutoReplyMode(rule) : "test",
    status,
    reason: decision.reason,
    createdAt: now.toISOString(),
  };
}
