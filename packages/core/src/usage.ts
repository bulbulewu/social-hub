// AI usage display — Phase 11.
//
// The honest equivalent of "AI credits" for this BYOK app: there is
// no credit system to bill or display, so the app counts the AI calls
// it actually makes, locally, and shows calls this week / this month
// per provider. Gemini calls are counted by feature (caption,
// hashtags, rewrite, ideas, planner, ask_data, image, translation);
// Pollinations image generations are counted as image calls.
//
// Counts are local only (localStorage in the web app, via
// apps/web/src/lib/usage.ts). They are NOT a bill: Gemini and
// Pollinations billing — if any — is governed by the providers, not
// by this app, and the UI must say so. Only successful calls are
// counted (a failed/quota call never reached the provider as a
// completed call); demo-mode answers (no key, no network call) are
// never counted.

export type UsageProvider = "gemini" | "pollinations";

export type UsageFeature =
  | "caption"
  | "hashtags"
  | "rewrite"
  | "ideas"
  | "planner"
  | "ask_data"
  | "image"
  | "translation"
  | "other";

export interface UsageEntry {
  provider: UsageProvider;
  feature: UsageFeature;
  /** ISO timestamp the call completed. */
  at: string;
  /**
   * Workspace the call was made from (Phase A, Workstream 3).
   * Entries recorded before workspace scoping have no workspaceId
   * and are only counted by unscoped summaries — a per-workspace
   * summary counts only its own workspace's entries.
   */
  workspaceId?: string;
}

/** Keep at most this many entries (oldest dropped first). */
export const MAX_USAGE_ENTRIES = 1000;

/** Entries older than this are pruned on record (local display only). */
export const USAGE_RETENTION_DAYS = 90;

/** Record one completed AI call. Pure — returns the new list. */
export function recordUsage(
  entries: UsageEntry[],
  provider: UsageProvider,
  feature: UsageFeature,
  at: Date = new Date(),
  workspaceId?: string | null,
): UsageEntry[] {
  const cutoff = at.getTime() - USAGE_RETENTION_DAYS * 86_400_000;
  const kept = entries.filter((e) => {
    const t = new Date(e.at).getTime();
    return Number.isFinite(t) && t >= cutoff;
  });
  const next = [
    ...kept,
    {
      provider,
      feature,
      at: at.toISOString(),
      ...(workspaceId ? { workspaceId } : {}),
    },
  ];
  return next.length > MAX_USAGE_ENTRIES ? next.slice(next.length - MAX_USAGE_ENTRIES) : next;
}

export interface UsagePeriodSummary {
  total: number;
  gemini: number;
  pollinations: number;
  byFeature: Partial<Record<UsageFeature, number>>;
}

export interface UsageSummary {
  /** Calls in the last 7 days (rolling week). */
  thisWeek: UsagePeriodSummary;
  /** Calls in the current calendar month. */
  thisMonth: UsagePeriodSummary;
  /** All calls still stored. */
  allTime: UsagePeriodSummary;
  /** Number of entries the summary was built from. */
  entries: number;
}

function emptyPeriod(): UsagePeriodSummary {
  return { total: 0, gemini: 0, pollinations: 0, byFeature: {} };
}

function addToPeriod(period: UsagePeriodSummary, entry: UsageEntry): void {
  period.total += 1;
  if (entry.provider === "gemini") period.gemini += 1;
  else period.pollinations += 1;
  period.byFeature[entry.feature] = (period.byFeature[entry.feature] ?? 0) + 1;
}

/**
 * Summarise stored entries. `now` defaults to today (injectable for
 * tests). "This week" is the rolling last 7 days; "this month" is the
 * current calendar month (local time). When `workspaceId` is given,
 * only that workspace's entries are counted (pre-scoping entries
 * without a workspaceId are excluded — they cannot be attributed).
 */
export function summarizeUsage(
  entries: UsageEntry[],
  now: Date = new Date(),
  workspaceId?: string | null,
): UsageSummary {
  const scoped = workspaceId
    ? entries.filter((e) => e.workspaceId === workspaceId)
    : entries;
  const summary: UsageSummary = {
    thisWeek: emptyPeriod(),
    thisMonth: emptyPeriod(),
    allTime: emptyPeriod(),
    entries: scoped.length,
  };
  const weekCutoff = now.getTime() - 7 * 86_400_000;
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  for (const entry of scoped) {
    const t = new Date(entry.at).getTime();
    if (!Number.isFinite(t)) continue;
    addToPeriod(summary.allTime, entry);
    if (t >= weekCutoff) addToPeriod(summary.thisWeek, entry);
    if (t >= monthStart) addToPeriod(summary.thisMonth, entry);
  }
  return summary;
}
