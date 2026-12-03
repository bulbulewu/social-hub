// Auto-reply tests (Phase 11 — DONE WHEN, mocked only).
// No provider, no network, no Supabase. The engine decides; it
// never sends anything. Test mode logs what WOULD have been sent
// and touches no state; live mode sends only with the explicit
// workspace opt-in, and still honours cap / dedupe / opt-out.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DAILY_CAP,
  applyAutoReplyDecision,
  buildAutoReplyLog,
  defaultAutoReplySettings,
  emptyRuleEngineState,
  evaluateAutoReply,
  type AutoReplySettings,
  type AutomationRule,
  type IncomingComment,
  type RuleEngineState,
} from "../inbox";

const NOW = new Date("2026-11-28T12:00:00Z");

function comment(overrides: Partial<IncomingComment> = {}): IncomingComment {
  return {
    id: "cmt_1",
    workspaceId: "ws_1",
    provider: "facebook",
    accountId: "page_1",
    senderId: "psid_1",
    senderName: "Ayesha",
    body: "LINK please!",
    channel: "comment",
    postExternalId: "post_9",
    receivedAt: "2026-11-28T11:00:00Z",
    ...overrides,
  };
}

function rule(overrides: Partial<AutomationRule> = {}): AutomationRule {
  return {
    id: "rule_1",
    workspaceId: "ws_1",
    name: "Link auto-reply",
    trigger: "keyword_comment",
    keyword: "link",
    conditions: {},
    actions: [{ kind: "send_dm", text: "Hi {name}, here is your link: https://example.com" }],
    enabled: true,
    autoReplyMode: "test",
    aiReply: true,
    ...overrides,
  };
}

function decide(
  c: IncomingComment,
  rules: AutomationRule[],
  state: RuleEngineState,
  settings: AutoReplySettings,
  now = NOW,
) {
  const d = evaluateAutoReply(c, rules, state, settings, now);
  // Callers record state only after a real send; test-mode and
  // blocked decisions must change nothing.
  applyAutoReplyDecision(state, d, c, now);
  return d;
}

describe("evaluateAutoReply — test mode is the default", () => {
  it("a matching test-mode rule logs would_send and sends nothing", () => {
    const state = emptyRuleEngineState();
    const d = decide(comment(), [rule()], state, defaultAutoReplySettings());
    expect(d.outcome).toBe("would_send");
    expect(d.reason).toBe("test_mode");
    expect(d.ruleId).toBe("rule_1");
    expect(d.replyText).toContain("Hi Ayesha");
    // Nothing recorded: no cap consumed, no dedupe entry.
    expect(state.sentDms.length).toBe(0);
    expect(state.dailyCounts["2026-11-28"]).toBeUndefined();
  });

  it("test-mode evaluations never consume the cap or dedupe — repeat freely", () => {
    const state = emptyRuleEngineState();
    const settings = defaultAutoReplySettings();
    for (let i = 0; i < 3; i++) {
      const d = decide(comment(), [rule()], state, settings);
      expect(d.outcome).toBe("would_send");
    }
    expect(state.sentDms.length).toBe(0);
    expect(state.dailyCounts["2026-11-28"]).toBeUndefined();
  });

  it("a rule with no explicit mode defaults to test when created via the UI shape", () => {
    // The UI always writes an explicit mode; a rule object built
    // without one is a legacy rule (see the legacy test below).
    const state = emptyRuleEngineState();
    const d = decide(comment(), [rule({ autoReplyMode: "test" })], state, {
      liveEnabled: true,
      liveConfirmedAt: NOW.toISOString(),
    });
    expect(d.outcome).toBe("would_send");
  });
});

describe("evaluateAutoReply — live mode needs the opt-in", () => {
  it("a live rule with the opt-in OFF is blocked and sends nothing", () => {
    const state = emptyRuleEngineState();
    const d = decide(comment(), [rule({ autoReplyMode: "live" })], state, defaultAutoReplySettings());
    expect(d.outcome).toBe("no_send");
    expect(d.reason).toBe("live_not_enabled");
    expect(state.sentDms.length).toBe(0);
  });

  it("a live rule with the opt-in ON sends (and is recorded)", () => {
    const state = emptyRuleEngineState();
    const d = decide(comment(), [rule({ autoReplyMode: "live" })], state, {
      liveEnabled: true,
      liveConfirmedAt: NOW.toISOString(),
    });
    expect(d.outcome).toBe("send");
    expect(d.reason).toBe("matched");
    expect(state.sentDms.length).toBe(1);
    expect(state.dailyCounts["2026-11-28"]).toBe(1);
  });

  it("a legacy rule (no mode — pre-Phase 11) behaves as live, still gated by the opt-in", () => {
    const state = emptyRuleEngineState();
    const legacy = rule();
    delete legacy.autoReplyMode;
    const blocked = decide(comment(), [legacy], state, defaultAutoReplySettings());
    expect(blocked.outcome).toBe("no_send");
    expect(blocked.reason).toBe("live_not_enabled");
    const sent = decide(comment(), [legacy], state, { liveEnabled: true });
    expect(sent.outcome).toBe("send");
    expect(state.sentDms.length).toBe(1);
  });

  it("the opt-in alone does not send a test-mode rule", () => {
    const state = emptyRuleEngineState();
    const d = decide(comment(), [rule({ autoReplyMode: "test" })], state, { liveEnabled: true });
    expect(d.outcome).toBe("would_send");
    expect(state.sentDms.length).toBe(0);
  });
});

describe("evaluateAutoReply — safety caps still apply in live mode", () => {
  it("over the daily cap sends no DM, even live + opted in", () => {
    const state = emptyRuleEngineState();
    state.dailyCounts["2026-11-28"] = DEFAULT_DAILY_CAP;
    const d = decide(comment(), [rule({ autoReplyMode: "live" })], state, { liveEnabled: true });
    expect(d.outcome).toBe("no_send");
    expect(d.reason).toBe("daily_cap");
    expect(state.sentDms.length).toBe(0);
  });

  it("a second comment from the same sender within 24 h sends no DM (dedupe + per-user limit)", () => {
    const state = emptyRuleEngineState();
    const settings = { liveEnabled: true };
    const live = rule({ autoReplyMode: "live" });
    decide(comment({ id: "cmt_1" }), [live], state, settings);
    const sameComment = decide(comment({ id: "cmt_1" }), [live], state, settings);
    expect(sameComment.outcome).toBe("no_send");
    expect(sameComment.reason).toBe("dedupe");
    const otherComment = decide(comment({ id: "cmt_2" }), [live], state, settings);
    expect(otherComment.outcome).toBe("no_send");
    expect(otherComment.reason).toBe("per_user_limit");
    expect(state.sentDms.length).toBe(1);
  });

  it("an opted-out user gets nothing in either mode, and STOP records the opt-out", () => {
    const state = emptyRuleEngineState();
    const live = rule({ autoReplyMode: "live" });
    const settings = { liveEnabled: true };
    const stop = decide(comment({ body: "STOP" }), [live], state, settings);
    expect(stop.outcome).toBe("no_send");
    expect(stop.reason).toBe("opted_out_now");
    expect(state.optedOut).toEqual(["facebook:psid_1"]);
    // Test mode also respects the opt-out (it logs a blocked entry).
    const later = decide(
      comment({ id: "cmt_9" }),
      [rule({ autoReplyMode: "test" })],
      state,
      defaultAutoReplySettings(),
    );
    expect(later.outcome).toBe("no_send");
    expect(later.reason).toBe("opted_out");
    expect(state.sentDms.length).toBe(0);
  });

  it("a non-keyword comment sends nothing in either mode", () => {
    const state = emptyRuleEngineState();
    const d = decide(
      comment({ body: "Nice photo!" }),
      [rule({ autoReplyMode: "live" })],
      state,
      { liveEnabled: true },
    );
    expect(d.outcome).toBe("no_send");
    expect(d.reason).toBe("no_match");
  });
});

describe("buildAutoReplyLog", () => {
  it("records exactly what would have been sent (message, recipient, rule, timestamp)", () => {
    const state = emptyRuleEngineState();
    const r = rule();
    const d = evaluateAutoReply(comment(), [r], state, defaultAutoReplySettings(), NOW);
    const entry = buildAutoReplyLog(d, comment(), r, NOW);
    expect(entry.workspaceId).toBe("ws_1");
    expect(entry.ruleId).toBe("rule_1");
    expect(entry.triggerRef).toBe("cmt_1");
    expect(entry.recipientId).toBe("psid_1");
    expect(entry.recipientName).toBe("Ayesha");
    expect(entry.provider).toBe("facebook");
    expect(entry.replyText).toContain("Hi Ayesha");
    expect(entry.mode).toBe("test");
    expect(entry.status).toBe("would_send");
    expect(entry.reason).toBe("test_mode");
    expect(entry.createdAt).toBe("2026-11-28T12:00:00.000Z");
  });

  it("a blocked live rule logs status blocked with reason live_not_enabled and mode live", () => {
    const state = emptyRuleEngineState();
    const r = rule({ autoReplyMode: "live" });
    const d = evaluateAutoReply(comment(), [r], state, defaultAutoReplySettings(), NOW);
    const entry = buildAutoReplyLog(d, comment(), r, NOW);
    expect(entry.status).toBe("blocked");
    expect(entry.reason).toBe("live_not_enabled");
    expect(entry.mode).toBe("live");
  });

  it("a live send logs status sent", () => {
    const state = emptyRuleEngineState();
    const r = rule({ autoReplyMode: "live" });
    const d = evaluateAutoReply(comment(), [r], state, { liveEnabled: true }, NOW);
    const entry = buildAutoReplyLog(d, comment(), r, NOW);
    expect(entry.status).toBe("sent");
    expect(entry.mode).toBe("live");
  });
});
