# Meta scheduler — Workstream B progress

Branch: `feature/meta-graph-api` (worktree `~/workspace/social-hub-meta`).
Scope: scheduler worker + database + deploy script only. Web app is
Workstream C; providers package is Workstream A (used here as a black
box). No Meta app exists yet (developer phone verification in
progress as of 2026-12-05) — no live Meta call was made, nothing was
deployed, nothing was pushed, and no success was faked.

## What was built

### 1. Migration — `backend/supabase/migrations/0022_meta_graph_api.sql`
- `posts.labels text[] NOT NULL DEFAULT '{}'`
- `post_targets.external_url text NULL`
- `platform_live_status` table (id, workspace_id → workspaces cascade,
  platform CHECK ('facebook','instagram'), live_verified default false,
  verified_at, test_post_id, live_enabled default true, created_at,
  updated_at + `set_updated_at` trigger, UNIQUE(workspace_id, platform))
- RLS on; members SELECT via `public.is_workspace_member(workspace_id)`;
  NO client write policies (service role only).
- Additive only. Header follows the 0020 style, including the
  "APPLY in the SQL editor — NEVER applied by the agent" note.
- **NOT applied** — direct Postgres is blocked from this VM; the parent
  applies it via the browser SQL Editor, after 0021.

### 2. `backend/workers/scheduler/src/meta.ts` (new)
Pure handlers with injectable fetch + store, same style as
growthPreview.ts / platformOAuth.ts. Auth on every handler: Supabase
JWT → `/auth/v1/user` → `workspace_members` (401/403). Secrets are
never returned and never logged — status carries booleans only.
- `metaReadiness(env)` — per-platform ready + missing secret names.
- `getMetaStatus` — `{ok, meta:{appId,appSecret,pageId,pageToken,
  igUserId,igToken,pageTokenValid,igTokenValid},
  facebook:{ready,liveVerified,liveEnabled},
  instagram:{...}}`. Token checks are one cheap GET each
  (`/{page-id}?fields=id` on graph.facebook.com,
  `/{ig-user-id}?fields=id` on graph.instagram.com); any error →
  false, never throws. Absent live row → verified false / enabled true.
- `handleMetaConnect` — requires ready else 400 `setup_incomplete`
  with the missing list. Facebook: `GET /{page-id}?fields=id,name`
  (Page token) → upsert social_accounts (provider, workspace_id,
  external_account_id=pageId — the column from migration 0004,
  display_name=name, status=active). Graph 190/401 → 400
  `token_expired` ("Page token expired — generate a new long-lived
  token"). Instagram: `GET /{ig-user-id}?fields=id,username,
  account_type` on graph.instagram.com → must be BUSINESS/CREATOR
  else 400 `not_professional`; `GET /{page-id}?fields=
  instagram_business_account` (Page token) must equal the IG id else
  400 `not_linked`; upsert with display_name=username. Returns
  `{ok:true, displayName}`. No `platform_oauth_tokens` row is ever
  created for Meta — tokens live only in Worker env.
- `handleMetaTestPost` — requires ready else `setup_incomplete`.
  Publishes through the real provider (demoMode false, server-token
  credentials): Facebook text `🧪 Social Hub test post — please
  ignore. <ISO timestamp>` via `POST /{page-id}/feed`;
  Instagram publishes the app icon
  `https://social-hub-murex-psi.vercel.app/icon-1024.png` as
  image_url with the same caption via the container flow. On success
  only: upsert `platform_live_status` (live_verified=true,
  verified_at=now, test_post_id=externalId), create a posts row
  (status="published", labels=["Voice of Deen Dastaan","test"],
  created_by=JWT user id; media `[{kind:"image", url:iconUrl}]` for
  IG, `[]` for Facebook) + a post_targets row (status="published",
  external_id, published_at=now, external_url when the provider
  returns one). Returns `{ok:true, externalId, url?}`. On failure:
  502 with the exact provider/API message and NOTHING is written —
  no flag, no rows. The handler also upserts the social_accounts row
  first (display name from a cheap Graph lookup, id as fallback) so
  the target row always has a valid `social_account_id` even if
  connect was never run.
- `handleMetaLive` — live=false → upsert live_enabled=false
  (readiness NOT required — disabling must always work), returns
  `{ok:true, liveEnabled:false}`. live=true → allowed ONLY with an
  existing live_verified=true row, else 400 `not_verified`
  ("Run a successful test post first"); sets live_enabled=true.
- `registerMetaPlatform(env, platform, providerOptions?)` — builds
  the provider from env secrets only (Facebook:
  `{accessToken: META_PAGE_ACCESS_TOKEN, accountId: META_PAGE_ID,
  clientId: META_APP_ID}`; Instagram: `{accessToken:
  META_IG_ACCESS_TOKEN, accountId: META_IG_USER_ID, clientId:
  META_APP_ID, pageId: META_PAGE_ID}`), `connect()`, returns the
  provider or null, never throws, never logs a token. Server-token
  connect works because Workstream A taught the providers to verify
  a Page / IG token directly instead of `GET /me/accounts`.
- `SupabaseMetaStore` (REST, service role) implements the `MetaStore`
  interface (`getLiveStatus`, `setLiveStatus`, `upsertSocialAccount`,
  `createTestPost`); handlers accept an injectable store/fetch/now/
  provider factory via `MetaDeps`.

### 3. `backend/workers/scheduler/src/index.ts`
- Env: optional `META_APP_ID`, `META_APP_SECRET`, `META_PAGE_ID`,
  `META_PAGE_ACCESS_TOKEN`, `META_IG_USER_ID`, `META_IG_ACCESS_TOKEN`.
- `buildRegistry`: when due platforms include facebook/instagram,
  `registerMetaPlatform` per platform (YouTube + CONNECT_PLATFORMS
  paths untouched). A failed connect leaves targets pending.
- Routes (same JSON-body validation + CORS + auth-header pattern as
  `/growth/youtube/preview`): `POST /meta/status`, `/meta/connect`,
  `/meta/test-post`, `/meta/live`. Unknown platform → 400
  `unknown_platform`; `/meta/live` requires a boolean `live`.

### 4. Scheduler rate-limit rule — `scheduler.ts`
Meta-only, in the publish attempt loop: a facebook/instagram target
whose publish fails with `err.kind === "rate_limited"` breaks out
immediately (no in-run retry), stays PENDING (`markFailed` is NOT
called), and is reported `skipped` with the rate-limit error message.
All other platforms are unchanged. Note: the claim lock from the
attempt stays until it goes stale (`STALE_LOCK_MS`, 10 min), so the
target is reclaimed by a run after that, not the very next minute.

### 5. `markPublished` URL — `scheduler.ts` + `supabaseStore.ts`
`PostStore.markPublished` takes an optional 4th `url` parameter;
`SupabaseStore` writes `post_targets.external_url` when provided.
The scheduler passes `result.url` on every publish. Existing 3-arg
call sites keep working. The in-memory test store in
`scheduler.test.ts` records `externalUrl` too.

### 6. Deploy script — `~/workspace/custom-connectors/custom.cloudflare/bin/deploy_workers.py` (outside the repo, uncommitted by nature)
- Scheduler secrets list gains the six `META_*` names.
- `secrets_map` adds a `META_*` entry only when it is present and
  non-empty in `.env`.
- The per-secret loop now skips a missing secret (prints
  `secret absent: <name> (skipped — not set)`) instead of failing —
  it never writes an empty value. **The deploy was NOT run.**

## Verification (all mocked — no live Meta/Supabase touched)
- `npm run typecheck` — clean.
- `npm test` — **183/183 pass across 11 files**.
  - `src/meta.test.ts` — **23 tests**: readiness (all-missing / full),
    status booleans incl. all-missing (no crash, no Graph calls, no
    secret in the body), token-valid flags, 401/403 auth, connect
    success + setup-incomplete (missing list) + token-expired 190 +
    IG personal + IG unlinked, test-post Facebook success
    (liveVerified + post/target rows, labels, permalink) + Instagram
    success (container flow, permalink) + failure (exact provider
    message, no rows, no flag) + setup-incomplete, live-toggle rules,
    registerMetaPlatform with/without secrets and with a failing
    connect (null, never throws), plus `POST /meta/*` route tests
    (status 200, unknown platform/action 400, missing workspaceId 400).
    The test-post tests drive the REAL FacebookProvider /
    InstagramProvider over a mocked HTTP transport.
  - `src/scheduler.test.ts` — **19 tests**, incl. the new Meta
    rate-limit test: a rate-limited facebook target is `skipped`
    after exactly 1 attempt and stays pending, while an `x` target
    with the same error retries 3 times then fails (sleeps `[250, 250]`
    only from the X retries).
- Worker bundle: `npx esbuild src/index.ts --bundle --format=esm
  --platform=browser --target=es2022` succeeds locally
  (369,924 bytes, meta routes + `platform_live_status` present).
  No deploy was run.

## Deliberate deviations / things left out (with reasons)
- **Existing rate-limit retry test moved instagram → x.** The old
  test ("retries a rate limit, honouring retryAfterMs, then publishes
  once") asserted in-run retry for an Instagram target — exactly what
  the new Meta-only rule removes. Its intent (retry behaviour) is
  preserved on a non-Meta platform; the new test covers the Meta
  behaviour. This is a required consequence of the task, not a
  regression.
- **IG lookups use `graph.instagram.com`, not `graph.facebook.com`.**
  The task's connect/status specs name the endpoints but not the host;
  Workstream A's InstagramProvider uses the Instagram Graph host for
  account lookups and the container flow, so the handlers match it.
  The Page-link check still uses graph.facebook.com with the Page
  token, per the task.
- **`social_accounts` stores the Page/IG id in `external_account_id`**
  (added by migration 0004), not a new column — the task's
  "account_id=pageId" maps onto the existing column; no schema change
  was needed.
- **`PublishResult.url` is typed (Workstream A).** Facebook always
  returns `https://www.facebook.com/{post-id}`; Instagram returns the
  media permalink best-effort — it can be absent, in which case the
  test post still succeeds and `external_url` is simply not written.
  This matches Workstream C's "test-post url is optional".
- **Status codes:** `setup_incomplete`, `token_expired`,
  `not_professional`, `not_linked`, `not_verified` are all 400 with a
  machine-readable `code` (config/user-fixable, not server crashes);
  provider/API failures are 502 with the exact message; auth is
  401/403.
- **`docs/PROGRESS.md` NOT edited** (per the task) — this file is the
  record instead.
- **Not done (out of scope / blocked):** applying migration 0022
  (parent applies via SQL Editor); any live Meta verification (no app
  exists); deploying the worker (parent deploys at merge); the web UI
  (Workstream C). No `version` files, workspaces code, TikTok/Google
  verification/deep-link code, inbox/metrics/rss workers, or the
  providers package were touched.

## Commits (branch `feature/meta-graph-api`, not pushed)
- `08ee90b` Meta Graph API: migration 0022 + scheduler meta.ts handlers
- `e8b3d54` Meta: align meta.ts with Workstream A providers
- `10738ad` Meta: scheduler Env + buildRegistry + /meta/* routes; Meta-only rate-limit skip; markPublished url
- `fa665bf` Meta: meta.test.ts (23 tests) + scheduler Meta rate-limit test
