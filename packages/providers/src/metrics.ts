// Per-platform metrics availability — Phase 11 (platform coverage).
//
// Single source of truth for whether the nightly metrics job can ever
// return REAL per-post numbers for a platform. It mirrors what each
// adapter's doGetMetrics() actually does — no platform is listed as
// live-capable unless its adapter calls a real official per-post
// metrics endpoint. "Live-capable" still means "needs the user's own
// connected credential": with no credential the provider is never
// registered and the target reports unavailable, never a fake number.
//
//   live_capable  — official per-post endpoint exists (see `endpoint`).
//   not_available — no per-post endpoint exists; the adapter returns
//                   honest zeros rather than inventing numbers.
//   never         — Reddit: new public Data API requests closed
//                   2026-10-31, so the Reddit adapter stays demo-only
//                   and its metrics are never fetched, ever.

import type { PlatformId } from "./types";

export type MetricsAvailabilityStatus =
  | "live_capable"
  | "not_available"
  | "never";

export interface MetricsAvailability {
  platform: PlatformId;
  status: MetricsAvailabilityStatus;
  /** Official per-post endpoint used, when one exists. */
  endpoint: string | null;
  note: string;
}

const LIVE_CAPABLE: Record<string, { endpoint: string; note: string }> = {
  facebook: {
    endpoint:
      "GET graph.facebook.com/{post-id}?fields=likes.summary(true),comments.summary(true),shares",
    note: "Needs the user's connected Page token. No reach/impressions — the Graph API exposes likes, comments and shares for a post, not reach.",
  },
  instagram: {
    endpoint:
      "GET graph.facebook.com/{media-id}?fields=like_count,comments_count",
    note: "Needs the user's connected Instagram token. Insights need a separate permission, so reach/impressions stay 0; likes and comments are real.",
  },
  youtube: {
    endpoint: "GET youtube/v3/videos?part=statistics&id={video-id}",
    note: "Needs the user's own Google Cloud key; counts against the YouTube Data API daily quota.",
  },
  x: {
    endpoint: "GET api.x.com/2/tweets/{id}?tweet.fields=public_metrics",
    note: "Needs the user's connected X token. The X free tier barely allows this read, so metrics are best-effort.",
  },
  pinterest: {
    endpoint:
      "GET api.pinterest.com/v5/pins/{pin-id}/analytics?metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK",
    note: "Needs the user's connected Pinterest token (Trial access first; Standard approval for public Pins). 30-day window.",
  },
  threads: {
    endpoint:
      "GET graph.threads.net/{media-id}/insights?metric=views,likes,replies,reposts,quotes,shares",
    note: "Needs the user's connected Threads token with threads_manage_insights. Views count as both reach and impressions.",
  },
  bluesky: {
    endpoint: "GET {host}/xrpc/app.bsky.feed.getPosts?uris={at-uri}",
    note: "Needs the user's connected Bluesky session. Bluesky exposes no view counts — reach/impressions stay 0; likes, reposts and replies are real.",
  },
  tumblr: {
    endpoint:
      "GET api.tumblr.com/v2/blog/{blog}/notes?id={post-id}&mode=conversation",
    note: "Needs the user's connected Tumblr token. Tumblr exposes no view/reach counts — those stay 0; likes and reblogs are real.",
  },
  vk: {
    endpoint: "POST api.vk.com/method/wall.getById?posts={owner}_{post}",
    note: "Needs the user's connected VK token (own VK account via the mobile app first). Views count as both reach and impressions.",
  },
  mastodon: {
    endpoint: "GET {instance}/api/v1/statuses/{id}",
    note: "Needs the user's connected Mastodon token + instance. Mastodon exposes no view counts — reach/impressions stay 0; favourites, reblogs and replies are real.",
  },
  vimeo: {
    endpoint: "GET api.vimeo.com/videos/{video-id}",
    note: "Needs the user's connected Vimeo token (upload approval can take up to 5 business days). Plays count as both reach and impressions.",
  },
};

const NOT_AVAILABLE: Record<string, string> = {
  linkedin:
    "No supported metrics endpoint for member posts — r_member_social is closed to new requests. The adapter returns zeros, never invented numbers.",
  tiktok:
    "The Content Posting API has no post-metrics endpoint; video analytics live in the separate Display/Research APIs. The adapter returns zeros, never invented numbers.",
  google_business:
    "No per-post metrics endpoint exists — the Business Profile Performance API reports location-level metrics only. The adapter returns zeros, never invented numbers.",
  telegram:
    "The Bot API exposes no way to read a channel post's views or likes. The adapter returns zeros, never invented numbers.",
  woocommerce:
    "WooCommerce exposes no social/reach metrics for a product (sales/ratings live in the store dashboard, not in a per-post shape). The adapter returns zeros, never invented numbers.",
  blogger:
    "Blogger API v3 exposes no per-post metrics endpoint — page views are blog-level only. The adapter returns zeros, never invented numbers.",
};

/** All 18 platforms, with their honest metrics status. */
export function metricsAvailability(
  platform: PlatformId,
): MetricsAvailability {
  const live = LIVE_CAPABLE[platform];
  if (live) {
    return { platform, status: "live_capable", endpoint: live.endpoint, note: live.note };
  }
  if (platform === "reddit") {
    return {
      platform,
      status: "never",
      endpoint: null,
      note: "Reddit closed new public Data API requests on 2026-10-31 — the Reddit adapter is demo-only and its metrics are never fetched.",
    };
  }
  return {
    platform,
    status: "not_available",
    endpoint: null,
    note: NOT_AVAILABLE[platform] ?? "No official per-post metrics endpoint for this platform.",
  };
}

/** Platforms whose adapter calls a real official per-post endpoint. */
export const METRICS_LIVE_CAPABLE_PLATFORMS: PlatformId[] = (
  Object.keys(LIVE_CAPABLE) as PlatformId[]
).sort();

/** Platforms with no per-post endpoint (zeros only, never invented). */
export const METRICS_UNAVAILABLE_PLATFORMS: PlatformId[] = (
  Object.keys(NOT_AVAILABLE) as PlatformId[]
).sort();

export function isMetricsLiveCapable(platform: PlatformId): boolean {
  return metricsAvailability(platform).status === "live_capable";
}
