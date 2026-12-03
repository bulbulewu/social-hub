// KPI goals + AI usage — core tests (Phase 11; mocked data only,
// no network, no key, no live analytics).
import { describe, expect, it } from "vitest";
import {
  buildKpiGoal,
  currentValueForGoal,
  goalProgress,
  goalsProgress,
  removeKpiGoal,
  validateKpiGoalInput,
  type KpiCurrentStats,
  type KpiGoal,
} from "../kpiGoals";
import { recordUsage, summarizeUsage, type UsageEntry } from "../usage";

const STATS: KpiCurrentStats = { reach: 30_000, postsPerWeek: 3, engagementRate: 0.04 };

function goal(overrides: Partial<KpiGoal> = {}): KpiGoal {
  return {
    id: "goal_1",
    workspaceId: "ws_1",
    metric: "reach",
    target: 50_000,
    periodStart: "2026-12-01",
    periodEnd: "2026-12-31",
    currentValue: null,
    createdAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("validateKpiGoalInput", () => {
  it("accepts a valid goal", () => {
    expect(
      validateKpiGoalInput({
        metric: "reach",
        target: 50_000,
        periodStart: "2026-12-01",
        periodEnd: "2026-12-31",
      }),
    ).toEqual({ ok: true });
  });

  it("rejects an unknown metric", () => {
    expect(
      validateKpiGoalInput({ metric: "likes", target: 100, periodStart: "2026-12-01" }),
    ).toEqual({ ok: false, error: "metric_invalid" });
  });

  it("rejects a zero or negative target", () => {
    expect(validateKpiGoalInput({ metric: "reach", target: 0, periodStart: "2026-12-01" })).toEqual({
      ok: false,
      error: "target_invalid",
    });
    expect(
      validateKpiGoalInput({ metric: "reach", target: -5, periodStart: "2026-12-01" }),
    ).toEqual({ ok: false, error: "target_invalid" });
  });

  it("rejects an end date before the start date", () => {
    expect(
      validateKpiGoalInput({
        metric: "reach",
        target: 100,
        periodStart: "2026-12-10",
        periodEnd: "2026-12-01",
      }),
    ).toEqual({ ok: false, error: "period_invalid" });
  });

  it("rejects a negative hand-entered current value", () => {
    expect(
      validateKpiGoalInput({
        metric: "followers",
        target: 1000,
        periodStart: "2026-12-01",
        currentValue: -1,
      }),
    ).toEqual({ ok: false, error: "current_invalid" });
  });

  it("rejects a second goal for the same metric", () => {
    expect(
      validateKpiGoalInput(
        { metric: "reach", target: 100, periodStart: "2026-12-01" },
        [goal()],
      ),
    ).toEqual({ ok: false, error: "duplicate_metric" });
  });

  it("buildKpiGoal keeps the input shape (one goal per metric)", () => {
    const built = buildKpiGoal(
      { metric: "followers", target: 1000, periodStart: "2026-12-01", currentValue: 250 },
      "ws_1",
      "goal_f",
    );
    expect(built.metric).toBe("followers");
    expect(built.currentValue).toBe(250);
    expect(built.periodEnd).toBeNull();
  });

  it("removeKpiGoal drops only the named goal", () => {
    expect(removeKpiGoal([goal(), goal({ id: "goal_2", metric: "followers" })], "goal_1")).toHaveLength(1);
  });
});

describe("currentValueForGoal", () => {
  it("takes followers from the hand-entered value only", () => {
    expect(currentValueForGoal(goal({ metric: "followers", currentValue: 250 }), STATS)).toBe(250);
    expect(currentValueForGoal(goal({ metric: "followers", currentValue: null }), STATS)).toBeNull();
  });

  it("takes reach and posts per week from analytics stats", () => {
    expect(currentValueForGoal(goal({ metric: "reach" }), STATS)).toBe(30_000);
    expect(currentValueForGoal(goal({ metric: "posts_per_week" }), STATS)).toBe(3);
  });

  it("converts the engagement rate fraction to percent", () => {
    expect(currentValueForGoal(goal({ metric: "engagement_rate" }), STATS)).toBeCloseTo(4);
  });

  it("returns null when there are no analytics rows", () => {
    const empty: KpiCurrentStats = { reach: null, postsPerWeek: null, engagementRate: null };
    expect(currentValueForGoal(goal({ metric: "reach" }), empty)).toBeNull();
    expect(currentValueForGoal(goal({ metric: "engagement_rate" }), empty)).toBeNull();
  });
});

describe("goalProgress", () => {
  // Period 2026-12-01 → 2026-12-31; 2026-12-16 is halfway (elapsed 0.5).
  const mid = new Date("2026-12-16T00:00:00Z");

  it("marks a goal achieved once the target is met", () => {
    const p = goalProgress(goal({ target: 30_000 }), STATS, mid);
    expect(p.status).toBe("achieved");
    expect(p.ratio).toBe(1);
    expect(p.remaining).toBe(0);
    expect(p.percent).toBe(100);
  });

  it("marks a goal on track when progress is ahead of the elapsed period", () => {
    // 30,000 / 50,000 = 0.6 progress vs 0.5 elapsed.
    const p = goalProgress(goal(), STATS, mid);
    expect(p.status).toBe("on_track");
    expect(p.ratio).toBeCloseTo(0.6);
    expect(p.remaining).toBe(20_000);
  });

  it("marks a goal behind when progress lags the elapsed period", () => {
    const late = new Date("2026-12-29T00:00:00Z"); // ~0.93 elapsed
    const p = goalProgress(goal(), STATS, late);
    expect(p.status).toBe("behind");
  });

  it("reports no_data with zero analytics rows (zero-data edge case)", () => {
    const empty: KpiCurrentStats = { reach: null, postsPerWeek: null, engagementRate: null };
    const p = goalProgress(goal(), empty, mid);
    expect(p.status).toBe("no_data");
    expect(p.current).toBeNull();
    expect(p.ratio).toBe(0);
    expect(p.remaining).toBe(50_000);
  });

  it("reports no_data for a followers goal with no hand-entered value", () => {
    const p = goalProgress(goal({ metric: "followers", target: 1000, currentValue: null }), STATS, mid);
    expect(p.status).toBe("no_data");
  });

  it("uses the half-way rule for open-ended goals", () => {
    const open = goal({ periodEnd: null });
    expect(goalProgress(open, STATS, mid).status).toBe("on_track"); // 0.6 >= 0.5
    const low: KpiCurrentStats = { reach: 10_000, postsPerWeek: 1, engagementRate: 0.01 };
    expect(goalProgress(open, low, mid).status).toBe("behind"); // 0.2 < 0.5
    expect(goalProgress(open, STATS, mid).elapsedFraction).toBeNull();
  });

  it("caps the ratio at 1 and reports over-100% for an exceeded target", () => {
    const p = goalProgress(goal({ target: 20_000 }), STATS, mid);
    expect(p.status).toBe("achieved");
    expect(p.ratio).toBe(1);
    expect(p.percent).toBe(150);
  });

  it("goalsProgress covers every goal", () => {
    const list = goalsProgress([goal(), goal({ id: "g2", metric: "followers", target: 1000, currentValue: 1200 })], STATS, mid);
    expect(list).toHaveLength(2);
    expect(list[1]?.status).toBe("achieved");
  });
});

describe("recordUsage / summarizeUsage", () => {
  const at = (iso: string): Date => new Date(iso);
  const entry = (provider: "gemini" | "pollinations", feature: UsageEntry["feature"], iso: string): UsageEntry => ({
    provider,
    feature,
    at: iso,
  });

  it("increments the counter per call and keeps the feature", () => {
    let entries: UsageEntry[] = [];
    entries = recordUsage(entries, "gemini", "caption", at("2026-12-03T10:00:00Z"));
    entries = recordUsage(entries, "gemini", "planner", at("2026-12-03T11:00:00Z"));
    entries = recordUsage(entries, "pollinations", "image", at("2026-12-03T12:00:00Z"));
    expect(entries).toHaveLength(3);
    const s = summarizeUsage(entries, at("2026-12-03T13:00:00Z"));
    expect(s.thisWeek).toEqual({
      total: 3,
      gemini: 2,
      pollinations: 1,
      byFeature: { caption: 1, planner: 1, image: 1 },
    });
    expect(s.thisMonth.total).toBe(3);
    expect(s.allTime.total).toBe(3);
  });

  it("splits this week (rolling 7 days) from this month", () => {
    const entries = [
      entry("gemini", "caption", "2026-11-20T10:00:00Z"), // in Nov, >7 days before Dec 3
      entry("gemini", "caption", "2026-12-01T10:00:00Z"), // in Dec, within 7 days
      entry("pollinations", "image", "2026-12-03T10:00:00Z"),
    ];
    const s = summarizeUsage(entries, at("2026-12-03T13:00:00Z"));
    expect(s.thisWeek.total).toBe(2);
    expect(s.thisMonth.total).toBe(2);
    expect(s.allTime.total).toBe(3);
    expect(s.allTime.gemini).toBe(2);
  });

  it("returns zeros for an empty log (zero-data edge case)", () => {
    const s = summarizeUsage([], at("2026-12-03T13:00:00Z"));
    expect(s.thisWeek.total).toBe(0);
    expect(s.thisMonth.total).toBe(0);
    expect(s.allTime.total).toBe(0);
    expect(s.entries).toBe(0);
  });

  it("prunes entries older than the retention window on record", () => {
    const old = [entry("gemini", "caption", "2026-08-01T10:00:00Z")];
    const next = recordUsage(old, "gemini", "caption", at("2026-12-03T10:00:00Z"));
    expect(next).toHaveLength(1);
    expect(next[0]?.at).toBe("2026-12-03T10:00:00.000Z");
  });
});
