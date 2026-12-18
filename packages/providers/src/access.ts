// Per-provider access metadata (Phase 3, Prompts 3.1–3.3).
//
// This is what the Settings "connect account" UI reads: whether a
// provider needs a paid plan or a platform audit before it can publish
// for real, which scopes it requests, and where the user creates their
// own developer app. No credentials live here — only the public facts
// from each platform's official docs (see docs/API_NOTES.md).

import type { PlatformId, ProviderAccess } from "./types";

export const PROVIDER_ACCESS: Record<PlatformId, ProviderAccess> = {
  facebook: {
    id: "facebook",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "pages_manage_engagement"],
    setupPortal: "Meta for Developers — your own Meta app (developers.facebook.com)",
    gateNote:
      "Needs Meta App Review (pages_manage_posts) for public users; in Development mode it works on Pages your own developer account owns.",
  },
  instagram: {
    id: "instagram",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: [
      "instagram_basic",
      "instagram_content_publish",
      "instagram_manage_comments",
      "pages_show_list",
      "pages_read_engagement",
    ],
    setupPortal: "Meta for Developers — your own Meta app (developers.facebook.com)",
    gateNote:
      "Only Business/Creator accounts linked to a Facebook Page can publish via the API; needs Meta App Review for public users.",
  },
  youtube: {
    id: "youtube",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/youtube.force-ssl",
    ],
    setupPortal: "Google Cloud Console — your own project (console.cloud.google.com)",
    gateNote:
      "Free with your own Google Cloud project. Daily quota: 100 video uploads + 10,000 units for other calls (see the quota meter in Settings).",
  },
  x: {
    id: "x",
    accessLevel: "limited-free",
    requiresPaidOrAudit: true,
    scopes: ["tweet.read", "tweet.write", "users.read", "offline.access", "media.write"],
    setupPortal: "X Developer Portal — your own project/app (developer.x.com)",
    gateNote:
      "Free tier is capped (1,500 posts/month); reads and higher volume need a paid plan. Posting itself works on the free tier.",
  },
  linkedin: {
    id: "linkedin",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["openid", "profile", "w_member_social"],
    setupPortal: "LinkedIn Developer Portal — your own app (developer.linkedin.com)",
    gateNote:
      "Posting as yourself is free (self-serve 'Share on LinkedIn' product). Posting as a company Page needs the vetted Community Management API.",
  },
  tiktok: {
    id: "tiktok",
    accessLevel: "audit-required",
    requiresPaidOrAudit: true,
    scopes: ["video.upload", "video.publish"],
    setupPortal: "TikTok for Developers — your own app (developers.tiktok.com)",
    gateNote:
      "Direct posting needs a Content Posting API audit. Until then, Social Hub sends videos to your TikTok inbox as a draft you finish in the TikTok app — no audit needed.",
  },
  pinterest: {
    id: "pinterest",
    accessLevel: "audit-required",
    requiresPaidOrAudit: true,
    scopes: ["boards:read", "boards:write", "pins:read", "pins:write", "user_accounts:read"],
    setupPortal: "Pinterest Developers — your own app (developers.pinterest.com)",
    gateNote:
      "Free with your own Pinterest business account + app. Trial access: Pins are visible only to you (300 creates/day). Standard access — public Pins — needs a video review of your OAuth flow.",
  },
  threads: {
    id: "threads",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["threads_basic", "threads_content_publish", "threads_manage_insights"],
    setupPortal: "Meta for Developers — your own Meta app, Threads use case (developers.facebook.com)",
    gateNote:
      "Free, same Meta app family as Facebook/Instagram — add the 'Access the Threads API' use case and use the Threads app secret (not the app's main secret). Works in Development mode for testers you add; public use needs App Review. Limit: 250 posts/day, 500 characters/post.",
  },
  bluesky: {
    id: "bluesky",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["app-password (no OAuth scopes)"],
    setupPortal: "Bluesky app — your own account, no developer app (bsky.app)",
    gateNote:
      "Free and open — no developer program, no app review, no OAuth registration. Create an app password in Bluesky Settings (never your main password) and store it as a Worker secret. Limit: 300 characters/post, 4 images/post.",
  },
  reddit: {
    id: "reddit",
    accessLevel: "audit-required",
    requiresPaidOrAudit: true,
    scopes: ["identity", "submit", "read"],
    setupPortal: "Reddit Developer Platform — no new public Data API keys (developers.reddit.com)",
    gateNote:
      "CLOSED to new apps: Reddit stopped accepting new public Data API requests on 31 Oct 2026, and remaining public access ends March 2027. Only an already-approved app (registered by 12 Jan 2027) can still post until then — a new app cannot get a key.",
  },
  google_business: {
    id: "google_business",
    accessLevel: "audit-required",
    requiresPaidOrAudit: true,
    scopes: ["https://www.googleapis.com/auth/business.manage"],
    setupPortal: "Google Cloud Console — your own project, Google Business Profile API access (console.cloud.google.com)",
    gateNote:
      "Free, but Google only shows the Google My Business API in the Cloud console after approving the project's API access request (Basic API Access) — request access first, then connect with business.manage. Posts go to one business location (the first found, or the location you configure); photos must be at public URLs.",
  },
  telegram: {
    id: "telegram",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["bot-token (no OAuth scopes)"],
    setupPortal: "Telegram — your own bot from @BotFather (t.me/BotFather)",
    gateNote:
      "Free and open — no developer program, no app review, no OAuth. Create a bot with @BotFather, make it an admin of your channel with Post messages, and store the bot token + channel @username as Worker secrets. Limit: 4,096 characters/message, captions 1,024, albums of 2–10 items.",
  },
  tumblr: {
    id: "tumblr",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["basic", "write", "offline_access"],
    setupPortal: "Tumblr — your own app (tumblr.com/oauth/apps)",
    gateNote:
      "Free with your own Tumblr app (consumer key/secret) — register at tumblr.com/oauth/apps, no review. OAuth 2.0 with offline_access gives a refresh token. Limit: 250 posts/day per user; posts go to your first blog (or the configured blog).",
  },
  vk: {
    id: "vk",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["wall", "photos", "video", "groups", "offline"],
    setupPortal: "VK — your own app (vk.com/editapp?act=create)",
    gateNote:
      "Free with your own VK app (client id/secret) — register at vk.com/editapp, no review. OAuth 2.0 with the offline scope gives a non-expiring token (no refresh endpoint). Posts go to your own wall or a community you admin (negative owner id); limit 50 wall posts/day.",
  },
  mastodon: {
    id: "mastodon",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["read:accounts", "write:statuses", "write:media"],
    setupPortal: "Your own Mastodon instance — register the app on the instance (no central portal)",
    gateNote:
      "Free and federated — no developer program, no app review, no fee. Register the app on YOUR instance (POST /api/v1/apps), then OAuth with the instance domain. Tokens do not expire. Limit: 500 characters/status (per instance), 4 attachments (4 images, or 1 video — never mixed); native scheduling via scheduled_at.",
  },
  vimeo: {
    id: "vimeo",
    accessLevel: "audit-required",
    requiresPaidOrAudit: true,
    scopes: ["public", "private", "upload", "edit", "stats"],
    setupPortal: "Vimeo Developer — your own app (developer.vimeo.com)",
    gateNote:
      "Free to call, but your app needs Vimeo's upload-access approval before the API accepts uploads (request it in the app settings — approval can take a few days). Uploads use the tus resumable protocol; the video_files scope (direct file links, Professional+ plan) is not requested. Video-only: one video per post, no text/image posts.",
  },
  woocommerce: {
    id: "woocommerce",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["read/write REST API key (Basic auth, no OAuth scopes)"],
    setupPortal: "Your own WooCommerce store — WooCommerce → Settings → Advanced → REST API",
    gateNote:
      "Free — and NOT a social network: this target publishes product announcements to your own WooCommerce store (a new product, or an update when a product id is configured). Needs a Read/Write REST API key (consumer key/secret, Basic auth over HTTPS). No social metrics exist — sales and ratings live in the store dashboard.",
  },
  blogger: {
    id: "blogger",
    accessLevel: "free",
    requiresPaidOrAudit: false,
    scopes: ["https://www.googleapis.com/auth/blogger"],
    setupPortal: "Google Cloud Console — your own project, Blogger API v3 (console.cloud.google.com)",
    gateNote:
      "Free with your own Google Cloud project: enable Blogger API v3 and add the redirect URI to the same OAuth client YouTube uses — no new client needed. Posts go to your first blog (or the configured blog); the post's first line becomes its title.",
  },
};

export function providerAccess(id: PlatformId): ProviderAccess {
  return PROVIDER_ACCESS[id];
}
