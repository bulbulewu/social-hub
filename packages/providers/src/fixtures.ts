// Recorded fixtures for the real providers (Phase 3).
//
// These are the canned HTTP answers a platform would give, used when a
// provider runs in DEMO mode (no user credentials exist yet — see
// docs/API_NOTES.md). They are NOT real platform responses harvested from
// a live account; they are hand-written to match the shape the official
// docs describe (endpoints, field names, id fields), so tests can prove
// the adapters build the right requests and parse the right responses.
// Nothing here is a real token, id or secret: every id is prefixed
// `demo_` and every token is the literal string `demo-token`.
//
// In live mode the provider uses fetchHttpClient instead and these
// fixtures are never consulted.

import { cannedResponse, type HttpClient, type HttpResponse } from "./http";
import type { PlatformId } from "./types";

function demoId(platform: PlatformId, kind: string): string {
  return `demo_${platform}_${kind}`;
}

/** One fixture rule: match a request and answer it. */
type FixtureRule = (url: string, method: string, body: string | undefined) => HttpResponse | null;

function rule(
  match: (url: string, method: string) => boolean,
  respond: (url: string, body: string | undefined) => HttpResponse,
): FixtureRule {
  return (url, method, body) => (match(url, method) ? respond(url, body) : null);
}

const includes =
  (...parts: string[]) =>
  (url: string, method: string) =>
    parts.every((p) => url.includes(p)) && method !== "";

function facebookRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/me/accounts"),
      () =>
        cannedResponse(200, {
          data: [
            {
              id: "demo_page_1",
              name: "Demo Page",
              access_token: "demo-token",
            },
          ],
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/feed"),
      () => cannedResponse(200, { id: demoId("facebook", "post_1") }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/photos"),
      () => cannedResponse(200, { id: demoId("facebook", "photo_1"), post_id: demoId("facebook", "post_1") }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("graph-video.facebook.com") && u.includes("/videos"),
      () => cannedResponse(200, { id: demoId("facebook", "video_1") }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/video_reels"),
      (_u, body) =>
        body?.includes("upload_phase=start")
          ? cannedResponse(200, { video_id: demoId("facebook", "reel_1"), upload_url: "https://rupload.facebook.com/demo" })
          : cannedResponse(200, { id: demoId("facebook", "reel_1") }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/messages"),
      () => cannedResponse(200, { recipient_id: "demo_psid_1", message_id: demoId("facebook", "message_1") }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("fields=likes"),
      () =>
        cannedResponse(200, {
          id: demoId("facebook", "post_1"),
          likes: { summary: { total_count: 12 } },
          comments: { summary: { total_count: 3 } },
          shares: { count: 2 },
        }),
    ),
  ];
}

function instagramRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "POST" && u.includes("/messages"),
      () => cannedResponse(200, { recipient_id: "demo_psid_1", message_id: demoId("instagram", "message_1") }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/media_publish"),
      () => cannedResponse(200, { id: demoId("instagram", "media_1") }),
    ),
    rule(
      (u, m) => m === "POST" && u.endsWith("/media"),
      () => cannedResponse(200, { id: demoId("instagram", "container_1") }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("fields=status_code"),
      () => cannedResponse(200, { id: demoId("instagram", "container_1"), status_code: "FINISHED" }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("fields=permalink"),
      () =>
        cannedResponse(200, {
          id: demoId("instagram", "media_1"),
          permalink: `https://www.instagram.com/p/${demoId("instagram", "media_1")}/`,
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/content_publishing_limit"),
      () => cannedResponse(200, { data: [{ quota_usage: 1, config: { quota_total: 50 } }] }),
    ),
  ];
}

function youtubeRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "POST" && u.includes("/upload/youtube/v3/videos") && u.includes("uploadType=resumable"),
      () =>
        cannedResponse(200, {}, { Location: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=demo_session" }),
    ),
    rule(
      (u, m) => m === "PUT" && u.includes("upload_id=demo_session"),
      () =>
        cannedResponse(200, {
          id: demoId("youtube", "video_1"),
          status: { uploadStatus: "uploaded", privacyStatus: "public" },
          snippet: { title: "Demo video" },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/youtube/v3/thumbnails/set"),
      () => cannedResponse(200, { items: [{ default: { url: "https://example.invalid/thumb.jpg" } }] }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/youtube/v3/channels"),
      () =>
        cannedResponse(200, { items: [{ id: demoId("youtube", "channel_1"), snippet: { title: "Demo Channel" } }] }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/youtube/v3/videos"),
      () =>
        cannedResponse(200, {
          items: [{ id: demoId("youtube", "video_1"), statistics: { viewCount: "120", likeCount: "9", commentCount: "2" } }],
        }),
    ),
  ];
}

function xRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/2/users/me"),
      () => cannedResponse(200, { data: { id: "demo_x_user_1", username: "demo_user", name: "Demo User" } }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/2/media/upload"),
      () => cannedResponse(200, { data: { media_id: demoId("x", "media_1") } }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/2/tweets"),
      () => cannedResponse(201, { data: { id: demoId("x", "tweet_1"), text: "demo" } }),
    ),
  ];
}

function linkedinRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/v2/userinfo"),
      () => cannedResponse(200, { sub: "demo_linkedin_person_1", name: "Demo User" }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/rest/images") && u.includes("initializeUpload"),
      () =>
        cannedResponse(200, {
          value: { uploadMechanism: { "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": { uploadUrl: "https://api.linkedin.com/demo-upload" } }, image: demoId("linkedin", "image_1") },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/rest/posts"),
      () => cannedResponse(201, {}, { "x-restli-id": demoId("linkedin", "share_1") }),
    ),
  ];
}

function tiktokRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/v2/user/info/"),
      () =>
        cannedResponse(200, { data: { user: { display_name: "Demo Creator", open_id: "demo_tiktok_user_1" } } }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/post/publish/inbox/video/init/"),
      () =>
        cannedResponse(200, {
          data: { publish_id: demoId("tiktok", "draft_1"), upload_url: "https://open-upload.tiktokapis.com/demo-upload" },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/post/publish/video/init/"),
      () =>
        cannedResponse(200, {
          data: { publish_id: demoId("tiktok", "post_1"), upload_url: "https://open-upload.tiktokapis.com/demo-upload" },
        }),
    ),
    rule(
      (u, m) => m === "PUT" && u.includes("open-upload.tiktokapis.com/demo-upload"),
      () => cannedResponse(201, {}),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/post/publish/status/fetch/"),
      () => cannedResponse(200, { data: { status: "PUBLISH_COMPLETE" } }),
    ),
  ];
}

function pinterestRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/v5/user_account") && !u.includes("/analytics"),
      () => cannedResponse(200, { username: "demo_pinterest_user", account_type: "BUSINESS" }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/v5/boards"),
      () =>
        cannedResponse(200, {
          items: [{ id: "demo_board_1", name: "Demo Board", privacy: "PUBLIC" }],
          bookmark: null,
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/v5/oauth/token"),
      () =>
        cannedResponse(200, {
          access_token: "demo-token",
          token_type: "bearer",
          expires_in: 2592000,
          refresh_token: "demo-refresh-token",
          refresh_token_expires_in: 5184000,
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/v5/media"),
      () =>
        cannedResponse(201, {
          media_id: demoId("pinterest", "media_1"),
          media_type: "video",
          status: "processing",
          upload_url: "https://pinterest-media-upload.s3-accelerate.amazonaws.com/demo",
          upload_parameters: { key: "demo-key", AWSAccessKeyId: "demo", policy: "demo", signature: "demo" },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("pinterest-media-upload.s3-accelerate.amazonaws.com"),
      () => cannedResponse(204, ""),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/v5/media/"),
      () => cannedResponse(200, { media_id: demoId("pinterest", "media_1"), status: "succeeded" }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/v5/pins"),
      () => cannedResponse(201, { id: demoId("pinterest", "pin_1"), title: "Demo Pin" }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/v5/pins/") && u.includes("/analytics"),
      () =>
        cannedResponse(200, {
          all: {
            summary_metrics: { IMPRESSION: 45, SAVE: 6, PIN_CLICK: 4, OUTBOUND_CLICK: 2 },
            daily_metrics: [],
          },
        }),
    ),
  ];
}

function threadsRules(): FixtureRule[] {
  // Container ids increment so carousel children get distinct ids.
  let n = 0;
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/v1.0/me") && !u.includes("/threads"),
      () => cannedResponse(200, { id: "demo_threads_user_1", username: "demo_user" }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/refresh_access_token"),
      () =>
        cannedResponse(200, {
          access_token: "demo-token",
          token_type: "bearer",
          expires_in: 5184000,
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/me/threads_publish"),
      () => cannedResponse(200, { id: demoId("threads", "post_1") }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/me/threads"),
      () => cannedResponse(200, { id: `demo_threads_container_${++n}` }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/insights"),
      () =>
        cannedResponse(200, {
          data: [
            { name: "views", values: [{ value: 120 }] },
            { name: "likes", values: [{ value: 9 }] },
            { name: "replies", values: [{ value: 2 }] },
            { name: "reposts", values: [{ value: 1 }] },
            { name: "quotes", values: [{ value: 0 }] },
            { name: "shares", values: [{ value: 0 }] },
          ],
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("fields=status"),
      () => cannedResponse(200, { id: "demo_threads_container_1", status: "FINISHED" }),
    ),
  ];
}

function blueskyRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "POST" && u.includes("/xrpc/com.atproto.server.createSession"),
      () =>
        cannedResponse(200, {
          did: "did:plc:demo123",
          handle: "demo.bsky.social",
          accessJwt: "demo-token",
          refreshJwt: "demo-refresh-token",
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/xrpc/com.atproto.server.refreshSession"),
      () =>
        cannedResponse(200, {
          did: "did:plc:demo123",
          handle: "demo.bsky.social",
          accessJwt: "demo-token",
          refreshJwt: "demo-refresh-token",
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/xrpc/app.bsky.actor.getProfile"),
      () =>
        cannedResponse(200, {
          did: "did:plc:demo123",
          handle: "demo.bsky.social",
          displayName: "Demo User",
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/xrpc/com.atproto.repo.uploadBlob"),
      () =>
        cannedResponse(200, {
          blob: {
            $type: "blob",
            ref: { $link: "demo_blob_link" },
            mimeType: "image/jpeg",
            size: 1234,
          },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/xrpc/com.atproto.repo.createRecord"),
      () =>
        cannedResponse(200, {
          uri: "at://did:plc:demo123/app.bsky.feed.post/demo_rkey_1",
          cid: "demo_cid_1",
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/xrpc/app.bsky.feed.getPosts"),
      () =>
        cannedResponse(200, {
          posts: [
            {
              uri: "at://did:plc:demo123/app.bsky.feed.post/demo_rkey_1",
              likeCount: 12,
              repostCount: 3,
              replyCount: 2,
              quoteCount: 0,
            },
          ],
        }),
    ),
  ];
}

function redditRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "POST" && u.includes("/api/v1/access_token"),
      () =>
        cannedResponse(200, {
          access_token: "demo-token",
          token_type: "bearer",
          expires_in: 3600,
          scope: "identity submit read",
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/api/v1/me"),
      () => cannedResponse(200, { name: "demo_user", id: "demo_reddit_id_1" }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/api/submit"),
      () =>
        cannedResponse(200, {
          json: {
            data: {
              id: "demo_post_1",
              name: "t3_demo_post_1",
              url: "https://www.reddit.com/r/test/comments/demo_post_1/demo/",
            },
            errors: [],
          },
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/api/info"),
      () =>
        cannedResponse(200, {
          kind: "Listing",
          data: {
            children: [
              {
                kind: "t3",
                data: {
                  id: "demo_post_1",
                  name: "t3_demo_post_1",
                  score: 15,
                  ups: 15,
                  downs: 0,
                  num_comments: 4,
                  upvote_ratio: 0.95,
                },
              },
            ],
          },
        }),
    ),
  ];
}

function bloggerRules(): FixtureRule[] {
  return [
    rule(
      (u, m) =>
        m === "GET" &&
        u.includes("www.googleapis.com/blogger/v3/users/self/blogs"),
      () =>
        cannedResponse(200, {
          items: [
            {
              id: "demo_blogger_blog",
              name: "Demo Blog",
              url: "https://demo-blog.blogspot.com/",
            },
          ],
        }),
    ),
    rule(
      (u, m) =>
        m === "GET" && u.includes("www.googleapis.com/blogger/v3/blogs/"),
      () =>
        cannedResponse(200, {
          id: "demo_blogger_blog",
          name: "Demo Blog",
          url: "https://demo-blog.blogspot.com/",
        }),
    ),
    rule(
      (u, m) =>
        m === "POST" &&
        u.includes("www.googleapis.com/blogger/v3/blogs/") &&
        u.includes("/posts"),
      () =>
        cannedResponse(200, {
          id: demoId("blogger", "post_1"),
          url: "https://demo-blog.blogspot.com/2026/12/demo-post.html",
        }),
    ),
  ];
}

function googleBusinessRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("mybusinessaccountmanagement.googleapis.com") && u.includes("/accounts"),
      () =>
        cannedResponse(200, {
          accounts: [{ name: "accounts/demo_account_1" }],
        }),
    ),
    rule(
      // Single-location read: /locations/{id}?readMask=… (before the list rule).
      (u, m) =>
        m === "GET" &&
        u.includes("mybusinessbusinessinformation.googleapis.com") &&
        /\/locations\/[^?]+\?/.test(u),
      () =>
        cannedResponse(200, {
          name: "accounts/demo_account_1/locations/demo_location_1",
          title: "Demo Business",
        }),
    ),
    rule(
      (u, m) =>
        m === "GET" &&
        u.includes("mybusinessbusinessinformation.googleapis.com") &&
        u.includes("/locations?"),
      () =>
        cannedResponse(200, {
          locations: [
            {
              name: "accounts/demo_account_1/locations/demo_location_1",
              title: "Demo Business",
            },
          ],
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("mybusiness.googleapis.com/v4/") && u.includes("/localPosts"),
      () =>
        cannedResponse(200, {
          name: "accounts/demo_account_1/locations/demo_location_1/localPosts/demo_gbp_post_1",
          state: "LIVE",
          searchUrl: "https://example.invalid/demo-post",
        }),
    ),
  ];
}

function telegramRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/getMe"),
      () =>
        cannedResponse(200, {
          ok: true,
          result: { id: 123456789, is_bot: true, first_name: "Demo Bot", username: "demo_bot" },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/sendMessage"),
      () =>
        cannedResponse(200, {
          ok: true,
          result: {
            message_id: 101,
            chat: { id: -1001234567890, title: "Demo Channel", type: "channel" },
            text: "demo",
          },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/sendPhoto"),
      () =>
        cannedResponse(200, {
          ok: true,
          result: {
            message_id: 102,
            chat: { id: -1001234567890, title: "Demo Channel", type: "channel" },
            caption: "demo",
          },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/sendVideo"),
      () =>
        cannedResponse(200, {
          ok: true,
          result: {
            message_id: 103,
            chat: { id: -1001234567890, title: "Demo Channel", type: "channel" },
            caption: "demo",
          },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/sendMediaGroup"),
      () =>
        cannedResponse(200, {
          ok: true,
          result: [
            { message_id: 104, chat: { id: -1001234567890, title: "Demo Channel", type: "channel" } },
            { message_id: 105, chat: { id: -1001234567890, title: "Demo Channel", type: "channel" } },
          ],
        }),
    ),
  ];
}

function tumblrRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/v2/user/info"),
      () =>
        cannedResponse(200, {
          meta: { status: 200, msg: "OK" },
          response: {
            user: {
              name: "demo_user",
              blogs: [
                { name: "demo-blog", url: "https://demo-blog.tumblr.com/", title: "Demo Blog" },
              ],
            },
          },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/v2/oauth2/token"),
      () =>
        cannedResponse(200, {
          access_token: "demo-token",
          expires_in: 3600,
          token_type: "Bearer",
          scope: "basic write offline_access",
          refresh_token: "demo-refresh-token",
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/v2/blog/") && u.includes("/notes"),
      () =>
        cannedResponse(200, {
          meta: { status: 200, msg: "OK" },
          response: { notes: [], total_notes: 12, total_likes: 8, total_reblogs: 3 },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/v2/blog/") && u.includes("/posts"),
      () =>
        cannedResponse(201, {
          meta: { status: 201, msg: "Created" },
          response: { id: demoId("tumblr", "post_1") },
        }),
    ),
  ];
}

function vkRules(): FixtureRule[] {
  return [
    rule(
      (u, m) => m === "POST" && u.includes("/method/users.get"),
      () =>
        cannedResponse(200, {
          response: [{ id: 123456, first_name: "Demo", last_name: "User" }],
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/method/photos.getWallUploadServer"),
      () =>
        cannedResponse(200, {
          response: { upload_url: "https://pu.vk.com/demo-upload", album_id: 1, group_id: 0 },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("pu.vk.com/demo-upload"),
      () =>
        cannedResponse(200, { server: 123, photo: "demo-photo-json", hash: "demo-hash" }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/method/photos.saveWallPhoto"),
      () => cannedResponse(200, { response: [{ id: 456, owner_id: 123456 }] }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/method/video.save"),
      () =>
        cannedResponse(200, {
          response: {
            video_id: 789,
            owner_id: 123456,
            upload_url: "https://pu.vk.com/demo-video-upload",
            title: "demo",
          },
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("pu.vk.com/demo-video-upload"),
      () => cannedResponse(200, { size: 1234, video_id: 789 }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/method/wall.post"),
      () => cannedResponse(200, { response: { post_id: 999 } }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/method/wall.getById"),
      () =>
        cannedResponse(200, {
          response: {
            count: 1,
            items: [
              {
                id: 999,
                owner_id: -123456,
                likes: { count: 12 },
                comments: { count: 3 },
                reposts: { count: 2 },
                views: { count: 150 },
              },
            ],
          },
        }),
    ),
  ];
}

function mastodonRules(): FixtureRule[] {
  // Media ids increment so multi-image posts get distinct ids.
  let n = 0;
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/api/v1/accounts/verify_credentials"),
      () =>
        cannedResponse(200, {
          id: "demo_mastodon_account_1",
          username: "demo_user",
          acct: "demo_user@demo.instance",
          display_name: "Demo User",
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/api/v2/media"),
      () =>
        cannedResponse(200, {
          id: `demo_mastodon_media_${++n}`,
          type: "image",
          url: "https://demo.instance/media/demo.jpg",
          preview_url: "https://demo.instance/media/demo-small.jpg",
          description: null,
          blurhash: null,
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/api/v1/media/"),
      (_u) =>
        cannedResponse(200, {
          id: "demo_mastodon_media_1",
          type: "image",
          url: "https://demo.instance/media/demo.jpg",
          preview_url: "https://demo.instance/media/demo-small.jpg",
          description: null,
          blurhash: null,
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/api/v1/statuses"),
      (_u, body) => {
        const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
        // With scheduled_at Mastodon answers a ScheduledStatus instead.
        if (parsed.scheduled_at) {
          return cannedResponse(200, {
            id: "demo_mastodon_scheduled_1",
            scheduled_at: parsed.scheduled_at,
            params: { text: parsed.status ?? "", media_ids: parsed.media_ids ?? null },
            media_attachments: [],
          });
        }
        return cannedResponse(200, {
          id: "demo_mastodon_status_1",
          created_at: "2026-12-02T00:00:00.000Z",
          content: "<p>demo</p>",
          visibility: "public",
          favourites_count: 12,
          reblogs_count: 3,
          replies_count: 2,
          media_attachments: [],
        });
      },
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/api/v1/statuses/"),
      () =>
        cannedResponse(200, {
          id: "demo_mastodon_status_1",
          favourites_count: 12,
          reblogs_count: 3,
          replies_count: 2,
        }),
    ),
  ];
}

function vimeoRules(): FixtureRule[] {
  // The HEAD check must report the size the create call declared, so
  // the fixture remembers it from the POST /me/videos body.
  let uploadSize = 0;
  return [
    rule(
      (u, m) => m === "GET" && u.includes("/me") && !u.includes("/videos"),
      () =>
        cannedResponse(200, {
          uri: "/users/demo_vimeo_user_1",
          name: "Demo User",
          link: "https://vimeo.com/demo_user",
        }),
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/me/videos"),
      (_u, body) => {
        const parsed = body ? (JSON.parse(body) as { upload?: { size?: number } }) : {};
        uploadSize = Number(parsed.upload?.size ?? 0);
        return cannedResponse(200, {
          uri: "/videos/demo_vimeo_video_1",
          name: "Demo video",
          link: "https://vimeo.com/demo_vimeo_video_1",
          upload: {
            status: "in_progress",
            approach: "tus",
            upload_link: "https://files.tus.vimeo.com/demo-upload",
          },
        });
      },
    ),
    rule(
      (u, m) => m === "PATCH" && u.includes("files.tus.vimeo.com/demo-upload"),
      () => cannedResponse(204, ""),
    ),
    rule(
      (u, m) => m === "HEAD" && u.includes("files.tus.vimeo.com/demo-upload"),
      () => cannedResponse(200, "", { "Upload-Offset": String(uploadSize) }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/videos/demo_vimeo_video_1"),
      () =>
        cannedResponse(200, {
          uri: "/videos/demo_vimeo_video_1",
          name: "Demo video",
          stats: { plays: 120 },
          metadata: {
            connections: { likes: { total: 9 }, comments: { total: 2 } },
          },
        }),
    ),
  ];
}

function woocommerceRules(): FixtureRule[] {
  return [
    rule(
      // Single product read (before the list rule — both are GETs on
      // /products, the single one carries an id segment).
      (u, m) => m === "GET" && /\/products\/\d+/.test(u),
      () =>
        cannedResponse(200, {
          id: 101,
          name: "Demo Product",
          permalink: "https://demo.store/product/demo-product/",
          status: "publish",
          total_sales: 0,
          average_rating: "0.00",
          rating_count: 0,
        }),
    ),
    rule(
      (u, m) => m === "GET" && u.includes("/products"),
      () =>
        cannedResponse(200, [
          {
            id: 101,
            name: "Demo Product",
            permalink: "https://demo.store/product/demo-product/",
            status: "publish",
          },
        ]),
    ),
    rule(
      (u, m) => m === "PUT" && /\/products\/\d+/.test(u),
      (_u, body) => {
        const parsed = body ? (JSON.parse(body) as { name?: string }) : {};
        return cannedResponse(200, {
          id: 101,
          name: parsed.name ?? "Demo Product",
          permalink: "https://demo.store/product/demo-product/",
          status: "publish",
          total_sales: 0,
        });
      },
    ),
    rule(
      (u, m) => m === "POST" && u.includes("/products"),
      (_u, body) => {
        const parsed = body ? (JSON.parse(body) as { name?: string }) : {};
        return cannedResponse(201, {
          id: 101,
          name: parsed.name ?? "Demo Product",
          permalink: "https://demo.store/product/demo-product/",
          status: "publish",
          total_sales: 0,
          average_rating: "0.00",
          rating_count: 0,
        });
      },
    ),
  ];
}

const RULES: Record<PlatformId, FixtureRule[]> = {
  facebook: facebookRules(),
  instagram: instagramRules(),
  youtube: youtubeRules(),
  tiktok: tiktokRules(),
  x: xRules(),
  linkedin: linkedinRules(),
  pinterest: pinterestRules(),
  threads: threadsRules(),
  bluesky: blueskyRules(),
  reddit: redditRules(),
  google_business: googleBusinessRules(),
  telegram: telegramRules(),
  tumblr: tumblrRules(),
  vk: vkRules(),
  mastodon: mastodonRules(),
  vimeo: vimeoRules(),
  woocommerce: woocommerceRules(),
  blogger: bloggerRules(),
};

/** A fixture transport for one platform (demo mode only). */
export function createFixtureClient(platform: PlatformId): HttpClient {
  const rules = RULES[platform];
  return async (url, init) => {
    const method = init?.method ?? "GET";
    const bodyText = typeof init?.body === "string" ? init.body : undefined;
    for (const r of rules) {
      const res = r(url, method, bodyText);
      if (res) return res;
    }
    return cannedResponse(404, {
      error: { message: `demo fixture: no recorded response for ${method} ${url}` },
    });
  };
}

export { includes };
