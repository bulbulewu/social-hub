// @social-hub/providers — platform adapters.
//
// Phase 2: SocialProvider interface + MockProvider + registry.
// Phase 3: REAL adapters (Facebook, Instagram, YouTube, X, LinkedIn,
// TikTok) built on each platform's official API. With no credentials
// they run in DEMO mode (recorded fixtures, labelled "ডেমো মোড" in
// the UI); live mode needs the user's own app/key, server-side only.
export { MockProvider, DEFAULT_CAPABILITIES, hash01, validateForProvider } from "./mock";
export type { MockBehavior, MockProviderOptions, PublishAttempt } from "./mock";
export { ProviderRegistry, createDefaultRegistry, createRealRegistry } from "./registry";
export type { RealRegistryOptions } from "./registry";
export {
  PLATFORM_IDS,
  PLATFORM_NAMES,
  PLATFORM_LIMITS,
  YOUTUBE_PRIVACY_VALUES,
  isYouTubePrivacy,
  FIRST_COMMENT_PLATFORMS,
  supportsFirstComment,
} from "./types";
export type {
  PlatformId,
  ProviderCapabilities,
  MediaInput,
  PostInput,
  YouTubePrivacy,
  ProviderErrorKind,
  ProviderError,
  PublishResult,
  ConnectResult,
  RefreshResult,
  ProviderMetrics,
  DirectMessageInput,
  DirectMessageResult,
  FirstCommentInput,
  FirstCommentResult,
  ProviderAccess,
  ProviderAccessLevel,
  SocialProvider,
} from "./types";
export { PROVIDER_ACCESS, providerAccess } from "./access";
// Phase 11: per-platform metrics availability (live-capable vs
// not_available vs never/Reddit) — see ./metrics.ts.
export {
  METRIC_FIELDS,
  METRICS_LIVE_CAPABLE_PLATFORMS,
  METRICS_UNAVAILABLE_PLATFORMS,
  isMetricsLiveCapable,
  metricFieldsFor,
  metricsAvailability,
  unavailableMetricFields,
} from "./metrics";
export type {
  MetricField,
  MetricsAvailability,
  MetricsAvailabilityStatus,
} from "./metrics";
export { FacebookProvider, GRAPH_VERSION, GRAPH_HOST, GRAPH_VIDEO_HOST } from "./facebook";
export { InstagramProvider } from "./instagram";
export {
  YouTubeProvider,
  YouTubeQuotaTracker,
  YOUTUBE_DAILY_UPLOAD_LIMIT,
  YOUTUBE_DAILY_UNIT_LIMIT,
  YOUTUBE_UPLOAD_COST_UNITS,
  YOUTUBE_THUMBNAIL_COST_UNITS,
  YOUTUBE_QUOTA_BLOCK_AT,
  YT_ANALYTICS_SCOPE,
  YT_FORCE_SSL_SCOPE,
  todayKey,
} from "./youtube";
export type { YouTubeQuotaState, YouTubeProviderOptions } from "./youtube";
// v0.2.7: YouTube Analytics API (Growth section) — watch hours +
// per-video 28-day stats. 403 (token lacks the analytics scope)
// degrades to null/empty, never throws.
export {
  YouTubeAnalyticsClient,
  YT_ANALYTICS_MAX_VIDEOS_PER_CALL,
} from "./youtubeAnalytics";
export type {
  YouTubeAnalyticsClientOptions,
  YouTubeVideoStats28d,
} from "./youtubeAnalytics";
export { XProvider } from "./x";
export { LinkedInProvider } from "./linkedin";
export { TikTokProvider } from "./tiktok";
export type { TikTokProviderOptions } from "./tiktok";
export { PinterestProvider, buildMultipartBody, sumPinAnalytics } from "./pinterest";
export type { PinterestProviderOptions } from "./pinterest";
export {
  PINTEREST_API_BASE,
  PINTEREST_OAUTH_URL,
  PINTEREST_SCOPES,
  PINTEREST_TITLE_LIMIT,
  PINTEREST_DESCRIPTION_LIMIT,
  PINTEREST_CAROUSEL_MIN,
  PINTEREST_CAROUSEL_MAX,
} from "./pinterest";
export { ThreadsProvider, parseThreadsInsights } from "./threads";
export {
  THREADS_API_BASE,
  THREADS_OAUTH_URL,
  THREADS_SCOPES,
  THREADS_TEXT_LIMIT,
  THREADS_CAROUSEL_MAX,
} from "./threads";
export { BlueskyProvider } from "./bluesky";
export type { BlueskyProviderOptions } from "./bluesky";
export {
  BLUESKY_DEFAULT_HOST,
  BLUESKY_TEXT_LIMIT,
  BLUESKY_IMAGE_MAX,
  BLUESKY_IMAGE_MAX_BYTES,
} from "./bluesky";
export { RedditProvider } from "./reddit";
export type { RedditProviderOptions } from "./reddit";
export {
  REDDIT_API_BASE,
  REDDIT_TOKEN_URL,
  REDDIT_OAUTH_URL,
  REDDIT_SCOPES,
  REDDIT_TITLE_LIMIT,
  REDDIT_TEXT_LIMIT,
  REDDIT_DEFAULT_USER_AGENT,
} from "./reddit";
export { GoogleBusinessProvider } from "./googleBusiness";
export type { GoogleBusinessProviderOptions } from "./googleBusiness";
export {
  GBP_API_BASE,
  GBP_ACCOUNT_MGMT_BASE,
  GBP_BUSINESS_INFO_BASE,
  GBP_OAUTH_URL,
  GBP_TOKEN_URL,
  GBP_SCOPES,
  GBP_TEXT_LIMIT,
} from "./googleBusiness";
export { TelegramProvider } from "./telegram";
export type { TelegramProviderOptions } from "./telegram";
export {
  TELEGRAM_API_BASE,
  TELEGRAM_TEXT_LIMIT,
  TELEGRAM_CAPTION_LIMIT,
  TELEGRAM_MEDIA_GROUP_MIN,
  TELEGRAM_MEDIA_GROUP_MAX,
} from "./telegram";
export { TumblrProvider, buildTumblrMultipartBody, tumblrMediaType } from "./tumblr";
export type { TumblrProviderOptions } from "./tumblr";
export {
  TUMBLR_API_BASE,
  TUMBLR_OAUTH_URL,
  TUMBLR_TOKEN_URL,
  TUMBLR_SCOPES,
  TUMBLR_TEXT_LIMIT,
  TUMBLR_USER_AGENT,
} from "./tumblr";
export { VkProvider, buildVkUploadBody } from "./vk";
export type { VkProviderOptions } from "./vk";
export {
  VK_API_BASE,
  VK_OAUTH_URL,
  VK_TOKEN_URL,
  VK_API_VERSION,
  VK_SCOPES,
  VK_TEXT_LIMIT,
  VK_WALL_POSTS_PER_DAY,
} from "./vk";
export { MastodonProvider, buildMastodonMediaBody } from "./mastodon";
export type { MastodonProviderOptions } from "./mastodon";
export {
  MASTODON_SCOPES,
  MASTODON_TEXT_LIMIT,
  MASTODON_MEDIA_MAX,
} from "./mastodon";
export { VimeoProvider } from "./vimeo";
export type { VimeoProviderOptions } from "./vimeo";
export {
  VIMEO_API_BASE,
  VIMEO_OAUTH_URL,
  VIMEO_TOKEN_URL,
  VIMEO_SCOPES,
  VIMEO_ACCEPT,
  VIMEO_DESCRIPTION_LIMIT,
} from "./vimeo";
export { WooCommerceProvider } from "./woocommerce";
export type { WooCommerceProviderOptions } from "./woocommerce";
export { BloggerSocialProvider } from "./blogger";
export type { BloggerSocialProviderOptions } from "./blogger";
export {
  BLOGGER_API_BASE,
  BLOGGER_OAUTH_URL,
  BLOGGER_TOKEN_URL,
  BLOGGER_SCOPES,
  BLOGGER_TEXT_LIMIT,
} from "./blogger";
export {
  WOOCOMMERCE_API_PATH,
  WOOCOMMERCE_TEXT_LIMIT,
} from "./woocommerce";
export { BaseProvider, HttpFailure } from "./base";
export type { BaseProviderOptions, ProviderCredentials } from "./base";
export {
  fetchHttpClient,
  cannedResponse,
  createRecordingClient,
  errorMessageFromBody,
} from "./http";
export type { HttpClient, HttpResponse, HttpRequestInit, RecordedRequest, RecordingClient } from "./http";
export { createFixtureClient } from "./fixtures";
export { WordPressProvider, BloggerProvider, MediumExport } from "./blog";
export type { BlogArticle, BlogPublishResult, BlogProviderOptions } from "./blog";
