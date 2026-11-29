// Keyword monitoring (social listening) — Phase 9, Prompt 9.1.
//
// HONEST LIMIT, BY DESIGN: monitoring uses ONLY official search /
// mention endpoints where they exist. Today that is YouTube Data API
// `search.list` (needs the user's own Google Cloud key, quota applies)
// — every other platform in this app has no free official keyword
// search for a user's own brand, so those monitors are stored but
// report `not_available` and NEVER fall back to scraping. No
// auto-commenting on third-party posts exists anywhere in this repo
// (see docs/SECURITY.md). Matches surface as alerts in the Inbox;
// the Worker job that fetches mentions lives in
// backend/workers/metrics (it only calls the YouTube endpoint, with a
// key, and stores matches — it never posts anything).

export type ListeningPlatform =
  | "youtube"
  | "facebook"
  | "instagram"
  | "x"
  | "tiktok"
  | "linkedin";

export type ListeningSource = "official" | "not_available";

export interface ListeningAvailability {
  platform: ListeningPlatform;
  available: boolean;
  source: ListeningSource;
  /** Official endpoint used, when one exists. */
  endpoint: string | null;
  note: string;
}

export function listeningAvailability(
  platform: ListeningPlatform,
): ListeningAvailability {
  if (platform === "youtube") {
    return {
      platform,
      available: true,
      source: "official",
      endpoint: "GET https://www.googleapis.com/youtube/v3/search (q, type=video)",
      note: "Needs the user's own Google Cloud key; counts against the YouTube Data API daily quota.",
    };
  }
  return {
    platform,
    available: false,
    source: "not_available",
    endpoint: null,
    note: "No free official keyword-search endpoint for this platform — the monitor is saved but stays paused; no scraping is used.",
  };
}

export interface KeywordMonitor {
  id: string;
  workspaceId: string;
  keyword: string;
  /** 'any' = all platforms with an official endpoint (today: YouTube). */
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
