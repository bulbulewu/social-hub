// Rule-engine tests (Phase 8 — DONE WHEN).
// Mocked only: no provider, no network, no Supabase. The engine
// decides; it never sends anything.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DAILY_CAP,
  applyDecision,
  buildRunRecord,
  emptyRuleEngineState,
  evaluateComment,
  matchRule,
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
    name: "Link on keyword",
    trigger: "keyword_comment",
    keyword: "link",
    conditions: {},
    actions: [{ kind: "send_dm", text: "Hi {name}, here is your link: https://example.com" }],
    enabled: true,
    ...overrides,
  };
}

function decide(c: IncomingComment, rules: AutomationRule[], state: RuleEngineState, now = NOW) {
  const d = evaluateComment(c, rules, state, now);
  applyDecision(state, d, c, now);
  return d;
}

describe("matchRule", () => {
  it("matches a keyword comment (case-insensitive)", () => {
    expect(matchRule(comment(), rule())).toBe(true);
    expect(matchRule(comment({ body: "no keyword here" }), rule())).toBe(false);
    expect(matchRule(comment({ body: "LiNk" }), rule())).toBe(true);
  });

  it("ignores disabled rules and other triggers", () => {
    expect(matchRule(comment(), rule({ enabled: false }))).toBe(false);
    expect(matchRule(comment(), rule({ trigger: "new_post" }))).toBe(false);
  });

  it("honours platform / account / textContains conditions", () => {
    expect(matchRule(comment(), rule({ conditions: { platform: "instagram" } }))).toBe(false);
    expect(matchRule(comment(), rule({ conditions: { platform: "facebook" } }))).toBe(true);
    expect(matchRule(comment(), rule({ conditions: { accountId: "page_2" } }))).toBe(false);
    expect(matchRule(comment(), rule({ conditions: { textContains: "please" } }))).toBe(true);
    expect(matchRule(comment(), rule({ conditions: { textContains: "price" } }))).toBe(false);
  });
});

describe("evaluateComment — DONE WHEN cases", () => {
  it("one keyword comment triggers exactly one DM", () => {
    const state = emptyRuleEngineState();
    const d = decide(comment(), [rule()], state);
    expect(d.outcome).toBe("dm");
    expect(d.ruleId).toBe("rule_1");
    expect(d.dmText).toContain("Hi Ayesha");
    expect(state.sentDms.length).toBe(1);
    expect(state.dailyCounts["2026-11-28"]).toBe(1);
  });

  it("a second identical comment sends no second DM (dedupe by comment id)", () => {
    const state = emptyRuleEngineState();
    decide(comment(), [rule()], state);
    const second = decide(comment(), [rule()], state);
    expect(second.outcome).toBe("no_dm");
    expect(second.reason).toBe("dedupe");
    expect(state.sentDms.length).toBe(1);
  });

  it("a second comment from the same sender within 24 h sends no DM (per-user limit)", () => {
    const state = emptyRuleEngineState();
    decide(comment({ id: "cmt_1" }), [rule()], state);
    const second = decide(comment({ id: "cmt_2" }), [rule()], state);
    expect(second.outcome).toBe("no_dm");
    expect(second.reason).toBe("per_user_limit");
    expect(state.sentDms.length).toBe(1);
  });

  it("an opted-out user gets no DM, and STOP records the opt-out", () => {
    const state = emptyRuleEngineState();
    const stop = decide(comment({ body: "STOP" }), [rule()], state);
    expect(stop.outcome).toBe("no_dm");
    expect(stop.reason).toBe("opted_out_now");
    expect(state.optedOut).toEqual(["facebook:psid_1"]);
    const later = decide(comment({ id: "cmt_9" }), [rule()], state);
    expect(later.outcome).toBe("no_dm");
    expect(later.reason).toBe("opted_out");
    expect(state.sentDms.length).toBe(0);
  });

  it("over the daily cap sends no DM", () => {
    const state = emptyRuleEngineState();
    state.dailyCounts["2026-11-28"] = DEFAULT_DAILY_CAP; // 20 already sent today
    const d = decide(comment(), [rule()], state);
    expect(d.outcome).toBe("no_dm");
    expect(d.reason).toBe("daily_cap");
    expect(state.sentDms.length).toBe(0);
  });

  it("a per-rule daily cap below the default is honoured", () => {
    const state = emptyRuleEngineState();
    state.dailyCounts["2026-11-28"] = 2;
    const d = decide(comment(), [rule({ dailyCap: 2 })], state);
    expect(d.reason).toBe("daily_cap");
  });

  it("a non-keyword comment sends no DM", () => {
    const state = emptyRuleEngineState();
    const d = decide(comment({ body: "Nice photo!" }), [rule()], state);
    expect(d.outcome).toBe("no_dm");
    expect(d.reason).toBe("no_match");
    expect(state.sentDms.length).toBe(0);
  });

  it("a DM reply outside the 24-hour messaging window is refused", () => {
    const state = emptyRuleEngineState();
    const d = decide(
      comment({
        id: "msg_1",
        channel: "message",
        body: "link please",
        // Sender last messaged 25 h ago — window closed.
        lastInboundAt: "2026-11-27T11:00:00Z",
        receivedAt: "2026-11-28T11:30:00Z",
      }),
      [rule()],
      state,
    );
    expect(d.outcome).toBe("no_dm");
    expect(d.reason).toBe("window_closed");
  });

  it("a DM reply inside the 24-hour window is allowed", () => {
    const state = emptyRuleEngineState();
    const d = decide(
      comment({
        id: "msg_1",
        channel: "message",
        body: "link please",
        lastInboundAt: "2026-11-28T10:00:00Z",
        receivedAt: "2026-11-28T11:30:00Z",
      }),
      [rule()],
      state,
    );
    expect(d.outcome).toBe("dm");
  });

  it("a comment older than the 7-day private-reply window is refused", () => {
    const state = emptyRuleEngineState();
    const d = decide(
      comment({ receivedAt: "2026-11-20T11:00:00Z" }),
      [rule()],
      state,
    );
    expect(d.outcome).toBe("no_dm");
    expect(d.reason).toBe("window_closed");
  });

  it("only the first matching rule fires — at most one DM per comment", () => {
    const state = emptyRuleEngineState();
    const d = decide(
      comment(),
      [rule({ id: "rule_1" }), rule({ id: "rule_2", keyword: "please" })],
      state,
    );
    expect(d.outcome).toBe("dm");
    expect(d.ruleId).toBe("rule_1");
    expect(state.sentDms.length).toBe(1);
  });

  it("a rule with no send_dm action sends nothing", () => {
    const state = emptyRuleEngineState();
    const d = decide(
      comment(),
      [rule({ actions: [{ kind: "add_tag", tag: "lead" }] })],
      state,
    );
    expect(d.outcome).toBe("no_dm");
    expect(d.reason).toBe("no_match");
  });
});

describe("buildRunRecord", () => {
  it("logs a sent DM and a skipped comment for the run log", () => {
    const state = emptyRuleEngineState();
    const sent = decide(comment(), [rule()], state);
    const run = buildRunRecord(sent, comment(), NOW);
    expect(run.action).toBe("send_dm");
    expect(run.result).toContain("dm_sent");
    expect(run.ruleId).toBe("rule_1");
    const skipped = evaluateComment(
      comment({ body: "hello" }),
      [rule()],
      state,
      NOW,
    );
    const run2 = buildRunRecord(skipped, comment({ body: "hello" }), NOW);
    expect(run2.action).toBe("skip");
    expect(run2.result).toBe("no_dm: no_match");
  });
});
