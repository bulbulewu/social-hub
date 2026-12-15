// Real per-post analytics (v0.4.0 Phase 3, spec item 7).
//
// Normalization + aggregation shared by the scheduler Worker's
// on-demand refresh endpoint, the nightly metrics Worker and the
// web Analytics page. Honesty rules enforced here:
//
//  - A metric field a platform does not expose is `null`
//    (unavailable, displayed "—"), NEVER 0. A real 0 stays 0.
//  - Demo/mock numbers never enter: callers only feed rows fetched
//    through a workspace's own connected account, and the summary
//    only aggregates stored snapshots of published targets.
//  - Errors are classified + sanitized before display; tokens can
//    never ride along in an error message.

import {
  metricFieldsFor,
  metricsAvailability,
  type MetricField,
  type PlatformId,
  type ProviderMetrics,
} from "@social-hub/providers";
import { sanitizeAuditText } from "./safety";

export type { MetricField };

/** Normalized per-post metrics: null = unavailable on this platform. */
export interface NormalizedPostMetrics {
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  /** Fields with no official source for the platform. */
  unavailableFields: MetricField[];
  fetchedAt: string;
}

function cleanCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;
}

/**
 * Normalize one adapter result. Only fields the platform really
 * exposes (providers metricFieldsFor) carry numbers; the rest are
 * null even when the adapter filled a legacy placeholder (e.g.
 * Facebook impressions = likes+comments+shares is NOT views).
 * `views` reads the adapter's impressions slot, which every
 * view-capable adapter maps from a real view/play/impression
 * count (see providers/src/metrics.ts).
 */
export function normalizeProviderMetrics(
  platform: PlatformId,
  metrics: ProviderMetrics,
): NormalizedPostMetrics {
  const available = new Set(metricFieldsFor(platform));
  const raw: Record<MetricField, number> = {
    reach: cleanCount(metrics.reach),
    views: cleanCount(metrics.impressions),
    likes: cleanCount(metrics.likes),
    comments: cleanCount(metrics.comments),
    shares: cleanCount(metrics.shares),
  };
  const pick = (field: MetricField): number | null =>
    available.has(field) ? raw[field] : null;
  return {
    reach: pick("reach"),
    views: pick("views"),
    likes: pick("likes"),
    comments: pick("comments"),
    shares: pick("shares"),
    unavailableFields: (["reach", "views", "likes", "comments", "shares"] as MetricField[])
      .filter((f) => !available.has(f)),
    fetchedAt: metrics.fetchedAt,
  };
}

// ---------------------------------------------------------------------------
// Stored snapshot rows + 7/28-day workspace summary
// ---------------------------------------------------------------------------

export interface StoredPostMetric {
  targetId: string;
  postId: string;
  workspaceId: string;
  platform: PlatformId;
  accountId: string | null;
  accountName: string | null;
  externalAccountId: string | null;
  externalId: string;
  externalUrl: string | null;
  publishedAt: string | null;
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  fetchedAt: string | null;
}

export interface PlatformAnalyticsSummary {
  platform: PlatformId;
  /** Published targets in the window with a stored snapshot. */
  postsWithData: number;
  /** Published targets in the window with NO snapshot yet. */
  postsWithoutData: number;
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
}

export interface AnalyticsWindowSummary {
  days: number;
  /** True when no target in the window has any stored snapshot. */
  noData: boolean;
  perPlatform: PlatformAnalyticsSummary[];
}

/**
 * Workspace summary for the last N days. Input rows are the
 * LATEST snapshot per published target (callers dedupe) plus
 * placeholder rows (fetchedAt=null) for published targets that
 * have never been refreshed, so "no data" is distinguishable from
 * a real zero. A platform total is null when NO post in the
 * window has that field — never a fabricated 0.
 */
export function summarizeAnalyticsWindow(
  rows: StoredPostMetric[],
  workspaceId: string,
  days: number,
  now: Date = new Date(),
): AnalyticsWindowSummary {
  const cutoff = now.getTime() - days * 24 * 60 * 60 * 1000;
  const inWindow = rows.filter((row) => {
    if (row.workspaceId !== workspaceId) return false;
    if (!row.publishedAt) return false;
    const publishedMs = Date.parse(row.publishedAt);
    return !Number.isNaN(publishedMs) && publishedMs >= cutoff && publishedMs <= now.getTime();
  });
  const byPlatform = new Map<PlatformId, StoredPostMetric[]>();
  for (const row of inWindow) {
    const list = byPlatform.get(row.platform) ?? [];
    list.push(row);
    byPlatform.set(row.platform, list);
  }
  const total = (
    list: StoredPostMetric[],
    field: MetricField,
  ): number | null => {
    const values = list
      .map((r) => r[field])
      .filter((v): v is number => typeof v === "number");
    if (values.length === 0) return null;
    return values.reduce((sum, v) => sum + v, 0);
  };
  const perPlatform = [...byPlatform.entries()]
    .map(([platform, list]) => ({
      platform,
      postsWithData: list.filter((r) => r.fetchedAt !== null).length,
      postsWithoutData: list.filter((r) => r.fetchedAt === null).length,
      reach: total(list, "reach"),
      views: total(list, "views"),
      likes: total(list, "likes"),
      comments: total(list, "comments"),
      shares: total(list, "shares"),
    }))
    .sort((a, b) => a.platform.localeCompare(b.platform));
  return {
    days,
    noData: perPlatform.every((p) => p.postsWithData === 0),
    perPlatform,
  };
}

// ---------------------------------------------------------------------------
// Error classification (partial-failure reporting)
// ---------------------------------------------------------------------------

export type AnalyticsErrorCategory =
  | "permission"
  | "auth"
  | "rate_limit"
  | "not_found"
  | "not_connected"
  | "unavailable"
  | "network"
  | "unknown";

export interface ClassifiedAnalyticsError {
  category: AnalyticsErrorCategory;
  /** Sanitized message — safe to show, never contains a token. */
  message: string;
}

export function classifyAnalyticsError(err: unknown): ClassifiedAnalyticsError {
  const raw = err instanceof Error ? err.message : String(err ?? "unknown error");
  const message = sanitizeAuditText(raw, 240);
  const lower = raw.toLowerCase();
  let category: AnalyticsErrorCategory = "unknown";
  if (/no provider|not connected|no .*connection|needs reconnect|reconnect/.test(lower)) {
    category = "not_connected";
  } else if (/permission|scope|insufficient|forbidden|403|not authorized to|analytics.*access/.test(lower)) {
    category = "permission";
  } else if (/401|unauthorized|invalid.*token|expired.*token|oauth/.test(lower)) {
    category = "auth";
  } else if (/429|rate.?limit|quota|too many/.test(lower)) {
    category = "rate_limit";
  } else if (/404|not found|does not exist|deleted/.test(lower)) {
    category = "not_found";
  } else if (/fetch failed|network|timeout|timed out|econn|socket/.test(lower)) {
    category = "network";
  }
  return { category, message };
}

/** Why a platform can never return per-post metrics (or null). */
export function analyticsUnavailableReason(platform: PlatformId): string | null {
  const avail = metricsAvailability(platform);
  return avail.status === "live_capable" ? null : avail.note;
}
