// YouTube Growth engine — nightly job for the metrics Worker
// (v0.2.7, Workstream B). Tables from migration 0020
// (backend/supabase/migrations/0020_youtube_growth.sql):
//   tracked_youtube_channels, youtube_growth_snapshots,
//   youtube_growth_seen_videos.
//
// Per tracked channel, every night:
//   1. Public stats via the YouTube Data API key — channels.list
//      (subs, total views, video count, title, thumbnail) + the
//      uploads playlist (latest 20) + videos.list (per-video lifetime
//      views, publishedAt, thumbnail, title).
//   2. When a snapshot is due AND the channel has a linked owner
//      token (tracked row's social_account_id -> youtube_oauth_tokens):
//      refresh it through YouTubeProvider (YOUTUBE_CLIENT_ID /
//      YOUTUBE_CLIENT_SECRET Worker secrets) and ask the Analytics
//      API for watch hours (12m) + per-video 28d views/subs gained.
//      Nulls mean "not granted yet" — NEVER zero. A failed refresh
//      records analytics as null and continues; the channel is NOT
//      marked disconnected. Analytics is skipped entirely on nights
//      when no snapshot is due: its results are only stored in the
//      snapshot, so fetching them would waste subrequests.
//   3. Weekly snapshot: insert a youtube_growth_snapshots row when
//      the channel has no snapshot in the last 6 days (else skip
//      snapshotting, but still do the new-video check).
//   4. New-video detection (every run): unseen videos get ONE promo
//      draft post each (status 'draft', scheduled_at null — never
//      auto-published), plus one post_targets row per ACTIVE
//      social_account in the workspace whose provider is facebook,
//      instagram, telegram or x. At most MAX_PROMO_DRAFTS_PER_RUN
//      drafts per channel per run — the rest stay unseen and are
//      retried on later nights. The video is marked seen only when
//      its draft was actually attempted; a video whose draft failed
//      is still marked seen (so it is not retried forever), but a
//      video never attempted is NOT marked seen.
//
// Subrequest budget (Cloudflare free plan: 50 subrequests per Worker
// invocation — every Data API / Supabase / Google call in this job
// is one). Dec 6–11 2026 proved what happens without a budget: the
// job burned ~31 subrequests on Data API + token refresh + Analytics
// (11 per channel, all 403s while the Analytics API was disabled in
// the Google Cloud project) and then 2 per unseen video, hit the
// limit mid-run, and every night created ~9 orphan promo drafts for
// Voice of Deen Dastaan while its snapshot insert and markSeen never
// executed (59 drafts, 0 snapshots, 0 seen rows). The job therefore
// tracks an estimated subrequest count and defers work it cannot
// afford (deferred channels retry the next night); a snapshot insert
// failure now records its cause instead of a bare string.
//
// Graceful degradation: the 0020 tables missing (migration not
// applied yet) or a missing YOUTUBE_API_KEY skips the whole growth
// job with a clear log — the nightly metrics run is never failed
// by it. One channel's failure never fails the whole run.
//
// Promo-draft `created_by`: posts.created_by is NOT NULL, and the
// live RSS worker's store OMITS it (latent bug — its draft insert
// would violate the constraint). This job does it correctly: it
// reads workspaces.created_by (the workspace owner) and sets it on
// every promo draft post.
//
// Data API quota: ~1 unit per channels.list + 1 per playlistItems +
// 1 per videos.list (50 ids max) per channel per night — trivial
// against the 10,000-unit daily budget. Analytics: 1 query per
// video (bounded to the first 10), same as the Analytics client.

import {
  YouTubeAnalyticsClient,
  YouTubeProvider,
  YT_ANALYTICS_MAX_VIDEOS_PER_CALL,
  type YouTubeVideoStats28d,
} from "@social-hub/providers";

const YT_DATA_API = "https://www.googleapis.com/youtube/v3";

/** Providers a promo draft gets a post_targets row for. */
export const PROMO_TARGET_PROVIDERS = ["facebook", "instagram", "telegram", "x"] as const;

/** "Stuck" rule (migration 0020 contract): among videos published
 *  in the last 90 days (min 3 such videos), lifetime views < 50%
 *  of their median. */
export const STUCK_WINDOW_DAYS = 90;
export const STUCK_MIN_RECENT_VIDEOS = 3;
export const STUCK_MEDIAN_FRACTION = 0.5;

/** Snapshot cadence: insert when no snapshot in the last 6 days. */
export const SNAPSHOT_MAX_AGE_DAYS = 6;

/** Latest videos kept in the snapshot's videos jsonb. */
export const SNAPSHOT_MAX_VIDEOS = 20;

/** Promo drafts created per channel per run at most. A backlog (a
 *  channel never processed before has all its videos unseen) must
 *  not blow the subrequest budget: the rest stay unseen and are
 *  drafted on later nights. */
export const MAX_PROMO_DRAFTS_PER_RUN = 5;

/** Subrequest budget for one growth run. Cloudflare's free plan
 *  allows 50 subrequests per Worker invocation; every Data API,
 *  Supabase REST and Google call in this job is one subrequest.
 *  The budget keeps a 2-call margin under that limit. */
export const SUBREQUEST_BUDGET = 48;

/** Calls reserved at the end of a channel's work for its tail
 *  (markSeen + snapshot insert/update). Drafts and Analytics stop
 *  before the reserve is touched, so the snapshot is never lost to
 *  an exhausted budget. */
export const SUBREQUEST_RESERVE = 3;

/** Subrequests one channel needs at minimum (Data API channels +
 *  playlist + videos, seen list, latest snapshot). */
const MIN_SUBREQUESTS_PER_CHANNEL = 5;

/** Subrequests the Analytics block needs at most (owner token read
 *  + refresh + watch hours + one query per video, max 10). */
const MAX_ANALYTICS_SUBREQUESTS = 13;

export interface GrowthVideo {
  videoId: string;
  title: string;
  publishedAt: string;
  thumbnailUrl: string;
  url: string;
  views: number;
  views28d: number | null;
  subsGained28d: number | null;
  promoDraftPostId: string | null;
}

export interface PromoDraft {
  videoId: string;
  postId: string;
  createdAt: string;
  targets: string[];
}

export interface TrackedChannel {
  id: string;
  workspaceId: string;
  channelId: string;
  handle: string | null;
  title: string | null;
  thumbnailUrl: string | null;
  ownerAccountEmail: string | null;
  socialAccountId: string | null;
  source: "connected" | "tracked";
}

export interface LatestSnapshot {
  id: string;
  snapshotDate: string;
  promoDrafts: PromoDraft[];
}

export interface NewSnapshot {
  trackedChannelId: string;
  snapshotDate: string;
  subscribers: number | null;
  totalViews: number | null;
  videoCount: number | null;
  watchHours12m: number | null;
  subsGained28d: number | null;
  videos: GrowthVideo[];
  topVideoId: string | null;
  stuckVideoIds: string[];
  promoDrafts: PromoDraft[];
}

export interface GrowthStore {
  listTrackedChannels(): Promise<TrackedChannel[]>;
  getLatestSnapshot(trackedChannelId: string): Promise<LatestSnapshot | null>;
  listSeenVideoIds(trackedChannelId: string): Promise<Set<string>>;
  markSeen(trackedChannelId: string, videoIds: string[]): Promise<void>;
  insertSnapshot(snapshot: NewSnapshot): Promise<string>;
  updateSnapshotPromoDrafts(snapshotId: string, promoDrafts: PromoDraft[]): Promise<void>;
  /** Refresh token for the owner's linked YouTube account, or null. */
  getOwnerRefreshToken(socialAccountId: string): Promise<string | null>;
  listActiveAccounts(workspaceId: string): Promise<{ id: string; provider: string }[]>;
  /** Workspace owner id (workspaces.created_by) — posts.created_by. */
  getWorkspaceOwnerId(workspaceId: string): Promise<string | null>;
  createDraftPost(input: {
    workspaceId: string;
    createdBy: string;
    body: string;
    media: { id: string; name: string; kind: string; size: number; url: string }[];
  }): Promise<string>;
  createPostTargets(postId: string, socialAccountIds: string[]): Promise<void>;
}

export interface GrowthChannelDetail {
  channelId: string;
  snapshotWritten: boolean;
  draftsCreated: number;
  videosSeen: number;
  analytics: boolean;
  error?: string;
  /** Set when the channel was skipped, not failed: duplicate tracked
   *  row, or deferred because the subrequest budget is used up.
   *  Skipped channels are NOT counted in report.failed and are
   *  retried on the next run. */
  skipped?: string;
}

export interface GrowthReport {
  ranAt: string;
  dryRun: boolean;
  /** Set when the whole job was skipped (tables missing / no key). */
  skipped?: string;
  channels: number;
  snapshots: number;
  drafts: number;
  failed: number;
  details: GrowthChannelDetail[];
}

/** Subset of YouTubeAnalyticsClient used here (structural — the
 *  real client satisfies it, tests pass a stub). */
export interface GrowthAnalytics {
  getWatchHours12m(accessToken: string): Promise<number | null>;
  getVideoStats28d(
    accessToken: string,
    videoIds: string[],
  ): Promise<Map<string, YouTubeVideoStats28d>>;
}

export interface GrowthJobDeps {
  store: GrowthStore;
  apiKey?: string;
  clientId?: string;
  clientSecret?: string;
  now?: () => Date;
  dryRun?: boolean;
  /** Injectable fetch (tests pass a stub; default is global fetch). */
  fetchImpl?: typeof fetch;
  /** Injectable Analytics client factory (default: real client). */
  analyticsFor?: (accessToken: string) => GrowthAnalytics;
  /** Injectable token refresh (default: YouTubeProvider). Tests pass
   *  a stub so no Google call is made. */
  refreshAccessToken?: (refreshToken: string) => Promise<string | null>;
}

function todayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function daysBetween(earlier: string, later: string): number {
  const a = Date.parse(`${earlier}T00:00:00Z`);
  const b = Date.parse(`${later}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.POSITIVE_INFINITY;
  return Math.round((b - a) / 86_400_000);
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Stuck video ids per the contract definition. Pure — unit-tested
 *  through the job tests and directly. */
export function computeStuckVideoIds(videos: GrowthVideo[], now: Date): string[] {
  const cutoff = now.getTime() - STUCK_WINDOW_DAYS * 86_400_000;
  const recent = videos.filter((v) => Date.parse(v.publishedAt) >= cutoff);
  if (recent.length < STUCK_MIN_RECENT_VIDEOS) return [];
  const med = median(recent.map((v) => v.views));
  return recent
    .filter((v) => v.views < med * STUCK_MEDIAN_FRACTION)
    .map((v) => v.videoId);
}

type FetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

async function fetchJson<T>(fetchImpl: FetchFn, url: string): Promise<T> {
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(`YouTube Data API ${res.status} on ${url.split("?")[0]}`);
  }
  return (await res.json()) as T;
}

function pickThumbnail(thumbnails: Record<string, { url?: string } | undefined> | undefined): string {
  if (!thumbnails) return "";
  return (
    thumbnails.maxres?.url ??
    thumbnails.standard?.url ??
    thumbnails.high?.url ??
    thumbnails.medium?.url ??
    thumbnails.default?.url ??
    ""
  );
}

interface ChannelListResponse {
  items?: {
    id: string;
    snippet?: {
      title?: string;
      thumbnails?: Record<string, { url?: string }>;
    };
    statistics?: { subscriberCount?: string; viewCount?: string; videoCount?: string };
    contentDetails?: { relatedPlaylists?: { uploads?: string } };
  }[];
}

interface PlaylistItemsResponse {
  items?: { snippet?: { resourceId?: { videoId?: string } } }[];
}

interface VideosListResponse {
  items?: {
    id: string;
    snippet?: {
      title?: string;
      publishedAt?: string;
      thumbnails?: Record<string, { url?: string }>;
    };
    statistics?: { viewCount?: string };
  }[];
}

function parseCount(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

/** Fetch one channel's public stats + latest videos via the Data
 *  API key. Returns null when the channel id resolves to nothing. */
async function fetchChannelVideos(
  fetchImpl: FetchFn,
  apiKey: string,
  channelId: string,
): Promise<{
  subscribers: number | null;
  totalViews: number | null;
  videoCount: number | null;
  title: string | null;
  thumbnailUrl: string;
  videos: GrowthVideo[];
} | null> {
  const channelUrl =
    `${YT_DATA_API}/channels?part=snippet,statistics,contentDetails` +
    `&id=${encodeURIComponent(channelId)}&key=${encodeURIComponent(apiKey)}`;
  const channelBody = await fetchJson<ChannelListResponse>(fetchImpl, channelUrl);
  const channel = channelBody.items?.[0];
  if (!channel) return null;
  const subscribers = parseCount(channel.statistics?.subscriberCount);
  const totalViews = parseCount(channel.statistics?.viewCount);
  const videoCount = parseCount(channel.statistics?.videoCount);
  const title = channel.snippet?.title ?? null;
  const thumbnailUrl = pickThumbnail(channel.snippet?.thumbnails);

  const uploadsPlaylist = channel.contentDetails?.relatedPlaylists?.uploads;
  let videoIds: string[] = [];
  if (uploadsPlaylist) {
    const playlistUrl =
      `${YT_DATA_API}/playlistItems?part=snippet&playlistId=${encodeURIComponent(uploadsPlaylist)}` +
      `&maxResults=${SNAPSHOT_MAX_VIDEOS}&key=${encodeURIComponent(apiKey)}`;
    const playlistBody = await fetchJson<PlaylistItemsResponse>(fetchImpl, playlistUrl);
    videoIds = (playlistBody.items ?? [])
      .map((item) => item.snippet?.resourceId?.videoId)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .slice(0, SNAPSHOT_MAX_VIDEOS);
  }

  let videos: GrowthVideo[] = [];
  if (videoIds.length > 0) {
    const videosUrl =
      `${YT_DATA_API}/videos?part=snippet,statistics&id=${videoIds.map(encodeURIComponent).join(",")}` +
      `&maxResults=50&key=${encodeURIComponent(apiKey)}`;
    const videosBody = await fetchJson<VideosListResponse>(fetchImpl, videosUrl);
    // Keep playlist order (latest first) — videos.list does not
    // guarantee it.
    const byId = new Map((videosBody.items ?? []).map((item) => [item.id, item]));
    videos = videoIds
      .map((id) => byId.get(id))
      .filter((item): item is NonNullable<typeof item> => item !== undefined)
      .map((item) => {
        const thumb = pickThumbnail(item.snippet?.thumbnails);
        const publishedAt = item.snippet?.publishedAt ?? "";
        return {
          videoId: item.id,
          title: item.snippet?.title ?? item.id,
          publishedAt,
          thumbnailUrl: thumb,
          url: `https://www.youtube.com/watch?v=${item.id}`,
          views: parseCount(item.statistics?.viewCount) ?? 0,
          views28d: null,
          subsGained28d: null,
          promoDraftPostId: null,
        };
      });
  }
  return { subscribers, totalViews, videoCount, title, thumbnailUrl, videos };
}

/** Default token refresh: YouTubeProvider with the worker's OAuth
 *  client + the stored refresh token. Returns the fresh access
 *  token, or null when the refresh fails (never throws — a failed
 *  refresh degrades to public-stats-only, it never fails the run). */
async function defaultRefreshAccessToken(
  clientId: string | undefined,
  clientSecret: string | undefined,
  refreshToken: string,
): Promise<string | null> {
  try {
    const provider = new YouTubeProvider({
      credentials: { clientId, clientSecret, refreshToken },
      // No accessToken is stored, so demoMode would default true —
      // force live mode: this is a real refresh, not fixtures.
      demoMode: false,
    });
    const result = await provider.refreshToken();
    if (!result.ok) return null;
    // NOTE: BaseProvider exposes the refreshed credentials as
    // `currentCredentials` (there is no public `credentials` getter).
    return provider.currentCredentials.accessToken ?? null;
  } catch {
    return null;
  }
}

function isTablesMissingError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes("PGRST205") ||
    message.includes("Could not find the table") ||
    message.includes("42P01") ||
    message.includes("relation") && message.includes("does not exist")
  );
}

export async function runGrowthJob(deps: GrowthJobDeps): Promise<GrowthReport> {
  const now = deps.now?.() ?? new Date();
  const dryRun = deps.dryRun ?? false;
  const ranAt = now.toISOString();
  const report: GrowthReport = {
    ranAt,
    dryRun,
    channels: 0,
    snapshots: 0,
    drafts: 0,
    failed: 0,
    details: [],
  };
  if (!deps.apiKey) {
    console.log("growth job skipped: YOUTUBE_API_KEY is not configured");
    report.skipped = "no_api_key";
    return report;
  }
  const apiKey = deps.apiKey;
  const fetchImpl = (deps.fetchImpl ?? fetch) as unknown as FetchFn;
  const analyticsFor =
    deps.analyticsFor ?? ((_token: string) => new YouTubeAnalyticsClient() as GrowthAnalytics);
  const refreshAccessToken =
    deps.refreshAccessToken ??
    ((refreshToken: string) => defaultRefreshAccessToken(deps.clientId, deps.clientSecret, refreshToken));

  let channels: TrackedChannel[];
  try {
    channels = await deps.store.listTrackedChannels();
  } catch (err) {
    if (isTablesMissingError(err)) {
      console.log(
        "growth job skipped: migration 0020 tables (tracked_youtube_channels) do not exist yet — apply backend/supabase/migrations/0020_youtube_growth.sql in the Supabase dashboard",
      );
      report.skipped = "tables_missing";
    } else {
      console.error("growth job skipped: could not list tracked channels:", err instanceof Error ? err.message : err);
      report.skipped = "store_error";
    }
    return report;
  }
  report.channels = channels.length;

  // Estimated subrequests spent so far in this run
  // (listTrackedChannels = 1). Every Data API / Supabase / Google
  // call below charges its known cost before it runs; the guards
  // keep the total under SUBREQUEST_BUDGET so a later channel never
  // loses its snapshot to Cloudflare's 50-subrequest limit. The
  // count is an estimate — a failing call may spend fewer calls than
  // charged — which only makes the guard more conservative.
  let usedSubrequests = 1;
  const charge = (n: number): void => {
    usedSubrequests += n;
  };
  const seenChannelIds = new Set<string>();

  for (const channel of channels) {
    const detail: GrowthChannelDetail = {
      channelId: channel.channelId,
      snapshotWritten: false,
      draftsCreated: 0,
      videosSeen: 0,
      analytics: false,
    };
    // Dedupe: the same channel tracked twice (e.g. once per workspace
    // — the scheduler's auto-link created such a row) is processed
    // once per run. Processing it twice would double the subrequest
    // cost and create duplicate promo drafts and snapshots.
    if (seenChannelIds.has(channel.channelId)) {
      detail.skipped = "duplicate tracked row — this channel was already processed in this run";
      report.details.push(detail);
      continue;
    }
    seenChannelIds.add(channel.channelId);
    // Budget: defer the whole channel when even its minimum cost
    // (Data API + seen list + latest snapshot) plus the tail reserve
    // no longer fits. Deferred, not failed — it retries next night.
    if (usedSubrequests + MIN_SUBREQUESTS_PER_CHANNEL + SUBREQUEST_RESERVE > SUBREQUEST_BUDGET) {
      detail.skipped = "deferred — subrequest budget for this run is used up; retries next night";
      report.details.push(detail);
      continue;
    }
    try {
      charge(3);
      const fetched = await fetchChannelVideos(fetchImpl, apiKey, channel.channelId);
      if (!fetched) {
        detail.error = "channel not found via the YouTube Data API";
        report.failed += 1;
        report.details.push(detail);
        continue;
      }
      const videos = fetched.videos;

      // Seen videos (every run, not just snapshot runs).
      let seen: Set<string>;
      charge(1);
      try {
        seen = await deps.store.listSeenVideoIds(channel.id);
      } catch (err) {
        console.error(`growth: could not list seen videos for ${channel.channelId}:`, err instanceof Error ? err.message : err);
        seen = new Set();
      }

      // Snapshot due? Read early: Analytics results are only stored
      // in the snapshot, so on nights when no snapshot is due the
      // whole Analytics block (up to 13 subrequests) is skipped.
      charge(1);
      const today = todayKey(now);
      let latest: LatestSnapshot | null = null;
      try {
        latest = await deps.store.getLatestSnapshot(channel.id);
      } catch (err) {
        console.error(`growth: could not read latest snapshot for ${channel.channelId}:`, err instanceof Error ? err.message : err);
      }
      const snapshotDue =
        !latest || daysBetween(latest.snapshotDate, today) > SNAPSHOT_MAX_AGE_DAYS;

      // Analytics (owner token only, snapshot-due nights only):
      // refresh, then watch hours + per-video 28d stats for the
      // latest 10 videos. Nulls stay null — never zero — and a failed
      // refresh just skips this. The per-video loop is skipped when
      // watch hours come back null: the same API, token and project
      // answer the per-video queries, so they would fail the same way
      // (e.g. the Analytics API disabled in the Google Cloud project
      // answers 403 on every call) — skipping saves 10 subrequests.
      let watchHours12m: number | null = null;
      let subsGained28d: number | null = null;
      if (
        snapshotDue &&
        channel.socialAccountId &&
        deps.clientId &&
        deps.clientSecret &&
        usedSubrequests + MAX_ANALYTICS_SUBREQUESTS + SUBREQUEST_RESERVE <= SUBREQUEST_BUDGET
      ) {
        let refreshToken: string | null = null;
        charge(1);
        try {
          refreshToken = await deps.store.getOwnerRefreshToken(channel.socialAccountId);
        } catch (err) {
          console.error(`growth: could not read owner token for ${channel.channelId}:`, err instanceof Error ? err.message : err);
        }
        if (refreshToken) {
          charge(1);
          const accessToken = await refreshAccessToken(refreshToken);
          if (accessToken) {
            const analytics = analyticsFor(accessToken);
            charge(1);
            watchHours12m = await analytics.getWatchHours12m(accessToken);
            if (watchHours12m !== null) {
              const videoIds = videos
                .slice(0, YT_ANALYTICS_MAX_VIDEOS_PER_CALL)
                .map((v) => v.videoId);
              charge(videoIds.length);
              const stats = await analytics.getVideoStats28d(accessToken, videoIds);
              if (stats.size > 0) {
                detail.analytics = true;
                let totalSubs = 0;
                for (const video of videos) {
                  const s = stats.get(video.videoId);
                  if (!s) continue;
                  video.views28d = s.views28d;
                  video.subsGained28d = s.subsGained28d;
                  totalSubs += s.subsGained28d;
                }
                subsGained28d = totalSubs;
              }
            }
          }
        }
      }

      // Top video: most subs gained in 28d; fall back to most
      // lifetime views when no Analytics data exists.
      let topVideoId: string | null = null;
      if (videos.length > 0) {
        const withSubs = videos.filter((v) => v.subsGained28d !== null);
        const ranked =
          withSubs.length > 0
            ? [...videos].sort((a, b) => (b.subsGained28d ?? 0) - (a.subsGained28d ?? 0))
            : [...videos].sort((a, b) => b.views - a.views);
        topVideoId = ranked[0]?.videoId ?? null;
      }
      const stuckVideoIds = computeStuckVideoIds(videos, now);

      // New-video detection (every run, not just snapshot runs).
      // Only the first MAX_PROMO_DRAFTS_PER_RUN unseen videos are
      // drafted this run; the rest stay unseen for later nights.
      const unseen = videos.filter((v) => !seen.has(v.videoId));
      const toDraft = unseen.slice(0, MAX_PROMO_DRAFTS_PER_RUN);
      const promoDrafts: PromoDraft[] = [];
      // Videos whose draft was actually attempted this run (success
      // or failure) — only these are marked seen below.
      const attemptedVideoIds: string[] = [];
      if (toDraft.length > 0) {
        // Workspace owner id (posts.created_by) + active target
        // accounts, resolved once per channel.
        let createdBy: string | null = null;
        let targetAccounts: { id: string; provider: string }[] = [];
        charge(2);
        try {
          createdBy = await deps.store.getWorkspaceOwnerId(channel.workspaceId);
          targetAccounts = await deps.store.listActiveAccounts(channel.workspaceId);
        } catch (err) {
          console.error(`growth: could not resolve workspace for ${channel.channelId}:`, err instanceof Error ? err.message : err);
        }
        const promoAccounts = targetAccounts.filter((a) =>
          (PROMO_TARGET_PROVIDERS as readonly string[]).includes(a.provider),
        );
        for (const video of toDraft) {
          // Budget: stop drafting before the tail reserve is touched,
          // so markSeen + the snapshot write below always fit. The
          // remaining videos stay unseen for the next run.
          if (!dryRun && usedSubrequests + 2 + SUBREQUEST_RESERVE > SUBREQUEST_BUDGET) {
            console.error(
              `growth: subrequest budget reached for ${channel.channelId} — ${toDraft.length - attemptedVideoIds.length} video(s) left undrafted for the next run`,
            );
            break;
          }
          try {
            if (dryRun || !createdBy) {
              if (!dryRun && !createdBy) {
                console.error(`growth: no workspace owner for ${channel.workspaceId} — cannot draft promo for ${video.videoId}`);
              }
              continue;
            }
            // Attempted from here on: mark seen below even when the
            // draft insert fails, so it is not retried forever.
            attemptedVideoIds.push(video.videoId);
            charge(2);
            const postId = await deps.store.createDraftPost({
              workspaceId: channel.workspaceId,
              createdBy,
              body: `${video.title}\nhttps://www.youtube.com/watch?v=${video.videoId}`,
              media: [
                {
                  id: `thumb-${video.videoId}`,
                  name: "thumbnail.jpg",
                  kind: "image",
                  size: 0,
                  url: video.thumbnailUrl,
                },
              ],
            });
            if (promoAccounts.length > 0) {
              await deps.store.createPostTargets(
                postId,
                promoAccounts.map((a) => a.id),
              );
            }
            video.promoDraftPostId = postId;
            promoDrafts.push({
              videoId: video.videoId,
              postId,
              createdAt: ranAt,
              targets: promoAccounts.map((a) => a.provider),
            });
            detail.draftsCreated += 1;
          } catch (err) {
            // Draft failure never blocks the run — the video is
            // still marked seen below so it is not retried forever.
            console.error(`growth: promo draft failed for ${video.videoId}:`, err instanceof Error ? err.message : err);
          }
        }
        // Mark seen ONLY the videos whose draft was attempted.
        // Videos never attempted (over the per-run cap, or past the
        // budget) stay unseen and are drafted on a later night —
        // marking them seen would silently drop them forever.
        detail.videosSeen = unseen.length;
        if (!dryRun && attemptedVideoIds.length > 0) {
          charge(1);
          try {
            await deps.store.markSeen(channel.id, attemptedVideoIds);
          } catch (err) {
            console.error(`growth: could not mark videos seen for ${channel.channelId}:`, err instanceof Error ? err.message : err);
          }
        }
      }
      if (dryRun) {
        // Dry run reads only: no writes happen at all.
        report.drafts += detail.draftsCreated;
        report.details.push(detail);
        continue;
      }

      // Weekly snapshot: insert when no snapshot in the last 6 days
      // (snapshotDue was read before the Analytics block above).
      if (snapshotDue) {
        try {
          charge(1);
          await deps.store.insertSnapshot({
            trackedChannelId: channel.id,
            snapshotDate: today,
            subscribers: fetched.subscribers,
            totalViews: fetched.totalViews,
            videoCount: fetched.videoCount,
            watchHours12m,
            subsGained28d,
            videos,
            topVideoId,
            stuckVideoIds,
            promoDrafts,
          });
          detail.snapshotWritten = true;
          report.snapshots += 1;
        } catch (err) {
          // Record the cause, not just "snapshot insert failed": a
          // failed fetch (e.g. the subrequest limit) looks identical
          // to a failed DB insert without it.
          const cause = err instanceof Error ? err.message : "unknown error";
          console.error(`growth: snapshot insert failed for ${channel.channelId}:`, cause);
          detail.error = `snapshot insert failed: ${cause}`;
          report.failed += 1;
        }
      } else if (promoDrafts.length > 0 && latest) {
        // No snapshot this run, but new drafts exist: upsert them
        // into the latest snapshot's promo_drafts (merge by video).
        const merged = [...latest.promoDrafts];
        for (const draft of promoDrafts) {
          const existing = merged.findIndex((d) => d.videoId === draft.videoId);
          if (existing >= 0) merged[existing] = draft;
          else merged.push(draft);
        }
        try {
          charge(1);
          await deps.store.updateSnapshotPromoDrafts(latest.id, merged);
        } catch (err) {
          console.error(`growth: promo_drafts update failed for ${channel.channelId}:`, err instanceof Error ? err.message : err);
        }
      }
      report.drafts += detail.draftsCreated;
    } catch (err) {
      // One channel's failure never fails the whole run.
      detail.error = err instanceof Error ? err.message : "unknown error";
      report.failed += 1;
      console.error(`growth: channel ${channel.channelId} failed:`, detail.error);
    }
    report.details.push(detail);
  }
  return report;
}

// ===========================================================================
// Supabase store (same REST pattern as SupabaseMetricsStore:
// service role key from Worker secrets only, never in the repo).
// ===========================================================================

interface TrackedChannelRow {
  id: string;
  workspace_id: string;
  channel_id: string;
  handle: string | null;
  title: string | null;
  thumbnail_url: string | null;
  owner_account_email: string | null;
  social_account_id: string | null;
  source: "connected" | "tracked";
}

interface SnapshotRow {
  id: string;
  snapshot_date: string;
  promo_drafts: PromoDraft[] | null;
}

export class SupabaseGrowthStore implements GrowthStore {
  private readonly url: string;
  private readonly serviceKey: string;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.url = supabaseUrl.replace(/\/+$/, "");
    this.serviceKey = serviceRoleKey;
  }

  private async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: this.serviceKey,
        Authorization: `Bearer ${this.serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      // Include the PostgREST body: it carries the code (e.g.
      // PGRST205 when a table does not exist yet), which the job
      // uses to tell "migration not applied" from a real failure.
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300);
      } catch {
        detail = "";
      }
      throw new Error(`Supabase REST ${res.status} on ${path}${detail ? `: ${detail}` : ""}`);
    }
    return (await res.json()) as T;
  }

  async listTrackedChannels(): Promise<TrackedChannel[]> {
    const rows = await this.rest<TrackedChannelRow[]>(
      "tracked_youtube_channels?select=id,workspace_id,channel_id,handle,title,thumbnail_url,owner_account_email,social_account_id,source&order=created_at",
    );
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      channelId: r.channel_id,
      handle: r.handle,
      title: r.title,
      thumbnailUrl: r.thumbnail_url,
      ownerAccountEmail: r.owner_account_email,
      socialAccountId: r.social_account_id,
      source: r.source,
    }));
  }

  async getLatestSnapshot(trackedChannelId: string): Promise<LatestSnapshot | null> {
    const rows = await this.rest<SnapshotRow[]>(
      `youtube_growth_snapshots?select=id,snapshot_date,promo_drafts&tracked_channel_id=eq.${encodeURIComponent(trackedChannelId)}&order=snapshot_date.desc&limit=1`,
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      snapshotDate: row.snapshot_date,
      promoDrafts: Array.isArray(row.promo_drafts) ? row.promo_drafts : [],
    };
  }

  async listSeenVideoIds(trackedChannelId: string): Promise<Set<string>> {
    const rows = await this.rest<{ video_id: string }[]>(
      `youtube_growth_seen_videos?select=video_id&tracked_channel_id=eq.${encodeURIComponent(trackedChannelId)}&limit=5000`,
    );
    return new Set(rows.map((r) => r.video_id));
  }

  async markSeen(trackedChannelId: string, videoIds: string[]): Promise<void> {
    if (videoIds.length === 0) return;
    await this.rest("youtube_growth_seen_videos", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(
        videoIds.map((videoId) => ({ tracked_channel_id: trackedChannelId, video_id: videoId })),
      ),
    });
  }

  async insertSnapshot(snapshot: NewSnapshot): Promise<string> {
    const rows = await this.rest<{ id: string }[]>("youtube_growth_snapshots", {
      method: "POST",
      body: JSON.stringify({
        tracked_channel_id: snapshot.trackedChannelId,
        snapshot_date: snapshot.snapshotDate,
        subscribers: snapshot.subscribers,
        total_views: snapshot.totalViews,
        video_count: snapshot.videoCount,
        watch_hours_12m: snapshot.watchHours12m,
        subs_gained_28d: snapshot.subsGained28d,
        videos: snapshot.videos,
        top_video_id: snapshot.topVideoId,
        stuck_video_ids: snapshot.stuckVideoIds,
        promo_drafts: snapshot.promoDrafts,
      }),
    });
    return rows[0]?.id ?? "";
  }

  async updateSnapshotPromoDrafts(snapshotId: string, promoDrafts: PromoDraft[]): Promise<void> {
    await this.rest(`youtube_growth_snapshots?id=eq.${encodeURIComponent(snapshotId)}`, {
      method: "PATCH",
      body: JSON.stringify({ promo_drafts: promoDrafts }),
    });
  }

  async getOwnerRefreshToken(socialAccountId: string): Promise<string | null> {
    const rows = await this.rest<{ refresh_token: string }[]>(
      `youtube_oauth_tokens?select=refresh_token&social_account_id=eq.${encodeURIComponent(socialAccountId)}&limit=1`,
    );
    return rows[0]?.refresh_token ?? null;
  }

  async listActiveAccounts(workspaceId: string): Promise<{ id: string; provider: string }[]> {
    const rows = await this.rest<{ id: string; provider: string }[]>(
      `social_accounts?select=id,provider&workspace_id=eq.${encodeURIComponent(workspaceId)}&status=eq.active`,
    );
    return rows.map((r) => ({ id: r.id, provider: r.provider }));
  }

  async getWorkspaceOwnerId(workspaceId: string): Promise<string | null> {
    const rows = await this.rest<{ created_by: string }[]>(
      `workspaces?select=created_by&id=eq.${encodeURIComponent(workspaceId)}&limit=1`,
    );
    return rows[0]?.created_by ?? null;
  }

  async createDraftPost(input: {
    workspaceId: string;
    createdBy: string;
    body: string;
    media: { id: string; name: string; kind: string; size: number; url: string }[];
  }): Promise<string> {
    const postId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `growth_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    await this.rest("posts", {
      method: "POST",
      body: JSON.stringify({
        id: postId,
        workspace_id: input.workspaceId,
        body: input.body,
        media: input.media,
        // Draft ONLY — scheduled_at stays null, never auto-published.
        status: "draft",
        scheduled_at: null,
        created_by: input.createdBy,
      }),
    });
    return postId;
  }

  async createPostTargets(postId: string, socialAccountIds: string[]): Promise<void> {
    if (socialAccountIds.length === 0) return;
    await this.rest("post_targets", {
      method: "POST",
      body: JSON.stringify(
        socialAccountIds.map((socialAccountId) => ({
          post_id: postId,
          social_account_id: socialAccountId,
          status: "pending",
        })),
      ),
    });
  }
}
