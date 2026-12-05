# Meta providers — Workstream A progress

Branch: `feature/meta-graph-api` · Commit: `05cae84`
Date: 2026-12-05 · Scope: providers layer only
(`packages/providers/src/facebook.ts`, `instagram.ts`,
`__tests__/facebook.test.ts`, `__tests__/instagram.test.ts`,
`fixtures.ts`, `types.ts`, plus one line in `base.ts` — see note.)

Status: **DONE, mocked tests only. No live Meta verification is
possible** — no Meta app exists (parked on phone verification since
2026-12-01; per MEMORY.md the user's phone +8801617086747 was
confirmed 2026-12-05 19:54 and developer registration is in progress,
but no app / app id / secret / token exists yet). No live Graph
endpoint was called; no real secret or token is anywhere in the code
(test placeholders like `"page-token"` / `"test-token"` only).

## What changed

### Shared Meta error mapping (`facebook.ts`, used by both providers)

`base.ts`'s `HttpFailure` drops the Graph `error.code`, so the Meta
adapters now throw `MetaHttpFailure` (extends `HttpFailure`, adds
`metaCode`) via `metaRequestJson()` — a `requestJson` override with
the same contract — and map it in `toProviderError` via
`mapMetaError()`:

- Graph OAuthException **code 190** (expired/invalid token) →
  kind `"auth"`, exact message
  `Page token expired — generate a new long-lived token`
  (exported as `PAGE_TOKEN_EXPIRED_MESSAGE`; no provider prefix, so
  the message is exactly that string).
- **HTTP 429, or error code 4 / 17 / 32** → kind `"rate_limited"`,
  `retryAfterMs` from the `Retry-After` response header when present
  (seconds → ms); otherwise `undefined`.

### Facebook (`facebook.ts`)

- Scopes unchanged (`pages_show_list,pages_read_engagement,
  pages_manage_posts`); feed/photos/video publishing unchanged.
- **Server-token connect:** when constructed with credentials
  `{accessToken, accountId}` (Worker secrets), `connect()` verifies
  the Page token via `GET /{page-id}?fields=id,name` — **not**
  `/me/accounts` (a Page token cannot list accounts) — and sets
  `accountId`/`displayName` from it. OAuth mode (no `accountId`)
  still uses `GET /me/accounts` and stores the Page token.
- `PublishResult.url`: `https://www.facebook.com/{postId}` (the id
  as returned by the API) on every publish path.
- `sendDirectMessage` unchanged (still `POST /{page-id}/messages`
  on `graph.facebook.com`).

### Instagram (`instagram.ts`)

- **Instagram Login path:** `beginOAuth` now requests EXACTLY
  `instagram_business_basic,instagram_business_content_publish,
  pages_show_list,pages_read_engagement` (matches `access.ts`, which
  already listed these). Authorize host changed to
  `https://www.instagram.com/oauth/authorize` (the Instagram Login
  authorize endpoint; the old Facebook Login dialog cannot grant the
  `instagram_business_*` scopes).
- **API host:** new constant
  `INSTAGRAM_GRAPH_HOST = https://graph.instagram.com/v26.0`, used for
  the whole container flow (`/{ig-user-id}/media`,
  `/{container-id}?fields=status_code`,
  `/{ig-user-id}/media_publish`), `/me`, metrics and the permalink
  lookup. 3-step flow, carousel, REELS and `waitForFinished`
  (`MAX_POLLS` 5) unchanged.
- **Server-token connect:** with `{accessToken, accountId}` verifies
  via `GET /{ig-user-id}?fields=id,username,account_type`; the
  account **must be BUSINESS or CREATOR**, else connect fails with
  `Instagram account must be a Business or Creator account to
  publish — personal accounts cannot publish via the API`. OAuth mode
  (no `accountId`) resolves via `GET /me?fields=id,username,
  account_type` on `graph.instagram.com` (replaces the old
  `/me/accounts` → Page → `instagram_business_account` chain).
- **Page-link check:** when `credentials.pageId` is set, connect
  verifies `GET /{page-id}?fields=instagram_business_account` on
  `graph.facebook.com`; if it does not return this IG id, connect
  fails with `Instagram account is not linked to this Facebook Page
  — link the Business/Creator account to the Page in Meta Business
  Suite first`.
- `PublishResult.url`: after a successful `media_publish`,
  best-effort `GET /{media-id}?fields=permalink`; on any failure the
  publish still returns `ok` with the media id and no `url`.
- `sendDirectMessage` unchanged in behaviour (still
  `POST /{ig-user-id}/messages` on `graph.facebook.com`).

### Types / fixtures

- `types.ts`: `PublishResult` gains optional `url?: string`.
- `base.ts`: `ProviderCredentials` gains optional `pageId?: string`
  (one-line additive change — the credentials type lives in
  `base.ts`, not `types.ts` as the brief assumed).
- `fixtures.ts`: demo rule for `GET …?fields=permalink` returns a
  demo permalink, so demo mode exercises the same path.

## Tests (mocked fetch only — `npx vitest run`, `npx tsc --noEmit`)

- `facebook.test.ts`: 14 → **21 tests**, all passing.
- `instagram.test.ts`: 7 → **19 tests**, all passing.
- Full provider suite: **272 passed, 11 skipped (21 files)** —
  no regressions in any previously passing provider test.
- Typecheck: clean.

New coverage: FB + IG server-token connect verify (incl. asserting
no `/me/accounts` call in server-token mode), token-expired 190
(exact message, incl. HTTP 401 + code 190), rate-limit HTTP 429 with
`Retry-After` → `retryAfterMs` (120 000 ms FB / 60 000 ms IG) and
error code 4 on HTTP 400, IG PERSONAL rejection, IG unlinked-page
rejection (different IG id and no linked account), IG linked-page
pass, CREATOR acceptance, `PublishResult.url` for both (FB feed +
photos; IG permalink), IG permalink-fetch failure still returns ok
with no url, FB/IG `beginOAuth` exact scopes (+ IG authorize host),
IG ERROR container status (pre-existing test, mock updated for the
new connect flow), demo-mode IG publish now also returns a demo
permalink url.

## Deviations / judgement calls (for the parent to confirm)

1. **`pageId` lives in `base.ts`, not `types.ts`.** The brief said
   to check `types.ts` first; the credentials type is
   `ProviderCredentials` in `base.ts`, so the one-line optional
   `pageId` field was added there. No other `base.ts` logic changed.
2. **IG authorize host changed to `instagram.com/oauth/authorize`.**
   The brief pinned only the scopes, but keeping the Facebook Login
   dialog host with `instagram_business_*` scopes would be
   incoherent (that dialog cannot grant them). Flagged, not verified
   live.
3. **IG 190 message reuses the Facebook wording verbatim**
   (`Page token expired — generate a new long-lived token`) per the
   "mapping exactly as for Facebook" instruction, even though an IG
   token is not a Page token. Consider an IG-specific wording later.
4. **DMs NOT fixed, scope gap noted:** `sendDirectMessage` still
   targets `graph.facebook.com` and needs `instagram_manage_messages`
   (Facebook Login) / `instagram_business_manage_messages`
   (Instagram Login) — neither scope is in the new IG scope list,
   so DMs will fail with an Instagram Login token until that scope
   is added. Call itself unchanged and still tested.
5. **Page-link check uses the same `accessToken`** for the
   `graph.facebook.com` Page lookup and the `graph.instagram.com` IG
   lookup (the credentials type has a single token field). The Worker
   must supply a token valid for both calls; if the deployment stores
   separate Page/IG tokens, a `pageAccessToken` field is a follow-up.
6. **IG `doGetMetrics` moved to `graph.instagram.com`** (same host
   move as the container flow; metrics live on the IG graph under
   Instagram Login). Not in the brief's endpoint list, but the
   consistent host for IG media reads.
7. **`pages_show_list,pages_read_engagement` in the IG Login scope
   list** are Facebook permissions, included verbatim per the user's
   spec; whether Instagram's authorize endpoint accepts them is
   unverified (live check impossible without an app).

## Still owed (not this workstream)

- Live verification with real secrets once a Meta app + Page token +
  IG Professional account exist (connect, publish, permalink, 190 /
  rate-limit against the real Graph API).
- Worker-side wiring (verify/exchange endpoints, token storage) and
  the web Settings connect flow for Meta — other workstreams.
- DM scope decision (item 4 above) and the `pageAccessToken`
  question (item 5).
- `docs/PROGRESS.md` was deliberately NOT edited (brief); this file
  is the workstream record.
