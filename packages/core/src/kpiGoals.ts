// Custom KPI goals — Phase 11.
//
// Pure functions over per-workspace KPI targets. A goal is one metric
// with a numeric target over a period (e.g. "reach 50,000 by
// 2026-12-31"). Progress is computed from the analytics numbers the
// app already has (see currentValueForGoal); where the app has no
// number at all — followers, which no analytics row carries — the
// user enters the current value by hand on the goal itself, and the
// UI says so instead of inventing a follower count.
//
// Status rules (deterministic, `now` is injectable for tests):
//   - achieved: current >= target.
//   - no_data:  no current number yet (no analytics rows for that
//               metric, or no hand-entered followers value).
//   - on_track: current is at or ahead of the pace the period implies
//               (progress ratio >= elapsed fraction of the period), or
//               at least half-way when the goal has no end date.
//   - behind:   anything else.
// Engagement-rate targets are stored as PERCENT (5 = 5%); the
// analytics value is converted to percent before comparing.

export type KpiMetric = "followers" | "reach" | "posts_per_week" | "engagement_rate";

export const KPI_METRICS: KpiMetric[] = ["followers", "reach", "posts_per_week", "engagement_rate"];

/** A goal as stored (localStorage today; `kpi_goals` table, migration 0012, when live). */
export interface KpiGoal {
  id: string;
  workspaceId: string;
  metric: KpiMetric;
  /** Target number. For engagement_rate this is a percent (5 = 5%). */
  target: number;
  /** Period start, YYYY-MM-DD. */
  periodStart: string;
  /** Period end, YYYY-MM-DD, or null for an open-ended goal. */
  periodEnd: string | null;
  /**
   * Hand-entered current value — used for `followers`, which no
   * analytics row carries. Null when not entered / not applicable.
   */
  currentValue: number | null;
  createdAt: string;
}

export interface KpiGoalInput {
  metric: string;
  target: number;
  periodStart: string;
  periodEnd?: string | null;
  /** Hand-entered current value (followers). */
  currentValue?: number | null;
}

export type KpiGoalValidationError =
  | "metric_invalid"
  | "target_invalid"
  | "period_invalid"
  | "current_invalid"
  | "duplicate_metric";

export type KpiGoalValidation =
  | { ok: true }
  | { ok: false; error: KpiGoalValidationError };

export function isKpiMetric(value: string): value is KpiMetric {
  return (KPI_METRICS as string[]).includes(value);
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
}

/** Validate one goal's input. `existing` is the workspace's other goals (for the one-goal-per-metric rule). */
export function validateKpiGoalInput(
  input: KpiGoalInput,
  existing: KpiGoal[] = [],
): KpiGoalValidation {
  if (!isKpiMetric(input.metric)) return { ok: false, error: "metric_invalid" };
  if (!Number.isFinite(input.target) || input.target <= 0)
    return { ok: false, error: "target_invalid" };
  if (!isIsoDate(input.periodStart)) return { ok: false, error: "period_invalid" };
  if (input.periodEnd !== undefined && input.periodEnd !== null) {
    if (!isIsoDate(input.periodEnd) || input.periodEnd < input.periodStart)
      return { ok: false, error: "period_invalid" };
  }
  if (
    input.currentValue !== undefined &&
    input.currentValue !== null &&
    (!Number.isFinite(input.currentValue) || input.currentValue < 0)
  )
    return { ok: false, error: "current_invalid" };
  if (existing.some((g) => g.metric === input.metric))
    return { ok: false, error: "duplicate_metric" };
  return { ok: true };
}

/** Build a goal to store from validated input. Caller passes the id. */
export function buildKpiGoal(input: KpiGoalInput, workspaceId: string, id: string): KpiGoal {
  return {
    id,
    workspaceId,
    metric: input.metric as KpiMetric,
    target: input.target,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd ?? null,
    currentValue: input.currentValue ?? null,
    createdAt: new Date().toISOString(),
  };
}

export function removeKpiGoal(goals: KpiGoal[], id: string): KpiGoal[] {
  return goals.filter((g) => g.id !== id);
}

/** The analytics numbers a goal's progress can be computed from. */
export interface KpiCurrentStats {
  /** Total reach across the analytics rows (null when there are no rows). */
  reach: number | null;
  /** Posts in the last 7 days of the analytics rows (null when no rows). */
  postsPerWeek: number | null;
  /** Mean engagement rate as a FRACTION (0.05 = 5%), null when no rows. */
  engagementRate: number | null;
}

/**
 * The current number for a goal, or null when the app has no number
 * for that metric yet. Followers always comes from the goal's
 * hand-entered currentValue; reach / posts / engagement come from
 * the analytics stats (demo rows in demo mode — the UI labels them).
 */
export function currentValueForGoal(goal: KpiGoal, stats: KpiCurrentStats): number | null {
  switch (goal.metric) {
    case "followers":
      return goal.currentValue;
    case "reach":
      return stats.reach;
    case "posts_per_week":
      return stats.postsPerWeek;
    case "engagement_rate":
      return stats.engagementRate === null ? null : stats.engagementRate * 100;
  }
}

export type KpiGoalStatus = "achieved" | "on_track" | "behind" | "no_data";

export interface KpiGoalProgress {
  goal: KpiGoal;
  /** Current number, or null when there is no data yet. */
  current: number | null;
  target: number;
  /** current / target, clamped to 0..1 for the progress bar. */
  ratio: number;
  /** Progress as a percent of target (uncapped, for display). */
  percent: number;
  /** target - current (0 once achieved). */
  remaining: number;
  status: KpiGoalStatus;
  /** Fraction of the period elapsed (0..1), or null for open-ended goals. */
  elapsedFraction: number | null;
}

function elapsedFractionOf(goal: KpiGoal, now: Date): number | null {
  if (!goal.periodEnd) return null;
  const start = new Date(`${goal.periodStart}T00:00:00Z`).getTime();
  const end = new Date(`${goal.periodEnd}T00:00:00Z`).getTime();
  if (!(end > start)) return 1;
  const clamped = Math.min(Math.max(now.getTime(), start), end);
  return (clamped - start) / (end - start);
}

/** Progress + status for one goal. `now` defaults to today (injectable for tests). */
export function goalProgress(
  goal: KpiGoal,
  stats: KpiCurrentStats,
  now: Date = new Date(),
): KpiGoalProgress {
  const current = currentValueForGoal(goal, stats);
  const elapsed = elapsedFractionOf(goal, now);
  if (current === null) {
    return {
      goal,
      current: null,
      target: goal.target,
      ratio: 0,
      percent: 0,
      remaining: goal.target,
      status: "no_data",
      elapsedFraction: elapsed,
    };
  }
  const ratio = Math.min(Math.max(current / goal.target, 0), 1);
  const percent = (current / goal.target) * 100;
  if (current >= goal.target) {
    return {
      goal,
      current,
      target: goal.target,
      ratio: 1,
      percent,
      remaining: 0,
      status: "achieved",
      elapsedFraction: elapsed,
    };
  }
  // On pace when progress is at/above the elapsed fraction; with no
  // end date, half-way counts as on track.
  const onTrack = elapsed === null ? ratio >= 0.5 : ratio >= elapsed;
  return {
    goal,
    current,
    target: goal.target,
    ratio,
    percent,
    remaining: goal.target - current,
    status: onTrack ? "on_track" : "behind",
    elapsedFraction: elapsed,
  };
}

/** Progress for every goal in a workspace, in the order given. */
export function goalsProgress(
  goals: KpiGoal[],
  stats: KpiCurrentStats,
  now: Date = new Date(),
): KpiGoalProgress[] {
  return goals.map((g) => goalProgress(g, stats, now));
}
