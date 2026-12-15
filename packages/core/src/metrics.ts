// Analytics aggregation — Phase 9, Prompt 9.1.
//
// Pure functions over metric snapshots. The nightly metrics Worker
// (backend/workers/metrics) pulls each published post's numbers from
// its provider's getMetrics() into the `metrics` table (migration
// 0005); the web Analytics page aggregates those rows here. The same
// functions run over the demo rows in demo mode — the shape is
// identical, only the source differs, so nothing here can fake a
// live pull: a snapshot is only as real as the row that fed it.

import type { PlatformId } from "@social-hub/providers";

/**
 * All platforms a metric snapshot can belong to — the same set as
 * PlatformId, so adding a provider never breaks the metrics Worker
 * typecheck again (Phase 10: was a 6-platform union; the 11 new
 * platforms made `PlatformId` unassignable to it).
 */
export type MetricPlatform = PlatformId;

/** One nightly snapshot of one published post, as stored in `metrics`. */
export interface MetricSnapshot {
  /** posts row id (our side). */
  postId: string;
  /** Platform-side post id. */
  externalId: string;
  platform: MetricPlatform;
  /** ISO date the post went out, YYYY-MM-DD. */
  date: string;
  /** Hour of day the post went out (0–23), Asia/Dhaka. */
  hour: number;
  /** Null = unavailable on this platform (never a fake 0). */
  reach: number | null;
  impressions: number | null;
  /** Real view/play count where the platform exposes one. */
  views?: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  unavailableFields?: string[];
  /** ISO timestamp this snapshot was fetched. */
  fetchedAt: string;
}

export function engagementOfSnapshot(s: MetricSnapshot): number {
  return (s.likes ?? 0) + (s.comments ?? 0) + (s.shares ?? 0);
}

export function engagementRate(s: MetricSnapshot): number {
  if (!s.reach || s.reach <= 0) return 0;
  return engagementOfSnapshot(s) / s.reach;
}

export interface PlatformSummary {
  platform: MetricPlatform;
  posts: number;
  reach: number;
  engagement: number;
  /** Mean engagement rate across the platform's posts. */
  avgEngagementRate: number;
}

export interface MetricsSummary {
  posts: number;
  reach: number;
  impressions: number;
  engagement: number;
  avgEngagementRate: number;
  perPlatform: PlatformSummary[];
  /** Best hour of day by mean engagement (0–23), or null with no rows. */
  bestHour: number | null;
  /** Top posts by engagement, most engaging first. */
  topPosts: MetricSnapshot[];
}

/** Aggregate snapshots into dashboard totals. Pure; never throws on bad rows. */
export function aggregateMetrics(
  rows: MetricSnapshot[],
  topN = 5,
): MetricsSummary {
  const clean = rows.filter(
    (r) => r && r.hour >= 0 && r.hour <= 23,
  );
  const reach = clean.reduce((s, r) => s + (r.reach ?? 0), 0);
  const impressions = clean.reduce((s, r) => s + (r.impressions ?? 0), 0);
  const engagement = clean.reduce((s, r) => s + engagementOfSnapshot(r), 0);
  const byPlatform = new Map<MetricPlatform, MetricSnapshot[]>();
  for (const r of clean) {
    const list = byPlatform.get(r.platform) ?? [];
    list.push(r);
    byPlatform.set(r.platform, list);
  }
  const perPlatform: PlatformSummary[] = [...byPlatform.entries()]
    .map(([platform, list]) => ({
      platform,
      posts: list.length,
      reach: list.reduce((s, r) => s + (r.reach ?? 0), 0),
      engagement: list.reduce((s, r) => s + engagementOfSnapshot(r), 0),
      avgEngagementRate:
        list.length === 0
          ? 0
          : list.reduce((s, r) => s + engagementRate(r), 0) / list.length,
    }))
    .sort((a, b) => b.reach - a.reach);
  const byHour = new Map<number, { total: number; count: number }>();
  for (const r of clean) {
    const h = byHour.get(r.hour) ?? { total: 0, count: 0 };
    h.total += engagementOfSnapshot(r);
    h.count += 1;
    byHour.set(r.hour, h);
  }
  let bestHour: number | null = null;
  let bestAvg = -1;
  for (const [hour, { total, count }] of byHour) {
    const avg = total / count;
    if (avg > bestAvg) {
      bestAvg = avg;
      bestHour = hour;
    }
  }
  return {
    posts: clean.length,
    reach,
    impressions,
    engagement,
    avgEngagementRate: reach > 0 ? engagement / reach : 0,
    perPlatform,
    bestHour,
    topPosts: [...clean]
      .sort((a, b) => engagementOfSnapshot(b) - engagementOfSnapshot(a))
      .slice(0, topN),
  };
}

export interface HeatmapCell {
  /** 0 = Sunday … 6 = Saturday (UTC day of the post date). */
  day: number;
  hour: number;
  posts: number;
  /** Mean engagement of posts in this cell; 0 when empty. */
  avgEngagement: number;
}

/**
 * Best-time heatmap: 7 days × 24 hours of mean engagement.
 * Empty cells are 0 — the UI renders them as "no data", never as a
 * recommendation. Dates are parsed as UTC (YYYY-MM-DD has no time
 * zone); the hour comes from the snapshot's stored hour.
 */
export function buildHeatmap(rows: MetricSnapshot[]): HeatmapCell[] {
  const cells = new Map<string, { total: number; count: number }>();
  for (const r of rows) {
    const day = new Date(`${r.date}T00:00:00Z`).getUTCDay();
    if (Number.isNaN(day) || r.hour < 0 || r.hour > 23) continue;
    const key = `${day}:${r.hour}`;
    const c = cells.get(key) ?? { total: 0, count: 0 };
    c.total += engagementOfSnapshot(r);
    c.count += 1;
    cells.set(key, c);
  }
  const out: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) {
    for (let hour = 0; hour < 24; hour++) {
      const c = cells.get(`${day}:${hour}`);
      out.push({
        day,
        hour,
        posts: c?.count ?? 0,
        avgEngagement: c && c.count > 0 ? c.total / c.count : 0,
      });
    }
  }
  return out;
}

function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Export snapshots as CSV (header + one row per snapshot). */
export function metricsToCsv(rows: MetricSnapshot[]): string {
  const header = [
    "post_id",
    "external_id",
    "platform",
    "date",
    "hour",
    "reach",
    "impressions",
    "likes",
    "comments",
    "shares",
    "engagement",
    "fetched_at",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        csvCell(r.postId),
        csvCell(r.externalId),
        csvCell(r.platform),
        csvCell(r.date),
        r.hour,
        r.reach ?? "",
        r.impressions ?? "",
        r.likes ?? "",
        r.comments ?? "",
        r.shares ?? "",
        engagementOfSnapshot(r),
        csvCell(r.fetchedAt),
      ].join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}
