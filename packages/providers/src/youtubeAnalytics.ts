// YouTubeAnalyticsClient — YouTube Analytics API v2 (v0.2.7, Growth
// section).
//
// What the Data API cannot report, Analytics can: estimated minutes
// watched (=> watch hours over the last 12 months, the monetisation
// yardstick) and per-video views + subscribers gained over the last
// 28 days (which videos are growing the channel, which are stuck).
//
// Scope: https://www.googleapis.com/auth/yt-analytics.readonly
// (YT_ANALYTICS_SCOPE in ./youtube.ts). A token granted BEFORE that
// scope was added answers 403 here — that is EXPECTED, not an error:
// both methods swallow it and return null / an empty map, so a
// missing scope degrades the Growth snapshot (nulls) instead of
// failing the whole metrics run. The user re-connects to grant it.
//
// Docs: developers.google.com/youtube/analytics/reference/reports/query
//   GET /v2/reports?ids=channel==MINE&startDate=…&endDate=…
//     &metrics=estimatedMinutesWatched
//     &dimensions=video&metrics=views,subscribersGained
//     &filters=video==<videoId>
// Rows come back as arrays in columnHeaders order (dimensions first,
// then metrics), e.g. [[videoId, views, subscribersGained]].
//
// No credentials are hardcoded; the caller passes the owner's OAuth
// access token (refreshed server-side by the scheduler Worker).
// HTTP is injectable (same pattern as the other providers: options.http,
// default fetchHttpClient) so tests can pass a recording client.

import { fetchHttpClient, type HttpClient } from "./http";

const ANALYTICS_BASE = "https://youtubeanalytics.googleapis.com/v2/reports";

/** Max videos per getVideoStats28d call — one Analytics query per
 *  video, so the caller (metrics Worker) stays inside quota. */
export const YT_ANALYTICS_MAX_VIDEOS_PER_CALL = 10;

export interface YouTubeAnalyticsClientOptions {
  http?: HttpClient;
}

export interface YouTubeVideoStats28d {
  views28d: number;
  subsGained28d: number;
}

/** UTC date (YYYY-MM-DD) N days before today. */
function dateDaysAgo(days: number, now = new Date()): string {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function todayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export class YouTubeAnalyticsClient {
  private readonly http: HttpClient;

  constructor(options: YouTubeAnalyticsClientOptions = {}) {
    this.http = options.http ?? fetchHttpClient;
  }

  /**
   * Watch hours over the last 365 days for the token owner's channel
   * (estimatedMinutesWatched / 60). Returns null when the token lacks
   * the Analytics scope (403), the API errors, or the network fails —
   * never throws.
   */
  async getWatchHours12m(accessToken: string): Promise<number | null> {
    try {
      const params = new URLSearchParams({
        ids: "channel==MINE",
        startDate: dateDaysAgo(365),
        endDate: todayKey(),
        metrics: "estimatedMinutesWatched",
      });
      const res = await this.http(`${ANALYTICS_BASE}?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        rows?: unknown[][];
      };
      const minutes = body.rows?.[0]?.[0];
      if (typeof minutes !== "number" || !Number.isFinite(minutes)) return null;
      return minutes / 60;
    } catch {
      return null;
    }
  }

  /**
   * Per-video views + subscribers gained over the last 28 days, keyed
   * by video id. One Analytics query per video, bounded to the first
   * 10 ids. A failure for one video (403, quota, network) skips just
   * that video; an empty input returns an empty map without calling
   * the API. Never throws the whole call.
   */
  async getVideoStats28d(
    accessToken: string,
    videoIds: string[],
  ): Promise<Map<string, YouTubeVideoStats28d>> {
    const out = new Map<string, YouTubeVideoStats28d>();
    const ids = videoIds.slice(0, YT_ANALYTICS_MAX_VIDEOS_PER_CALL);
    for (const videoId of ids) {
      try {
        const params = new URLSearchParams({
          ids: "channel==MINE",
          startDate: dateDaysAgo(28),
          endDate: todayKey(),
          dimensions: "video",
          metrics: "views,subscribersGained",
          filters: `video==${videoId}`,
        });
        const res = await this.http(`${ANALYTICS_BASE}?${params.toString()}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!res.ok) continue;
        const body = (await res.json()) as {
          rows?: unknown[][];
        };
        const row = body.rows?.[0];
        if (!row) continue;
        // Rows are [dimension…, metric…] — dimensions=video puts the
        // video id first, then views, then subscribersGained.
        const views = row[row.length - 2];
        const subsGained = row[row.length - 1];
        if (typeof views !== "number" || typeof subsGained !== "number") continue;
        out.set(videoId, { views28d: views, subsGained28d: subsGained });
      } catch {
        continue;
      }
    }
    return out;
  }
}
