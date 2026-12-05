# Meta integration — Workstream C: web UI — PROGRESS

Branch: `feature/meta-graph-api` (worktree `~/workspace/social-hub-meta`).
Scope: Settings + Composer + Published list + i18n + labels. No push, no
merge to main, no deploy. No live Meta/Graph endpoint is called by this
work — the web app only talks to the scheduler Worker (`/meta/*`), and
only in the user's browser at runtime; tests use mocked fetch.

## Status: DONE 2026-12-05

All 8 items in the brief are implemented. Typecheck passes, web build
passes, web vitest: **233 passed, 0 failed** (34 files; see "Test
results" for the one pre-existing environment error).

## What changed, per brief item

### 1. Read first — done
Read Settings platform cards, `platformConnect.ts`, `posts.tsx`
(createPost + loadLivePosts), `publishedUrl.ts`, Composer (platform
state + banner + Published list), `lib/demo.ts`, i18n key organization.
`facebook`/`instagram` are NOT in `OAUTH_PLATFORMS`/`TOKEN_PLATFORMS`
and were NOT added there — Meta uses the new `metaStatus` lib.

### 2. NEW `apps/web/src/lib/metaStatus.ts` — done
- `fetchMetaStatus`, `connectMeta`, `sendMetaTestPost`, `setMetaLive`:
  POST to `SCHEDULER_WORKER_URL` (imported from `./youtubeConnect`),
  Bearer JWT, JSON body, following the `exchangeYouTubeCode` result
  pattern (`{ok, displayName?, error?, errorCode?, missing?}`).
  Network failure → `{ok:false, error:"network"}`.
- Exported `MetaStatus` type matches the Worker contract exactly
  (verified against the real scheduler in
  `backend/workers/scheduler/src/meta.ts`, which landed on this branch
  while this workstream ran — see "Contract check" below).
- Never handles, stores or displays a secret value: status fields are
  coerced to booleans, only secret *names* are used.
- Pure helpers: `requiredMetaSecrets`, `missingMetaSecrets`,
  `metaEffectiveLive` (ready && liveVerified && liveEnabled),
  `metaSetupChecklist`, plus a `useMetaStatus(workspaceId)` hook used
  by both Settings and Composer. In demo mode (no Supabase session)
  the status stays `null` → everything Not done, Connect disabled.

### 3. Settings — done (`apps/web/src/pages/Settings.tsx`)
- New "Meta setup" `Card` just before the platform list: checklist
  (a) app created, (b) permissions + App Review, (c) Worker secrets —
  each Done (green) / Not done (red) from the status booleans, never
  showing values. Mapping for (b): there is no review-status field in
  the `/meta/status` contract, so (b) is Done when both tokens are
  still valid — the only observable proof the permissions step worked
  (documented in the `metaSetupChecklist` comment).
- New Meta branch for the facebook + instagram cards (youtube branch
  untouched, OAuth/token branches untouched, "Demo mode" pill logic
  untouched for every platform):
  - per-required-secret status dots, green/red, names only;
  - Connect enabled ONLY when that platform's secrets are present,
    else disabled + text naming exactly which items are missing;
  - connected name shown when present (via `useConnectedAccounts` /
    `markConnected`, same as other platforms);
  - Demo/Live switch showing effective Live; turning ON is disabled
    unless `liveVerified` (hint: verify with a test post first);
    turning OFF is allowed whenever Live; toggles call `setMetaLive`
    and refresh the status;
  - "Send test post" button (Settings only): when not ready, clicking
    reports `Setup incomplete — missing: …` without a round trip (the
    Worker enforces this too); when ready it calls the Worker and
    shows success with the real post id + "View live" link when the
    Worker returned one, or the exact error;
  - token-expired text shown when the status reports an invalid token
    (Page: "Page token expired — generate a new long-lived token";
    Instagram: the analogous IG text). The Worker's own connect/test
    errors surface verbatim in the card notice as well.

### 4. Composer — done (`apps/web/src/pages/Composer.tsx`)
- Banner area under the platform picker: per-selected-platform
  Live/Demo note for facebook/instagram driven by the Meta status
  (Live = "this post will really publish", Demo = "demo only");
  other platforms keep their current behaviour (no new notes).
- Instagram selected → the note "Links are not clickable in
  Instagram captions — put the YouTube link in the Story link sticker
  or in bio." (bn + en).
- Submit flow unchanged.

### 5. Labels — done (`apps/web/src/lib/posts.tsx`)
- New posts get `labels: ["Voice of Deen Dastaan"]` in the
  `createPost` live insert, via the extracted pure
  `buildPostInsertRow` (exported `NEW_POST_LABELS` constant). Existing
  posts untouched — no retagging, no migration of old rows.
- The Worker's own test posts use `["Voice of Deen Dastaan", "test"]`
  (scheduler `META_TEST_POST_LABELS`); no conflict.

### 6. Published list — done (`apps/web/src/lib/publishedUrl.ts`,
`apps/web/src/lib/demo.ts`, `apps/web/src/lib/posts.tsx`)
- `publishedUrlForTarget(platform, externalId, externalUrl?)`:
  facebook → `https://www.facebook.com/{externalId}`; instagram →
  the stored `post_targets.external_url` when present, else no link
  (never a fabricated permalink).
- `PostTarget.externalUrl` added; `loadLivePosts` maps
  `post_targets.external_url`; Composer's Published list passes
  `t.externalUrl` through, so Meta posts (including the Worker's
  test-post rows) render a "View live" link when a URL exists.

### 7. i18n + tests — done
- bn + en for every new string: `providers.meta.*` (setup panel,
  secret names, missing list, test post, live/demo switch,
  token-expired texts) and
  `composer.metaLive` / `composer.metaDemo` / `composer.instagramLinkNote`.
  `Strings` is `typeof bn`, so en mirrors bn key-for-key (typecheck
  enforces it).
- Tests (all mocked fetch, no live endpoints):
  - `lib/metaStatus.test.ts` — 21 tests: status parsing (+ Bearer
    header + body), coercion of missing fields to false, connect /
    test-post / live success + error paths, network failure,
    required/missing secrets, effective-Live, setup checklist.
  - `lib/publishedUrl.test.ts` — 8 tests (4 pre-existing + 4 new
    facebook/instagram).
  - `lib/posts.test.ts` — 3 tests: labels-on-create (constant, insert
    row contents, fresh array per insert). The insert-row builder is
    tested directly because `createPost` lives in the PostsProvider
    (React render + Supabase) and cannot run in the node vitest env.

## Test results (final run, 2026-12-05 ~14:00 +06)

- `tsc --noEmit -p tsconfig.json`: PASS.
- `vite build`: PASS (only the pre-existing chunk-size warning).
- `vitest run` (apps/web): **33 test files passed, 233 tests passed,
  0 failed.**
- The 3 known pre-existing `reportSchedules` failures did NOT
  reappear — `reportSchedules.test.ts` passes 3/3.
- The run exits 1 because of **1 pre-existing unhandled error**:
  `[vitest-pool]: Failed to start forks worker for
  src/lib/nativeAuth.test.ts` — the jsdom/canvas native binding
  (`canvas@2.11.2`) is not built in this VM. Verified pre-existing by
  running `nativeAuth.test.ts` alone on the clean tree (stashed all
  workstream-C changes): same 1 error, 0 tests. Unrelated to this
  workstream; no workstream-C file imports nativeAuth/jsdom/canvas.

## Contract check (migration 0022 + scheduler, landed mid-work)

`backend/supabase/migrations/0022_meta_graph_api.sql` did not exist
when this workstream started (latest was 0020); it landed on this
branch while the work ran (commits `08ee90b`, `e8b3d54`,
`10738ad`). Re-checked before finishing — it matches the brief's
contract exactly: `posts.labels text[] NOT NULL DEFAULT '{}'`,
`post_targets.external_url text NULL`,
`platform_live_status(workspace_id, platform, live_verified,
verified_at, test_post_id, live_enabled)`. The scheduler handlers in
`backend/workers/scheduler/src/meta.ts` were also read and the client
verified against them:
- `/meta/status` shape matches exactly; `liveEnabled` defaults
  `true` when no row exists (effective Live still needs
  `liveVerified`, so nothing is faked).
- `/meta/connect` returns `{ok:true, displayName}`; setup-incomplete
  returns `missing` as Worker env names — the UI does not use that
  list (it computes missing from the status), so no conflict.
- `/meta/live` returns `{ok:true, liveEnabled}`; turning ON requires
  a verified row (`not_verified` otherwise) — matches the client.
- **One real mismatch found and fixed** (commit `a3ffbb6`):
  `/meta/test-post` returns `url` only when the provider returns a
  permalink — Instagram's is best-effort and may be absent. The
  first version of `sendMetaTestPost` required both `externalId` and
  `url`, which would have reported a successfully published
  Instagram test post as `bad-response`. `url` is now optional;
  success needs only the real `externalId`, and the Settings link
  renders only when a URL is present. Test added for the no-URL
  success case.

## Deviations / interpretations (brief vs. implementation)

1. **Test-post button when not ready.** The brief says the button is
   "enabled when ready" and also "when not ready, clicking reports
   'setup incomplete — missing: …'". A disabled button cannot be
   clicked, so the button stays clickable (except while a request is
   in flight / no workspace) and the not-ready click reports the
   missing items locally without a Worker round trip. The missing
   items are also shown as text under the Connect button.
2. **Setup checklist item (b).** No App Review status field exists in
   the `/meta/status` contract; (b) Done = both tokens valid (the
   observable proof the permissions + review step worked).
3. **"Demo mode" pill.** Left unchanged for facebook/instagram too —
   the Demo/Live switch below it shows the effective state. Changing
   the pill was not required and would have touched shared code.
4. **Labels test approach.** `createPost` itself is not
   unit-renderable in the node vitest env, so the pure
   `buildPostInsertRow` (the exact row `createPost` inserts) is
   tested instead of a constant-only assertion.
5. **No Meta app exists yet** (developer phone verification still in
   progress as of 2026-12-05; Meta app NOT created). Until the user
   supplies Worker secrets, every Meta status shows Not done and
   Connect stays disabled — no Live state is faked anywhere.

## Still owed (not this workstream)

- Live hands-on browser verification of the Settings cards, the
  Composer notes, and the Published-list Meta links (needs the user's
  Chrome + real Worker secrets; this subagent has no live browser).
- Live verification of the full flow once the Meta app exists and
  Worker secrets are set: status → Connect → test post → Go live.
- `docs/PROGRESS.md` was NOT edited (per brief); this file is the
  workstream-C record.

## Commits (branch `feature/meta-graph-api`, no push)

- `2e2c796` — Meta status/connect/test-post/live client (mocked-fetch tests)
- `db9d0ae` — i18n (bn + en) for Meta setup, live/demo notes, test post
- `1a20b54` — Facebook/Instagram published URLs + Voice of Deen Dastaan labels
- `58a5fc3` — Meta setup panel + per-platform cards + Composer live/demo notes
- `a3ffbb6` — test-post url is optional (verified against real scheduler)
