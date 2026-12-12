# API Notes — platform adapters (Phase 3)

> **Status: DEMO/MOCK.** No Meta app, no Google Cloud client, no
> X/LinkedIn/TikTok credentials exist. Every real adapter runs in
> demo mode (recorded fixtures in `packages/providers/src/fixtures.ts`,
> labelled "ডেমো মোড" in the UI) until the user supplies their own
> app/keys. **Nothing here is a real app id, secret, key or token.**
> Tokens are stored ONLY server-side (Supabase encrypted token ref /
> Cloudflare Worker secret) and the client only ever calls the Worker
> route `/api/publish`. Never put a secret in code or in `.env` that
> ships to the client — Worker secrets only (`wrangler secret put`).
>
> Official docs were consulted via web search on 2026-11-28 before
> writing each adapter (AGENTS.md rule 5). API versions change; the
> api-watch job (Phase 9) tracks them. Sources consulted are listed
> per platform below.
>
> ## Doc re-check — live-connect build (2026-12-02)
>
> Every Phase 10 adapter's authorize + token + profile endpoints were
> re-checked against the CURRENT official docs before the connect
> flows go live (branch `connect-docs-fixes`). "Matches" means the
> adapter already used exactly what the current docs say — no code
> changed. No live calls were made; all verification is mocked tests.
>
> | Platform | Official doc checked | Verdict |
> | --- | --- | --- |
> | Telegram | https://core.telegram.org/bots/api (Bot API 10.5, 22 Nov 2026) | Matches — `api.telegram.org/bot<token>/METHOD`, `getMe`/`sendMessage`/`sendPhoto`/`sendVideo`/`sendMediaGroup`, envelope `{ok, result}`. No change. |
> | Bluesky | https://atproto.com/blog/create-post + https://atproto.blue/guides/authentication/ | **FIXED** — adapter assumed a ~2h access-JWT life; the official guide says it "expires after a few minutes". Adapter now trusts a token ≤2 min after issue, refreshes a stale session before connect/publish, and refreshes once + retries once on a 401. (The SDK docs say "about two hours" — the two official sources disagree, so no fixed lifetime is trusted.) |
> | Tumblr | https://raw.githubusercontent.com/tumblr/docs/master/api.md (official docs source: github.com/tumblr/docs) | Matches — authorize `www.tumblr.com/oauth2/authorize`, token `api.tumblr.com/v2/oauth2/token`, `expires_in` 2520 (42 min) in the docs' example, refresh rotation. One alignment: the missing-`expires_in` fallback is now 2520s (was 3600s). |
> | Pinterest | https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/ | Matches — authorize `www.pinterest.com/oauth/`, token `POST api.pinterest.com/v5/oauth/token` (Basic auth), access 30 days, continuous refresh 60 days (refreshable indefinitely). Trial vs Standard unchanged. No change. |
> | Mastodon | https://docs.joinmastodon.org/client/authorized/ | Matches — `POST /api/v1/apps`, `GET /oauth/authorize`, `POST /oauth/token`, `GET /api/v1/accounts/verify_credentials`, `POST /api/v1/statuses`, `POST /api/v2/media`; tokens do not expire. No change. |
> | VK | https://vk.com/dev + https://dev.vk.com (methods reference; vk.com/dev was not directly fetchable from this VM, verified via VK's own SDK docs) | Matches — authorize `oauth.vk.com/authorize`, token `oauth.vk.com/access_token`, `api.vk.com/method/{method}` with `v=5.199`, `wall.post`, 50 posts/day, `offline` scope = non-expiring token. No change. |
> | Vimeo | https://developer.vimeo.com/api/authentication + https://help.vimeo.com/hc/en-us/articles/12427803706001-How-to-request-API-upload-access | Matches — authorize `api.vimeo.com/oauth/authorize`, token `POST api.vimeo.com/oauth/access_token` (Basic auth), Accept `application/vnd.vimeo.*+json;version=3.4`, tus upload, tokens do not expire, upload-access approval up to 5 business days. No change. |
> | Google Business | https://developers.google.com/my-business/reference/rest/v4/accounts.locations.localPosts (official URLs in the GBP section below; re-checked via current 2026 guides against them) | Matches — v4 `localPosts`, Account Management v1 `accounts`, Business Information v1 `locations` (`readMask` required), scope `business.manage`, verified listing 60+ days + Basic API Access approval, 300 QPM. No change. |
> | Threads | https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions (updated 2026-08-12) | **FIXED** — authorize host was `threads.net`, current docs use `threads.com/oauth/authorize`; token endpoints moved to `graph.threads.com` (`/oauth/access_token`, `/access_token`, `/refresh_access_token`). API host `graph.threads.net/v1.0` kept — the official overview says both hosts work. |
> | WooCommerce | https://developer.woocommerce.com/docs/apis/rest-api/v3/products/ | Matches — `{store}/wp-json/wc/v3/products` (GET list / POST create / PUT update), HTTP Basic with consumer key/secret, no OAuth. No change. |
> | Reddit | — | SKIPPED entirely (no new public Data API access since 2026-10-31; see the Reddit section below). |

## What the user must supply (per provider)

| Provider | User supplies (own developer app) | Gate |
| --- | --- | --- |
| Facebook | Meta app id + secret; Page long-lived token (from `GET /me/accounts`) | `pages_manage_posts` needs Meta App Review for public users; Development mode works on the developer's own Pages |
| Instagram | Same Meta app; IG Professional account linked to a Facebook Page | Business/Creator account only; App Review for public users |
| YouTube | Google Cloud project + OAuth Client ID/Secret, `youtube.upload` scope | Free; daily quota 100 uploads + 10,000 units (see quota below) |
| X | X Developer app Client ID (OAuth 2.0 PKCE) | Free tier 1,500 posts/month; reads + volume need a paid plan |
| LinkedIn | LinkedIn app Client ID/Secret | Free as a member (`w_member_social`); company Pages need vetted Community Management API |
| TikTok | TikTok app client key/secret | Direct Post needs a Content Posting API audit; inbox drafts need no audit |
| Pinterest | Pinterest business account + own app (app id/secret) | Trial access: Pins visible only to you; Standard access (public Pins) needs a video review |
| Threads | Meta app with the "Access the Threads API" use case | Free; App Review for public users, Development mode works for testers |
| Bluesky | Own Bluesky account + app password (no developer app) | Free; no review, no OAuth registration for your own account |
| Reddit | Reddit app client id/secret (ONLY if already approved) | NEW public Data API access closed 31 Oct 2026; ends March 2027 |
| Google Business | Google Cloud project + OAuth Client ID/Secret, `business.manage` scope | Free, but Google must approve the project's API access request first (Basic API Access); no per-post metrics endpoint |
| Telegram | Bot token from @BotFather + channel/chat id (no OAuth, no developer app) | Free; no review — bot must be admin of the channel with Post messages; no post-metrics endpoint |
| Tumblr | Tumblr app consumer key/secret (OAuth 2.0) | Free; no review — register at tumblr.com/oauth/apps; 250 posts/day/user |
| VK | VK app client id/secret (OAuth 2.0) | Free; no review — create an app at vk.com/editapp; offline scope = non-expiring token; 50 wall posts/day |
| Mastodon | App registered on YOUR instance (client id/secret) + instance domain | Free; no review, no fee — every instance is its own API host; tokens do not expire; 500 chars/status, 4 attachments |
| Vimeo | Vimeo app client id/secret (OAuth 2.0) | Free to call, but upload access needs Vimeo's approval first; video-only, tus resumable upload |
| WooCommerce | Store URL + Read/Write REST API key (consumer key/secret) | Free; no review — keys from the store admin; NOT a social network, publishes product announcements; no social metrics |

## Settings connect flow — web side (2026-12-02)

The 10 Phase 10 platforms now have a Settings connect flow (Reddit
deliberately has none — no new Data API keys are possible). Web side
only: the Worker exchange/verify endpoints are built separately, to
this contract.

- **OAuth** (Tumblr, Pinterest, VK, Vimeo, Google Business, Threads, X):
  Settings shows a Connect button (same tab) when the public client id
  is configured as a `VITE_` env var
  (`VITE_TUMBLR_CLIENT_ID`, `VITE_PINTEREST_CLIENT_ID`,
  `VITE_VK_CLIENT_ID`, `VITE_VIMEO_CLIENT_ID`,
  `VITE_GOOGLE_BUSINESS_CLIENT_ID`, `VITE_THREADS_CLIENT_ID`,
  `VITE_X_CLIENT_ID`; the secret stays a Worker secret under the plain
  name). The authorize URL comes from each adapter's `beginOAuth(redirectUri, workspaceId)`;
  redirect URI `https://social-hub-murex-psi.vercel.app/auth/<platform>/callback`
  (generic callback page `apps/web/src/pages/OAuthCallback.tsx`, routes
  in `App.tsx`; the Vercel catch-all rewrite already serves it).
  The page POSTs `{code, workspaceId}` + the Supabase JWT to
  `POST {SCHEDULER_WORKER_URL}/oauth/<platform>/callback`; the Worker
  answers `{ok:true, accountName}` or `{ok:false, error, code}`.
  X additionally POSTs the PKCE `codeVerifier` (generated in the web
  app at authorize time, kept in sessionStorage until the callback).
- **Token verify** (Telegram, Bluesky, Mastodon, WooCommerce, Vimeo
  via a personal access token): Settings shows a credential form
  (`apps/web/src/components/TokenConnectForm.tsx`); the typed values
  are POSTed as `{workspaceId, credentials:{...}}` + JWT to
  `POST {SCHEDULER_WORKER_URL}/oauth/<platform>/verify` and are never
  stored in the browser. Field names: telegram
  `{botToken, chatId}`; bluesky `{handle, appPassword}`; mastodon
  `{instance, accessToken}`; woocommerce
  `{storeUrl, consumerKey, consumerSecret, productId?}`; vimeo
  `{personalAccessToken}`. The Worker answers
  `{ok:true, displayName}` or `{ok:false, error}`.
- **Not live-verified:** no real client id or credential exists yet,
  so every authorize URL / exchange / verify is covered only by mocked
  tests (`apps/web/src/lib/platformConnect.test.ts`); the Worker side
  of the contract is still being built.

## Facebook — Meta Graph API v26.0

- Hosts: `graph.facebook.com/v26.0`, videos `graph-video.facebook.com/v26.0`, Reels upload `rupload.facebook.com`.
- Endpoints: `POST /{page-id}/feed` (text/link; `published=false` + `scheduled_publish_time` Unix seconds for scheduling), `POST /{page-id}/photos` (single image; multi-photo = upload each `published:false` then attach to one `/feed` post), `POST /{page-id}/videos` (video), `POST /{page-id}/video_reels` (`upload_phase=start` → upload → `upload_phase=finish`).
- Permissions and why:
  - `pages_show_list` — list the Pages the user manages so they can pick one.
  - `pages_read_engagement` — read Page content/engagement (dependency of `pages_manage_posts`; also reads back the post just created).
  - `pages_manage_posts` — create/edit/delete Page posts. Needs Advanced Access + App Review for public users.
  - `pages_messaging` (Phase 8, Comment-to-DM) — send a private reply / DM from the Page (`POST /{page-id}/messages`, `messaging_type=RESPONSE`, inside the 24-hour window or as a private reply to a comment). Needs App Review for public users; webhooks (`feed`, `messages`) deliver the incoming comments.
- Tokens: short-lived user token → long-lived exchange (`GET /oauth/access_token?grant_type=fb_exchange_token`, 60 days) → Page token via `GET /me/accounts` (a Page token derived from a long-lived user token does not expire). Expired/unrefreshable token → `needsReconnect` / "reconnect needed" auth error.
- Sources: Meta Graph API posting guides, 2026 (bundle.social "Facebook Posting API"; postproxy.dev "Facebook Graph API Posting: Developer Guide"; outstand.so "Facebook API Guide 2026").

## Instagram — Instagram Graph API (Unified Login / Facebook Login family), v26.0

- Host: `graph.facebook.com/v26.0`. Meta no longer offers "API setup with Instagram login" for newer apps (verified 2026-12-12): the app's token is a Business Integration System User Access Token from the Unified Login setup (never expires), called on `graph.facebook.com` with the explicit IG professional account id, permissions `instagram_basic` / `instagram_content_publish`. (The retired Instagram Login path used `graph.instagram.com` with `instagram_business_basic` / `instagram_business_content_publish` — same container flow. On `graph.facebook.com` the IG User node has no `account_type` field; professional status is proven by the Page's `instagram_business_account` link.)
- Publishing is always container → poll → publish:
  1. `POST /{ig-user-id}/media` (`image_url` | `video_url` + `media_type=REELS`, `caption`; carousel children `is_carousel_item=true`, parent `media_type=CAROUSEL`).
  2. `GET /{container-id}?fields=status_code` until `FINISHED` (Meta guidance: ~once a minute, up to ~5 min; `ERROR`/`EXPIRED` are terminal).
  3. `POST /{ig-user-id}/media_publish` with `creation_id`.
- Permissions and why:
  - `instagram_basic` — read the connected IG account id/profile.
  - `instagram_content_publish` — create containers and publish posts.
  - `instagram_manage_messages` (Phase 8, Comment-to-DM) — send a DM from the IG professional account (`POST /{ig-user-id}/messages`). Needs App Review for public users.
  - `pages_show_list`, `pages_read_engagement` — find the Facebook Page linked to the IG account.
- Limits: Professional (Business/Creator) accounts only; 50 API-published posts per rolling 24h (read live via `GET /{ig-user-id}/content_publishing_limit`); no native scheduling — the Social Hub scheduler publishes at the due time instead.
- Sources: Meta Instagram content-publishing docs via 2026 guides (shotstack.io "How to automate Instagram posts with AI video"; reelspan.com "Instagram Reels API: how to publish Reels in 2026"; outstand.so "Instagram API").

## YouTube — YouTube Data API v3

- Upload (only method that creates a video): `POST /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status` → `Location` header = session URI → `PUT` bytes with `Content-Range` (resumable after a drop). Metadata: `snippet{title, description, tags[], categoryId}`, `status{privacyStatus, publishAt, selfDeclaredMadeForKids}`.
- Scheduling: `privacyStatus=private` + `publishAt` (ISO 8601); YouTube flips it public at that time.
- Shorts: vertical clip up to 3 minutes; YouTube classifies it as a Short (title conventionally carries `#Shorts`).
- Thumbnail: `POST /youtube/v3/thumbnails/set?videoId=…` (50 units).
- Metrics: `GET /youtube/v3/videos?part=statistics&id=…` (1 unit). Account: `GET /youtube/v3/channels?part=snippet&mine=true`.
- Scope: `https://www.googleapis.com/auth/youtube.upload` (an API key cannot upload).
- **Channel verification trap (2026-12-01):** `GET /youtube/v3/channels?part=snippet&mine=true` does NOT return 200 with empty `items` when the Google account has no YouTube channel — Google answers **401 `youtubeSignupRequired`** ("the user has a Google Account but does not have a YouTube channel", per developers.google.com/youtube/v3/docs/errors). The old callback code discarded the error body and showed the generic "could not verify the YouTube channel" for every failure. Fix: the Worker now reads the error `reason` and returns a stable `code` (`no_youtube_channel` for `youtubeSignupRequired` — also used when `items` is empty; `channel_verify_failed` with the HTTP status + reason for anything else), and the web app maps `no_youtube_channel` to a clear Bengali message ("এই Google অ্যাকাউন্টে YouTube চ্যানেল নেই…") telling the user to create a channel at youtube.com first or connect an account that has one.
- OAuth connect flow (2026-11-30, end-to-end): Settings → "Connect YouTube" opens `https://accounts.google.com/o/oauth2/v2/auth` with `client_id` (the user's own GCP OAuth client, `VITE_YOUTUBE_CLIENT_ID`), `redirect_uri=https://social-hub-murex-psi.vercel.app/auth/youtube/callback`, `scope=youtube.upload`, `response_type=code`, `access_type=offline`, `prompt=consent` (forces a refresh token). The web app POSTs the `?code=` to the scheduler Worker (`POST /oauth/youtube/callback`) with the user's Supabase JWT; the Worker verifies the JWT + workspace membership, exchanges the code at `https://oauth2.googleapis.com/token` (form-encoded `grant_type=authorization_code`), verifies the channel, and stores the refresh token in `youtube_oauth_tokens` (migration 0006: RLS on, no policies — service role only). At publish time the scheduler refreshes the access token with the `refresh_token` grant (also form-encoded) and publishes via the resumable flow. Refresh tokens never reach the browser; `social_accounts` holds only the reference `youtube_oauth_tokens:<id>`.
- Quota (Google revision history, June 2026 — the old "1,600 units/upload" figure is obsolete):
  - `videos.insert`: its own bucket, **100 calls/day, 1 unit each**.
  - All other calls share **10,000 units/day** (`thumbnails.set` = 50, `videos.list` = 1).
  - Resets at midnight Pacific Time. The app blocks uploads when the upload bucket is exhausted or ≥90% of the shared budget is used (`YouTubeQuotaTracker`, Bangla message in Settings).
- Sources: Google YouTube Data API v3 docs via 2026 guides (rizamo.com "YouTube Data API: upload videos from a server (2026 rules)"; social-sdk.dev "YouTube Upload API: quota, resumable uploads"; renderly.video "YouTube API Upload Limit: 100 Videos a Day, Not 6").

## X — X API v2

- Endpoints: `POST /2/tweets` (`{text, media_ids?}`), `POST /2/media/upload` (INIT / APPEND / FINALIZE), `GET /2/users/me`, `POST /2/oauth2/token` (code exchange / refresh).
- Auth: OAuth 2.0 Authorization Code with PKCE; access tokens expire (~2h) and refresh via `offline.access`.
- **Live connect (wired 2026-12-04):** the web app generates the PKCE pair at authorize time (`generatePkcePair` in `apps/web/src/lib/platformConnect.ts` — verifier in sessionStorage, S256 challenge in the authorize URL) and the callback page sends the verifier with the code to the scheduler Worker, which exchanges it at `POST /2/oauth2/token` with HTTP Basic auth (`client_id:client_secret`, confidential Web App client) and verifies `GET /2/users/me`. Refresh also uses Basic auth and rotates both tokens (persisted by the scheduler). Worker secrets: `X_CLIENT_ID` / `X_CLIENT_SECRET`; web env: `VITE_X_CLIENT_ID`.
- Scopes and why: `tweet.read` (required alongside write), `tweet.write` (create posts), `users.read` (resolve the account), `offline.access` (refresh tokens), `media.write` (v2 media upload — accounts connected without it must re-authorize).
- Limits: free tier 1,500 posts/month (50/day); reads are very limited — treat X as **limited-free**. Character limit is 280 on free/Basic accounts (25,000 on Premium/+). No native scheduling — the scheduler publishes at the due time.
- Honest limit in this build: live media upload fetches the bytes from the media URL server-side and runs the chunked INIT/APPEND/FINALIZE flow; if the media URL is not reachable server-side, publish fails with a clear error instead of silently posting text-only.
- Sources: X API v2 docs via 2026 guides (autotweet.io "Twitter/X API in 2026"; bundle.social "X API: How to Post a Tweet"; openaisuite/skillzs "connector-x").

## LinkedIn — Posts API

- Current endpoint: `POST https://api.linkedin.com/rest/posts` (replaces legacy `POST /v2/ugcPosts`). Every call needs `Linkedin-Version: 202611` and `X-Restli-Protocol-Version: 2.0.0`. Success is HTTP 201 with the post URN in the `x-restli-id` header.
- Body: `{author: "urn:li:person:{id}", commentary, lifecycleState: "PUBLISHED", visibility: "PUBLIC", distribution: {feedDistribution: "MAIN_FEED"}}`.
- Image: `POST /rest/images?action=initializeUpload` → PUT bytes to the returned `uploadUrl` → reference the image URN in `content.media`. (Video uses the separate Videos API register/upload flow — text + image only in this build.)
- Scopes and why: `w_member_social` (post as the authenticated member; granted by the self-serve "Share on LinkedIn" product), `openid` + `profile` (resolve the author URN from userinfo `sub`). Posting as a company Page needs `w_organization_social` (vetted Community Management API) + an eligible Page role — not implemented; the adapter posts as the member.
- Metrics: reading a member's own posts needs `r_member_social`, which LinkedIn has closed to new requests — `getMetrics()` returns zeros rather than inventing numbers. No native scheduling.
- Sources: LinkedIn "Share on LinkedIn" docs (learn.microsoft.com) and Posts API guides, 2026 (social-sdk.dev "LinkedIn Posts API: cost, access, and scopes"; bundle.social "LinkedIn API: Post to Profiles and Pages").

## TikTok — Content Posting API

- Endpoints: `POST /v2/post/publish/inbox/video/init/` (draft/inbox), `POST /v2/post/publish/video/init/` (Direct Post), `POST /v2/post/publish/status/fetch/` (status), `GET /v2/user/info/?fields=open_id,display_name` (creator info — the v2 user-info endpoint is GET-only with `fields` as a query param; POST returns 404, fixed 2026-12-04). Transfer: `FILE_UPLOAD` only — init takes `source_info: {source: "FILE_UPLOAD", video_size, chunk_size, total_chunk_count}` and returns `publish_id` + `upload_url`; the bytes go up in sequential `PUT {upload_url}` chunks (`Content-Range: bytes {first}-{last}/{total}`, 10 MB chunks, `total_chunk_count = floor(video_size / chunk_size)`, final chunk carries trailing bytes; 206 per chunk, 201 on the last). `PULL_FROM_URL` is NOT used: TikTok only pulls from a domain/URL prefix the app has verified ownership of, and the app's media lives on Supabase Storage, which can never be a verified TikTok property — every PULL_FROM_URL publish failed with 403 `url_ownership_unverified` (found 2026-12-04; FILE_UPLOAD fix the same day). Media Transfer Guide: developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide.
- Login Kit OAuth (wired live 2026-12-04, mirroring X): authorize `GET https://www.tiktok.com/v2/auth/authorize/` (`client_key`, `response_type=code`, `scope`, `redirect_uri`, `state`, `code_challenge` + `code_challenge_method=S256` — PKCE required for the web app; the verifier is generated in the web app and sent to the scheduler Worker with the code). Token exchange + refresh: `POST https://open.tiktokapis.com/v2/oauth/token/` (form-encoded: `client_key`, `client_secret` **in the body, NOT HTTP Basic auth**, `grant_type=authorization_code` / `refresh_token`, `code` / `refresh_token`, `redirect_uri`, `code_verifier`). Access token 24h; refresh rotates both tokens — store the new one. Account verify: `GET /v2/user/info/?fields=open_id,display_name` (Bearer <redacted> — the same call the adapter uses).
- Modes:
  - **Inbox (draft, default):** scope `video.upload`, **no audit needed**. The video lands in the creator's TikTok inbox as a draft; the creator finishes it in the TikTok app. Max 5 pending shares per creator per 24h. `publish()` returns `draft: true`.
  - **Direct Post:** scope `video.publish` **and a passed audit**. Until audited, TikTok forces every Direct Post to `SELF_ONLY` (private), requires the account itself to be private, and caps the app at 5 distinct creators per 24h. The adapter refuses Direct Post while `audited: false` — it never publishes a private surprise post.
- Metrics: the Content Posting API has no post-metrics endpoint — `getMetrics()` returns zeros.
- Sources: TikTok Content Posting API / Content Sharing Guidelines via 2026 guides (outstand.so "TikTok API Audit" + "TikTok Direct Post Audit Guide"; rizamo.com "TikTok API without your own app audit"; reelspan.com "TikTok Content Posting API audit").

## Pinterest — Pinterest API v5

- Host: `https://api.pinterest.com/v5`. OAuth authorize: `https://www.pinterest.com/oauth/` (`client_id`, `redirect_uri`, `response_type=code`, `scope`, `state`).
- Token exchange + refresh: `POST /v5/oauth/token`, form-encoded, HTTP Basic auth (`app_id:app_secret`) — `grant_type=authorization_code` / `refresh_token`. Access token 30 days; refresh token 60 days, continuous (each refresh rotates it — store the new one).
- Endpoints: `GET /v5/user_account` (who am I), `GET /v5/boards?page_size=25` (list boards — every Pin needs a `board_id`; the adapter uses the first board by default, or the configured board), `POST /v5/pins` (`board_id`, `title` ≤100, `description` ≤800, `link` ≤2048, `alt_text` ≤500, `media_source`).
- `media_source` shapes: `image_url` `{url}` (one image), `multiple_image_urls` `{items: [{url}, …]}` (carousel, 2–5 images, same aspect ratio), `video_id` `{media_id, cover_image_url | cover_image_key_frame_time}` (video).
- Video Pins (4 steps): `POST /v5/media {media_type: "video"}` → `{media_id, upload_url, upload_parameters}` → multipart POST of the file + all `upload_parameters` to `upload_url` → poll `GET /v5/media/{media_id}` until `status: "succeeded"` → `POST /v5/pins` with `source_type: "video_id"`.
- Metrics: `GET /v5/pins/{pin_id}/analytics?start_date&end_date&metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK` (window ≤90 days; `all.summary_metrics` / `daily_metrics`). Pinterest has no "likes" — saves are reported as likes; comments/shares are 0 (no endpoint).
- Scopes and why: `boards:read` (list boards), `boards:write` (create Pins needs it), `pins:read` (read/analytics), `pins:write` (create Pins), `user_accounts:read` (resolve the account). Creating a Pin needs all four board/pin scopes, not just `pins:write`.
- Limits: Trial access — Pins visible only to the app owner, 1,000 requests/day, 300 Pin/board creates/day. Standard access — public Pins, 100 writes/min/user; granted after a video review of the OAuth flow + live integration (required even for a personal tool).
- **No native scheduling:** the OpenAPI spec (v5.28.0) has NO `publish_at` field on Create Pin — a Pin publishes the moment it is created. Some third-party guides claim `publish_at` exists; the spec and the majority of 2026 guides say it does not, so the adapter never sends one — the Social Hub scheduler publishes at the due time instead.
- Sources: official docs https://developer.pinterest.com/docs/work-with-organic-content-and-users/create-boards-and-pins/ and https://developers.pinterest.com/docs/api/v5/pins-analytics (fetched 2026-12-02), plus auth https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/ (fetched 2026-12-02 — authorize host, Basic-auth token endpoint, 30-day access / 60-day continuous refresh all match the adapter), plus OpenAPI-verified 2026 guides (socialhelper.app, socialync.io, bundle.social, postzen.dev — all checked against the v5 OpenAPI spec).

## Threads — Threads API v1.0

- Host: `https://graph.threads.net/v1.0` (also `graph.threads.com` — the official overview says both work; the current docs' examples use `graph.threads.com`). Same Meta app family as Facebook/Instagram, but the app needs the "Access the Threads API" use case and its own Threads app secret (not the app's main secret). Since Sept 2025 no Instagram account link is required.
- Publishing is always container → poll → publish (like Instagram):
  1. `POST /v1.0/me/threads` — create a container (`media_type` TEXT | IMAGE | VIDEO | CAROUSEL, `text`, `image_url` | `video_url`; carousel children first with `is_carousel_item=true`, then a parent CAROUSEL container with `children=[…]`).
  2. `GET /v1.0/{container-id}?fields=status` — poll until `FINISHED` (media needs ~30s processing; TEXT posts publish without waiting).
  3. `POST /v1.0/me/threads_publish` with `creation_id` — publish. Returns the media id.
- Account: `GET /v1.0/me?fields=id,username`. Quota: `GET /v1.0/{threads-user-id}/threads_publishing_limit` (250 API-published posts per profile per 24h).
- Metrics: `GET /v1.0/{media-id}/insights?metric=views,likes,replies,reposts,quotes,shares` → `{data: [{name, values: [{value}]}]}`. Views are total impressions (not unique reach); reposts are reported as shares; quotes have no field.
- OAuth (**verified 2026-12-02** against Meta's "Get Access Tokens" guide, https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions, updated 2026-08-12): authorize at `https://threads.com/oauth/authorize` (`client_id`, `redirect_uri`, `scope`, `response_type=code`) — **NOT** `threads.net`; Meta moved Threads from `threads.net` to `threads.com` (the adapter used the old host until 2026-12-02). Code exchange `POST https://graph.threads.com/oauth/access_token` (form-encoded, `client_secret` = Threads app secret) → short-lived token (1h); long-lived exchange `GET https://graph.threads.com/access_token?grant_type=th_exchange_token&client_secret&access_token` (60 days); refresh `GET https://graph.threads.com/refresh_access_token?grant_type=th_refresh_token&access_token` — no secret, token must be ≥24h old and not expired; a refreshed token is good for another 60 days. **An expired token cannot be refreshed — only the OAuth flow again.**
- Scopes and why: `threads_basic` (required for everything), `threads_content_publish` (publish), `threads_manage_insights` (metrics — needs App Review for public users; in Development mode it works for the app owner + added testers).
- Limits: text ≤500 characters; image JPEG/PNG via public URL; video MP4/MOV up to 5 minutes; carousel up to 10 items; 250 posts/day/profile. No native scheduling — the Social Hub scheduler publishes at the due time.
- Sources: Meta Threads API docs — "Get Access Tokens" https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions (updated 2026-08-12, fetched 2026-12-02; authorize host `threads.com`, token endpoints on `graph.threads.com`) — plus 2026 guides (replia.net, getcastforge.com, outstand.so "Threads API: posting, replies, rate limits and failure modes", dev.to token guide, tredi-sdk) — all checked against the official docs 2026-12-02.

## Bluesky — AT Protocol

- Everything is XRPC: `POST https://<host>/xrpc/<nsid>`. Default host `https://bsky.social` (the Entryway — it forwards to the account's own PDS; a self-hosted account uses its own PDS host instead).
- Auth is an **app password**, not OAuth: create one in Bluesky Settings → Privacy and Security → App Passwords (`xxxx-xxxx-xxxx-xxxx`, revocable, cannot change the account) — NEVER the main account password. No developer program, no app review, no OAuth client registration for your own account. (OAuth with DPoP + PKCE exists for apps where OTHER people sign in — out of scope; this adapter acts as the owner's account.)
- Session: `POST /xrpc/com.atproto.server.createSession {identifier, password}` → `{accessJwt, refreshJwt, did, handle}`. **Verified lifetime (2026-12-02):** the official docs ("Posting via the Bluesky API", https://atproto.com/blog/create-post) say the access token "expires after a few minutes" — the session response carries NO expiry, so the adapter NEVER assumes a lifetime: it trusts a token for at most 2 minutes after issue (`BLUESKY_ACCESS_JWT_MAX_AGE_MS`), refreshes a stale/unknown-age session before connect/publish, and refreshes once + retries once on a 401. (The AT Protocol Python SDK docs, https://atproto.blue/guides/authentication/, say "about two hours" instead — the two official sources disagree, which is why no fixed lifetime is trusted.) Refresh: `POST /xrpc/com.atproto.server.refreshSession` with the REFRESH token as Bearer → a new pair; the refresh token is single-use and rotates — store the returned one every time. `createSession` is rate-limited (30/5 min, 300/day) — refresh instead of logging in again. A failed refresh surfaces `needsReconnect` — never a silent demo success.
- Post: `POST /xrpc/com.atproto.repo.createRecord {repo: did, collection: "app.bsky.feed.post", record: {$type: "app.bsky.feed.post", text, createdAt, embed?}}` → `{uri: "at://did:plc:…/app.bsky.feed.post/<rkey>", cid}`.
- Images: upload each first — `POST /xrpc/com.atproto.repo.uploadBlob` (raw bytes, `Content-Type` = the image MIME type) → `{blob: {$type: "blob", ref: {$link}, mimeType, size}}` — then embed `{$type: "app.bsky.embed.images", images: [{image: blob, alt}]}`. Max 4 images/post, each ≤1,000,000 bytes (lexicon limit; blobs are deleted if unreferenced).
- Video: same `uploadBlob`, then embed `{$type: "app.bsky.embed.video", video: blob, alt?}`. One embed per post: either a video OR up to 4 images, not both.
- Account: `GET /xrpc/app.bsky.actor.getProfile?actor=<did>`.
- Metrics: `GET /xrpc/app.bsky.feed.getPosts?uris=<at-uri>` → `{posts: [{likeCount, repostCount, replyCount, quoteCount}]}`. Bluesky exposes NO view counts — reach/impressions are 0, never invented.
- Text limit: 300 graphemes, 3000 bytes (lexicon). Facets (tappable links/mentions) need UTF-8 byte offsets — this adapter does NOT build them, so URLs in the text stay plain text.
- Rate limits (PDS, per account): `createRecord` costs 3 points against 5,000/hour and 35,000/day. No native scheduling — the Social Hub scheduler publishes at the due time.
- Sources: AT Protocol / Bluesky docs — official "Posting via the Bluesky API" https://atproto.com/blog/create-post ("expires after a few minutes", fetched 2026-12-02) and the AT Protocol SDK auth guide https://atproto.blue/guides/authentication/ ("about two hours", fetched 2026-12-02; conflicts with the blog — see the lifetime note above) — plus docs.bsky.app, atproto.com, and 2026 guides (skopx.com, postzen.dev, upload-post.com, social-sdk.dev, bluesky-social/cookbook) — checked against the official docs and lexicons 2026-12-02.

## Reddit — Reddit Data API

- **⚠️ ACCESS CLOSED TO NEW APPS (2026-12-02):** Reddit announced 2026-09-30 (r/redditdev) that new requests for public Data API access closed on **2026-10-31**; access removal for unregistered apps starts **2027-01-12** and remaining public access ends **March 2027**. A NEW app cannot get a Data API key. The route for new community apps is the Developer Platform (Devvit). This adapter is built on the real, documented endpoints so an already-approved app (registered by 2027-01-12) keeps working until March 2027 — but the user should NOT plan a new Reddit integration on it.
- Hosts: `https://oauth.reddit.com` (API), `https://www.reddit.com` (OAuth). Every call needs a unique descriptive `User-Agent` header (`platform:app-id:version (by /u/username)`) and a bearer token on `oauth.reddit.com`.
- Submit: `POST /api/submit` (form-encoded): `sr`, `kind` (`link` | `self` | `image` | `video` | `videogif`), `title` (≤300), `text` (selftext markdown ≤40,000), `url` (link/image/video URL), `video_poster_url` (required for video), `api_type=json`, `resubmit`, `nsfw`, `spoiler`, `flair_id`, `sendreplies`. Answers `{json: {data: {id, name: "t3_…", url}, errors: []}}` — a 200 can still carry errors (RATELIMIT, subreddit rules, captcha gate); the adapter surfaces them, never pretends success. Every post needs a subreddit; this adapter posts to ONE configured subreddit per connection.
- Account: `GET /api/v1/me`. Metrics: `GET /api/info?id=t3_<id>` → Listing `children[0].data` (`score`, `ups`, `downs`, `num_comments`, `upvote_ratio`). No view counts exist.
- OAuth: authorize `https://www.reddit.com/api/v1/authorize` (`client_id`, `response_type=code`, `state`, `redirect_uri`, `duration=permanent`, `scope=identity,submit,read`); token exchange + refresh `POST /api/v1/access_token`, Basic auth (`client_id:client_secret`), form-encoded `grant_type=authorization_code` / `refresh_token`. Access token ~1h; `duration=permanent` issues a refresh token. Rate limit: 100 queries/min per OAuth client ID.
- Limits: title 300 chars; selftext 40,000 chars; one image per image post; video posts need a poster image; new/low-karma accounts may hit a captcha gate the API cannot pass. No native scheduling — the Social Hub scheduler publishes at the due time.
- Sources: Reddit Data API docs (developers.reddit.com, reddit.com/dev/api) via 2026 guides (subscraper.dev, agskills.dev, acdc-digital EAC spec, reddit-mcp api.md) + the closure timeline from Reddit's 2026-09-30 r/redditdev announcement via dev.to, socket.dev, multilogin.com, reddireach.com, redditapis.com — all checked 2026-12-02.

## Google Business Profile — Google Business Profile APIs (v4 local posts)

- Hosts (the API is federated — three different base URLs): `mybusiness.googleapis.com/v4` (local posts), `mybusinessaccountmanagement.googleapis.com/v1` (accounts), `mybusinessbusinessinformation.googleapis.com/v1` (locations). Do NOT use `maps.googleapis.com` — that is the Maps/Places API, not the posting API.
- Endpoints: `GET /v1/accounts` (list accounts → `accounts/{id}`), `GET /v1/accounts/{accountId}/locations?readMask=name,title&pageSize=100` (`readMask` is REQUIRED on locations.list), `GET /v1/{locationName}?readMask=name,title` (one location), `POST /v4/{locationName}/localPosts` (`{languageCode, topicType: "STANDARD", summary ≤1500, media: [{mediaFormat: "PHOTO", sourceUrl}], scheduledTime?}` — media takes `sourceUrl` only, the photo must be at a public URL Google can fetch; no media upload endpoint exists). Response: the created LocalPost `{name: "accounts/{a}/locations/{l}/localPosts/{id}", state: PROCESSING|LIVE|SCHEDULED|REJECTED, searchUrl}`.
- Topic types: `STANDARD` (plain update), `EVENT`/`OFFER` (need an `event` object), `ALERT` (restricted, not always available). Product posts cannot be created via the API. Video posts are not supported — the adapter rejects them with a validation error.
- Native scheduling: `scheduledTime` (RFC 3339) — the post's state is `SCHEDULED` until then. The adapter sends it when the post's `scheduledAt` is in the future.
- OAuth: authorize at `https://accounts.google.com/o/oauth2/v2/auth` (`client_id`, `redirect_uri`, `scope`, `response_type=code`, `access_type=offline`, `prompt=consent`); token exchange + refresh `POST https://oauth2.googleapis.com/token` (form-encoded `grant_type=authorization_code` / `refresh_token`).
- Scope and why: `https://www.googleapis.com/auth/business.manage` (only scope — "Manage your Business Profile on Google").
- Access: FREE ("available to registered users at no charge") but Google only shows the Google My Business API in the Cloud console AFTER approving the project's API access request (Basic API Access) — flagged `audit-required` for that approval step. The adapter posts to the first location by default (or the configured `locationName`).
- Metrics: NO per-post metrics endpoint exists (the Business Profile Performance API is location-level only) — `getMetrics()` returns zeros, never invented numbers.
- Sources: official docs https://developers.google.com/my-business/reference/rest/v4/accounts.locations.localPosts and https://developers.google.com/my-business/content/posts-data (fetched 2026-12-02), plus 2026 guides checked against them (breakreach.com, upload-post.com, outstand.so, easycoexistence.com).

## Telegram — Telegram Bot API (current: Bot API 10.5, Nov 2026)

- Host: `https://api.telegram.org`. Every call is `https://api.telegram.org/bot<token>/METHOD_NAME` — the bot token goes in the URL path, NOT in an Authorization header. GET and POST both work; parameters go as JSON (except file uploads).
- Endpoints: `getMe` (bot identity → `{result: {id, is_bot, first_name, username}}`; Bot API 10.5 returns BotFullInfo with the same fields), `sendMessage {chat_id, text}` (text 1–4096 chars after entities parsing), `sendPhoto {chat_id, photo, caption?}` (photo = file_id, HTTP URL Telegram fetches, or multipart upload; ≤10 MB; caption 0–1024 chars), `sendVideo {chat_id, video, caption?}` (same URL rule), `sendMediaGroup {chat_id, media: [{type: "photo"|"video", media, caption?}]}` (album of 2–10 items; caption on the first item only). Each returns the sent Message (`{message_id, chat}`); sendMediaGroup returns an array of Messages.
- Response envelope: every answer is `{ok: true, result: …}` — and a failure can arrive as HTTP 200 with `{ok: false, error_code, description}`. The adapter checks the envelope, not just the HTTP status, and surfaces the `description` (e.g. "Forbidden: bot was blocked by the user").
- Auth: NO OAuth, NO developer app, NO review. Create a bot with @BotFather (`/newbot`, username must end in `bot`) → token. Make the bot an admin of the channel with the "Post messages" right (`can_post_messages`). `chat_id` is the channel's `@username` (public) or its numeric id (private, negative, usually starting `-100`). The token does NOT expire; `/token` in @BotFather replaces it. Anyone with the token controls the bot — Worker secret only.
- Limits: ~1 message/second per chat, ~30/second across chats; captions truncate at 1,024 chars (the adapter sends any overflow text as a follow-up message). No native scheduling — the Social Hub scheduler publishes at the due time.
- Metrics: the Bot API has NO method to read a channel post's views/likes — `getMetrics()` returns zeros, never invented numbers.
- Sources: official docs https://core.telegram.org/bots/api (Bot API 10.5, fetched 2026-12-02), plus 2026 guides checked against it (breakreach.com, posteverywhere.ai, upload-post.com).

## Tumblr — Tumblr API v2 (Neue Post Format)

- Host: `https://api.tumblr.com/v2`. Every response is `{meta: {status, msg}, response: {...}}`; errors also carry `errors: [{title, code}]`. A consistent `User-Agent` header is REQUIRED (the docs say an app using varying values may be suspended) — the adapter sends `SocialHub/0.2.0 (https://social-hub-murex-psi.vercel.app)`.
- Endpoints: `GET /v2/user/info` (user + their blogs `[{name, url, title}]` — the adapter posts to the first blog by default, or the configured blog; blog identifiers are interchangeable: name, hostname, or UUID), `POST /v2/blog/{blog-identifier}/posts` (NPF create — 201 → `{response: {id}}`, the id is intentionally a STRING), `GET /v2/blog/{blog-identifier}/notes?id={postId}&mode=conversation` (metrics: `total_likes` + `total_reblogs`).
- Create body (NPF): `{content: [blocks], state, publish_on?, tags?}`. Blocks: `{type: "text", text}`, `{type: "image", media: [{type, identifier}]}`, `{type: "video", media: {type, identifier}}`. States: `published` (default), `queue`, `draft`, `private`, `unapproved`. Native scheduling: `state: "queue"` + `publish_on` (ISO 8601, future) — `publish_on` is ignored unless state is `queue`.
- Media: the create route accepts multipart/form-data whose FIRST part is the JSON body (`name="json"`, `Content-Type: application/json`) and later parts are the media bytes keyed by the block `identifier`. The adapter fetches the media bytes from the post's media URL server-side and uploads them this way (Tumblr fetches no remote URL for NPF media). The legacy `/post` endpoint (type=photo + `source` URL, type=video + `embed` URL) still exists, but the docs encourage NPF, so the adapter uses NPF.
- OAuth 2.0 (preferred over OAuth 1.0a for new apps): authorize `https://www.tumblr.com/oauth2/authorize` (`client_id`, `response_type=code`, `scope` space-delimited, `state`, `redirect_uri`); token exchange + refresh `POST /v2/oauth2/token` (form-encoded `grant_type=authorization_code` / `refresh_token` with `client_id` + `client_secret` — NOT Basic auth). Each refresh returns a NEW refresh token — the adapter stores it. Access tokens last 42 min (`expires_in` 2520 in the official docs' example token response, verified 2026-12-02); the adapter uses the server's `expires_in` and falls back to 2520s when it is absent.
- Scopes and why: `basic` (reads), `write` (posts), `offline_access` (refresh token).
- Limits: 250 posts/day per user, 300 calls/minute per IP (per the guides); the docs state no per-post text limit, so the Composer uses 5,000 characters as a guard. No view/reach counts exist — `getMetrics()` reports likes/reblogs from notes and 0 for reach/impressions/comments.
- Sources: official docs https://www.tumblr.com/docs/en/api/v2 (official source: github.com/tumblr/docs — api.md, fetched 2026-12-02; re-checked 2026-12-02 — authorize/token endpoints, `expires_in` 2520 example, refresh rotation all match the adapter), plus 2026 guides checked against it (copyprogramming.com Tumblr API guides, PyTumblr2/PyTumblr docs).

## VK (VKontakte) — VK API v5.199

- Host: `https://api.vk.com/method/{method}`. Every call is a form-encoded POST (or GET) with two params ALWAYS included: `access_token` (as a param, not a header) and `v=5.199` (the current API version). Answers are `{response: {...}}` or `{error: {error_code, error_msg}}` — note `error_msg`, not `message`.
- Endpoints: `users.get` (account: `{response: [{id, first_name, last_name}]}`), `wall.post` (`{owner_id?, from_group?, message, attachments?, publish_date?, guid?}` → `{response: {post_id}}` — a wall post is identified as `{owner_id}_{post_id}`, e.g. `-123456_789`), `wall.getById` (`{posts: ["{owner}_{post}"]}` → `items[0]` with `likes.count`, `comments.count`, `reposts.count`, `views.count` — VK wall posts DO expose views), `photos.getWallUploadServer`, `photos.saveWallPhoto`, `video.save`.
- Wall post rules: `owner_id` is a community as a NEGATIVE number (`-123`) or a person as a positive one; with `from_group=1` the post goes out on behalf of the community (otherwise it appears as the user's personal post on the community wall). `publish_date` is a Unix timestamp for a scheduled post (must be within 2 weeks) — native scheduling. `guid` is a unique id to prevent duplicate posts (the adapter sends the post id). Limit: no more than 50 wall posts per day (per the VK guides).
- Photo attachments (3 steps): `photos.getWallUploadServer` (`{group_id}` for a community) → `{response: {upload_url}}` → multipart POST the file (field name `"photo"`) to `upload_url` → `{server, photo, hash}` → `photos.saveWallPhoto` (`{server, photo, hash, group_id?}`) → `{response: [{id, owner_id}]}` → attachment `"photo{owner_id}_{id}"`. Video: `video.save` (`{name?, description?}`) → `{response: {video_id, owner_id, upload_url}}` → multipart POST the file (field name `"video_file"`) to `upload_url` → attachment `"video{owner_id}_{video_id}"`. The adapter fetches the media bytes from the post's media URL server-side and uploads them this way.
- OAuth 2.0 (Authorization Code flow): authorize `https://oauth.vk.com/authorize` (`client_id`, `redirect_uri`, `scope` comma-delimited, `response_type=code`, `v=5.199`, `display=page`); token `https://oauth.vk.com/access_token` (`client_id`, `client_secret`, `redirect_uri`, `code`) → `{access_token, expires_in, user_id}`. Scopes: `wall` (post), `photos` (photo upload), `video` (video upload), `groups` (community wall), `offline` (the token does NOT expire — there is no refresh endpoint, so the adapter never refreshes; `expires_in: 0` means no expiry). Free; no app review is needed for these scopes.
- Text limit: 16,384 characters per wall post (per the VK docs/guides); the Composer uses that as the guard.
- Sources: official docs https://vk.com/dev + https://dev.vk.com (methods reference; vk.com/dev was blocked for direct fetching from this VM, so the method/param list was verified via VK's own docs pages in search results — see the VK API method reference for `wall.post`, `photos.getWallUploadServer`, `photos.saveWallPhoto`, `video.save`, `wall.getById`, `users.get`, fetched 2026-12-02), plus the VK API auth docs (oauth.vk.com/authorize, oauth.vk.com/access_token).

## Mastodon — Mastodon API (federated, docs.joinmastodon.org)

- **No central host:** every call goes to `https://{instance}` — the instance domain is configurable and is NEVER hardcoded (mastodon.social is only an example). An app/token from one instance is meaningless on another.
- Endpoints: `POST /api/v1/apps` (`client_name`, `redirect_uris`, `scopes`, `website` → `client_id` + `client_secret`, treat both like passwords), `GET /oauth/authorize` (`client_id`, `redirect_uri`, `response_type=code`, `scope`, `state`), `POST /oauth/token` (form-encoded `grant_type=authorization_code`, `client_id`, `client_secret`, `redirect_uri`, `code` → `access_token`), `GET /api/v1/accounts/verify_credentials` (account `{id, username, acct, display_name}`), `POST /api/v2/media` (multipart `file` + `description`, scope `write:media` → MediaAttachment `{id, url}`; 200 = processed, 202 = `url` null, poll `GET /api/v1/media/:id` until the url appears, 206 = still processing), `POST /api/v1/statuses` (`status`, `media_ids[]`, `visibility` `public|unlisted|private|direct`, `scheduled_at`, `Idempotency-Key` header — keys stored up to 1 hour), `GET /api/v1/statuses/:id` (metrics: `favourites_count`, `reblogs_count`, `replies_count`).
- Native scheduling: `scheduled_at` (at least 5 minutes in the future) — the call returns a ScheduledStatus `{id, scheduled_at, params}` instead of a Status.
- Scopes and why: `read:accounts` (resolve the account), `write:statuses` (post), `write:media` (upload attachments).
- Limits: text 500 characters by default (each instance sets its own in `GET /api/v2/instance` — the adapter uses 500 as the guard); 4 attachments per status (4 images, or 1 video/gif/audio — never mixed); 300 requests/5 min per account. No view counts exist — `getMetrics()` reports favourites/reblogs/replies and 0 for reach/impressions.
- Tokens: user tokens do not expire and Mastodon has no refresh endpoint — `refreshToken()` is a no-op; a revoked token needs OAuth again.
- Sources: official docs https://docs.joinmastodon.org/methods/statuses/ and https://docs.joinmastodon.org/methods/media/ (fetched 2026-12-02), plus the auth guide https://docs.joinmastodon.org/client/authorized/ (fetched 2026-12-02 — `/api/v1/apps`, `/oauth/authorize`, `/oauth/token`, `verify_credentials` all match the adapter), plus 2026 guides checked against them (blog.lots.social, skopx.com, publora.com).

## Vimeo — Vimeo API 3.4

- Host: `https://api.vimeo.com`. Every call pins the version: `Accept: application/vnd.vimeo.*+json;version=3.4`.
- Endpoints: `GET /me` (account `{uri: "/users/{id}", name, link}`), `POST /me/videos` (`{upload: {approach: "tus", size}, name, description, privacy: {view: "anybody"}}` → `{uri: "/videos/{id}", upload: {upload_link, approach: "tus"}}` — the file is NEVER posted to the REST API), tus `PATCH {upload_link}` (`Tus-Resumable: 1.0.0`, `Upload-Offset`, `Content-Type: application/offset+octet-stream`, body = video bytes), tus `HEAD {upload_link}` (`Tus-Resumable: 1.0.0` → `Upload-Offset` / `Upload-Length` headers confirm the received bytes), `PATCH /videos/{video_id}` (metadata edits, scope `edit`), `GET /videos/{video_id}` (video `{stats: {plays}, metadata: {connections: {likes: {total}, comments: {total}}}}`).
- Upload flow (documented): create the video object → transfer bytes to the tus link (resumable — an interrupted transfer continues from the confirmed offset instead of restarting) → verify via HEAD that every byte arrived. The adapter sends one PATCH from offset 0 (the file is already in memory) and refuses a partial upload.
- OAuth: authorize `https://api.vimeo.com/oauth/authorize` (`response_type=code`, `client_id`, `redirect_uri`, `scope` space-separated, `state`); token exchange `POST https://api.vimeo.com/oauth/access_token` with HTTP Basic auth (`client_id:client_secret`), form-encoded `grant_type=authorization_code`. Vimeo access tokens do NOT expire and there is no refresh token — `refreshToken()` is a no-op. A personal access token (same scopes, from the developer dashboard) also works for a single owner's automation.
- Scopes and why: `public` (public data), `private` (nonpublic account/video data), `upload` (create + transfer a video), `edit` (metadata), `stats` (plays). `video_files` (direct file links) needs a Professional+ plan and is NOT requested.
- Gate: the API is free to call, but a new app must request upload access in its settings before the API accepts uploads (Vimeo approves it — can take a few days). Flagged `audit-required` for that approval step.
- Limits: video-only — one video per post; text-only/image-only posts are rejected with a validation error. Description is guarded at 5,000 characters in the Composer (same guard as YouTube's documented description limit — not a Vimeo API limit). No native scheduling — the Social Hub scheduler publishes at the due time.
- Metrics: `stats.plays` (reported as both reach and impressions, like YouTube views), likes/comments from `metadata.connections`; shares are 0 (no endpoint).
- Sources: official docs https://developer.vimeo.com (API 3.4 reference, upload guide "Working with Video Uploads") — auth flow verified 2026-12-02 at https://developer.vimeo.com/api/authentication (authorize + access_token endpoints, 3.4 Accept header, scopes) and upload-access approval at https://help.vimeo.com/hc/en-us/articles/12427803706001-How-to-request-API-upload-access (up to 5 business days) — via the endpoint table at https://www.bollardai.com/resources/vimeo + https://help.vimeo.com/hc/en-us/articles/12427702539665-How-to-upload-videos-from-a-server (checked 2026-12-02).

## WooCommerce — WooCommerce REST API v3 (a store, NOT a social network)

- **Commerce announcement target, not a social post:** publishing creates (or updates) a PRODUCT in the user's own store. The post's first line is the product name, the rest is the description; attached images become the product images. It never posts to a feed.
- Host: `{store}/wp-json/wc/v3` — every store is its own API host; the store URL is configurable and is NEVER hardcoded.
- Endpoints: `GET /products?per_page=1&status=publish` (connectivity/credential check at connect time — WooCommerce has no "who am I" endpoint, so the store host is the account identity), `POST /products` (`{name, type: "simple", status: "publish", description, images: [{src, alt}]}` → 201 `{id, permalink, …}`; `status: "publish"` makes the product live in the store immediately; type is always `simple` — variable/grouped/external are out of scope), `PUT /products/{id}` (update an existing product — only when a product id is configured), `GET /products/{id}` (one product).
- Auth: HTTP Basic over HTTPS with the consumer key + secret (`Authorization: Basic base64(ck:cs)`); keys are generated in WooCommerce → Settings → Advanced → REST API with Read/Write permissions. There is NO OAuth flow — `beginOAuth()` returns null and the Settings card shows the key steps. Keys do not expire and there is no refresh endpoint.
- Product fields (per the docs): `name`, `type` (simple | grouped | external | variable, default simple), `status` (draft | pending | private | publish, default publish), `description`, `short_description`, `regular_price` (string), `images` (`[{id | src, name, alt}]`), `total_sales` / `average_rating` / `rating_count` (read-only).
- Metrics: WooCommerce exposes NO social/reach metrics — `getMetrics()` returns zeros, never invented numbers. Sales and ratings live in the store dashboard.
- Limits: products have no video field — a post with a video is rejected with a validation error. Description is guarded at 5,000 characters in the Composer. No native scheduling — the Social Hub scheduler publishes at the due time.
- Sources: official docs https://developer.woocommerce.com/docs/apis/rest-api/v3/products/ (current docs; older reference https://woocommerce.github.io/woocommerce-rest-api-docs/) — fetched 2026-12-02.

## Blogger — Blogger API v3

- **Blog post target:** publishing creates a POST on the user's own Blogger blog. The post's first line is the title (same convention as YouTube), the rest is the content as simple HTML (`<p>` blocks, `<br>` line breaks); attached images are embedded as `<img>` tags. It never posts to a feed.
- Host: `https://www.googleapis.com/blogger/v3` — the Posts resource (`posts.insert`) and the Blogs resource (`blogs.listByUser`).
- Endpoints: `GET /users/self/blogs` (connect-time verification + blog discovery — the first blog wins unless a blog id is configured; → `{items: [{id, name, url}]}`), `POST /blogs/{blogId}/posts?isDraft=false` (`{title, content, labels?}` → `{id, url, …}`; `isDraft=false` publishes immediately; `labels` is not used yet).
- Auth: Google OAuth 2.0, scope `https://www.googleapis.com/auth/blogger` (single scope, no `www.googleapis.com/auth/blogger.readonly` needed for posting). Authorize host `https://accounts.google.com/o/oauth2/v2/auth` with `access_type=offline` + `prompt=consent` so Google returns a refresh token; refresh at `https://oauth2.googleapis.com/token` (`grant_type=refresh_token`, form-encoded, client_id + client_secret). **Reuses the shared Google OAuth client (YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET)** — no separate Blogger client exists; the redirect URI is `https://social-hub-murex-psi.vercel.app/auth/blogger/callback` and must be added to that OAuth client in Google Cloud Console. Tokens are stored server-side in `platform_oauth_tokens` (migration 0009 — plain-text `provider`, no migration needed).
- Metrics: Blogger API v3 exposes NO per-post metrics endpoint — `getMetrics()` returns zeros, never invented numbers. Page views are blog-level only.
- Limits: posts cannot carry video — a post with a video is rejected with a validation error. Text is guarded at 5,000 characters in the Composer (the API documents no per-post text limit). No native scheduling — the Social Hub scheduler publishes at the due time.
- Sources: official docs https://developers.google.com/blogger/docs/3.0/reference (Posts insert + Blogs listByUser), https://developers.google.com/blogger/docs/3.0/using#auth (OAuth 2.0 + scope) — fetched 2026-12-11.

## Bulk CSV + RSS (no platform credentials needed)

- CSV columns: `date,time,timezone,platforms,text,media_url` (see `packages/core/src/bulk.ts`; template via `csvTemplate()`). Row-level validation; valid rows import as scheduled posts (UTC).
- RSS: feeds in `rss_feeds`, seen guids in `rss_seen` (migration `0003_rss.sql`); Worker `backend/workers/rss` runs every 15 min, dedupes by guid, creates draft/scheduled posts. Template placeholders: `{title} {link} {summary}`.
