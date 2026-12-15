// Metrics Worker — core logic (Phase 9, Prompt 9.1; Phase 11: all 18
// platforms).
//
// Nightly job (cron 02:00 UTC, see wrangler.toml): for every
// published post target, pull the post's numbers from its
// provider's getMetrics() and upsert one snapshot per (target, day)
// into the `metrics` table (migration 0005). A failed pull is
// recorded on that target only — other targets still run, and the
// job never throws the whole night away.
//
// Phase 11 honesty rule: a target whose platform has NO per-post
// metrics endpoint (or Reddit, always) is reported `unavailable`
// with the reason — no snapshot is written and no number is
// invented. A target whose platform IS live-capable but has no
// provider registered (no credential connected) still reports
// `failed` ("no provider registered"), so a missing connection is
// visible instead of silently looking like zero reach.
//
// Listening runs in the same job: for each enabled keyword monitor
// whose platform has an official search endpoint (YouTube
// search.list, Bluesky searchPosts, Mastodon /api/v2/search,
// Threads keyword search, VK newsfeed.search, Vimeo /videos?query=
// — see @social-hub/core listeningAvailability), fetch recent
// mentions, match them, and store each new match as a keyword_alert
// in the Inbox. No key/token → no fetch, no alerts, no scraping,
// ever. The job never posts, comments or DMs anything.
import {
  LISTENING_LIVE_PLATFORMS,
  listeningAvailability,
  matchMentions,
  normalizeProviderMetrics,
  type KeywordAlert,
  type KeywordMonitor,
  type ListeningPlatform,
  type Mention,
  type MetricSnapshot,
} from "@social-hub/core";
import {
  metricsAvailability,
  type PlatformId,
  type ProviderMetrics,
  type SocialProvider,
} from "@social-hub/providers";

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
  /** Fetch recent YouTube mentions for a keyword (injected; default: none). Kept for backwards compatibility — prefer fetchMentions. */
  fetchYouTubeMentions?: (keyword: string) => Promise<Mention[]>;
  /**
   * Fetch recent mentions for a keyword on one platform (injected;
   * default: none). The job only ever calls it for platforms whose
   * listeningAvailability is `official`; without it, nothing is
   * fetched for that platform. The Worker wires YouTube (key-gated)
   * and Bluesky (public AppView, no key) — other live platforms get
   * a fetcher once their credential is wired, never before.
   */
  fetchMentions?: (
    platform: ListeningPlatform,
    keyword: string,
  ) => Promise<Mention[]>;
}

export interface TargetMetricReport {
  targetId: string;
  platform: PlatformId;
  outcome: "ok" | "failed" | "dry-run" | "unavailable";
  error?: string;
  /** Why an `unavailable` target was not fetched (no endpoint / Reddit). */
  reason?: string;
}

export interface MetricsReport {
  ranAt: string;
  dryRun: boolean;
  targets: number;
  fetched: number;
  failed: number;
  /** Targets skipped honestly: no per-post endpoint, or Reddit. */
  unavailable: number;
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
  // Phase 3 normalization: fields the platform does not expose
  // are stored null (unavailable), never as a fake 0 — the same
  // rule as the on-demand analytics refresh.
  const n = normalizeProviderMetrics(target.platform, { ...m, fetchedAt });
  return {
    postId: target.postId,
    externalId: m.externalId || target.externalId,
    platform: target.platform,
    date: target.date,
    hour: target.hour,
    reach: n.reach,
    impressions: n.views,
    views: n.views,
    likes: n.likes,
    comments: n.comments,
    shares: n.shares,
    unavailableFields: n.unavailableFields,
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
  let unavailable = 0;

  const targets = await store.listPublishedTargets();
  for (const target of targets) {
    // Phase 11: never invent numbers. Platforms with no per-post
    // endpoint (LinkedIn, TikTok, Google Business, Telegram,
    // WooCommerce) and Reddit (never, by policy) report
    // `unavailable` — no provider call, no snapshot.
    const avail = metricsAvailability(target.platform);
    if (avail.status !== "live_capable") {
      unavailable += 1;
      details.push({
        targetId: target.targetId,
        platform: target.platform,
        outcome: "unavailable",
        reason: avail.note,
      });
      continue;
    }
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
  // Resolve a per-platform fetcher: the injected fetchMentions wins;
  // otherwise the legacy YouTube-only fetcher covers YouTube and
  // every other live platform simply has no fetcher (no fetch).
  const fetchFor = async (
    platform: ListeningPlatform,
    keyword: string,
  ): Promise<Mention[]> => {
    if (options.fetchMentions) return options.fetchMentions(platform, keyword);
    if (platform === "youtube" && options.fetchYouTubeMentions) {
      return options.fetchYouTubeMentions(keyword);
    }
    return [];
  };
  if (options.fetchMentions ?? options.fetchYouTubeMentions) {
    const monitors = await store.listMonitors();
    const byWorkspace = new Map<string, KeywordMonitor[]>();
    for (const m of monitors) {
      if (!m.enabled) continue;
      // Only platforms with an official endpoint are ever fetched;
      // the rest stay paused (stored, never scraped). 'any' expands
      // to exactly the live platforms — never to Reddit.
      const targets =
        m.platform === "any"
          ? LISTENING_LIVE_PLATFORMS
          : listeningAvailability(m.platform).available
            ? [m.platform]
            : [];
      if (targets.length === 0) continue;
      const list = byWorkspace.get(m.workspaceId) ?? [];
      list.push(m);
      byWorkspace.set(m.workspaceId, list);
    }
    for (const [workspaceId, wsMonitors] of byWorkspace) {
      const seen = await store.listSeenMentionIds(workspaceId);
      for (const monitor of wsMonitors) {
        const targetPlatforms =
          monitor.platform === "any"
            ? LISTENING_LIVE_PLATFORMS
            : [monitor.platform];
        for (const platform of targetPlatforms) {
          if (!listeningAvailability(platform).available) continue;
          let mentions: Mention[] = [];
          try {
            mentions = await fetchFor(platform, monitor.keyword);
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
  }

  return { ranAt, dryRun, targets: targets.length, fetched, failed, unavailable, alerts, details };
}

/**
 * Default Bluesky mention fetcher (live path only):
 * `app.bsky.feed.searchPosts` on the public AppView
 * (https://public.api.bsky.app) — public posts need NO key and NO
 * account, so this fetcher is always available. It never scrapes:
 * searchPosts is Bluesky's official keyword-search endpoint.
 */
export function createBlueskyMentionFetcher() {
  return async (keyword: string): Promise<Mention[]> => {
    const url =
      `https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts` +
      `?q=${encodeURIComponent(keyword)}&sort=latest&limit=10`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Bluesky search failed (HTTP ${res.status})`);
    const json = (await res.json()) as {
      posts?: {
        uri?: string;
        author?: { handle?: string };
        record?: { text?: string; createdAt?: string };
      }[];
    };
    return (json.posts ?? [])
      .map((post) => {
        const uri = post.uri ?? "";
        const rkey = uri.split("/").pop() ?? "";
        const handle = post.author?.handle ?? "";
        return {
          id: uri,
          platform: "bluesky" as const,
          keyword,
          author: handle,
          text: post.record?.text ?? "",
          url:
            handle && rkey
              ? `https://bsky.app/profile/${handle}/post/${rkey}`
              : undefined,
          publishedAt: post.record?.createdAt ?? new Date().toISOString(),
        };
      })
      .filter((m) => m.id !== "" && m.text !== "");
  };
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
