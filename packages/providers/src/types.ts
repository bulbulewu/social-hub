// Provider types — extended in Phase 3 (Prompts 3.1–3.3).
//
// Additions are backwards compatible: PublishResult gains an optional
// `draft` flag (TikTok inbox mode) and ProviderError gains an optional
// `quotaBlocked` flag (YouTube quota gate). The SocialProvider contract
// itself is unchanged, so the Phase 2 scheduler keeps working.

export type PlatformId =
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
  | "woocommerce"
  | "blogger";

export const PLATFORM_IDS: PlatformId[] = [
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
  "blogger",
];

export const PLATFORM_NAMES: Record<PlatformId, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  x: "X",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  threads: "Threads",
  bluesky: "Bluesky",
  reddit: "Reddit",
  google_business: "Google Business",
  telegram: "Telegram",
  tumblr: "Tumblr",
  vk: "VK",
  mastodon: "Mastodon",
  vimeo: "Vimeo",
  woocommerce: "WooCommerce",
  blogger: "Blogger",
};

/**
 * Public per-platform text limits (characters). These are the limits the
 * Composer preview cards enforce; they come from each platform's public
 * documentation and may change — the api-watch job (Phase 9) tracks that.
 */
export const PLATFORM_LIMITS: Record<
  PlatformId,
  { text: number; note: string }
> = {
  facebook: { text: 63206, note: "post" },
  instagram: { text: 2200, note: "caption" },
  youtube: { text: 5000, note: "description" },
  tiktok: { text: 2200, note: "caption" },
  x: { text: 280, note: "post" },
  linkedin: { text: 3000, note: "post" },
  pinterest: { text: 800, note: "description" },
  threads: { text: 500, note: "post" },
  bluesky: { text: 300, note: "post" },
  reddit: { text: 40000, note: "selftext" },
  google_business: { text: 1500, note: "post" },
  telegram: { text: 4096, note: "message" },
  tumblr: { text: 5000, note: "post" },
  vk: { text: 16384, note: "post" },
  mastodon: { text: 500, note: "status" },
  vimeo: { text: 5000, note: "description" },
  woocommerce: { text: 5000, note: "description" },
  blogger: { text: 5000, note: "post" },
};

export interface ProviderCapabilities {
  /** Plain text post without media. */
  text: boolean;
  /** Single image post. */
  image: boolean;
  /** Video post. */
  video: boolean;
  /** Multi-image carousel / album. */
  carousel: boolean;
  /** The platform itself can hold a scheduled post (else we publish on time). */
  schedulingNative: boolean;
}

export interface MediaInput {
  /** Storage path or URL of the media. Never a raw token. */
  url: string;
  kind: "image" | "video";
  altText?: string;
}

/**
 * Per-post YouTube privacy choice from the Composer (migration 0008:
 * `posts.youtube_privacy`, NULL = no choice). When set, the Worker
 * publishes with exactly this privacyStatus; when unset, the legacy
 * rule applies (private only when the post is scheduled for the
 * future, else public).
 */
export type YouTubePrivacy = "private" | "unlisted" | "public";

export const YOUTUBE_PRIVACY_VALUES: YouTubePrivacy[] = [
  "private",
  "unlisted",
  "public",
];

export function isYouTubePrivacy(value: unknown): value is YouTubePrivacy {
  return (
    typeof value === "string" &&
    (YOUTUBE_PRIVACY_VALUES as string[]).includes(value)
  );
}

export interface PostInput {
  /** Idempotency key — the post_targets row id. Publishing the same key
   *  twice must never create two posts on the platform. */
  id: string;
  /** The post this target belongs to. */
  postId: string;
  /** Connected account id (social_accounts row id). */
  accountId: string;
  body: string;
  media?: MediaInput[];
  scheduledAt?: string;
  /** YouTube only: the privacy the Composer user chose for this post. */
  youtubePrivacy?: YouTubePrivacy;
}

export type ProviderErrorKind =
  | "rate_limited"
  | "auth"
  | "validation"
  | "transient"
  | "not_supported"
  | "unknown";

export interface ProviderError {
  kind: ProviderErrorKind;
  message: string;
  /** Hint from the platform: wait this long before retrying (ms). */
  retryAfterMs?: number;
  /** True when retrying the same call can never succeed. */
  permanent?: boolean;
  /** True when the failure is a quota gate (YouTube): the user must wait
   *  for the daily quota to reset or raise it — retrying now cannot help. */
  quotaBlocked?: boolean;
}

export interface PublishResult {
  ok: boolean;
  /** Platform-side post id, when published. */
  externalId?: string;
  publishedAt?: string;
  /** Public URL of the published post, when the platform returns one
   *  (Facebook: https://www.facebook.com/{post-id}; Instagram: the
   *  media permalink, best-effort — a failed permalink lookup never
   *  fails the publish). */
  url?: string;
  /** True when the content was handed to the platform as a DRAFT the
   *  creator finishes in the platform's own app (TikTok inbox mode). */
  draft?: boolean;
  error?: ProviderError;
}

export interface ConnectResult {
  ok: boolean;
  accountId?: string;
  displayName?: string;
  error?: ProviderError;
}

/**
 * One direct message (Comment-to-DM, Phase 8).
 * `id` is the idempotency key — the automation run id — so a retry
 * never sends the same DM twice. `accountId` is the sending Page /
 * IG user id; `recipientId` is the sender's Page-scoped id (PSID).
 * Only the Meta adapters (Facebook, Instagram) implement this; other
 * platforms leave it undefined. DMs are only ever sent by the server
 * side (Worker), never from the browser, and only inside the
 * platform's messaging window (enforced by the rule engine in
 * @social-hub/core).
 */
export interface DirectMessageInput {
  id: string;
  accountId: string;
  recipientId: string;
  text: string;
}

export interface DirectMessageResult {
  ok: boolean;
  /** Platform-side message id, when sent. */
  externalId?: string;
  sentAt?: string;
  error?: ProviderError;
}

/**
 * One first comment (Phase C, v0.5.0): posted by the scheduler right
 * after a successful publish, on platforms whose official API allows
 * commenting on your own post. `id` is the idempotency key — the
 * post_targets row id — so a retry never posts the comment twice
 * from the same provider instance; the scheduler additionally claims
 * the target row before calling (exactly-once across runs).
 */
export interface FirstCommentInput {
  id: string;
  /** Platform-side id of the published post (PublishResult.externalId). */
  externalId: string;
  text: string;
}

export interface FirstCommentResult {
  ok: boolean;
  /** Platform-side comment id, when posted. */
  externalId?: string;
  postedAt?: string;
  error?: ProviderError;
}

/**
 * Platforms whose official API supports posting a first comment on
 * your own published post with the permissions this app requests:
 * Facebook (pages_manage_engagement), Instagram
 * (instagram_manage_comments), YouTube (youtube.force-ssl) and
 * LinkedIn (w_member_social). Every other platform is honestly
 * "unsupported" in the UI — the comment text is kept on the post but
 * never silently dropped or faked.
 */
export const FIRST_COMMENT_PLATFORMS: readonly PlatformId[] = [
  "facebook",
  "instagram",
  "youtube",
  "linkedin",
];

export function supportsFirstComment(platform: string): boolean {
  return (FIRST_COMMENT_PLATFORMS as readonly string[]).includes(platform);
}

export interface RefreshResult {
  ok: boolean;
  /** ISO timestamp the (mock) token is valid until. */
  expiresAt?: string;
  error?: ProviderError;
}

export interface ProviderMetrics {
  externalId: string;
  reach: number;
  impressions: number;
  likes: number;
  comments: number;
  shares: number;
  fetchedAt: string;
}

/**
 * One platform adapter. Implementations must be safe to call from the
 * server-side scheduler (Cloudflare Worker): no browser APIs, no secrets
 * read from anywhere except the injected credentials argument.
 */
export interface SocialProvider {
  readonly id: PlatformId;
  readonly capabilities: ProviderCapabilities;

  /** Start (or simulate) connecting an account. Returns a mock account
   *  for MockProvider; real adapters run the platform OAuth flow. */
  connect(): Promise<ConnectResult>;

  /** Refresh the stored access token. */
  refreshToken(): Promise<RefreshResult>;

  /** Publish one post target. Must be idempotent on `post.id`. */
  publish(post: PostInput): Promise<PublishResult>;

  /** Read metrics for a published post. */
  getMetrics(externalId: string): Promise<ProviderMetrics>;

  /**
   * Send one direct message (Comment-to-DM, Phase 8). Optional:
   * only the Meta adapters implement it. Must be idempotent on
   * `dm.id` — a retry returns the original result, never a second DM.
   */
  sendDirectMessage?(dm: DirectMessageInput): Promise<DirectMessageResult>;

  /**
   * Post the first comment on a just-published post (Phase C).
   * Optional: only platforms in FIRST_COMMENT_PLATFORMS implement
   * it. Must be idempotent on `input.id`.
   */
  postFirstComment?(input: FirstCommentInput): Promise<FirstCommentResult>;
}

/** How much access a platform gives a free / unaudited app. */
export type ProviderAccessLevel =
  | "free" // Self-serve, free: connect with your own app/key and publish.
  | "limited-free" // A free tier exists but is capped; full use is paid.
  | "paid" // Publishing needs a paid plan.
  | "audit-required"; // Direct publishing needs a platform audit first.

export interface ProviderAccess {
  id: PlatformId;
  accessLevel: ProviderAccessLevel;
  /** True when the user needs a paid plan or a platform audit before
   *  this provider can publish for real. The UI shows a disabled card
   *  with setup steps instead of failing. */
  requiresPaidOrAudit: boolean;
  /** OAuth scopes / permissions the adapter requests (see docs/API_NOTES.md). */
  scopes: string[];
  /** Where the user creates their own developer app / keys (portal name). */
  setupPortal: string;
  /** Short note on what is gated (shown on the setup card). */
  gateNote: string;
}
