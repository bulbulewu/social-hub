# Social Hub — Security Audit (Phase 9, Prompt 9.5)

**Date:** 2026-11-28 · **Scope:** whole repo (apps, packages, backend, release, workflows)
**Status:** audit done; critical fixes applied (see §7). Nothing in this
audit was verified against a live deployment — no Cloudflare account,
no GitHub repo and no platform keys exist yet, so Workers and
migrations are reviewed as code, not as running services.

## 1. Hardcoded secrets — NONE FOUND

Scan (run 2026-11-28, `grep -rInE` over the repo excluding
`node_modules/`, `.git/`, `pnpm-lock.yaml`, `dist/`, `.output/`):

- Patterns: `sk-[A-Za-z0-9]{20,}`, `AIza[0-9A-Za-z_-]{20,}`,
  `ghp_…`, `xox[baprs]-…`, `AKIA…`, `-----BEGIN … PRIVATE KEY-----`,
  `password = "…"`, `api_key = "…"` (16+ chars), `Bearer …` (20+
  chars), `token = "…"` (16+ chars).
- Result: **zero matches** in source, configs, workflows or docs.
  The only token-like strings are test fixtures (`"test-key-123"`,
  `"AIzaSyTestKey123456"`, `"service-key"`, `"demo-token"`,
  `"sh_pat_test123"` in the MCP CLI smoke test) — recognisably fake,
  never real credentials.
- `.env` (repo root, Supabase + Gemini keys) and `apps/web/.env`
  exist on disk but are **untracked and gitignored** (`.gitignore`:
  `.env`, `.env.*`, `*.keystore`, `*.pem`, `*.key`); `git ls-files`
  shows no secret file tracked.
- Remaining risk (process, not code): the Gemini key in `.env` is
  also pasted into Settings/localStorage by hand. If that key ever
  leaks, rotate it in Google AI Studio — there is no server-side copy
  to revoke.

## 2. Supabase RLS — reviewed, 1 issue found and fixed

All 14 tables across migrations 0001–0005 have RLS enabled; every
table has at least a members-only `SELECT` policy
(`is_workspace_member(workspace_id)`). No policy uses `USING (true)`,
`WITH CHECK (true)`, or a `public` role. `SECURITY DEFINER`
functions (`is_workspace_member`, `workspace_role`,
`has_workspace_role`, `handle_new_user`) only read `auth.uid()` and
membership — they cannot leak another workspace's rows.

| Table(s) | Verdict |
| --- | --- |
| profiles | OK. Own row + co-members' rows (needed for member lists) — intended. |
| workspaces, workspace_members | OK. Members read; only owners manage. |
| social_accounts | OK. Members read; owner/editor write; stores only `encrypted_token_ref`, never a plaintext token. |
| posts, post_targets | OK. Viewer is read-only; writers need `created_by = auth.uid()` + role. |
| rss_feeds, rss_seen | **FIXED (Phase 9):** write policies used to allow ANY member, including viewers. Now owner/editor only (migration 0003, policies renamed `*_editor`). The RSS Worker uses the service role key, so its writes are unaffected. |
| inbox_messages, automation_rules, inbox_opt_outs | OK. Members read; owner/editor/approver write as documented. |
| automation_runs, metrics | OK. Members read-only; only the Workers (service role) write — no client insert policy exists, by design. |
| keyword_monitors | OK (migration 0005). Members read; owner/editor manage. |

**Left as-is (low, documented):**

- `members_insert_owner_or_self_first`: a user may insert themselves
  as the first member of a workspace with no members yet. An attacker
  would need the workspace UUID (workspaces are invisible to
  non-members) and would have to win a race against the creator's own
  insert. Accepted; the creator flow inserts the owner row
  immediately after creating the workspace.
- `profiles_select_own_or_shared` reveals display names (not emails
  or tokens) of workspace co-members. Intended for member lists.

**Not yet verifiable:** the two-user isolation RLS test still needs
migrations 0001–0005 applied in the Supabase dashboard SQL editor
(standing blocker: direct Postgres TLS is blocked from this VM) plus
two test users. The policies were reviewed as SQL, not executed.

## 3. Worker routes — auth and CORS

| Worker / route | Auth before Phase 9 | Now |
| --- | --- | --- |
| scheduler `POST /run` | Optional `SCHEDULER_SECRET`; **no secret = anyone could trigger a live publish run** | **FIXED:** without a secret only `?dry_run=1` is allowed; live runs need the Bearer secret. |
| rss `POST /run` | Optional `RSS_SECRET`; **no secret = anyone could trigger a run that creates draft posts** | **FIXED:** without a secret manual runs are refused (401). No dry-run mode exists in the RSS worker. |
| metrics `POST /run` | Already gated: secret required, else dry-run only | No change. |
| inbox `GET /webhook` | Meta verify token | No change. |
| inbox `POST /webhook` | `X-Hub-Signature-256` HMAC-SHA256, constant-time compare | No change. |
| inbox `POST /reply` (new, Phase 9) | — | `INBOX_REPLY_SECRET` Bearer token, **required**; 500 when unconfigured, 401 on mismatch. The reply is sent only after auth, and the thread is marked replied only on success. |
| api-watch | Not a Worker — a GitHub Actions job (Node fetch, no inbound route) | N/A. It only reads public changelog pages. |

**CORS:** no Worker sets `Access-Control-Allow-Origin` (grep: zero
matches). That is intentional: the Workers are server-to-server
(Meta webhooks, cron, manual curl with a secret). Browsers cannot
call them cross-origin, which is the safe default. If a browser ever
needs to call a Worker, add an explicit `WEB_ORIGIN` allowlist — do
not add `*`.

**Bearer comparison:** all Worker secrets use plain `===` string
comparison on a fixed-format `Bearer <secret>` header. That is
acceptable for opaque random secrets (no timing oracle of value);
the MCP token and the Meta webhook signature use constant-time
compare where it matters (see §5 of the MCP README and
`backend/workers/inbox/src/verify.ts`).

## 4. Extension manifest — minimal, no over-broad permissions

`apps/extension/wxt.config.ts` (MV3, verified in the built manifest):

- Permissions: `storage`, `activeTab`, `contextMenus`, `alarms`,
  `notifications` (+ `sidePanel`, added by WXT). No `tabs`,
  no `webNavigation`, no `<all_urls>`.
- Host permissions: only `https://raw.githubusercontent.com/*`
  (update checks). No host access to any social feed — the content
  script only reads the page the user is on when they press Share.
- No remote code; no feed scraping.
- One placeholder to fix before store submission (pre-existing, not
  a vulnerability): the Firefox add-on id is
  `social-hub@socialhub.example` — replace with a real domain id.

## 5. Dependency vulnerabilities — `pnpm audit`

Run 2026-11-28 (first attempt timed out against the npm registry;
second attempt succeeded):

- **14 vulnerabilities: 1 critical, 8 high, 5 moderate.**
- 12 of 14 are `tar` (critical DoS + 8 high path-traversal/overwrite
  + 3 moderate) via `vitest > jsdom > canvas > @mapbox/node-pre-gyp >
  tar`. `canvas` is an **optional** dependency whose builds are
  already denied (`allowBuilds: { canvas: false }` in
  `pnpm-workspace.yaml`) and is never loaded by the app or the tests
  — exposure is limited to install time. No upgrade path exists
  without overriding jsdom's transitive tree; **deliberately left**,
  do not `pnpm audit fix` blindly (it would churn the lockfile for
  no runtime gain).
- 2 moderate are `glob` + `minimatch` via
  `apps/web > vite-plugin-pwa > workbox-build > glob` (build-time
  only; the PWA service worker is generated at build, not at
  runtime). `vite-plugin-pwa` is already at its latest version, so
  no clean upgrade exists; **deliberately left**.
- No vulnerability touches a runtime dependency of the shipped web
  app (React, Supabase client, providers) or any Worker.

## 6. Platform-rule violations — NONE FOUND

Searched the whole repo for scraping, auto-commenting, bulk
messaging, spam automation, fake engagement and browser-automation
libraries (cheerio, puppeteer, playwright in app code — Playwright
exists only as an e2e test devDependency, see §8):

- **No scraping code exists.** The only page fetches are RSS feeds
  (user-added URLs), official changelog pages (api-watch) and the
  YouTube search endpoint.
- **No auto-commenting.** Comments are only *read* (metrics:
  `comments.summary(true)`, `comments_count`).
- **DMs are guarded, not bulk:** Comment-to-DM sends at most one DM
  per comment (first matching rule), with opt-out (`STOP`), dedupe,
  a 20/day per-workspace cap and a messaging window; manual `/reply`
  sends one human-written reply at a time. No bulk unsolicited
  messaging exists.
- **Keyword monitoring** uses only official endpoints (YouTube
  `search.list`); other platforms report `not_available` and are
  never scraped.

## 7. Fixes applied in Phase 9 (small, safe)

1. Scheduler `POST /run`: live runs now require `SCHEDULER_SECRET`
   (dry-run only without it).
2. RSS `POST /run`: manual runs now require `RSS_SECRET`.
3. Migration 0003: `rss_feeds` / `rss_seen` write policies tightened
   from any-member to owner/editor.
4. Migration 0005 (new): `metrics` (members read-only) +
   `keyword_monitors` (owner/editor write), RLS members-only.
5. New `POST /reply` route: `INBOX_REPLY_SECRET` required.
6. MCP server: token hashed (SHA-256) + constant-time verify,
   startup refusal on mismatch, rate limit (30/min), every call
   logged without arguments.

## 8. Deliberately left (not fixed here)

- The 14 `pnpm audit` findings above (transitive, build/test-time
  only, no clean upgrade path).
- Per-account DM tokens via Supabase Vault (Phase 8 follow-up):
  Comment-to-DM still uses Worker-env tokens (`META_PAGE_ACCESS_TOKEN`
  / `META_IG_ACCESS_TOKEN`); per-account encrypted storage is future
  hardening, not a leak (tokens live in Worker secrets, never in the
  repo or the client).
- `members_insert_owner_or_self_first` first-member race (low, §2).
- Firefox add-on id placeholder (§4).
- `new_post` / `schedule` rule triggers exist in the schema but only
  `keyword_comment` is evaluated (Phase 8 limitation, unchanged).
- RLS behavioural tests (two-user isolation) still unrun — needs the
  migrations applied (standing blocker).
