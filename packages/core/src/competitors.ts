// Competitor benchmarking — Phase 9 follow-up (competitor tracking).
//
// HONEST LIMIT, BY DESIGN: live competitor stats come ONLY from
// official public endpoints. Today that is YouTube Data API
// `channels.list?part=statistics,snippet` (needs the user's own
// Google Cloud key, 1 unit per call) — and the key lives ONLY in
// the metrics Worker's env (`YOUTUBE_API_KEY`); the web app NEVER
// calls YouTube directly and NEVER sees a key. Until the metrics
// Worker gains a competitor-stats route, YouTube competitors show
// clearly-labelled DEMO stats built from the real channels.list
// response shape (see `demoYouTubeChannelResponse` in the web app's
// lib/competitors.ts), and every other platform is manual entry
// (name + notes + hand-entered follower/post counts) because no
// free public profile endpoint exists for them without auth.
// Nothing here is ever scraped, and demo stats are never presented
// as live data.

/** Platforms a competitor can be tracked on (same ids as providers). */
export type CompetitorPlatform =
  | "facebook"
  | "instagram"
  | "youtube"
  | "tiktok"
  | "x"
  | "linkedin"
  | "pinterest"
  | "threads"
  | "bluesky"
  | "reddit"
  | "google_business"
  | "telegram"
  | "tumblr"
  | "vk"
  | "mastodon"
  | "vimeo"
  | "woocommerce";

export const COMPETITOR_PLATFORMS: CompetitorPlatform[] = [
  "facebook",
  "instagram",
  "youtube",
  "tiktok",
  "x",
  "linkedin",
  "pinterest",
  "threads",
  "bluesky",
  "reddit",
  "google_business",
  "telegram",
  "tumblr",
  "vk",
  "mastodon",
  "vimeo",
  "woocommerce",
];

export function isCompetitorPlatform(value: string): value is CompetitorPlatform {
  return (COMPETITOR_PLATFORMS as string[]).includes(value);
}

/**
 * Public stats for one competitor. Counts are null when the source
 * does not publish them (e.g. a channel that hides its subscriber
 * count, or a platform with no public counts at all).
 */
export interface CompetitorStats {
  /** Followers / subscribers. */
  followers: number | null;
  /** Total public posts / videos. */
  posts: number | null;
  /** Total public views (YouTube only — null elsewhere). */
  views: number | null;
}

/** Where a competitor's stats came from — shown in the UI, always. */
export type CompetitorStatsSource = "demo" | "manual" | "live" | "none";

export interface Competitor {
  id: string;
  workspaceId: string;
  name: string;
  platform: CompetitorPlatform;
  /** Channel id, @handle or profile URL — whatever identifies them. */
  handle: string;
  notes?: string;
  /** Hand-entered counts (the only stats source for non-YouTube). */
  manualFollowers?: number;
  manualPosts?: number;
  stats?: CompetitorStats;
  statsSource: CompetitorStatsSource;
  /** ISO timestamp the stats were fetched/entered. */
  statsFetchedAt?: string;
}

export type CompetitorValidationError =
  | "name_required"
  | "platform_required"
  | "handle_required"
  | "followers_invalid"
  | "posts_invalid";

export interface CompetitorInput {
  name: string;
  platform: string;
  handle: string;
  notes?: string;
  manualFollowers?: number;
  manualPosts?: number;
}

function isNonNegativeInteger(n: number | undefined): boolean {
  return n === undefined || (Number.isInteger(n) && n >= 0);
}

/** Validate a competitor form before it is stored. Pure. */
export function validateCompetitor(
  input: CompetitorInput,
): { ok: true } | { ok: false; error: CompetitorValidationError } {
  if (!input.name.trim()) return { ok: false, error: "name_required" };
  if (!isCompetitorPlatform(input.platform)) return { ok: false, error: "platform_required" };
  if (!input.handle.trim()) return { ok: false, error: "handle_required" };
  if (!isNonNegativeInteger(input.manualFollowers)) return { ok: false, error: "followers_invalid" };
  if (!isNonNegativeInteger(input.manualPosts)) return { ok: false, error: "posts_invalid" };
  return { ok: true };
}

/**
 * Build a stored Competitor from validated input. The caller supplies
 * the id (so the pure builder stays deterministic in tests); stats
 * are attached by the caller when known (demo YouTube stats or
 * manual counts), otherwise the source is "none".
 */
export function buildCompetitor(
  input: CompetitorInput,
  workspaceId: string,
  id: string,
  stats?: CompetitorStats,
  statsSource: CompetitorStatsSource = "none",
): Competitor {
  const trimmedNotes = input.notes?.trim();
  return {
    id,
    workspaceId,
    name: input.name.trim(),
    platform: input.platform as CompetitorPlatform,
    handle: input.handle.trim(),
    ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    ...(input.manualFollowers !== undefined ? { manualFollowers: input.manualFollowers } : {}),
    ...(input.manualPosts !== undefined ? { manualPosts: input.manualPosts } : {}),
    ...(stats ? { stats } : {}),
    statsSource,
    ...(stats ? { statsFetchedAt: new Date().toISOString() } : {}),
  };
}

/** Remove one competitor from a list (by id). Pure. */
export function removeCompetitor(list: Competitor[], id: string): Competitor[] {
  return list.filter((c) => c.id !== id);
}

/** Effective stats for a competitor: live/demo stats first, then manual counts. */
export function effectiveStats(c: Competitor): CompetitorStats {
  if (c.stats) return c.stats;
  return {
    followers: c.manualFollowers ?? null,
    posts: c.manualPosts ?? null,
    views: null,
  };
}

export interface CompetitorStatsAvailability {
  platform: CompetitorPlatform;
  /** True when an official public endpoint exists at all. */
  livePossible: boolean;
  /** Official endpoint used, when one exists. */
  endpoint: string | null;
  note: string;
}

/**
 * Which platforms can ever show live public stats, and how.
 * YouTube is the only one: `channels.list` is public data behind
 * the user's own key (1 unit/call, called server-side by the metrics
 * Worker — never from the web app). Every other platform needs an
 * authenticated account lookup for follower counts, so there is no
 * free public endpoint and the competitor stays manual-entry.
 */
export function competitorStatsAvailability(
  platform: CompetitorPlatform,
): CompetitorStatsAvailability {
  if (platform === "youtube") {
    return {
      platform,
      livePossible: true,
      endpoint:
        "GET https://www.googleapis.com/youtube/v3/channels?part=statistics,snippet&id={channelId} (API key, 1 unit)",
      note: "Live stats need the metrics Worker to call this with the user's own Google Cloud key (YOUTUBE_API_KEY) — the web app never calls YouTube directly.",
    };
  }
  return {
    platform,
    livePossible: false,
    endpoint: null,
    note: "No free public profile endpoint for this platform — enter follower/post counts by hand; no scraping is used.",
  };
}

export interface YouTubeChannelStats {
  channelId: string;
  title: string;
  stats: CompetitorStats;
}

export type ParseYouTubeChannelError = "channel_not_found" | "bad_response";

/**
 * Parse a YouTube Data API `channels.list?part=statistics,snippet`
 * response into competitor stats. Counts arrive as strings in the
 * API; a channel that hides its subscriber count omits
 * `subscriberCount` (→ followers null, not 0). This is the exact
 * shape the metrics Worker will return for live stats, so the demo
 * path and the live path share one parser.
 */
export function parseYouTubeChannelListResponse(
  body: unknown,
): { ok: true; channel: YouTubeChannelStats } | { ok: false; error: ParseYouTubeChannelError } {
  if (!body || typeof body !== "object") return { ok: false, error: "bad_response" };
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items)) return { ok: false, error: "bad_response" };
  if (items.length === 0) return { ok: false, error: "channel_not_found" };
  const item = items[0] as {
    id?: unknown;
    snippet?: { title?: unknown };
    statistics?: Record<string, unknown>;
  };
  if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) {
    return { ok: false, error: "bad_response" };
  }
  const stats = item.statistics;
  if (!stats || typeof stats !== "object") return { ok: false, error: "bad_response" };
  const num = (v: unknown): number | null => {
    if (typeof v !== "string" && typeof v !== "number") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  };
  return {
    ok: true,
    channel: {
      channelId: item.id,
      title: typeof item.snippet?.title === "string" ? item.snippet.title : item.id,
      stats: {
        followers: num(stats.subscriberCount),
        posts: num(stats.videoCount),
        views: num(stats.viewCount),
      },
    },
  };
}

/** The user's own numbers, for the comparison table's first row. */
export interface OwnStats {
  /** Followers/subscribers — null when unknown (the app has no follower count yet). */
  followers: number | null;
  posts: number;
  reach: number;
  engagement: number;
}

export interface ComparisonRow {
  id: string;
  name: string;
  platform: CompetitorPlatform | "own";
  isOwn: boolean;
  followers: number | null;
  posts: number | null;
  reach: number | null;
  engagement: number | null;
  /** engagement / reach, or null when reach is 0/unknown. */
  engagementRate: number | null;
  /** followers minus the user's own followers, or null when either side is unknown. */
  followersVsOwn: number | null;
  statsSource: CompetitorStatsSource | "own";
}

function engagementRateOf(engagement: number | null, reach: number | null): number | null {
  if (engagement === null || reach === null || reach <= 0) return null;
  return engagement / reach;
}

/**
 * Build the comparison table: the user's own row first, then one row
 * per competitor (same order as the list). Pure; never throws on
 * missing counts — unknown numbers stay null and render as "—".
 */
export function buildComparisonRows(
  own: OwnStats,
  competitors: Competitor[],
): ComparisonRow[] {
  const ownRow: ComparisonRow = {
    id: "own",
    name: "own",
    platform: "own",
    isOwn: true,
    followers: own.followers,
    posts: own.posts,
    reach: own.reach,
    engagement: own.engagement,
    engagementRate: engagementRateOf(own.engagement, own.reach),
    followersVsOwn: 0,
    statsSource: "own",
  };
  const rows = competitors.map((c) => {
    const stats = effectiveStats(c);
    return {
      id: c.id,
      name: c.name,
      platform: c.platform,
      isOwn: false,
      followers: stats.followers,
      posts: stats.posts,
      reach: null,
      engagement: null,
      engagementRate: null,
      followersVsOwn:
        stats.followers !== null && own.followers !== null
          ? stats.followers - own.followers
          : null,
      statsSource: c.statsSource,
    } satisfies ComparisonRow;
  });
  return [ownRow, ...rows];
}
