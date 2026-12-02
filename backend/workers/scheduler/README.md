# Scheduler Worker — README

Cloudflare Worker that publishes due Social Hub posts every minute
(Phase 2, Prompt 2.3).

## How it works

1. **Cron Trigger** (`* * * * *`, see `wrangler.toml`) fires `scheduled()`.
2. `runScheduler` (in `src/scheduler.ts`) lists due targets from Supabase
   (`posts` status `scheduled`, `scheduled_at <= now`, target `pending`).
3. Each target is **claimed** first (`locked_at` + `attempt_id`, migration
   `0002_scheduler_claims.sql`): a second overlapping cron run loses the
   claim and skips the row. This is the exactly-once guarantee, together
   with the provider-side idempotency key (`PostInput.id` = target id).
4. The matching provider's `publish()` runs with retry + exponential
   backoff (transient / rate-limited only; permanent errors fail at once).
5. `post_targets` is updated to `published` (with `external_id`) or
   `failed` (with `error`); the parent post rolls up to `published` when
   all its targets are published, `failed` when all have settled failed.

## Secrets (Worker secrets only — never in the repo)

| Secret | Purpose |
| --- | --- |
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key (bypasses RLS on purpose) |
| `SCHEDULER_SECRET` | Optional Bearer token for manual `POST /run` |
| `ALLOW_MOCK_PUBLISH` | Set to `true` ONLY for local testing |
| `DRY_RUN` | Set to `true` to log only, change nothing |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | Your Google OAuth client (YouTube publishing) |
| `TUMBLR_CLIENT_ID` / `TUMBLR_CLIENT_SECRET` | Your Tumblr OAuth app (Tumblr publishing) |
| `PINTEREST_CLIENT_SECRET` | Your Pinterest app secret (Pinterest publishing). The app ID is public — set `PINTEREST_CLIENT_ID` here too, or the web app sends it with the callback |
| `VK_CLIENT_SECRET` | Your VK app secret (VK publishing). Set `VK_CLIENT_ID` here too, or the web app sends it with the callback |
| `VIMEO_CLIENT_ID` / `VIMEO_CLIENT_SECRET` | Your Vimeo OAuth app (Vimeo publishing; a personal access token skips OAuth entirely) |
| `GOOGLE_BUSINESS_CLIENT_ID` / `GOOGLE_BUSINESS_CLIENT_SECRET` | Your Google Cloud OAuth client (Google Business Profile publishing) |
| `THREADS_CLIENT_ID` / `THREADS_APP_SECRET` | Your Threads app ID + Threads app secret (Threads publishing — the Threads secret, NOT the Meta app's main secret) |

Set them with `wrangler secret put <NAME>`.

## 10-platform connect (platformOAuth.ts)

- OAuth platforms (Tumblr, Pinterest, VK, Vimeo, Google Business,
  Threads): `POST /oauth/:platform/callback` takes
  `{code, workspaceId}` + the user's Supabase JWT, exchanges the code
  at the platform's token endpoint, verifies the account, and stores
  the tokens server-side in `platform_oauth_tokens` (migration
  `0009_platform_oauth_tokens.sql` — RLS on, no policies, service
  role only). The token is never returned to the browser. Redirect
  URI for every platform:
  `https://social-hub-murex-psi.vercel.app/auth/<platform>/callback`.
- Token platforms (Telegram, Bluesky, Mastodon, WooCommerce, and
  Vimeo via a personal access token): `POST /oauth/:platform/verify`
  takes `{workspaceId, credentials}` + JWT, verifies the credential
  against the platform's live profile endpoint (`getMe`,
  `createSession`, `verify_credentials`, `/me`, `system_status`),
  and stores it the same way. No credential is ever returned or
  logged.
- Reddit has NO connect flow by design: Reddit stopped accepting new
  public Data API requests on 2026-10-31.
- At publish time `buildRegistry` registers a real provider per
  connected account — but only for platforms with a due target, and a
  platform that cannot connect stays unregistered so its targets stay
  pending (never failed). Bluesky always refreshes its short-lived
  JWT before connect; a failed refresh means "reconnect needed".
- **Do NOT redeploy yet:** the Worker redeploy is held until after
  the private-test verification (see the parent coordinator).

## Honest status

- **No Cloudflare account, no Supabase project, no platform
  credentials exist yet.** This Worker has never been deployed.
- **No real provider is registered by default.** Without
  `ALLOW_MOCK_PUBLISH=true` the Worker skips every due post and
  publishes nothing. Real adapters (Facebook, Instagram, YouTube…)
  land in Phase 3.
- The exactly-once behaviour is proven by the local harness
  (`src/scheduler.test.ts`): in-memory store + MockProvider, 20 due
  posts, run twice + concurrently — each publishes exactly once.

## Run the tests

```sh
pnpm --filter @social-hub/scheduler test
pnpm --filter @social-hub/scheduler typecheck
```

## Deploy (when a Cloudflare account exists)

```sh
npx wrangler deploy
curl -X POST "https://<worker>/run?dry_run=1" \
  -H "Authorization: Bearer $SCHEDULER_SECRET"
```
