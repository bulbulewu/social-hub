# Social Hub — Deploy (free hosting)

Shortest free path: **Cloudflare Pages (web) + Cloudflare Workers
(scheduler, RSS, inbox, metrics) + Supabase (free project, already
exists)**. GitHub Releases for desktop/Android/extension. Nothing
below has been deployed from here — no Cloudflare account, no GitHub
repo and no platform keys exist yet — so every step lists what *you*
must supply.

## 0. What you must supply (nothing here is invented)

| Secret / account | Where it goes | How to get it |
| --- | --- | --- |
| GitHub account + repo `social-hub` | Push this code; set `VITE_GITHUB_REPO=owner/social-hub` | github.com → New repository |
| Cloudflare account (free) | Pages + Workers | dash.cloudflare.com → Sign up (free) |
| Supabase project (already live: `social-hub`, Singapore, Free) | `.env` (root) + `apps/web/.env` | Already created 2026-11-28; values are in the gitignored `.env` — never commit them |
| Gemini API key (already created, in `.env`) | Paste in Settings → Gemini | Already created 2026-11-28; the web app reads it from Settings/localStorage at runtime |
| Meta app (own) | Worker secrets + Settings setup cards | developers.facebook.com → Create App (Development mode first) |
| Google Cloud client (own) | Worker secrets for YouTube/Blogger | console.cloud.google.com → YouTube Data API v3 enabled |
| X / LinkedIn / TikTok keys | Only if you use those providers | Each platform's developer portal; all three are paid/audit-gated — the UI shows disabled setup cards until then |

## 1. Web app — Cloudflare Pages (free)

1. Push the repo to GitHub.
2. Cloudflare dashboard → Workers & Pages → Create → Pages →
   Connect to Git → pick `social-hub`.
3. Build settings: framework preset **Vite** (or custom):
   - Build command: `pnpm install && pnpm --filter @social-hub/web build`
   - Build output directory: `apps/web/dist`
   - Root directory: leave empty (repo root) — or set to the repo
     root and keep the commands above.
4. Environment variables (Pages → Settings → Environment variables):
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (from `.env`)
   - `VITE_GITHUB_REPO=owner/social-hub` (so the Update Center
     reads `release/version.json` from raw GitHub instead of local)
5. Deploy. Custom domain is optional (Pages → Custom domains).

**Alternative — Vercel (free):** import the same repo, framework
Vite, build command `pnpm --filter @social-hub/web build`, output
`apps/web/dist`, same `VITE_` variables. Cloudflare Pages is the
default because the Workers already live there.

## 2. Workers — `wrangler deploy` (free tier)

Each Worker has a `wrangler.toml` in its folder. From the repo root:

```sh
npx wrangler login
# Scheduler (every minute)
npx wrangler deploy --config backend/workers/scheduler/wrangler.toml
# RSS (every 15 min)
npx wrangler deploy --config backend/workers/rss/wrangler.toml
# Inbox webhooks + /reply
npx wrangler deploy --config backend/workers/inbox/wrangler.toml
# Metrics (nightly 02:00 UTC) + keyword listening
npx wrangler deploy --config backend/workers/metrics/wrangler.toml
```

Secrets — set with `wrangler secret put <NAME>` (never in the repo;
each Worker's `wrangler.toml` header lists its own):

| Worker | Secrets |
| --- | --- |
| all four | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (Supabase → Settings → API → service_role; bypasses RLS on purpose — keep it in Worker secrets only) |
| scheduler | `SCHEDULER_SECRET` (random Bearer token for manual `POST /run`; without it only `?dry_run=1` works), `ALLOW_MOCK_PUBLISH=true` only for local testing, `YOUTUBE_CLIENT_ID` + `YOUTUBE_CLIENT_SECRET` (YouTube publishing — the user's own Google OAuth client; the web app needs `VITE_YOUTUBE_CLIENT_ID` on Vercel) |
| rss | `RSS_SECRET` (required for manual `POST /run`) |
| inbox | `META_APP_SECRET`, `META_VERIFY_TOKEN` (same value as the Meta webhook subscription), `META_PAGE_ACCESS_TOKEN` + `META_PAGE_ID`, `META_IG_ACCESS_TOKEN` + `META_IG_USER_ID` (optional, for Comment-to-DM), `INBOX_REPLY_SECRET` (Bearer token for `POST /reply`) |
| metrics | `METRICS_SECRET` (manual `POST /run`), `YOUTUBE_API_KEY` (optional; keyword listening only — without it no mention is fetched) |

Local run without deploying: `npx wrangler dev --local` inside a
Worker folder (needs `wrangler login` only for remote dev).

## 3. Supabase — apply the migrations (standing step)

Direct Postgres TLS is blocked from this VM, so migrations were
never applied from here. In the Supabase dashboard → SQL editor,
run in order:

1. `backend/supabase/migrations/0001_init.sql`
2. `0002_scheduler_claims.sql`
3. `0003_rss.sql`
4. `0004_inbox.sql`
5. `0005_metrics.sql` (new in Phase 9)
6. `0006_youtube_tokens.sql` (new in YouTube publishing, 2026-11-30 — service-role-only refresh-token table; apply before the first YouTube connect)

Then re-check: `GET /rest/v1/profiles` should return `[]` with
HTTP 200 for the anon key (RLS denies anonymous rows — correct).

## 4. What is NOT deployed from here

- **No hosting account exists.** No Cloudflare Pages site, no
  Worker URL, no Vercel project has been created; the steps above
  are for the user to run.
- **No GitHub repo exists.** The api-watch workflows, Tauri updater
  endpoint and extension update URL all carry `OWNER` placeholders
  until the repo is created and the owner is substituted.
- **No desktop/Android/store builds.** Tauri needs Rust on a PC;
  Capacitor needs JDK 17 + Android SDK; stores need their one-time
  fees (Play ~$25, Chrome Web Store ~$5). GitHub Releases (APK/EXE/
  DMG/extension zip) is the free alternative — see the Phase 4 notes
  in `docs/PROGRESS.md`.
- **No Meta/Google/X/LinkedIn/TikTok developer app exists.** Live
  publishing, webhooks and Comment-to-DM stay in demo mode until the
  user creates their own apps and passes App Review where required.
- **No live publish, live metrics pull or live deployment has ever
  happened from this repo.** Everything new in Phase 9 runs in
  demo/mock mode until keys are supplied.

## 5. After the first deploy — smoke checks

- [ ] Web app loads, sign-up works (Supabase Auth), demo banner is gone
- [ ] Create a workspace → schedule a post → scheduler publishes it
- [ ] Inbox webhook verifies (Meta dashboard shows a green tick)
- [ ] Metrics appear in Analytics the morning after the first publish
- [ ] Update Center shows the local version; tag `v0.1.1` and check
      the desktop updater / Android APK link / extension badge paths
