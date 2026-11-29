// Metrics Worker — core logic (Phase 9, Prompt 9.1).
//
// Nightly job (cron 02:00 UTC, see wrangler.toml): for every
// published post target, pull the post's numbers from its
// provider's getMetrics() and upsert one snapshot per (target, day)
// into the `metrics` table (migration 0005). A failed pull is
// recorded on that target only — other targets still run, and the
// job never throws the whole night away.
//
// Listening runs in the same job: for each enabled keyword monitor
// whose platform has an official search endpoint (today: YouTube
// search.list only — see @social-hub/core listeningAvailability),
// fetch recent mentions, match them, and store each new match as a
// keyword_alert in the Inbox. No key → no fetch, no alerts, no
// scraping, ever. The job never posts, comments or DMs anything.
import {
  matchMentions,
  type KeywordAlert,
  type KeywordMonitor,
  type Mention,
  type MetricSnapshot,
} from "@social-hub/core";
import type { PlatformId, ProviderMetrics, SocialProvider } from "@social-hub/providers";

export interface PublishedTarget {
  targetId: string;
  postId: string;
  workspaceId: string;
  platform: PlatformId;
  externalId: string;
  /** ISO date the post went out, YYYY-MM-DD. */
  date: string;
  hour: number;
}

export interface MetricsStore {
  /** Published targets (post_targets.status = published, with external id). */
  listPublishedTargets(): Promise<PublishedTarget[]>;
  /** Upsert one snapshot per (target, day). */
  upsertMetric(snapshot: MetricSnapshot & { workspaceId: string; targetId: string }): Promise<void>;
  listMonitors(): Promise<KeywordMonitor[]>;
  /** Mention ids already alerted for this workspace (dedupe). */
  listSeenMentionIds(workspaceId: string): Promise<Set<string>>;
  /** Store a keyword alert in the Inbox (channel 'keyword_alert'). */
  insertAlert(alert: KeywordAlert & { workspaceId: string }): Promise<void>;
  markMonitorAlert(monitorId: string, mentionId: string): Promise<void>;
}

export interface MetricsJobOptions {
  dryRun?: boolean;
  now?: () => Date;
  /** Fetch recent YouTube mentions for a keyword (injected; default: none). */
  fetchYouTubeMentions?: (keyword: string) => Promise<Mention[]>;
}

export interface TargetMetricReport {
  targetId: string;
  platform: PlatformId;
  outcome: "ok" | "failed" | "dry-run";
  error?: string;
}

export interface MetricsReport {
  ranAt: string;
  dryRun: boolean;
  targets: number;
  fetched: number;
  failed: number;
  alerts: number;
  details: TargetMetricReport[];
}

export interface ProviderLookup {
  get(platform: PlatformId): SocialProvider | undefined;
}

function toSnapshot(
  target: PublishedTarget,
  m: ProviderMetrics,
  fetchedAt: string,
): MetricSnapshot & { workspaceId: string; targetId: string } {
  return {
    postId: target.postId,
    externalId: m.externalId || target.externalId,
    platform: target.platform,
    date: target.date,
    hour: target.hour,
    reach: m.reach,
    impressions: m.impressions,
    likes: m.likes,
    comments: m.comments,
    shares: m.shares,
    fetchedAt,
    workspaceId: target.workspaceId,
    targetId: target.targetId,
  };
}

export async function runMetricsJob(
  store: MetricsStore,
  providers: ProviderLookup,
  options: MetricsJobOptions = {},
): Promise<MetricsReport> {
  const dryRun = options.dryRun ?? false;
  const now = options.now ? options.now() : new Date();
  const ranAt = now.toISOString();
  const details: TargetMetricReport[] = [];
  let fetched = 0;
  let failed = 0;

  const targets = await store.listPublishedTargets();
  for (const target of targets) {
    const provider = providers.get(target.platform);
    if (!provider) {
      failed += 1;
      details.push({ targetId: target.targetId, platform: target.platform, outcome: "failed", error: "no provider registered" });
      continue;
    }
    if (dryRun) {
      details.push({ targetId: target.targetId, platform: target.platform, outcome: "dry-run" });
      continue;
    }
    try {
      const metrics = await provider.getMetrics(target.externalId);
      await store.upsertMetric(toSnapshot(target, metrics, ranAt));
      fetched += 1;
      details.push({ targetId: target.targetId, platform: target.platform, outcome: "ok" });
    } catch (err) {
      failed += 1;
      details.push({
        targetId: target.targetId,
        platform: target.platform,
        outcome: "failed",
        error: err instanceof Error ? err.message : "metrics fetch failed",
      });
    }
  }

  // -- Keyword listening (official endpoints only) ----------------------
  let alerts = 0;
  const fetchMentions = options.fetchYouTubeMentions;
  if (fetchMentions) {
    const monitors = await store.listMonitors();
    const byWorkspace = new Map<string, KeywordMonitor[]>();
    for (const m of monitors) {
      if (!m.enabled) continue;
      // Only YouTube has an official endpoint; other platforms stay
      // paused (their monitors are stored, never scraped).
      if (m.platform !== "any" && m.platform !== "youtube") continue;
      const list = byWorkspace.get(m.workspaceId) ?? [];
      list.push(m);
      byWorkspace.set(m.workspaceId, list);
    }
    for (const [workspaceId, wsMonitors] of byWorkspace) {
      const seen = await store.listSeenMentionIds(workspaceId);
      for (const monitor of wsMonitors) {
        let mentions: Mention[] = [];
        try {
          mentions = await fetchMentions(monitor.keyword);
        } catch {
          continue; // A failed fetch skips this monitor only.
        }
        const matched = matchMentions([monitor], mentions, seen);
        for (const alert of matched) {
          if (dryRun) {
            alerts += 1;
            continue;
          }
          await store.insertAlert({ ...alert, workspaceId });
          await store.markMonitorAlert(monitor.id, alert.mentionId);
          seen.add(alert.mentionId);
          alerts += 1;
        }
      }
    }
  }

  return { ranAt, dryRun, targets: targets.length, fetched, failed, alerts, details };
}

/**
 * Default YouTube mention fetcher (live path only): search.list with
 * the user's own Google Cloud key. Returns [] without a key — the
 * job then fetches nothing. Quota: one search.list call costs 100
 * units, so monitors are fetched once per night, not per hour.
 */
export function createYouTubeMentionFetcher(apiKey: string | undefined) {
  return async (keyword: string): Promise<Mention[]> => {
    if (!apiKey) return [];
    const url =
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video` +
      `&maxResults=10&q=${encodeURIComponent(keyword)}&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`YouTube search failed (HTTP ${res.status})`);
    const json = (await res.json()) as {
      items?: { id?: { videoId?: string }; snippet?: { title?: string; description?: string; channelTitle?: string; publishedAt?: string } }[];
    };
    return (json.items ?? []).map((item) => ({
      id: item.id?.videoId ?? "",
      platform: "youtube" as const,
      keyword,
      author: item.snippet?.channelTitle ?? "",
      text: `${item.snippet?.title ?? ""} ${item.snippet?.description ?? ""}`.trim(),
      url: item.id?.videoId ? `https://www.youtube.com/watch?v=${item.id.videoId}` : undefined,
      publishedAt: item.snippet?.publishedAt ?? new Date().toISOString(),
    })).filter((m) => m.id !== "");
  };
}
