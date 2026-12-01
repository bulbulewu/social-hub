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

## What the user must supply (per provider)

| Provider | User supplies (own developer app) | Gate |
| --- | --- | --- |
| Facebook | Meta app id + secret; Page long-lived token (from `GET /me/accounts`) | `pages_manage_posts` needs Meta App Review for public users; Development mode works on the developer's own Pages |
| Instagram | Same Meta app; IG Professional account linked to a Facebook Page | Business/Creator account only; App Review for public users |
| YouTube | Google Cloud project + OAuth Client ID/Secret, `youtube.upload` scope | Free; daily quota 100 uploads + 10,000 units (see quota below) |
| X | X Developer app Client ID (OAuth 2.0 PKCE) | Free tier 1,500 posts/month; reads + volume need a paid plan |
| LinkedIn | LinkedIn app Client ID/Secret | Free as a member (`w_member_social`); company Pages need vetted Community Management API |
| TikTok | TikTok app client key/secret | Direct Post needs a Content Posting API audit; inbox drafts need no audit |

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

## Instagram — Instagram Graph API (Facebook Login path), v26.0

- Host: `graph.facebook.com/v26.0`. (The Instagram Login path uses `graph.instagram.com` with `instagram_business_basic` / `instagram_business_content_publish` — same container flow.)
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

- Endpoints: `POST /v2/post/publish/inbox/video/init/` (draft/inbox), `POST /v2/post/publish/video/init/` (Direct Post), `POST /v2/post/publish/status/fetch/` (status), `POST /v2/user/info/` (creator info). Source: `{source: "PULL_FROM_URL", video_url}` or `FILE_UPLOAD`.
- Modes:
  - **Inbox (draft, default):** scope `video.upload`, **no audit needed**. The video lands in the creator's TikTok inbox as a draft; the creator finishes it in the TikTok app. Max 5 pending shares per creator per 24h. `publish()` returns `draft: true`.
  - **Direct Post:** scope `video.publish` **and a passed audit**. Until audited, TikTok forces every Direct Post to `SELF_ONLY` (private), requires the account itself to be private, and caps the app at 5 distinct creators per 24h. The adapter refuses Direct Post while `audited: false` — it never publishes a private surprise post.
- Metrics: the Content Posting API has no post-metrics endpoint — `getMetrics()` returns zeros.
- Sources: TikTok Content Posting API / Content Sharing Guidelines via 2026 guides (outstand.so "TikTok API Audit" + "TikTok Direct Post Audit Guide"; rizamo.com "TikTok API without your own app audit"; reelspan.com "TikTok Content Posting API audit").

## Bulk CSV + RSS (no platform credentials needed)

- CSV columns: `date,time,timezone,platforms,text,media_url` (see `packages/core/src/bulk.ts`; template via `csvTemplate()`). Row-level validation; valid rows import as scheduled posts (UTC).
- RSS: feeds in `rss_feeds`, seen guids in `rss_seen` (migration `0003_rss.sql`); Worker `backend/workers/rss` runs every 15 min, dedupes by guid, creates draft/scheduled posts. Template placeholders: `{title} {link} {summary}`.
