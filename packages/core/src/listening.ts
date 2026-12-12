// Keyword monitoring (social listening) — Phase 9, Prompt 9.1;
// extended to all 18 platforms in Phase 11.
//
// HONEST LIMIT, BY DESIGN: monitoring uses ONLY official search /
// mention endpoints where they exist. Today those are YouTube Data
// API `search.list` (needs the user's own Google Cloud key, quota
// applies), Bluesky `app.bsky.feed.searchPosts` (public AppView, no
// key needed), Mastodon `/api/v2/search` (user token + read:search;
// full-text status search depends on the instance's search backend),
// Threads keyword search (`threads_keyword_search` permission —
// until that permission is approved, search covers only the signed-in
// user's own posts), VK `newsfeed.search` (connected VK token) and
// Vimeo `/videos?query=` (connected Vimeo token). Every other
// platform has no free official keyword search for a user's own
// brand, so those monitors are stored but report `not_available` and
// NEVER fall back to scraping. Reddit is `never`: new public Data API
// requests closed 2026-10-31, so no Reddit monitoring is ever built.
// No auto-commenting on third-party posts exists anywhere in this
// repo (see docs/SECURITY.md). Matches surface as alerts in the
// Inbox; the Worker job that fetches mentions lives in
// backend/workers/metrics (it only calls the endpoints above, with a
// key/token where one is needed, and stores matches — it never posts
// anything).

import type { PlatformId } from "@social-hub/providers";

/** Every platform a keyword monitor can target — all 18. */
export type ListeningPlatform = PlatformId;

export type ListeningSource = "official" | "not_available" | "never";

export interface ListeningAvailability {
  platform: ListeningPlatform;
  available: boolean;
  source: ListeningSource;
  /** Official endpoint used, when one exists. */
  endpoint: string | null;
  note: string;
}

const OFFICIAL_ENDPOINTS: Record<
  string,
  { endpoint: string; note: string }
> = {
  youtube: {
    endpoint:
      "GET https://www.googleapis.com/youtube/v3/search (q, type=video)",
    note: "Needs the user's own Google Cloud key; counts against the YouTube Data API daily quota.",
  },
  bluesky: {
    endpoint:
      "GET https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts (q, sort=latest)",
    note: "Public AppView — no key needed for public posts. Keyword search over public Bluesky posts.",
  },
  mastodon: {
    endpoint: "GET https://{instance}/api/v2/search (q, type=statuses)",
    note: "Needs the user's connected Mastodon token (read:search). Full-text status search depends on the instance's search backend — some instances return accounts/hashtags only.",
  },
  threads: {
    endpoint:
      "Threads keyword search (threads_keyword_search permission)",
    note: "Needs the user's connected Threads token with the threads_keyword_search permission. Until that permission is approved, search covers only the signed-in user's own posts (max 2,200 queries per rolling 24h).",
  },
  vk: {
    endpoint:
      "GET/POST https://api.vk.com/method/newsfeed.search (q)",
    note: "Needs the user's connected VK token. Searches public posts (default window: last 24h).",
  },
  vimeo: {
    endpoint: "GET https://api.vimeo.com/videos (query)",
    note: "Needs the user's connected Vimeo token. Searches video titles/descriptions — a video search, not a mention search.",
  },
};

const NOT_AVAILABLE_NOTES: Record<string, string> = {
  facebook:
    "No free official keyword-search endpoint for this platform — the monitor is saved but stays paused; no scraping is used.",
  instagram:
    "No free official keyword-search endpoint for this platform — the monitor is saved but stays paused; no scraping is used.",
  x: "X search exists but is not on the free tier — the monitor is saved but stays paused; no scraping is used.",
  tiktok:
    "No free official keyword-search endpoint for this platform — the monitor is saved but stays paused; no scraping is used.",
  linkedin:
    "No free official keyword-search endpoint for this platform — the monitor is saved but stays paused; no scraping is used.",
  pinterest:
    "Pinterest has no keyword search for brand mentions (its search covers Pins/boards, not mentions) — the monitor is saved but stays paused; no scraping is used.",
  google_business:
    "No keyword search exists for Business Profile posts (reviews are a separate API, not keyword monitoring) — the monitor is saved but stays paused; no scraping is used.",
  telegram:
    "The Bot API has no keyword search across channels — the monitor is saved but stays paused; no scraping is used.",
  tumblr:
    "Tumblr offers tag search only (/v2/tagged), not keyword search — the monitor is saved but stays paused; no scraping is used.",
  woocommerce:
    "WooCommerce is a store, not a social platform — there are no mentions to monitor. The monitor is saved but stays paused.",
};

export function listeningAvailability(
  platform: ListeningPlatform,
): ListeningAvailability {
  const official = OFFICIAL_ENDPOINTS[platform];
  if (official) {
    return {
      platform,
      available: true,
      source: "official",
      endpoint: official.endpoint,
      note: official.note,
    };
  }
  if (platform === "reddit") {
    return {
      platform,
      available: false,
      source: "never",
      endpoint: null,
      note: "Reddit closed new public Data API requests on 2026-10-31 — no Reddit monitoring is ever built; the adapter stays demo-only.",
    };
  }
  return {
    platform,
    available: false,
    source: "not_available",
    endpoint: null,
    note:
      NOT_AVAILABLE_NOTES[platform] ??
      "No free official keyword-search endpoint for this platform — the monitor is saved but stays paused; no scraping is used.",
  };
}

/** Platforms with a real official keyword-search endpoint. */
export const LISTENING_LIVE_PLATFORMS: ListeningPlatform[] = (
  Object.keys(OFFICIAL_ENDPOINTS) as ListeningPlatform[]
).sort();

export function isListeningAvailable(platform: ListeningPlatform): boolean {
  return listeningAvailability(platform).available;
}

export interface KeywordMonitor {
  id: string;
  workspaceId: string;
  keyword: string;
  /** 'any' = all platforms with an official endpoint (today: YouTube, Bluesky, Mastodon, Threads, VK, Vimeo — see LISTENING_LIVE_PLATFORMS). */
  platform: ListeningPlatform | "any";
  enabled: boolean;
  createdAt: string;
}

export interface Mention {
  id: string;
  platform: ListeningPlatform;
  /** The keyword that matched (echoed for the alert). */
  keyword: string;
  author: string;
  text: string;
  url?: string;
  publishedAt: string;
}

export interface KeywordAlert {
  monitorId: string;
  mentionId: string;
  platform: ListeningPlatform;
  keyword: string;
  author: string;
  text: string;
  url?: string;
  publishedAt: string;
  /** Inbox surface: alerts appear as inbox threads of this kind. */
  inboxKind: "keyword_alert";
}

export function validateMonitor(input: {
  keyword: string;
  platform: KeywordMonitor["platform"];
}): { ok: true } | { ok: false; error: string } {
  if (!input.keyword.trim()) return { ok: false, error: "keyword is required" };
  if (input.keyword.trim().length > 100)
    return { ok: false, error: "keyword is too long (max 100 characters)" };
  return { ok: true };
}

/**
 * Match fetched mentions against enabled monitors. Matching is a
 * case-insensitive substring on the mention text; a mention already
 * alerted (its id in `seenMentionIds`) never alerts twice.
 */
export function matchMentions(
  monitors: KeywordMonitor[],
  mentions: Mention[],
  seenMentionIds: ReadonlySet<string> = new Set(),
): KeywordAlert[] {
  const alerts: KeywordAlert[] = [];
  for (const m of monitors) {
    if (!m.enabled) continue;
    const keyword = m.keyword.trim().toLowerCase();
    if (!keyword) continue;
    for (const mention of mentions) {
      if (seenMentionIds.has(mention.id)) continue;
      if (m.platform !== "any" && m.platform !== mention.platform) continue;
      if (!mention.text.toLowerCase().includes(keyword)) continue;
      alerts.push({
        monitorId: m.id,
        mentionId: mention.id,
        platform: mention.platform,
        keyword: m.keyword.trim(),
        author: mention.author,
        text: mention.text,
        url: mention.url,
        publishedAt: mention.publishedAt,
        inboxKind: "keyword_alert",
      });
    }
  }
  return alerts;
}
