# Social Hub — Progress

## Phase 0 — Product spec & repo setup

- [x] **0.1 PRD done (2026-11-28).** `docs/PRD.md` — personas, user stories
      per module, MVP vs later, non-goals, free-tier risks, what to cut
      if a platform API is unavailable. Source: the 6-tool comparison docx.
- [x] **0.2 Repo setup done (2026-11-28).** pnpm + turborepo monorepo
      created per `docs/GUIDE-BN.md` section 4. Placeholder packages only —
      no app frameworks installed yet. `pnpm install` and
      `pnpm -r typecheck` pass. First git commit made.

## Phase 1 — Web shell + Auth & workspaces

- [x] **1.1 Web UI shell done (2026-11-28).** React 19 + Vite 8 +
      TypeScript + Tailwind 4 in `apps/web`: sidebar (9 pages), top bar
      with workspace switcher + bell, dark/light theme, Bangla/English
      i18n (default Bangla, all strings in `src/i18n/`, never hardcoded),
      empty-state screens for all 9 pages, installable PWA with offline
      shell (vite-plugin-pwa, manifest + Workbox). Mock/demo data only.
- [x] **1.2 Supabase Auth + workspaces done (2026-11-28).**
      `@supabase/supabase-js` in `apps/web` (email + Google login UI).
      SQL migration `backend/supabase/migrations/0001_init.sql`: profiles,
      workspaces, workspace_members (owner|editor|approver|viewer),
      social_accounts (encrypted_token_ref only, no plaintext token),
      posts, post_targets — all with RLS (members-only visibility).
      RLS tests in `backend/supabase/tests/rls_tests.sql` (structural
      checks + one behavioural test per table, two-user isolation).
      UI: sign up / sign in, create workspace, switch workspace, invite
      member by email. `.env.example` has only placeholders.
      **Honest status: NO Supabase project exists yet, so the app runs in
      local demo mode (localStorage session) with a visible banner
      "ডেমো মোড — Supabase কী দিলে লাইভ হবে". Nothing live is claimed.**
      `pnpm install`, `pnpm -r typecheck`, web `build` and preview-curl
      all verified.

## Phase 2 — Scheduler, calendar, provider adapters

- [x] **2.1 Provider interface done (2026-11-28).**
      `packages/providers`: `SocialProvider` interface (`id`, `connect()`,
      `refreshToken()`, `publish(post)`, `getMetrics(externalId)`,
      `capabilities { text, image, video, carousel, schedulingNative }`),
      per-platform character limits (`PLATFORM_LIMITS`: X 280, LinkedIn
      3000, Facebook 63206, Instagram 2200, YouTube 5000, TikTok 2200),
      `MockProvider` simulating success / flaky / rate-limit / permanent
      failure with idempotent publish (same id returns the original
      result), `ProviderRegistry` + `createDefaultRegistry()` (mock for
      all six platforms), capability validation helper. Vitest: 15 tests
      pass (`pnpm --filter @social-hub/providers test`). **No real
      platform API is called — real adapters land in Phase 3.**
- [x] **2.2 Composer + Calendar done (2026-11-28).** `apps/web`:
      Composer — rich text box (bold/italic/bullet toolbar + rendered
      preview), per-platform preview cards with character limits and
      over-limit / needs-media warnings, media upload (Supabase Storage
      bucket `media` when live; data-URL demo storage, max 2 MB/post,
      clearly labelled in demo mode), platform checkboxes, Save draft /
      Schedule with date + time + timezone picker (default Asia/Dhaka,
      stored as UTC ISO). Calendar — real week and month views, posts as
      colored chips by status (draft grey, pending amber, scheduled blue,
      published green, failed red), HTML5 drag-and-drop to reschedule
      (keeps time of day), click a chip to edit in the Composer.
      Posts live in the `posts`/`post_targets` shape (`lib/posts.tsx`:
      localStorage in demo mode, Supabase tables when live; Phase 1
      drafts auto-migrate to draft posts). Approval step: default ON —
      editors submit, owners/approvers approve/reject; nothing becomes
      `scheduled` without approval (toggleable by approvers).
      Dashboard now shows real scheduled / pending / published counts.
      i18n extended in `bn.ts` + `en.ts` together. Timezone conversion
      verified headlessly (Dhaka 10:30 → 04:30 UTC, DST round-trips).
      **Demo-mode check recorded: create → submit → approve → scheduled
      post visible on the calendar and surviving reload is verified
      through the localStorage round-trip + build/preview; no live
      browser click-through was possible from this environment.**
- [x] **2.3 Server-side scheduler done (2026-11-28).**
      `backend/workers/scheduler`: Cloudflare Worker with Cron Trigger
      every minute (`wrangler.toml`), `runScheduler` core (env-agnostic)
      + `SupabaseStore` over REST with the service role key from Worker
      secrets only (never in the repo). Retry + exponential backoff
      (rate-limit honours `retryAfterMs`; permanent errors fail at once),
      dry-run flag, manual `POST /run` (Bearer `SCHEDULER_SECRET` when
      set). Idempotency: claim via `locked_at`/`attempt_id` (new
      migration `0002_scheduler_claims.sql`; stale locks > 10 min are
      reclaimable) + provider-side idempotency key. **Exactly-once
      harness passes** (`pnpm --filter @social-hub/scheduler test`, 9
      tests): 20 due posts publish exactly once each across two cron
      fires AND across two concurrent overlapping runs; flaky retry,
      rate-limit retry, dry-run, permanent failure, missing provider,
      already-claimed skip, stale-lock reclaim all covered.
      **Honest status: no Cloudflare account, no Supabase project, no
      platform credentials exist — the Worker has never been deployed,
      and without `ALLOW_MOCK_PUBLISH=true` it registers no providers
      and publishes nothing. Real providers land in Phase 3.**
- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all 11 workspace projects;
  `pnpm --filter @social-hub/web build` passes; web preview serves
  HTTP 200; provider tests 15/15; scheduler tests 9/9.

## Phase 3 — Real platform connections + Bulk/RSS

- [x] **3.1 Facebook + Instagram done (2026-11-28).**
      `packages/providers`: `FacebookProvider` (Graph API v26.0 —
      `POST /{page-id}/feed|photos|videos`, Reels via `/video_reels`,
      native scheduling with `published=false` +
      `scheduled_publish_time`, long-lived token exchange, Page token
      via `GET /me/accounts`) and `InstagramProvider` (container →
      poll `status_code` until FINISHED → `media_publish`; single
      image, Reels, carousel; no native scheduling — the scheduler
      publishes at the due time). Tokens server-side only; expired
      tokens surface `needsReconnect` ("reconnect needed"). Tests
      with mocked HTTP assert the exact endpoints/bodies.
      `docs/API_NOTES.md` lists every permission and why (Meta App
      Review). **Demo mode: no Meta app exists, fixtures only.**
- [x] **3.2 YouTube done (2026-11-28).** `YouTubeProvider` (Data API
      v3 — resumable upload `videos.insert`, session URI + PUT with
      `Content-Range` + progress callback, title/description/tags from
      the post body, thumbnail via `thumbnails.set`, Shorts flag,
      scheduled publish via `privacyStatus=private` + `publishAt`).
      `YouTubeQuotaTracker`: current rules (June 2026) — 100
      uploads/day in their own bucket (1 unit each) + 10,000 shared
      units/day; blocks uploads when the upload bucket is exhausted
      or ≥90% of shared units are used, with a Bangla message.
      Settings shows a quota meter (uploads/units used vs limits).
      **Demo mode: no Google Cloud client exists, fixtures only.**
- [x] **3.3 X, LinkedIn, TikTok done (2026-11-28).**
      `XProvider` (API v2 `POST /2/tweets`, v2 media upload
      INIT/APPEND/FINALIZE, OAuth 2.0 PKCE, free tier 1,500
      posts/month — flagged `limited-free`), `LinkedInProvider`
      (`POST /rest/posts` with `Linkedin-Version: 202611`, image via
      `initializeUpload`, posts as the member with `w_member_social`;
      metrics unavailable — `r_member_social` is closed, so zeros),
      `TikTokProvider` (inbox draft mode by default — `video.upload`,
      no audit, returns `draft: true`; Direct Post refused while
      unaudited — never a private surprise post). `PROVIDER_ACCESS`
      metadata + Settings "connect account" cards: gated providers
      show a disabled card with step-by-step setup instructions.
      **Demo mode: no X/LinkedIn/TikTok credentials exist.**
- [x] **3.4 Bulk CSV + RSS done (2026-11-28).**
      `packages/core`: CSV parse/validate (columns
      date,time,timezone,platforms,text,media_url; row-level errors;
      Dhaka→UTC conversion; downloadable template) + RSS parse/
      template/dedupe by guid. `backend/workers/rss`: Cloudflare
      Worker cron every 15 min (reuse of the scheduler's store
      pattern), migration `0003_rss.sql` (`rss_feeds` + `rss_seen`,
      RLS). Web: Automations page has Bulk Import (file upload,
      preview table with errors, import as scheduled posts) and RSS
      (add feeds, template/frequency/targets, fetch-now with dedupe).
      **Tests prove DONE WHEN: 100-row CSV imports with exactly 3
      bad rows flagged (core 17/17); RSS creates zero duplicates on
      two runs (rss worker 2/2).**
- Shared provider base (`packages/providers/src/base.ts`): injected
  credentials only, demo mode = recorded fixtures, idempotent
  publish on `PostInput.id`, HTTP errors mapped to
  `ProviderErrorKind`, `createRealRegistry()` registers all six
  real adapters (demo by default). Official docs for every platform
  were fetched via web search before coding (see
  `docs/API_NOTES.md` for the source list). **Honest status: no
  Meta app, Google Cloud client, or X/LinkedIn/TikTok credentials
  exist — every provider is DEMO/MOCK until the user supplies their
  own keys (what to supply is in `docs/API_NOTES.md` and in the
  Settings setup cards). No live publish has ever happened.**
- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all 12 workspace projects;
  `pnpm --filter @social-hub/web build` passes; provider tests
  56/56 (was 15/15); core tests 17/17; scheduler tests 9/9;
  RSS worker tests 2/2.

## Phase 4 — Desktop + Android + extension + Update Center

- [x] **4.1 Update client done (2026-11-28).**
      `packages/update-client`: `UpdateClient` fetches `release/version.json`
      (GitHub raw URL with ETag/`If-None-Match` caching, 304 reuse, cached
      payload fallback) on app start and every 6 hours (`POLL_INTERVAL_MS`),
      compares semver, returns `{ updateAvailable, severity, releases[]
      since current }` plus `blocked` (current < `minSupported`) and
      `requiredReleasesFor(result, connectedPlatforms)` (required banner
      only for connected/affected platforms). Semver handles `v`-prefix,
      short versions, prerelease ordering, build metadata, garbage input
      (never throws). Schema is the GUIDE-BN.md §5 shape (`latest`,
      `minSupported`, `releases[]` with `type`, `severity`, `platform`,
      `title_bn/en`, `what_changed_bn/en`, `what_to_do_bn/en`, `affects[]`,
      `download{}`) — `docs/ARCHITECTURE.md` holds no separate schema, it
      points at §5. Web wiring (`apps/web`): `lib/updates.tsx`
      (`UpdateProvider`, changelog.json merged in as a second source),
      new `pages/Updates.tsx` (release cards: type, affected platforms,
      what-changed / what-to-do lists in Bangla/English, Download button —
      disabled with a clear note while no download link exists), TopBar
      bell badge = number of new releases, `UpdateScreen` replaces normal
      use below `minSupported`. **Local/dev source:** no GitHub repo
      exists yet, so the client defaults to `/release/version.json`
      served by the web app (copies of repo-root `release/*.json` in
      `apps/web/public/release/`, labelled local/dev); set
      `VITE_GITHUB_REPO=owner/social-hub` to switch to the raw-GitHub URL.
      **Tests: 21/21** (`pnpm --filter @social-hub/update-client test`:
      semver edge cases, 304/ETag, offline-with-cache, offline-no-cache,
      HTTP 500, bad JSON, poll start/stop). Current `release/version.json`
      has `releases: []`, so the page correctly shows "up to date" —
      no release was invented to demo a card.
- [x] **4.2 Desktop (Tauri 2) done — config complete, build NOT run here
      (2026-11-28).** `apps/desktop/src-tauri/`: `tauri.conf.json`
      (loads `../../apps/web/dist`, CSP, updater endpoint
      `https://github.com/OWNER/social-hub/releases/latest/download/latest.json`
      with pubkey placeholder `REPLACE_WITH_TAURI_UPDATER_PUBLIC_KEY`),
      `Cargo.toml` (tauri 2 + updater/dialog/notification/autostart/
      single-instance/deep-link/opener plugins), `src/main.rs` (system
      tray with Show / auto-start toggle / Check for updates / Quit,
      single-instance focus, close-to-tray, `socialhub://auth` deep link
      forwarded as a window event, updater check on start + from the tray
      with a confirm dialog), `capabilities/default.json`, icons
      (`icon.png` copied from the web app; `.ico`/`.icns` generated on
      the PC with `pnpm tauri icon`). Tauri CLI 2.12.6 installed and
      runs; **`pnpm tauri build` fails here as expected: no Rust
      toolchain on this machine** (`cargo metadata: No such file or
      directory`). The Rust code is written from the Tauri 2 API but
      **has never been compiled — treat main.rs as uncompiled until the
      PC build**. `.github/workflows/release-desktop.yml` is now real:
      matrix Windows/macOS/Linux on tag `v*`, Rust + Node 24 + pnpm,
      `tauri-action` with `TAURI_SIGNING_PRIVATE_KEY` secrets, draft
      release. YAML validated by parse.
- [x] **4.3 Android (Capacitor 8) done — config complete, build NOT run
      here (2026-11-28).** `apps/android`: Capacitor 8.6.3,
      `capacitor.config.ts` (PushNotifications presentation options,
      LocalNotifications, Camera), real native project from
      `cap add android` (Gradle wrapper, `MainActivity.java` forwards
      ACTION_SEND share-target as `socialhub:shared-content` and VIEW
      intents as `socialhub:deep-link`, `AndroidManifest.xml` with
      share-target intent-filters, `socialhub://auth` deep link and an
      https App Link on placeholder host `auth.socialhub.example` —
      replace with a real domain + `assetlinks.json` before use,
      permissions POST_NOTIFICATIONS/CAMERA/READ_MEDIA_*), release
      signing config reading `ANDROID_KEYSTORE_*` env (unsigned without
      it, by design), `src/index.ts` (FCM `registerPush()` — reports
      `no-fcm-config` until `google-services.json` exists; local
      notifications; camera picker; share/deep-link listeners;
      `checkAndroidUpdate()` — Play Store installs defer to the store,
      others get the GitHub APK link from version.json, undefined until
      a repo exists). `cap sync android` works here. **Gradle build
      fails here as expected: no Java and no Android SDK**
      (`JAVA_HOME is not set`, `ANDROID_HOME` empty). `.github/workflows/
      release-android.yml` is now real: JDK 17 + Android SDK, web build
      + `cap sync`, keystore from `ANDROID_KEYSTORE_BASE64` secret,
      signed APK attached to the release + AAB as artifact. YAML
      validated by parse.
- [x] **4.4 Browser extension (WXT, MV3) done — builds and zips here
      (2026-11-28).** `apps/extension` (WXT 0.21.5 + React): popup =
      quick composer (text, platform chips, save draft to
      `chrome.storage.local`, recent drafts, demo-mode note); side panel
      = today's drafts (calendar summary), inbox summary (empty/demo),
      update status + check-now, settings (web app URL, update URL
      override); content script = floating "Share to Social Hub" button
      (title, URL, selected text, og:image/largest image) + context
      menu (page/selection/image/link) via the background worker;
      background = `chrome.alarms` 6-hour poll of version.json, badge +
      notification on a new version/platform-change. Permissions are
      minimal: storage, activeTab, contextMenus, alarms, notifications
      (+ sidePanel, added by WXT), host permission only
      `raw.githubusercontent.com`. No remote code, no feed scraping.
      Auth reuses the Supabase client (`src/lib/auth.ts`, demo mode
      while no keys exist). **Build passes here:** `pnpm --filter
      @social-hub/extension build` (chrome-mv3, 470 KB) and `wxt zip`
      produce store-ready `.output/social-hubextension-0.1.0-chrome.zip`
      (142 KB) and `-firefox.zip` (MV2, 161 KB incl. sources zip).
      Built manifest verified: MV3, exact permission list above.
      Two real bugs found and fixed while building: (1) WXT auto-imports
      injected `wxt/utils/storage` into the bundled update-client —
      fixed by `imports: false` in `wxt.config.ts` AND renaming the
      update-client `storage` option/field to `store` (the bare
      `storage` identifier was the trigger); (2) `browser.runtime.getURL`
      is not in WXT's browser typings — notifications use
      `chrome.runtime.getURL`.
- **Honest status, Phase 4:** no GitHub repo, no signing keys, no store
  accounts, no Firebase project, no Supabase project exist — every
  updater/download/push path is wired but labelled not-live; no URL,
  key, token or account was invented. The web Update Center works
  end-to-end against the local/dev source; the extension builds and
  zips for real; Tauri and Capacitor are config-complete but their
  native builds have never run.
- **Exact remaining PC steps (do on a PC, in order):**
  1. Create the GitHub repo (e.g. `social-hub`), push this code, then
     replace every `OWNER` placeholder with the real owner: Tauri
     `tauri.conf.json` updater endpoint, extension
     `src/lib/update-check.ts` `DEFAULT_UPDATE_URL`, and set
     `VITE_GITHUB_REPO` for the web app. Publish `release/version.json`
     + `latest.json` (Tauri) via the release workflows.
  2. Desktop signing: on the PC install Rust (`rustup`), run
     `pnpm tauri signer generate -w ~/.tauri/social-hub.key`, paste the
     public key into `tauri.conf.json` `plugins.updater.pubkey`, add the
     private key + password as repo secrets
     `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`,
     run `pnpm tauri icon src-tauri/icons/icon.png`, then
     `pnpm --filter @social-hub/desktop build` (or tag `v0.1.1` and let
     the workflow build). Windows code signing (paid) is optional —
     without it SmartScreen will warn.
  3. Android signing + FCM: install Android Studio / SDK + JDK 17,
     create a release keystore (`keytool -genkeypair … -alias socialhub`),
     add `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` /
     `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD` as repo secrets,
     create a Firebase project and drop `google-services.json` into
     `android/app/` (or `GOOGLE_SERVICES_JSON_BASE64` secret), then
     `./gradlew assembleRelease bundleRelease` in `apps/android/android`
     (or tag `v*` for the workflow). Play Store: one-time ~$25 fee,
     Play Console listing, privacy policy + Data Safety form, closed
     testing before production. Play In-App Updates (Play Core) is NOT
     wired — no official Capacitor plugin exists; add it natively if
     the Play listing is used, otherwise the GitHub APK link applies.
     Replace the App Links placeholder host `auth.socialhub.example`
     with a real domain + `assetlinks.json` (release SHA-256).
  4. Extension stores: Chrome Web Store one-time ~$5 fee, Edge Add-ons
     (free), Firefox Add-ons (free); replace the Firefox gecko id
     `social-hub@socialhub.example` with a real domain id before
     submission; upload the zips from `apps/extension/.output/`.
     Store review takes ~1–3 days.
  5. After the first real release: tag `v0.1.1`, verify the desktop
     updater prompts in-app, the Android update card shows the APK
     link, and the extension badge fires — the DONE WHEN from Prompts
     4.2–4.4 cannot be checked until the repo + keys exist.
- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all workspace projects;
  `pnpm --filter @social-hub/web build` passes (preview serves
  `/release/version.json` + index HTTP 200); update-client tests 21/21;
  core 17/17; providers 56/56; scheduler 9/9; rss-worker 2/2;
  extension `build` + `zip` pass (chrome + firefox); all 4 workflows
  parse as valid YAML. Tauri build NOT run (no cargo/rustc — recorded
  above); Gradle build NOT run (no Java/Android SDK — recorded above).

## Phase 5 — AI writer (BYOK Gemini): captions + 30-day planner + Ask-Your-Data

- [x] **5.1 AI client + captions done (2026-11-28).**
      `packages/ai`: `GeminiClient` — direct client → Google calls
      (`POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`,
      header `x-goog-api-key`, body `contents[]` + optional
      `generationConfig.responseMimeType="application/json"` +
      `responseSchema`). Default model `gemini-3.8-flash`, fallback
      `gemini-3.5-flash-lite` on a retired-model 404. Endpoint/model
      facts verified 2026-11-28 from the official docs
      (https://ai.google.dev/gemini-api/docs/models — crawled
      2026-11-28 10:52 UTC: `gemini-2.5-flash` is DEPRECATED and routes
      to `gemini-3.5-flash-lite` from 2026-12-01; current stable models
      are `gemini-3.8-flash` / `gemini-3.5-flash-lite`).
      `GeminiKeyStore`: the user's own free key stored locally,
      AES-GCM-encrypted under a random per-device key in localStorage
      (keyed-XOR fallback when WebCrypto is unavailable), NEVER sent
      to any Social Hub server. `GeminiError` kinds: quota (429
      RESOURCE_EXHAUSTED, `RetryInfo.retryDelay` parsed, PerDay
      detected → no retry, clears midnight Pacific), auth, not_found,
      server, network; per-minute 429 / 5xx retried once after the
      delay, auth and daily-quota never retried. Prompt templates
      versioned in `packages/ai/prompts/v1/` (caption, hashtags,
      rewrite, ideas, planner, ask-data) + `src/prompts.ts`.
      Composer AI Studio section (`components/AiStudio.tsx`): caption
      per platform (tone, length, Bangla/English), hashtags, rewrite /
      shorten / expand, idea generator; results can be inserted into
      the post. Settings has a Gemini card: key input + Save + Test
      connection + link to aistudio.google.com/app/apikey + a short
      Bangla 5-minute guide. **No key = clearly-labelled demo/mock
      generator** (`source: "demo"`, "ডেমো মোড — আপনার ফ্রি Gemini কী
      দিলে আসল AI চলবে"); the rest of the app keeps working.
      **Tests: 27/27** (`pnpm --filter @social-hub/ai test`: mocked
      Gemini HTTP incl. endpoint/header/body, JSON mode, 429 +
      retryDelay + PerDay, one retry then success, auth no-retry,
      404→lite fallback, no-key demo, keystore round-trip).
- [x] **5.2 30-day planner + Ask-Your-Data done (2026-11-28).**
      Planner (`packages/ai/src/planner.ts` + `components/Planner.tsx`
      in the Composer): wizard asks 5 questions (niche, audience,
      goals, platforms, posting frequency) + start date; Gemini is
      called with the JSON schema (`PLAN_JSON_SCHEMA`, exactly 30
      days); `parsePlanResponse` strictly validates (30 days, day
      numbers 1–30 in order, YYYY-MM-DD dates, non-empty
      title/caption, platforms only from the requested set, HH:MM
      bestTime — any defect rejects the whole plan); the user edits
      the 30-day preview, then "Create all as drafts" creates 30
      draft posts in the posts store (planned date/time kept in the
      draft body, since a dated post would become `scheduled`).
      Ask-Your-Data (`packages/ai/src/askdata.ts` + new
      `pages/Analytics.tsx`, replacing the empty Analytics page):
      chat panel answering from a FIXED read-only query set only
      (top_posts, best_time, growth, overview), routed locally by
      keyword (Bangla + English) — the model never gets raw SQL or
      raw rows; with a key Gemini only rephrases the computed
      summary, in demo mode the summary itself is the answer.
      **DONE WHEN verified: mocked Gemini plan → 30 drafts
      (planner test); "what was my best post last month?" answers
      from real rows — demo rows in demo mode (deterministic 12-row
      set: best post "Winter sale is live", engagement 560; best
      hour 20:00; total reach 30,500).**
- **Honest status, Phase 5:** no Gemini key, no Supabase project, no
  platform credentials exist — every AI call runs in demo mode until
  the user pastes their own free key in Settings; no API key, model
  response or account was invented. Only mock key strings appear in
  the repo, inside tests (`"test-key-123"`,
  `"AIzaSyTestKey123456"` — not real keys). No live Gemini call has
  ever been made from this repo.
- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all workspace projects;
  `pnpm --filter @social-hub/web build` passes; web preview serves
  HTTP 200; ai tests 27/27; providers 56/56; core 17/17; scheduler
  9/9; rss-worker 2/2; update-client 21/21.

## Phase 6 — Creative Studio (layer editor, Brand Kit, templates, stock, AI image)

- [x] **6. Creative Studio done (2026-11-28).**
      `packages/media`: layer-based design model (`design.ts` —
      text/rect/circle/image layers, `validateDesign`,
      add/remove/update/move/duplicate, `resizeDesign` between
      presets, `HistoryStack` undo/redo capped at 50), platform
      presets (`presets.ts`: IG post 1080×1350, Story 1080×1920,
      YouTube thumbnail 1280×720, X 1600×900, square 1080×1080;
      exports render at exactly those pixels), 12 JSON templates
      (`templates/*.json`, all validated + inside their canvas),
      Brand Kit (`brandkit.ts`: logo data URL, exactly 3 colors,
      exactly 2 fonts per workspace; localStorage in demo mode, same
      shape ready for a Supabase `brand_kits` table when live),
      stock search (`stock.ts`: Unsplash `search/photos` + Pexels
      `/v1/search`, user's own key sent straight to the provider,
      attribution kept on every photo; **with no key no provider
      endpoint is ever called — local SVG demo placeholders labelled
      "ডেমো" instead**), image-gen mapping (`imagegen.ts`:
      preset → Gemini aspect ratio). `packages/ai`: new
      `GeminiClient.generateImage` (model `gemini-2.5-flash-image`,
      `responseModalities: ["TEXT","IMAGE"]`, image returned as
      `inlineData` data URL; no key → `GeminiError("no_key")`,
      never a faked image; quota/auth/server kinds reused so the UI
      shows the matching Bangla message).
      Web (`apps/web`): new `pages/Media.tsx` (template gallery,
      Brand Kit editor, stock panel with per-provider key store —
      AES-GCM encrypted in localStorage, same design as the Gemini
      keystore — setup card + key links, demo results labelled,
      "Generate image" panel with a no-key setup card) and
      `components/StudioEditor.tsx` (Konva 10 + react-konva 19:
      drag/resize/rotate via Transformer, alignment guides snapping
      to canvas centre / other layers, undo/redo incl. Ctrl+Z,
      preset switch with proportional resize, export PNG/JPG at
      preset pixels + download). **Composer attach works:**
      "Attach to Composer" saves the export to a one-time
      localStorage handoff (`lib/studio.ts`, cleared on take) and
      the Composer picks it up on mount as post media (2 MB demo
      budget enforced, with a "too big — export JPG" message);
      Composer also has a "Design in the Studio" button. The Media
      page is lazy-loaded so Konva does not bloat the main bundle.
      All UI strings in `i18n/bn.ts` + `en.ts` together.
      **Tests: media 37/37, ai 31/31** (presets, export dims,
      template load/validate, Brand Kit storage, stock no-key +
      mocked providers + attribution, image model + quota/auth
      mapping, undo/redo stack, resize).
- **Editor choice — Konva, not Fabric.js:** Fabric 6 was tried
  first and installs, but it pulls node-canvas as an optional
  dependency whose native install script has no prebuilt binary
  for Node 24 and fails the whole `pnpm install`. Konva is pure
  JS and installs cleanly. Side effect found while doing this:
  node-canvas was ALREADY in the lockfile (optional dep of jsdom /
  WXT), so any lockfile change tripped pnpm 12's
  `ERR_PNPM_IGNORED_BUILDS`; fixed with `allowBuilds:
  { canvas: false }` in `pnpm-workspace.yaml` (canvas is never
  loaded by the app or the tests) — `pnpm install` passes again.
- **Honest status, Phase 6:** no Unsplash/Pexels key exists, so
  stock search is demo-only until the user adds their own key in
  the Media page. A Gemini key NOW EXISTS (created 2026-11-28
  17:01, in the project's gitignored `.env` as `GEMINI_API_KEY`,
  verified live against the models list — `gemini-2.5-flash-image`,
  `gemini-3.8-flash` and `gemini-3.5-flash-lite` all listed); the
  web app reads the key from Settings/localStorage at runtime, so
  image generation goes live once the key is pasted into Settings
  — no live image call has been made from this repo yet.
- **Live test RESOLVED by the coordinator (2026-11-28):** the
  temp live test timed out because `gemini-3.8-flash` (the client
  default) sometimes STALLS with no response at all (direct probe:
  request aborted after 30 s with no reply, while
  `gemini-3.5-flash-lite` answered in 0.7 s; earlier the same
  model returned HTTP 503 "high demand"). Fix in
  `packages/ai/src/client.ts`: per-request timeouts (30 s text,
  120 s image, via AbortController + Promise.race so a stall
  fails fast), 503/timeout now falls back to
  `gemini-3.5-flash-lite` like a retired-model 404, `testConnection`
  uses the retry/fallback path, and total retry wait is capped
  (~15 s). Mocked tests added (503 fallback, stall-timeout
  fallback, image timeout = server error). **Live re-test PASSES:**
  `testConnection` ok=true via `gemini-3.5-flash-lite`, and a real
  caption came back from Gemini ("Stay warm and stylish this
  season with our special winter sale…"). The temp live test file
  was deleted after the run; no key value was ever printed, logged
  or committed. `gemini-2.5-flash` returns 404 via v1beta
  generateContent — do not use it as a default.
- **Not verified headlessly:** the Konva canvas itself rendering
  and a mouse drag in the editor (no browser automation in this
  environment). Verified instead: build + typecheck + 37 media
  tests + the full template→export-dimensions→handoff logic in
  tests, and the built app serving over preview. The user should
  open Media → a template → drag a layer → Export → "Attach to
  Composer" once in a real browser.
- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all workspace projects;
  `pnpm --filter @social-hub/web build` passes; media tests 37/37;
  ai tests 35/35 (31 + 4 new: 503 fallback, testConnection
  fallback, stall-timeout fallback, image timeout); providers
  56/56; core 17/17; scheduler 9/9; rss-worker 2/2;
  update-client 21/21; extension build passes (Chrome + Firefox
  zips). Live Gemini test PASSES (see note above).

## Phase 7 — Video Studio + Avatar

- [x] **7. Video Studio + Avatar done (2026-11-28).**
      `packages/media`: timeline model (`video.ts` — scenes, overlays,
      script, aspect presets 9:16 720×1280 / 1:1 720×720 / 16:9
      1280×720, 30 fps, max 60 s total, pure add/remove/update/move
      ops), 10 viral Reels/Shorts JSON templates
      (`templates/video/*.json` — hook + middle scene + CTA, 3 scenes,
      30 s each, all validated), auto-captions (`captions.ts` —
      **estimated** word timing at 150 wpm from the script, labelled
      "estimated" everywhere; SRT + ASS builders, ASS burned in with
      bottom-centre style), text-to-speech voiceover (`tts.ts` —
      browser/OS `speechSynthesis` first, voice picking
      exact → family → default, speech-duration estimate; honest
      limit recorded in the code: speechSynthesis audio cannot be
      captured, so the exported MP4 gets a voiceover only from an
      uploaded audio file), FFmpeg.wasm export (`ffmpeg.ts` —
      **single-threaded** `@ffmpeg/core` 0.12.9, so NO SharedArrayBuffer
      and NO COOP/COEP headers are needed; **lazy-loaded** — the
      ~30 MB core is fetched from the jsDelivr CDN only when the user
      exports, never bundled; pure `buildSlideshowExportArgs` builds
      the filter graph: per-slide scale/pad → concat → ASS subtitles
      → amix of music (volume 0.3) + voiceover (1.0) → libx264/aac
      MP4), Avatar (`avatar.ts` — `AvatarProvider` interface +
      `ByokAvatarProvider` BYOK stub: `not_configured` without a key,
      `not_connected` with one, `generate()` ALWAYS throws
      `AvatarError` — no avatar video is ever faked; no provider
      endpoint is wired, no key/account exists).
      Web (`apps/web`): new lazy-loaded `pages/Video.tsx` (sidebar
      entry "ভিডিও" 🎬, template gallery, timeline editor, script +
      caption preview with estimated-times label, voiceover preview
      with voice/rate pickers, music + voiceover-audio upload,
      export with engine-load + render + export progress, in-page
      video preview, download, "Attach to Composer" — extends the
      Studio handoff `lib/studio.ts` to `kind: "video"` with the
      Composer showing its own "video attached" message; attach
      refuses over the 2 MB demo budget with a clear message) and an
      Avatar section ("Add your key to enable" — key stored encrypted
      via `EncryptedKeyStore`, generate button honestly reports
      "not available — no provider connected"). All UI strings in
      `i18n/bn.ts` + `en.ts` together. `packages/ai/src/client.ts`
      untouched (retry/timeout/fallback logic unchanged).
      **Tests: media 70/70** (37 old + 33 new: timeline, captions,
      video templates, avatar stub, TTS, export argv; 1 skipped =
      the gated headless test below).
- **Headless export — NOT verified in this VM (recorded honestly).**
      Two attempts, both failed for environment reasons, not code
      reasons: (1) direct vitest/Node run — `@ffmpeg/ffmpeg` 0.12.15's
      Node entry is a stub that throws "ffmpeg.wasm does not support
      nodejs"; (2) bypassing the stub with the browser ESM build +
      a `worker_threads` Worker shim (local core files, `classWorkerURL`
      shim) — the engine-load handshake hung with no reply for the
      full 170 s timeout. The gated test
      (`src/__tests__/headless-export.test.ts`, runs only with
      `SH_HEADLESS_EXPORT=1`) documents both attempts and is expected
      to fail in Node. **The DONE WHEN "30-second 9:16 video with
      captions and voiceover exports" is therefore NOT proven here —
      it needs a real browser check: open Video → a template →
      Export in Chrome/Firefox and confirm the MP4 downloads and
      plays.** What IS proven: build + typecheck + 70 media tests +
      the full template → timeline → argv → handoff logic, and the
      built app serving the Video chunk over preview. The export
      code path (slide render → `exportSlideshowVideo`) is the same
      code the browser runs; only the WASM execution itself is
      unverified.
- **Honest status, Phase 7:** no avatar provider key, account or
  endpoint exists — avatar video is a stub by design, nothing is
  faked. Captions are estimated timing until a real speech-to-text
  is wired. No video export has ever run successfully anywhere yet
  (see headless note above). A Gemini key exists in `.env` but
  Phase 7 uses no Gemini calls.
- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all 13 workspace projects;
  `pnpm --filter @social-hub/web build` passes (Video page is its
  own 20 KB chunk; @ffmpeg/ffmpeg loader glue is ~5 KB in separate
  chunks; the ~30 MB WASM core is NOT in the bundle — `ffmpeg-core`
  appears 0 times in the main chunk); web preview serves index
  HTTP 200 + Video chunk HTTP 200; media tests 70/70; ai 35/35;
  providers 56/56; core 17/17; scheduler 9/9; rss-worker 2/2;
  update-client 21/21; extension `build` passes (Chrome MV3,
  470 KB). Note: this VM has no `pnpm` on PATH — the corepack
  cache binary `~/.cache/node/corepack/v1/pnpm/12.23.0/pnpm`
  was used (the task's `/usr/bin/pnpm` does not exist here).

## Supabase — LIVE project wired (2026-11-28)

- **Project "social-hub" EXISTS and is live:** Free plan, Singapore
  region (ap-southeast-1), status Healthy. Lives under the
  bulbulworka1@gmail.com org (GitHub sign-in). Credentials are in the
  gitignored repo-root `.env` (`SUPABASE_URL`,
  `SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`,
  `SUPABASE_DB_PASSWORD`, plus `VITE_SUPABASE_URL` /
  `VITE_SUPABASE_ANON_KEY` for the web app). Anon key verified:
  auth health endpoint returns HTTP 200.
- **Web app wired to live:** `apps/web/.env` (gitignored) holds the
  `VITE_` values; the production build inlines them and the app
  reports mode `live` when configured (Settings shows "লাইভ মোড").
  Auth (email sign-up/sign-in, Google OAuth) now runs against the
  real project.
- **Migrations NOT yet applied — blocked, with handoff:** direct
  Postgres (port 5432) and the pooler (6543) both fail TLS from
  this VM ("error establishing an SSL connection") — Supabase CLI
  3.4.0 and Node `pg` both fail identically, while TCP connects
  and HTTPS/REST works fine. DNS resolves the DB host to
  198.18.50.159 (egress-proxy range), so Postgres TLS cannot be
  established from here. REST check confirms the tables are still
  missing (404 `PGRST205` on profiles/workspaces/posts).
  **To finish:** run `backend/supabase/migrations/0001_init.sql`,
  `0002_scheduler_claims.sql`, `0003_rss.sql` in the Supabase
  dashboard SQL editor (or from a PC with direct Postgres access),
  then re-check the REST endpoints (expect HTTP 200 `[]` — RLS
  denies anonymous rows, which is correct).
- **Live-mode code fix (this commit):** workspaces now load from
  Supabase on login (`workspace_members` + `workspaces` join);
  `createWorkspace` inserts a real workspace row + the creator's
  owner membership; post ids are real UUIDs in live mode
  (`crypto.randomUUID()`). Before this fix, live mode used local
  `ws_...` / `post_...` ids that would have failed the UUID
  foreign-key inserts. Members/invites are still local-only in
  live mode (email invites need an Edge Function/admin API —
  future work). The RLS two-user isolation test is still unrun
  (needs the applied migrations + two test users).
- **Git identity:** future commits use Bulbul Ahmed
  <bulbulworka1@gmail.com> (the GitHub account).

## Phase 8 — Unified Inbox + Comment-to-DM + Automation Rules

- [x] **8. Unified Inbox + Comment-to-DM + Automation Rules done
      (2026-11-28).**
      `packages/core`: new rule engine (`src/inbox.ts` — pure,
      unit-testable, no network): `matchRule` (keyword trigger +
      platform/account/textContains conditions), `evaluateComment`
      (at most ONE DM per comment — first matching enabled rule,
      first send_dm action), opt-out (`STOP`/`UNSUBSCRIBE`, recorded
      and never messaged again), dedupe (same comment id + one DM per
      sender per 24 h), daily cap (default 20/day per workspace,
      per-rule override), messaging window (24 h for message replies,
      7-day private-reply window for comments), `applyDecision` /
      `buildRunRecord` (run log). **Tests: core 33/33** (16 new
      inbox tests: exactly-one-DM, dedupe by comment id, per-user
      limit, opt-out + STOP recording, daily cap + per-rule cap,
      non-keyword, window closed/open, 7-day comment window,
      first-rule-only, no-send_dm-action).
      `packages/providers`: optional `SocialProvider.sendDirectMessage`
      (`DirectMessageInput` idempotency key + `DirectMessageResult`);
      `FacebookProvider` + `InstagramProvider` send via
      `POST /{page-id|ig-user-id}/messages`
      (`messaging_type=RESPONSE`), idempotent on dm id, shared helper
      in `BaseProvider.doSendDirectMessage`; `MockProvider` records
      DMs the same way; demo fixtures answer `/messages` with demo
      ids. `docs/API_NOTES.md` gains `pages_messaging` +
      `instagram_manage_messages`. **Tests: providers 61/61** (5 new
      DM tests: exact FB endpoint/body, idempotent single HTTP call,
      refuse-before-connect, demo fixtures, IG endpoint).
      Migration `backend/supabase/migrations/0004_inbox.sql`:
      `inbox_messages` (external_id dedupe, status new|replied|done,
      assigned_to, tags, ai_draft + ai_draft_approved),
      `automation_rules` (trigger/keyword/conditions/actions jsonb,
      daily_cap default 20), `automation_runs` (run log),
      `inbox_opt_outs` (unique per workspace/provider/sender) — all
      RLS members-only per the 0001 conventions — plus
      `social_accounts.external_account_id` so the Worker can route a
      webhook Page/IG id to a workspace.
      `backend/workers/inbox` (new package `@social-hub/inbox-worker`):
      `verify.ts` (WebCrypto HMAC-SHA256 `X-Hub-Signature-256`,
      constant-time compare, + `parseMetaWebhook` for FB feed
      comments, IG comments, messaging), `inboxWorker.ts`
      (env-agnostic core: store → evaluate → send at most one DM →
      log run; failed sends log `dm_failed` and do NOT count as sent,
      so redelivery can retry; no sender registered → logged
      `no_sender`, never silently dropped), `supabaseStore.ts`
      (REST pattern from the scheduler/RSS stores),
      `index.ts` (GET webhook verification handshake + POST webhook
      with signature gate; secrets via Worker env only),
      `wrangler.toml` + `README.md` (deploy + Meta setup steps).
      **Tests: inbox-worker 15/15** — the DONE WHEN, mocked: one
      keyword comment → exactly one DM + run log row; second
      identical comment → no second DM; opted-out user → no DM;
      STOP records the opt-out; over the 20/day cap → no DM;
      non-keyword → no DM and no run row; failed send → retryable;
      signature valid/tampered/wrong-secret/missing/malformed;
      handshake ok/wrong-token; bad-signature POST → 401.
      Web (`apps/web`): real `pages/Inbox.tsx` replaces the empty
      placeholder (threaded UI: thread list + thread view, reply,
      assign to me, mark done, tags, saved replies CRUD, AI draft
      with BYOK Gemini — draft sits until a human approves it into
      the reply box, never auto-sent — demo-mode "simulate comment"
      box that runs the real engine with a mock send, filter
      all/new/done); `Automations.tsx` gains the visual rule builder
      (name, keyword, platform, DM text with {name}, optional tag,
      daily cap), the rules list (enable/disable/delete), the run log
      (latest 50), and a Comment-to-DM setup card (Meta App Review +
      webhook steps); `lib/inbox.tsx` (`InboxProvider`: demo
      localStorage with labelled seeded threads/rules/replies, live
      Supabase reads/writes to the 0004 tables); all strings in
      `i18n/bn.ts` + `en.ts` together.
- **Honest status, Phase 8:** no Meta app, no webhook subscription,
  no live inbox data exists — every DM path is DEMO/MOCK until the
  user creates their own Meta app, passes App Review, deploys the
  Worker and applies migration 0004 (steps are in the Automations
  setup card and `backend/workers/inbox/README.md`). No app id,
  secret, token, page id or account was invented. Manual replies
  from the inbox UI are recorded in the thread and marked replied;
  actually delivering a manual reply to the platform needs a Worker
  `/reply` route (Phase 9 follow-up) — the UI says this. The
  `new_post` / `schedule` rule triggers exist in the schema but only
  `keyword_comment` is evaluated in Phase 8. Per-account DM tokens
  currently come from Worker env (`META_PAGE_ACCESS_TOKEN` /
  `META_IG_ACCESS_TOKEN`); per-account encrypted token storage
  (Supabase Vault) is Phase 9 hardening.
- **Dependency recorded:** migration 0004 must be applied AFTER
  0001–0003 in the Supabase dashboard SQL editor (same standing
  blocker as before — direct Postgres TLS is blocked from this VM).
  Until 0004 is applied, live mode reads empty inbox lists.
- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all 13 workspace projects;
  `pnpm --filter @social-hub/web build` passes; web preview serves
  index HTTP 200; core 33/33; providers 61/61; ai 35/35; media
  70/70 (+1 pre-existing skip); scheduler 9/9; rss-worker 2/2;
  inbox-worker 15/15; update-client 21/21; extension `build`
  passes (Chrome MV3, 470 KB).

## Phase 9 — Analytics & Listening, Link-in-Bio + Blog, MCP server, API watcher, Security & QA (2026-11-28)

- **9.1 Analytics + listening:** `packages/core/src/metrics.ts`
  (`aggregateMetrics`, `buildHeatmap` 7×24, `metricsToCsv`) and
  `listening.ts` (keyword monitors; only YouTube has an official
  endpoint — `GET youtube/v3/search` with the user's own Google
  Cloud key, quota applies — every other platform is
  `not_available`, never scraped). New Worker
  `backend/workers/metrics/` (cron 02:00 UTC, `POST /run` with
  `METRICS_SECRET`, dry-run-only without it): pulls each published
  target's `getMetrics()` with per-target failure isolation, upserts
  one snapshot per (target, day), and runs the YouTube mention
  fetcher (returns `[]` without a key). Migration
  `backend/supabase/migrations/0005_metrics.sql` adds `metrics` +
  `keyword_monitors`, RLS members-only (metrics members read-only,
  Worker writes via service role) and adds `'keyword_alert'` to the
  `inbox_messages` channel check so alerts surface in the Inbox.
  `Analytics.tsx` rewritten: per-platform comparison table,
  best-time heatmap (7×24, intensity = mean engagement, empty cells
  = no data), top posts, CSV export button, and a keyword-monitoring
  section (monitors in localStorage, seeded demo monitor, demo
  mentions, availability labelled). **No PDF export** — no
  lightweight PDF lib was added; CSV only, recorded honestly.
- **9.2 Link-in-bio, QR, blog publishing:** `packages/core/src/bio.ts`
  (create/add/move/toggle/remove links, local click counters,
  `renderBioHtml` — fully escaped static HTML, no scripts/tracking)
  and `src/qr.ts` (PNG/SVG via `qrcode@1.5.4`). New `Bio.tsx` page
  (drag-and-drop reorder, enable/disable, delete, live preview,
  downloadable static HTML, QR PNG/SVG for the page URL) plus a blog
  publishing section (latest Composer draft as an article).
  `packages/providers/src/blog.ts`: `WordPressProvider` (REST API +
  application password, Basic auth), `BloggerProvider` (v3 + Bearer
  token), `MediumExport` (Markdown + front-matter export only — no
  live publish faked). Without credentials each provider returns a
  demo result and the UI shows a disabled card with setup steps.
- **9.3 MCP server:** new `packages/mcp-server/` (hand-rolled MCP
  JSON-RPC 2.0 over newline-delimited stdio, Node 24 runs the TS
  directly — imports use explicit `.ts` extensions). Tools:
  `create_draft`, `schedule_post`, `list_scheduled`, `get_metrics`,
  `reschedule`, `publish_now` — **publish_now refuses without an
  explicit `{confirm: true}`** and logs the refusal; with confirm it
  marks the post due immediately as `handedOff: true` so the real
  Cloudflare scheduler publishes it — the server never posts to a
  platform directly. Auth: personal access token generated in
  Settings (token shown once, only its SHA-256 hash stored in
  localStorage), server requires `SOCIAL_HUB_MCP_TOKEN` +
  `SOCIAL_HUB_MCP_TOKEN_HASH` and refuses to start on mismatch,
  constant-time compare. Rate limit 30/min; every call logged
  without arguments. `packages/mcp-server/README.md` shows the
  Claude Desktop config. File store (JSON, temp+rename writes).
- **9.4 Platform watcher:** `backend/workers/api-watch/` +
  `config.json` (official changelog URLs, verified 2026-11-28:
  Meta Graph API, YouTube revision history, TikTok, X, LinkedIn).
  `extractMainText` → SHA-256 → compare with `state.json` (first
  sighting is a baseline, **no issue**); on change it writes a draft
  changelog entry (pure function, Bangla + English, severity
  heuristic) to `release/changelog-drafts/<date>-<source>.json` and
  a summary `.api-watch-changes.json` (deliberately NOT committed).
  **Bug found and fixed:** drafts carry a date-id version
  (`platform-<id>-<date>`), which `evaluateUpdates` filters out
  (semver only) — the draft now carries a `version_note` telling
  the human to replace it with the next semver release before
  merging, and the issue body says the same. Live smoke test
  2026-11-28 fetched all 5 pages: 0 changes, 0 drafts — correct
  first-run behaviour; `state.json` restored to `{}` afterwards.
  `.github/workflows/api-watch.yml` is now REAL (daily 06:00 UTC,
  commits state + drafts back, opens one GitHub Issue per change,
  label `platform-change`, no Gemini call) and new
  `.github/workflows/api-canary.yml` (hourly; cheap read-only calls
  only with keys, otherwise skipped — never fakes ok; failures set
  the provider to `degraded` in `release/platform-status.json`).
  **Update Center proof (test):** `apiWatch.test.ts` simulates a
  changed page → issue draft + changelog entry, and verifies the
  merged fixture entry (semver `0.1.1`) shows in
  `evaluateUpdates`. Never auto-publishes the changelog; a human
  approves.
- **Phase 8 follow-up — Worker `/reply` route:**
  `backend/workers/inbox/src/reply.ts` (`handleReply`: facebook /
  instagram, ≤2000 chars, idempotency key `reply_<messageId>`,
  thread marked replied ONLY on success) + `POST /reply` in
  `index.ts` requiring `INBOX_REPLY_SECRET` (500 if unconfigured,
  401 on mismatch; 502 on send failure). `InboxStore` gained
  `markReplied()`. The inbox UI now says the route exists since
  Phase 9 but needs a deployed Worker + the secret; demo replies
  stay in-thread only.
- **9.5 Security & QA:** full audit in `docs/SECURITY.md` —
  hardcoded-secret scan (zero hits; patterns listed), RLS review
  of all 14 tables (one issue found and fixed — see below), Worker
  auth/CORS review, extension manifest review, `pnpm audit`,
  platform-rule check (no scraping, no auto-commenting, no bulk
  messaging found anywhere). **Fixes applied:** scheduler `POST
  /run` now refuses live runs without `SCHEDULER_SECRET`
  (dry-run only); RSS `POST /run` now requires `RSS_SECRET`;
  migration 0003 tightened `rss_feeds` / `rss_seen` write policies
  from any-member to owner/editor; migration 0005 RLS as above;
  `POST /reply` secret-gated; MCP token hashed + constant-time.
  **`pnpm audit` (2026-11-28): 14 vulnerabilities — 1 critical,
  8 high, 5 moderate.** 12 are `tar` via `vitest > jsdom > canvas`
  (canvas builds are denied, never loaded — install-time only);
  2 are `glob`/`minimatch` via `vite-plugin-pwa > workbox-build`
  (build-time only, already at latest). Deliberately left — no
  blind `audit fix`, no clean upgrade path. **Deliberately left,
  too:** per-account DM tokens via Supabase Vault (still env
  tokens); `members_insert_owner_or_self_first` first-member race
  (low); Firefox add-on id placeholder; `new_post` / `schedule`
  rule triggers still unevaluated.
  **Flaky test fixed (Phase 9):** providers
  `getMetrics() is deterministic` compared two calls with
  `toEqual`, but `fetchedAt` can differ by a millisecond under
  parallel load — it failed once in a full run, then passed 5/5 in
  isolation. The test now compares everything except `fetchedAt`
  (pre-existing, `mock.ts` untouched since Phase 8).
- **Playwright e2e (9.5):** `apps/web/e2e/app.spec.ts` +
  `playwright.config.ts` (demo sign-in → dashboard; Settings
  providers list; Composer create draft + schedule; Bio page title
  + link). **`pnpm --filter @social-hub/web e2e` was NOT RUN:**
  `playwright install chromium` failed twice — the 199 MiB
  download reached ~90% then the server closed the connection —
  and `chromium-headless-shell` failed the same way (`Download
  failure, code=1`). The browser cannot be downloaded in this VM;
  run the suite on a PC with internet access
  (`pnpm --filter @social-hub/web build && pnpm --filter
  @social-hub/web e2e`). The tests are written, not claimed as
  passing.
- **`DEPLOY.md`** (repo root): free-hosting steps — Cloudflare
  Pages (web) + Vercel alternative, `wrangler deploy` for the four
  Workers with every secret listed, Supabase migration order, and
  what is NOT deployed from here (no hosting account exists).
- **Honest status, Phase 9 (LIVE vs DEMO/MOCK):**

  | Item | Status |
  | --- | --- |
  | Analytics dashboard, heatmap, CSV export | DEMO data (12 seeded rows; impressions reuse reach) until metrics exist |
  | Metrics Worker nightly pull | CODE ONLY — no Worker deployed, no metrics rows |
  | Keyword monitoring | DEMO mentions; YouTube search only with the user's own key; other platforms `not_available` |
  | Bio page + QR | LOCAL (localStorage clicks, downloadable static HTML) — no Cloudflare Pages deploy yet |
  | WordPress / Blogger publish | DEMO without credentials; live path needs the user's own application password / token |
  | Medium | EXPORT ONLY (Markdown + front-matter) — no live publish faked |
  | MCP server | LOCAL stdio, works now (verified live via piped JSON-RPC) — needs the Settings token to connect to Claude Desktop |
  | API watcher + canary | CODE + WORKFLOWS ONLY — no GitHub repo yet, so no scheduled runs; live smoke test fetched all 5 pages once |
  | Inbox `/reply` | CODE ONLY — needs deployed Worker + `INBOX_REPLY_SECRET` |
  | Scheduler / RSS `/run` hardening | CODE ONLY — applies once the Workers are redeployed |
  | Migrations 0001–0005 | NOT APPLIED (standing blocker: direct Postgres TLS blocked from this VM; apply in the Supabase dashboard SQL editor, in order) |
  | GitHub repo / Cloudflare account / Meta-Google-X-LinkedIn-TikTok apps | STILL DO NOT EXIST — nothing live was deployed or published |
  | Playwright e2e | WRITTEN, NOT RUN (browsers cannot be downloaded in this VM) |

- Verification (all run 2026-11-28): `pnpm install` passes;
  `pnpm -r typecheck` passes for all 15 workspace projects with a
  typecheck script; `pnpm --filter @social-hub/web build` passes;
  extension `build` passes (Chrome MV3, 470 KB); core 42/42;
  providers 67/67; ai 35/35; media 70/70 (+1 pre-existing skip);
  scheduler 9/9; rss-worker 2/2; inbox-worker 21/21;
  update-client 21/21; metrics-worker 4/4; mcp-server 9/9;
  api-watch 6/6; **total 286 passed, 1 skipped, 0 failed**.
  MCP CLI verified live (piped initialize + tools/list +
  tools/call, draft persisted, test store deleted). `pnpm audit`
  recorded above (14 vulns).

## YouTube publishing — end-to-end (2026-11-30)

- [x] **YouTube OAuth + real scheduler publishing done (2026-11-30).**
      The scheduler Worker used to register NO real providers, so every
      due YouTube post skipped with "no provider registered for youtube".
      Now the full chain is wired (mocked tests throughout, no live
      upload — a live test publishes a real video and needs the user's
      approval + their video):
  - Web app: Settings → YouTube → "অ্যাকাউন্ট যুক্ত করুন" opens Google
      OAuth (`YouTubeProvider.beginOAuth`, scope `youtube.upload`,
      `access_type=offline`, `prompt=consent`) with redirect
      `https://social-hub-murex-psi.vercel.app/auth/youtube/callback`
      and `state` = workspace id. New callback page
      `apps/web/src/pages/YouTubeCallback.tsx` (rendered by `App.tsx`
      when the path matches; `vercel.json` rewrites all paths to
      `index.html` for the SPA fallback) reads the single-use `?code=`,
      cleans it from the URL bar, and POSTs it to the scheduler Worker
      with the user's Supabase JWT. Client id comes from
      `VITE_YOUTUBE_CLIENT_ID` (public); the secret never leaves the
      Worker. Settings shows the connected channel name (from
      `social_accounts`) and the button becomes "আবার যুক্ত করুন".
  - Scheduler Worker (`POST /oauth/youtube/callback`, see
      `backend/workers/scheduler/src/youtubeOAuth.ts`): verifies the
      JWT via Supabase Auth, checks workspace membership, exchanges the
      code at `oauth2.googleapis.com/token` (form-encoded, as Google
      requires), verifies the channel (`channels?part=snippet&mine=true`),
      and stores the refresh token in `youtube_oauth_tokens` (migration
      `0006_youtube_tokens.sql`: RLS on, NO policies — service role
      only). `social_accounts` keeps only the reference
      `youtube_oauth_tokens:<id>` (its rows are member-readable, so a
      raw token must never live there). The response never contains a
      token. Google's new redirect URI may take 5 min–a few hours to
      take effect — a live authorize test can fail until then.
  - Scheduler `runOnce`: when a YouTube target is actually due it loads
      the stored tokens and registers a real `YouTubeProvider` per
      channel (refresh → connect); the due-peek avoids burning 1
      YouTube unit per empty minute on `connect()`. A revoked token
      returns null, so its targets stay pending — never failed for our
      own token problem. Mock behaviour unchanged (`ALLOW_MOCK_PUBLISH`
      still needs `connect()` first — fixed in `buildRegistry`, it was
      silently failing mock publishes before). `YouTubeProvider` now
      implements the `refresh_token` grant (`doRefreshToken`, form-encoded;
      `ProviderCredentials` gained server-only `clientSecret`, and
      `BaseProvider.refreshToken()` now allows refresh-token-only
      credentials).
  - Tests: providers 71/71 (new: refresh grant, auto-refresh on
      publish, bad-grant → needsReconnect, missing secret); scheduler
      28/28 (callback exchange/membership/401/403/no-refresh/no-channel,
      token loading, connect success/revoked, runOnce end-to-end publish
      with the refreshed token, skip-without-token, revoked-token skip,
      mock unchanged, Worker callback route). Web `tsc + vite build`
      passes; scheduler esbuild bundle passes (54.7 KB).
  - Secrets to set (names only, values in `.env` / secret manager):
      Worker: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` (scheduler);
      Vercel: `VITE_YOUTUBE_CLIENT_ID` (+ optional
      `VITE_SCHEDULER_WORKER_URL`, defaults to the live worker).
      Migration `0006_youtube_tokens.sql` must be applied in the
      Supabase dashboard SQL editor before the first connect, and the
      scheduler Worker must be redeployed for the new route + provider.
  - **Still needs the user:** click "Connect YouTube" in Settings and
      accept the Google consent screen (youtube.upload), then approve
      a private test upload to prove a real publish.

## Live-bug fixes — workspace persistence + YouTube callback CORS (2026-11-30)

Browser test on production (signed in as vo3bulbul03@gmail.com) found
two bugs; both are fixed here (commit after this section) but need a
push + Worker redeploy + migration 0007 to go live (see "Next" below).

- **Bug 1 — workspace creation did not persist.** The UI said
  "ওয়ার্কস্পেস তৈরি হয়েছে।" and enabled Connect YouTube, but after
  any reload Settings showed "ওয়ার্কস্পেস: —". Root cause:
  `apps/web/src/lib/auth.tsx` did
  `.insert({ name, created_by }).select("id").single()` on
  `workspaces`. PostgREST applies the SELECT RLS policy to the rows
  an INSERT returns, and before the membership row exists
  `workspaces_select_member` (`is_workspace_member(id)`) is false for
  the new row — so the select returned 0 rows, `.single()` errored,
  and the code silently fell back to a local-only `ws_...` workspace
  (the row sat orphaned in the DB, invisible to its creator).
  Fix: new `apps/web/src/lib/workspaces.ts` — the UUID is generated
  on the client (`crypto.randomUUID()`), inserted explicitly with NO
  `.select()`, then the owner membership is inserted; any failure is
  returned as an error and never a fake local workspace.
  `createWorkspace` is now `async (name) => Promise<string | null>`
  and `CreateWorkspaceModal` shows the new `workspace.createFailed`
  string instead of "created" when the write fails. Regression tests:
  `apps/web/src/lib/workspaces.test.ts` (4 tests — the fake client's
  insert builder deliberately has NO `.select` method, so any return
  to select-after-insert throws). The web app now has its own vitest
  runner (`vitest ^5.1.2`, `pnpm --filter @social-hub/web test`).
- **Bug 2 — YouTube callback failed with "network".** Google consent
  completed, but `/auth/youtube/callback` showed "যুক্ত করা যায়নি".
  Root cause: the scheduler Worker had NO CORS handling. The web app
  POSTs cross-origin (vercel.app → workers.dev) with
  `Content-Type: application/json` + `Authorization`, so the browser
  sends a preflight OPTIONS — which got a 404 with no
  `Access-Control-Allow-Origin`, the browser blocked the fetch, and
  `exchangeYouTubeCode` returned `{ error: "network" }`. Fix:
  `backend/workers/scheduler/src/index.ts` now answers OPTIONS
  preflights and attaches `Access-Control-Allow-Origin` (origin
  allowlist: the production Vercel URL + localhost:3000/5173 for dev)
  to every fetch response. Regression tests: 4 new CORS tests in
  `backend/workers/scheduler/src/index.test.ts` (allowed-origin
  preflight, unknown-origin preflight, ACAO on the callback POST,
  no ACAO for unknown origins).
- **Bug 1 also broke Bug 2's next step:** the `state` workspace id
  would have been a local-only `ws_...` id, and the Worker's
  membership check would have 403'd. Both fixes are needed for a
  successful connect.
- **Migration 0007** (`backend/supabase/migrations/0007_creator_can_read_own_workspace.sql`):
  `workspaces_select_member` now also allows `created_by = auth.uid()`
  — a creator can read the row they just created before the
  membership exists (defense in depth for the same trap). Membership
  is still required for everything else. RLS test A6 added in
  `backend/supabase/tests/rls_tests.sql`.
- Verification: `pnpm -r test` 317 passed, 1 skipped, 0 failed
  (was 309; +4 workspace +4 CORS); `pnpm typecheck` 16/16;
  web build passes; scheduler esbuild bundle passes (55.7 KB).
- **Note:** each failed workspace creation left an orphan workspace
  row in the DB (no membership). Clean them with:
  `delete from public.workspaces where id not in
  (select workspace_id from public.workspace_members);`
  (run as service role; harmless — orphans have no members/posts).

## Live-bug fix — YouTube callback "could not verify the YouTube channel" (2026-12-01)

- **What happened live:** workspace persistence was fixed and the
  CORS "network" error was gone. Google OAuth completed end-to-end
  (account vo3bulbul03@gmail.com, youtube.upload authorized) and the
  callback reached the Worker — but it failed with heading
  "যুক্ত করা যায়নি" and detail "could not verify the YouTube channel".
- **Root cause (evidence):** that exact string comes from only one
  place — step 4 of
  `backend/workers/scheduler/src/youtubeOAuth.ts`, the
  `if (!chRes.ok)` branch after
  `GET /youtube/v3/channels?part=snippet&mine=true`. Steps 1–3 had
  already succeeded (JWT verified, workspace membership OK, code
  exchanged — otherwise the error would have been "Google refused
  the authorization code…"), so the token exchange worked and the
  channels.list call itself returned non-2xx. Google's own errors
  doc says a Google account with **no YouTube channel** gets
  **401 `youtubeSignupRequired`** for `mine=true` — not 200 with
  empty `items`. The old code discarded Google's error body, so the
  real reason was invisible, and the existing empty-items branch
  ("no YouTube channel found…") is nearly unreachable in practice.
  Other causes were ruled out by the evidence: the API is enabled in
  the same GCP project (verified live 2026-11-29 with a real search
  call), the `youtube.upload` scope is accepted for channels.list,
  and the Worker was reached (no "network" error this time).
  **Near-certain diagnosis: vo3bulbul03@gmail.com has no YouTube
  channel yet** — the fix makes the Worker report the exact reason
  so the next attempt proves it instead of guessing.
- **Fix:**
  - `backend/workers/scheduler/src/youtubeOAuth.ts`: step 4 now
    reads the YouTube error body; `youtubeSignupRequired` → 400
    with stable `code: "no_youtube_channel"` and a clear message
    (create a channel at youtube.com first, or connect an account
    that has one); any other failure → 502 with
    `code: "channel_verify_failed"` and the HTTP status + reason in
    the message (so the next failure is diagnosable). The empty-
    items branch now returns the same `no_youtube_channel` code.
    `handleYouTubeOAuthCallback` includes `code` in the error body.
  - `apps/web/src/lib/youtubeConnect.ts`: `YouTubeExchangeResult`
    now carries `errorCode` through from the Worker.
  - `apps/web/src/pages/YouTubeCallback.tsx`: when
    `errorCode === "no_youtube_channel"` it shows the dedicated
    i18n strings instead of the generic failure text.
  - `apps/web/src/i18n/bn.ts` + `en.ts`: new
    `youtubeCallback.failedNoChannel` /
    `failedNoChannelDetail` strings.
  - Regression tests: 2 new Worker tests in
    `backend/workers/scheduler/src/youtubeOAuth.test.ts` (401
    `youtubeSignupRequired` → 400 + code + nothing stored; 403
    `insufficientPermissions` → 502 + code + status/reason in the
    message) + the empty-items test now asserts the code; new
    `apps/web/src/lib/youtubeConnect.test.ts` (4 tests: code
    pass-through for both codes, `network` on fetch failure,
    success path).
- **Verification:** `pnpm -r test` 323 passed, 1 skipped, 0 failed
  (was 317; +2 Worker +4 web);
  `pnpm typecheck` 16/16; web build passes; scheduler esbuild
  bundle passes.
- **Still needs (parent):** push + scheduler Worker redeploy (the
  Worker change is what makes the next attempt diagnosable). Then
  the USER must either create a YouTube channel on
  vo3bulbul03@gmail.com (youtube.com → create channel) and retry
  Connect YouTube, or connect a different Google account that
  already has a channel. If the retry still fails, the callback
  page will now show the exact YouTube reason instead of the
  generic text.

## v0.2.0 — YouTube connect 403: missing `youtube.readonly` scope (2026-12-01)

- **What happened live:** the channel **মজার ধামাকা** was created
  on vo3bulbul03@gmail.com (channel UCGkuJE7TbPfMEsiwfAQOTuQ,
  handle @মজারধামাকা-জ৫ছ), so the "no channel" diagnosis from the
  previous fix was no longer the blocker. Connect YouTube was
  retried and failed again at the same step: Google OAuth completed,
  then the callback showed "যুক্ত করা যায়নি" with detail
  "could not verify the YouTube channel (YouTube API returned 403:
  insufficientPermissions)".
- **Root cause (confirmed, corrects the previous entry):** the
  previous fix assumed "the `youtube.upload` scope is accepted for
  channels.list" — that was wrong. `beginOAuth`
  (`packages/providers/src/youtube.ts`) requested ONLY
  `https://www.googleapis.com/auth/youtube.upload`, and step 4 of
  the scheduler Worker verifies the channel with
  `GET /youtube/v3/channels?part=snippet&mine=true`. Google's
  official scopes doc
  (developers.google.com/identity/protocols/oauth2/scopes#youtube,
  YouTube Data API v3 section) says `youtube.upload` = "Manage your
  YouTube videos" (upload only) and `youtube.readonly` = "View your
  YouTube account". Reading the channel needs a READ scope; a token
  with only `youtube.upload` gets exactly 403
  `insufficientPermissions`. The same endpoint is also called by
  `YouTubeProvider.fetchAccount()` at publish-time `connect()`, so
  the old token would have failed at publish too.
- **Fix (minimal):**
  - `packages/providers/src/youtube.ts`: `beginOAuth` now requests
    `youtube.upload + youtube.readonly` (space-separated scopes);
    header comment updated with the docs citation.
  - `backend/workers/scheduler/src/youtubeOAuth.ts`: step 4 now
    maps 403 `insufficientPermissions` to a distinct 400 with
    stable `code: "insufficient_youtube_scope"` and a message that
    says plainly to reconnect (the earlier grant covers uploads
    only). The `no_youtube_channel` handling from the previous fix
    is unchanged. No token is stored on a failed verification, so
    there is no stale token to clean up — the next connect stores
    the fresh token with both scopes.
  - `apps/web/src/pages/YouTubeCallback.tsx` + `i18n/bn.ts` /
    `en.ts`: new `youtubeCallback.failedInsufficientScope` /
    `failedInsufficientScopeDetail` strings, shown for the new
    code; the YouTube setup steps now list both scopes.
  - Regression tests: provider `beginOAuth` scope test; Worker
    test 403 `insufficientPermissions` → 400 + new code + nothing
    stored (the old test for that case now expects the new code,
    and a `quotaExceeded` 403 still maps to `channel_verify_failed`
    502); web test for the new code pass-through.
- **Version bump 0.1.0 → 0.2.0:** root + all 17 package.json files,
  `apps/web/src/index.ts` (APP_VERSION), `apps/desktop` (package,
  DESKTOP_CONFIG, tauri.conf.json, Cargo.toml),
  `apps/android` (package, build.gradle versionName 0.2.0 +
  versionCode 1→2), `apps/extension` (package, wxt manifest,
  EXTENSION_VERSION + the APP_VERSION constants in
  background.ts/sidepanel that feed `checkForUpdates`),
  `packages/mcp-server/src/server.ts` (serverInfo),
  `apps/web/public/release/version.json` (latest 0.2.0, minSupported
  stays 0.1.0 — the update is optional, not forced) +
  `changelog.json` (0.2.0 release entry, severity optional), and
  the same two files under repo-root `release/` (the GitHub-raw
  update payload the clients actually fetch).
  pnpm-lock.yaml needed no change (no workspace 0.1.0 entries).
- **Verification:** `pnpm -r test` **326 passed, 1 skipped,
  0 failed** (was 323; +1 provider +1 Worker +1 web);
  `pnpm typecheck` 16/16; web production build passes.
- **NOT verified live:** no live Connect YouTube retest was done
  from here — it needs the user's browser on the production app
  after push + Worker redeploy + Vercel auto-deploy.
- **Still needs (parent):** push this commit; redeploy the
  scheduler Worker (the Worker change is what makes the next
  attempt use the new error code); confirm Vercel auto-deployed
  the new web build; dispatch the Android debug APK workflow for
  a v0.2.0 APK; zip + upload to Drive folder "Viral SM Dashboard
  automation". Then the USER retries Connect YouTube in Settings —
  Google will ask for both permissions this time (read channel +
  upload videos) — and a private test upload still needs the
  user's approval. Still pending overall: Meta app (parked on
  developer phone verification), signed Release APK (needs
  keystore + 4 GitHub secrets), phone test of the debug APK.

## Fix — Settings "অনুমতি" label listed only youtube.upload (2026-12-01)

- **Live retest PASSED (2026-12-01 21:52, device browser):** Connect
  YouTube now works — Google granted BOTH scopes
  (youtube.upload + youtube.readonly) as vo3bulbul03, callback
  showed "YouTube যুক্ত হয়েছে! চ্যানেল: মজার ধামাকা", Settings
  confirms "YouTube যুক্ত আছে: মজার ধামাকা" (quota: আজ আপলোড 0,
  বাকি 100, ইউনিট 0/10,000). The 403 from v0.2.0 is fixed.
- **Display bug found in that retest:** Settings → Platform
  Accounts → YouTube still showed "অনুমতি: youtube.upload"
  only. Root cause: the label renders
  `PROVIDER_ACCESS.youtube.scopes` (`apps/web/src/pages/Settings.tsx`),
  and `packages/providers/src/access.ts` still listed only
  `youtube.upload` — the v0.2.0 fix changed `beginOAuth` but not
  this metadata. (The i18n setup steps already listed both scopes.)
- **Fix:** `access.ts` YouTube scopes now list both
  `youtube.upload` and `youtube.readonly`; regression test added
  in `packages/providers/src/__tests__/x-linkedin-tiktok.test.ts`.
  No version bump (display text only). Verification: providers
  tests 73 passed; `pnpm typecheck` 16/16.
- **Side effect of the retest:** a workspace named "Test
  Workspace" was created (Connect button is disabled without one)
  — the user may delete it. Channel access: lubaba250213@gmail.com
  invited as Manager 2026-12-01 21:57, ACCEPTED 22:03 (verified in
  YouTube Studio Permissions: Owner vo3bulbul03@gmail.com,
  lubaba250213@gmail.com shown as "Meshkat khondoker", active
  Manager).

## Fix — YouTube publish blockers (2026-12-01, private test upload)

Two bugs blocked the first real (private) YouTube publish; both
fixed in one commit (no version bump):

- **Bug 1 — Worker could not fetch video bytes:** the Composer
  uploaded files to Supabase Storage bucket "media" but stored only
  `storagePath` in the post's media JSONB, while
  `YouTubeProvider.fetchMediaBytes()` fetched `video.url` (undefined)
  — every real publish died with "could not fetch video bytes from
  media URL". Fixed at both ends: the web now stores the file's
  public URL (`getPublicUrl`) on the media item (`PostMediaItem.url`),
  and the scheduler's `SupabaseStore.listDue` rebuilds the public
  URL (`${SUPABASE_URL}/storage/v1/object/public/media/${storagePath}`)
  for any item that has a `storagePath` but no `url` (defense in
  depth; items with neither are dropped). `fetchMediaBytes` now
  also fails loudly on a missing URL or a non-2xx fetch instead of
  uploading an error body as video bytes. Verified live: the
  "media" bucket exists and is public (50 MB limit, mp4 allowed).
- **Bug 2 — no private uploads:** the provider set
  `privacyStatus=private` only when `scheduledAt` was in the future,
  but the scheduler only picks up posts whose `scheduled_at` has
  passed — so every Worker publish went PUBLIC. Fixed with a
  per-post choice: a privacy selector in the Composer (shown when
  YouTube is selected; defaults to Private), stored on the post
  (`posts.youtube_privacy`, migration 0008; NULL = no choice, legacy
  behaviour), plumbed through `PostInput.youtubePrivacy` →
  `DueTarget` → `YouTubeProvider`, which uses the chosen
  `privacyStatus` and attaches `publishAt` only for a private post
  scheduled in the future (publishAt is only legal with private).
- **Migration 0008 MUST be applied in the Supabase dashboard SQL
  editor** (`backend/supabase/migrations/0008_youtube_privacy.sql`)
  — direct Postgres from this VM is blocked by the egress proxy
  (psql to 5432/6543 fails at SSL negotiation). Until it is applied,
  live post creation fails loudly (unknown column) and the scheduler
  errors each minute; nothing publishes publicly in that window.
- Verification: full suite passes (providers 79, scheduler 40,
  web 10; whole repo 335 passed / 1 skipped / 0 failed),
  `pnpm typecheck` 16/16. Scheduler Worker redeployed after the
  push; Vercel auto-deployed the web change.

## Phase 10 — Pinterest, Threads, Bluesky, Reddit adapters (2026-12-02)

- [x] **10. Four new real providers done (2026-12-02).** Ten real
      adapters now (was six). Each follows the Phase 3 pattern:
      `packages/providers/src/<platform>.ts` on `BaseProvider`,
      demo fixtures in `fixtures.ts`, `PROVIDER_ACCESS` metadata,
      registry + `PLATFORM_IDS`/`PLATFORM_NAMES`/`PLATFORM_LIMITS`,
      Settings/Composer wiring (`DEMO_PLATFORMS`), i18n steps in
      `bn.ts` + `en.ts`, mocked-API tests, `docs/API_NOTES.md`
      entry with the official doc URL + exact endpoints/scopes.
      One commit per platform, each pushed to main (remote head
      verified fa8a567 before the first push; no rebase was needed
      — the Release Android run on tag v0.2.0 was untouched).
      - **Pinterest** (27ddb19, 14 tests): API v5 —
        `POST /v5/pins` (image, 2–5 image carousel via
        `multiple_image_urls`, video via `/v5/media` register →
        S3 multipart upload → poll → `video_id` Pin), `GET
        /v5/boards` (first board is the default; a Pin always
        needs a `board_id`), `GET /v5/user_account`, pin
        analytics (`IMPRESSION/SAVE/PIN_CLICK/OUTBOUND_CLICK`;
        saves reported as likes), OAuth + refresh with rotating
        refresh tokens (Basic auth, 30d/60d). Title ≤100,
        description ≤800. Trial access = Pins visible only to
        the owner (300 creates/day); Standard access (public
        Pins) needs a video review — accessLevel
        `audit-required`. **No native scheduling:** the v5
        OpenAPI spec (5.28.0) has NO `publish_at` field (some
        third-party guides claim otherwise); the scheduler
        publishes at the due time.
      - **Threads** (1f43173, 12 tests): Threads API v1.0
        (`graph.threads.net`) — container → poll → publish
        (`POST /me/threads`, `GET /{id}?fields=status`,
        `POST /me/threads_publish`), text/image/video/carousel
        (≤10 items), 500-char limit, 250 posts/day/profile,
        insights (`views/likes/replies/reposts/quotes/shares`),
        `th_refresh_token` refresh (no secret; an expired token
        can ONLY be replaced by OAuth again). Same Meta app
        family as Facebook/Instagram + the "Access the Threads
        API" use case and the Threads app secret (not the app's
        main secret). Free; App Review for public users.
      - **Bluesky** (71e673c, 13 tests): AT Protocol
        (`bsky.social/xrpc`) — app-password auth, NOT OAuth:
        `com.atproto.server.createSession` (handle + app
        password, never the main password) → `refreshSession`
        with the single-use rotating refresh token;
        `com.atproto.repo.createRecord` for
        `app.bsky.feed.post` (300 graphemes); images/video via
        `uploadBlob` first (≤4 images, ≤1 MB each; one embed
        per post); metrics via `app.bsky.feed.getPosts` (no view
        counts exist — reach/impressions stay 0). Facets
        (tappable links/mentions) are NOT built — URLs stay
        plain text. No developer program, no review, no OAuth
        registration for your own account — accessLevel `free`.
        `ProviderCredentials` gained `handle` + `appPassword`
        (Bluesky only).
      - **Reddit** (e9979ab, 13 tests): Data API
        (`oauth.reddit.com`) — form-encoded `POST /api/submit`
        (`sr`, `kind` self/image/video, title ≤300, selftext
        ≤40,000, `video_poster_url` required for video),
        `/api/v1/me`, `/api/info` metrics (ups + comments; no
        views), OAuth code flow (`duration=permanent`) +
        `refresh_token` grant, mandatory `User-Agent` header,
        100 queries/min. One configured subreddit per
        connection; Reddit's own submit errors (e.g. RATELIMIT)
        are surfaced, never hidden. **⚠️ CLOSED TO NEW APPS:**
        Reddit stopped accepting new public Data API requests
        on **31 Oct 2026** and ends remaining public access in
        **March 2027** (announced 2026-09-30, r/redditdev) — a
        new app cannot get a key. The adapter works only for an
        already-approved app (registered by 12 Jan 2027) until
        March 2027; it is flagged `audit-required` with the
        closure in the Settings card, and the user should NOT
        plan a new Reddit integration on it — new community apps
        belong on Devvit (out of scope).
- **Honest status, Phase 10:** all four adapters are DEMO/MOCK
      until the user supplies their own credentials (what to
      supply is in `docs/API_NOTES.md` and the Settings setup
      cards). No live publish has ever happened on any of them.
      No Worker was redeployed, no scheduler code was touched,
      no migration was added — the scheduler still only wires
      YouTube, so the new platforms' due targets stay pending
      until Worker wiring lands (follow-up: extend
      `backend/workers/scheduler/src/index.ts` `buildRegistry`
      per platform, like YouTube). The scheduler's `DueTarget`
      has no `subreddit`/`boardId` field yet — Pinterest board
      and Reddit subreddit selection per account is also
      follow-up (the adapters default to first board / the
      configured subreddit). Metrics/listening (`packages/core`),
      MCP tools, the extension popup and the api-watch config
      still list only the original six platforms — same
      follow-up. Reddit is the only platform of the four that
      the user effectively cannot connect live (see closure
      above); Pinterest needs its Standard-access video review
      before Pins go public.
- Verification (all run 2026-12-02): providers **131/131**
      (was 79 — 52 new tests across the four adapters);
      whole repo **391 passed / 1 skipped** (the skip is the
      pre-existing Phase 7 headless FFmpeg export test);
      `pnpm typecheck` passes for providers + web (run
      per-package; the parallel `-r typecheck` run SIGTERMs
      some packages on this VM — resource pressure, not code,
      each passes alone); `pnpm --filter @social-hub/web
      build` passes after every platform; Vercel auto-deployed
      each push (Settings now shows 10 platforms).

## Phase 10 follow-up — Google Business, Telegram, Tumblr, VK adapters (2026-12-02)

- [x] **10f. Four more real providers done (2026-12-02).**
      Fourteen real adapters now (was ten). Same Phase 3/10
      pattern as the first four: `packages/providers/src/<platform>.ts`
      on `BaseProvider`, demo fixtures in `fixtures.ts`,
      `PROVIDER_ACCESS` metadata, registry +
      `PLATFORM_IDS`/`PLATFORM_NAMES`/`PLATFORM_LIMITS`,
      Settings/Composer wiring (`DEMO_PLATFORMS`), i18n steps in
      `bn.ts` + `en.ts`, mocked-API tests, `docs/API_NOTES.md`
      entry with the official doc URL + exact endpoints/scopes.
      One commit per platform, each pushed to main (remote head
      verified before every push: 8bac679 → d01d538 →
      914b2cd → ad977ed → 85587c7; no rebase was needed — the
      Release Android run on tag v0.2.0 was untouched).
      - **Google Business Profile** (d01d538, 13 tests): Local
        Posts API v4 — `POST
        /v4/accounts/{accountId}/locations/{locationId}/localPosts`
        (`languageCode`, `topicType: STANDARD`, `summary` ≤1500,
        `media: [{mediaFormat: PHOTO, sourceUrl}]` — media takes a
        public URL only, no upload endpoint; `scheduledTime` for
        native scheduling), discovery via the federated hosts
        (`mybusinessaccountmanagement` accounts list,
        `mybusinessbusinessinformation` locations list — `readMask`
        REQUIRED), OAuth scope `business.manage` (token/refresh
        `POST https://oauth2.googleapis.com/token`, same as
        YouTube). **No per-post metrics endpoint** (Performance
        API is location-level only) — `getMetrics()` returns
        zeros. AccessLevel `audit-required`: Google only shows
        the API in Cloud Console after approving the project's
        API access request (Basic API Access). `ProviderCredentials`
        gained `locationName` (GBP only).
      - **Telegram** (914b2cd, 12 tests): Bot API 10.5
        (`core.telegram.org`) — every call
        `https://api.telegram.org/bot<token>/METHOD_NAME` (token
        in the URL path, NOT an Authorization header): `getMe`,
        `sendMessage` (1–4096 chars), `sendPhoto`/`sendVideo`
        (HTTP URL Telegram fetches, ≤10 MB, caption 0–1024),
        `sendMediaGroup` (2–10 items, caption on the first item
        only). A failure can arrive as HTTP 200 with
        `{ok: false, error_code, description}` — the adapter
        checks the envelope and surfaces `description`. **No
        OAuth, no developer app, no review** — bot from @BotFather
        (`/newbot`), made admin of the channel with Post
        messages; token never expires; `chat_id` is `@username`
        or a numeric id. No post-metrics endpoint — zeros. Free.
        `ProviderCredentials` gained `botToken` + `chatId`.
      - **Tumblr** (ad977ed, 15 tests): API v2 — `POST
        /v2/blog/{blog-identifier}/posts` (Neue Post Format:
        `content` blocks `text`/`image`/`video`, `state`
        `published|queue|draft|private|unapproved`, `publish_on`
        only honoured with `state: queue` — native scheduling),
        media uploaded as multipart/form-data (first part is the
        JSON body `name="json"`, later parts are media bytes
        keyed by the block `identifier`; the adapter fetches the
        bytes from the post's media URL server-side), `GET
        /v2/user/info` (first blog is the default, or the
        configured blog), metrics from `/notes?mode=conversation`
        (`total_likes` + `total_reblogs`; no view/reach counts
        exist). OAuth 2.0 (`basic` + `write` +
        `offline_access`, refresh rotates the refresh token —
        store it; token exchange is form-encoded, NOT Basic
        auth). A consistent `User-Agent` header is REQUIRED
        (the docs say varying values may be suspended). Limit
        250 posts/day/user. Free, no review. `ProviderCredentials`
        gained `blogId`; `errorMessageFromBody` now also surfaces
        Tumblr's `{errors: [{title, code}]}` shape.
      - **VK (VKontakte)** (85587c7, 13 tests): API v5.199 —
        every call `POST https://api.vk.com/method/{method}`,
        form-encoded, always with `access_token` (param, not
        header) + `v=5.199`: `wall.post` (`owner_id` negative
        for a community, `from_group=1` posts on its behalf,
        `message` ≤16384, `attachments`, `publish_date` Unix
        seconds for native scheduling, `guid` = post id against
        duplicates), photo upload `photos.getWallUploadServer` →
        multipart upload (field `"photo"`) →
        `photos.saveWallPhoto` → `photo{owner_id}_{id}`,
        video upload `video.save` → multipart upload (field
        `"video_file"`) → `video{owner_id}_{video_id}`,
        `users.get` for the account, `wall.getById` for metrics
        (likes/comments/reposts **and views** — VK wall posts DO
        expose views). OAuth 2.0 (`wall` + `photos` + `video` +
        `groups` + `offline` — offline = non-expiring token,
        there is NO refresh endpoint). Limit 50 wall posts/day.
        Free, no review. `ProviderCredentials` gained `ownerId`;
        `errorMessageFromBody` now also surfaces VK's
        `{error: {error_code, error_msg}}` shape.
- **Honest status, Phase 10 follow-up:** all four adapters are
      DEMO/MOCK until the user supplies their own credentials
      (what to supply is in `docs/API_NOTES.md` and the Settings
      setup cards). No live publish has ever happened on any of
      them. No Worker was redeployed, no scheduler code was
      touched, no migration was added — the scheduler still only
      wires YouTube, so the new platforms' due targets stay
      pending until Worker wiring lands (follow-up: extend
      `backend/workers/scheduler/src/index.ts` `buildRegistry`
      per platform, like YouTube; the scheduler's `DueTarget`
      has no `locationName`/`chatId`/`blogId`/`ownerId` field
      yet — GBP location, Telegram chat, Tumblr blog and VK
      wall selection per account is also follow-up, the
      adapters default to first location / configured chat /
      first blog / token owner's wall). Metrics/listening
      (`packages/core`), MCP tools, the extension popup and the
      api-watch config still list only the original six
      platforms — same follow-up. All four platforms are free
      with the user's own developer app/bot — none needs a paid
      tier or an audit; GBP is the only one that needs Google
      to approve the project's API access request first.
- Verification (all run 2026-12-02): providers **184/184**
      (was 131 — 53 new tests across the four adapters);
      `pnpm typecheck` passes for providers (run per-package;
      the parallel `-r typecheck` run SIGTERMs some packages
      on this VM — resource pressure, not code, each passes
      alone); `pnpm --filter @social-hub/web build` passes
      after every platform; Vercel auto-deployed each push
      (Settings now shows 14 platforms).

## Phase 10 follow-up #2 — Mastodon, Vimeo, WooCommerce adapters (2026-12-02)

- [x] **10f2. Three more real providers done (2026-12-02).**
      Seventeen real adapters now (was fourteen) — the full set of
      11 new platforms from the Phase 10 expansion is complete
      (Pinterest, Threads, Bluesky, Reddit, Google Business,
      Telegram, Tumblr, VK, Mastodon, Vimeo, WooCommerce) plus the
      original 6. Same Phase 3/10 pattern as before:
      `packages/providers/src/<platform>.ts` on `BaseProvider`,
      demo fixtures in `fixtures.ts`, `PROVIDER_ACCESS` metadata,
      registry + `PLATFORM_IDS`/`PLATFORM_NAMES`/`PLATFORM_LIMITS`,
      `DEFAULT_CAPABILITIES` in `mock.ts`, Settings/Composer wiring
      (`PLATFORM_IDS` in Settings, `DEMO_PLATFORMS` in Composer),
      i18n steps in `bn.ts` + `en.ts`, mocked-API tests,
      `docs/API_NOTES.md` entry with the official doc URL + exact
      endpoints/scopes. One commit per platform, each pushed to main
      (remote head verified before every push; the WooCommerce push
      first hit a moved head — an automated api-watch commit
      `bb511b6` had landed — so it was rebased, re-tested and then
      pushed; the Release Android run on tag v0.2.0 was untouched).
      - **Mastodon** (04d0a9c, 14 tests): federated API —
        `POST /api/v1/statuses` (`status`, `media_ids[]`,
        `visibility`, `scheduled_at`, `Idempotency-Key` = post id),
        media via `POST /api/v2/media` (multipart) + poll
        `GET /api/v1/media/:id`, account via
        `GET /api/v1/accounts/verify_credentials`, metrics from
        `favourites_count`/`reblogs_count`/`replies_count` (no view
        counts exist). **The instance domain is configurable and is
        never hardcoded** (no central Mastodon host — an app/token
        from one instance means nothing on another). Native
        scheduling via `scheduled_at` (≥5 min in the future;
        returns a ScheduledStatus). OAuth 2.0 (`read:accounts`,
        `write:statuses`, `write:media`; app registered on the
        instance via `POST /api/v1/apps`). Tokens do not expire, no
        refresh endpoint. Limit 500 chars/status (per instance),
        4 attachments (4 images, or 1 video — never mixed).
        Free, no review. `ProviderCredentials` gained `instance`.
      - **Vimeo** (38b4990, 11 tests): API 3.4 (`Accept:
        application/vnd.vimeo.*+json;version=3.4`) — `GET /me`,
        `POST /me/videos` (`upload: {approach: "tus", size}`,
        `name`, `description`, `privacy: {view: "anybody"}`) →
        tus `PATCH {upload_link}` (`Tus-Resumable: 1.0.0`,
        `Upload-Offset`, `application/offset+octet-stream`) →
        `HEAD {upload_link}` verifies the confirmed Upload-Offset
        equals the file size (a short upload is an error, never a
        silent partial video); metrics from `GET /videos/{id}`
        (`stats.plays` → reach + impressions, likes/comments from
        `metadata.connections`). **Video-only** — one video per
        post; text/image posts are rejected. OAuth 2.0 (`public`,
        `private`, `upload`, `edit`, `stats`); tokens do not
        expire, no refresh endpoint. **Gate: a new app needs
        Vimeo's upload-access approval** before the API accepts
        uploads — flagged `audit-required`.
      - **WooCommerce** (58f06c1, 12 tests): REST API v3 —
        **a store, NOT a social network**: publishing creates a
        product announcement (new `simple` product, `status:
        "publish"`) or updates an existing product when a product
        id is configured (`PUT /products/{id}`). First line of
        the post body = product name, rest = description; images
        become product images; videos are rejected (products have
        no video field). Auth is Basic auth over HTTPS with the
        consumer key/secret from the store admin (no OAuth flow,
        keys do not expire). No social metrics exist —
        `getMetrics()` returns zeros. Free, no review.
        `ProviderCredentials` gained `storeUrl` + `consumerKey` +
        `consumerSecret` + `productId`.
- **Wiring verification (after all three):** all 11 new platforms
      + the original 6 = **17 platforms** appear as connectable
      platforms: `PLATFORM_IDS`, `DEMO_PLATFORMS` and
      `PROVIDER_ACCESS` each list exactly the same 17 ids
      (verified by script — the only order difference is
      pre-existing: `PROVIDER_ACCESS` lists `x` before `tiktok`);
      Settings renders one card per id (`PLATFORM_IDS.map`,
      `Settings.tsx:356`) and the Composer offers one checkbox per
      platform (`DEMO_PLATFORMS.map`, `Composer.tsx:328`).
      The scheduler's `buildRegistry` was NOT extended (needs a
      Worker redeploy — out of scope), so the scheduler still only
      wires YouTube; the new platforms' due targets stay pending
      until Worker wiring lands (follow-up, as before). The
      scheduler's `DueTarget` still has no per-account
      `instance`/`productId` field — Mastodon instance and
      WooCommerce store/product selection per account is also
      follow-up (the adapters use the configured instance/store
      or, for WooCommerce, create a new product when no product id
      is set). Metrics/listening (`packages/core`), MCP tools, the
      extension popup and the api-watch config still list only the
      original six platforms — same follow-up.
- **Honest status, Phase 10 follow-up #2:** all three adapters are
      DEMO/MOCK until the user supplies their own credentials
      (what to supply is in `docs/API_NOTES.md` and the Settings
      setup cards). No live publish has ever happened on any of
      them. No Worker was redeployed, no scheduler code was
      touched, no migration was added. Vimeo is the only one of
      the three that needs a platform approval first (upload
      access); Mastodon and WooCommerce are free with the user's
      own instance/store and no review. WooCommerce must be
      presented as a store target, never as a social post.
- Verification (all run 2026-12-02): providers **221/221**
      (was 184 — 37 new tests across the three adapters);
      web tests 10/10; `pnpm typecheck` passes for providers +
      web (run per-package); `pnpm --filter @social-hub/web
      build` passes after every platform; Vercel auto-deployed
      each push (Settings now shows 17 platforms).

## PDF analytics export (2026-12-02)

- [x] **PDF analytics export done (2026-12-02, commit 8e3898f).**
      One-click branded PDF report on the Analytics page, next to
      the CSV export button: report title + workspace name +
      period (first–last post date), totals, per-platform stats
      table (same data the page shows), top posts, best-time
      summary, page numbers. File name
      `social-hub-analytics-<workspace-slug>-<YYYYMMDD>.pdf`.
      **Library — jsPDF 4.2.1** (not pdf-lib): pdf-lib's last
      release is v1.17.1 (Nov 2021, unmaintained, ~279 open
      issues); jsPDF is actively maintained (4.0.0 Jan 2026 fixed
      CVE-2025-68428) and has the simpler imperative text/table
      API for a report. **Bundle impact:** jsPDF is lazy-loaded
      (`await import("jspdf")` inside `exportPdfReport`, only on
      click) — it ships as its own chunk
      `jspdf.es.min-*.js` **399 kB min / 130 kB gzip**, and the
      main `index-*.js` chunk contains only the one dynamic-import
      reference, so the initial load is unchanged. (Raw size is
      comparable to pdf-lib's ~360 kB; maintenance decided it.)
      `pnpm-workspace.yaml` gains `allowBuilds: { core-js: false }`
      — jsPDF 4.x pulls core-js (polyfills only, no native code),
      and its install script is not needed, same pattern as the
      existing `canvas: false`.
      **Code:** `packages/core/src/pdfReport.ts`
      (`buildPdfReportData`, `latinSafe`, `pdfReportFilename` —
      pure, no PDF dependency, exported from `@social-hub/core`)
      + `apps/web/src/lib/pdfExport.ts` (`renderPdfReport` draws
      the sections with pagination; `exportPdfReport` lazy-loads
      jsPDF and saves the file; the loader is injectable so tests
      use a fake). `Analytics.tsx` wires the button next to CSV
      export (generating state, done/error notes via i18n) and
      reuses the same `topPosts` memo for the page list and the
      PDF. All new strings in `i18n/bn.ts` + `en.ts` together
      (`exportPdf*`, `pdfReportTitle`, `pdfWorkspace`,
      `pdfPeriod`, `pdfGenerated`, `pdfTotals`, `pdfPostTitle`,
      `pdfDate`, `pdfBestTimeNone`, `pdfPage`); the old `pdfNote`
      ("No PDF export yet") is removed. While analytics data is
      empty the page shows a disabled PDF button with the
      `exportPdfEmpty` note next to it.
      **Honest limit:** jsPDF's built-in Helvetica covers Latin-1
      only, so Bengali workspace/post names render as "?" in the
      PDF (`latinSafe()`, unit-tested) — the numbers are always
      exact. Embedding a Bengali font would add ~100+ KB to the
      lazy chunk for a report whose data is numeric; recorded as
      a follow-up, not done. No live browser click-through was
      possible from this VM — verified instead: real jsPDF 4.2.1
      run in Node produces a valid `%PDF-1.3` file using the same
      API calls the renderer uses (`text`, `splitTextToSize`,
      `getNumberOfPages`, `setPage`, `save`), plus the fake-doc
      render tests.
- [x] **PDF fully English (2026-12-02, this commit).** The "?"
      limit above is now fixed — no font embed needed. (1) The
      filename is always ASCII English: `pdfReportFilename`
      transliterates the workspace name first ("মজার ধামাকা" →
      `mojar-dhamaka`), falling back to `social-hub` when the
      name has no usable characters, so the file is e.g.
      `social-hub-analytics-mojar-dhamaka-20261202.pdf`. (2) All
      PDF labels come from the English i18n strings
      (`Analytics.tsx` passes `en.analytics.*` for the report
      regardless of the UI language). (3) All drawn text goes
      through new `toPdfText()` (`packages/core/src/pdfReport.ts`):
      Bengali is transliterated to Latin
      (`transliterateBengali` — inherent vowel, virama, vowel
      signs, anusvara/visarga, Bengali digits; word-final
      inherent vowel dropped, so "মজার" → "majar" and "টেস্ট" →
      "test"), common punctuation is normalised to ASCII (en/em
      dash → `-`, curly quotes → straight), and `latinSafe`
      remains as the final guard. The on-screen UI is unchanged
      (still Bengali when that language is selected); only the
      exported PDF is English. Tests: new `transliterateBengali`
      / `toPdfText` / filename cases in core, plus web render
      tests asserting a Bengali workspace + post title draw as
      "majar dhamaka" / "charjar yuddh" with no "?" and exact
      numbers.
- Verification (all run 2026-12-02): full suite **492 passed,
      1 skipped** (was 481; +7 core pdfReport tests, +4 web
      pdfExport tests; the skip is the pre-existing Phase 7
      headless FFmpeg export test); `pnpm typecheck` passes for
      core + web (run per-package); web production build passes
      (jsPDF chunk separate, see above); Vercel auto-deploys the
      push. Remote head was still c39d988 at push time — no
      rebase needed; tag v0.2.0 untouched, no Worker touched.

## Competitor benchmarking (2026-12-02)

- [x] **Competitor benchmarking done (2026-12-02, commit 32b1e35).**
      New "প্রতিযোগী বেঞ্চমার্ক" section on the Analytics page
      (shown even when there are no analytics rows yet): add a
      competitor per workspace (name + platform + handle/channel
      ID + optional notes), remove it, and compare it against
      your own numbers in a table — followers/subscribers, post
      count, reach, engagement, engagement rate, followers vs you,
      and the stats source (demo / manual / none) on every row.
      Your own row shows posts/reach/engagement from the
      analytics rows; your own follower count is "—" (the app has
      no follower count yet).
      **Code:** `packages/core/src/competitors.ts` (pure:
      `validateCompetitor`, `buildCompetitor`,
      `removeCompetitor`, `effectiveStats`,
      `competitorStatsAvailability`,
      `parseYouTubeChannelListResponse` — the real
      `channels.list?part=statistics,snippet` shape, string
      counts → numbers, hidden subscriber count → null, empty
      items → `channel_not_found` — and `buildComparisonRows`)
      + `apps/web/src/lib/competitors.ts` (localStorage store per
      workspace, same `Competitor` shape a future Supabase
      `competitors` table will hold; no migration added) +
      `Analytics.tsx` `CompetitorsSection` + `competitors`
      strings in `i18n/bn.ts` + `en.ts` together.
      **Honest status — live vs demo/mocked:** NOTHING here calls
      a platform live. YouTube competitors show DEMO stats from a
      mocked channels.list response (deterministic per handle,
      parsed through the real parser) labelled "ডেমো সংখ্যা";
      the other 16 platforms are manual-entry only (hand-entered
      follower/post counts, labelled "হাতে লেখা") because no free
      public profile endpoint exists for them without auth.
      Nothing is scraped. **For live YouTube stats the user
      needs:** the metrics Worker to gain a competitor-stats
      route calling `channels.list` with `YOUTUBE_API_KEY` (the
      key already lives in the Worker's env — the web app must
      never call YouTube directly and never sees a key) plus a
      Worker redeploy; until then the UI says so plainly.
      A future Supabase `competitors` table can replace the
      localStorage store without changing the UI shape.
- Verification (all run 2026-12-02): core **67/67** (was 49;
      +18 competitor tests: validation, add/remove, real
      channels.list shape incl. hidden subs / empty items /
      garbage, availability, comparison rows); web **19/19**
      (was 14; +5 competitor storage tests, incl. per-workspace
      scoping and deterministic demo stats); `pnpm typecheck` passes for core + web (run
      per-package); web production build passes. Remote head was
      still 0b077e3 at push time — no rebase needed; tag v0.2.0
      untouched, no Worker touched, no migration added. Vercel
      auto-deploys the push.

## AI image generation — verify + fill gaps (2026-12-02)

- [x] **AI image generation gaps filled (2026-12-02, commits
      0ad6e3a, 108c0e4, 7a6b6f8, 7ecc427).**
      **Verified as already working:** `GeminiClient.generateImage`
      (model `gemini-2.5-flash-image`, `responseModalities:
      ["TEXT","IMAGE"]`, image as `inlineData` data URL; no key →
      `GeminiError("no_key")`, never a faked image; quota/auth
      mapping), `presetAspectRatio` + `imagePromptForPreset` in
      `packages/media`, the Media page "Generate image" panel with
      its no-key setup card, and Studio-export → Composer attach
      via `lib/studio.ts`. Existing ai (35) + media (70) tests
      passed before any change.
      **Docs re-verified 2026-12-02** (crawled 01:21 UTC):
      https://ai.google.dev/gemini-api/docs/image-generation and
      https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash-image.
      `gemini-2.5-flash-image` is still the **stable** model code
      (only `gemini-2.5-flash-image-preview` is deprecated) but is
      now the **legacy** Nano Banana model; Google's recommended
      migration is Nano Banana 2 Lite
      (`gemini-3.1-flash-lite-image`). The docs' current examples
      use the new Interactions API (`POST /v1beta/interactions`,
      `model` + `input` + `response_format: { type: "image",
      aspect_ratio, image_size }`) for the new models
      (`gemini-nano-banana-2.1`, `gemini-3.1-flash-image`,
      `gemini-3.1-flash-lite-image`, `gemini-3-pro-image`); the
      legacy model keeps the generateContent shape used here.
      Aspect ratios (same ten for legacy and new models): 1:1,
      2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9.
      **Kept:** `gemini-2.5-flash-image` as the primary model +
      the generateContent shape (still stable, still listed; the
      new model names + Interactions API are unproven on the free
      tier and need a live test — migrating is a follow-up, not
      done here). **Added:** a one-time 404 fallback to
      `gemini-3.1-flash-lite-image` (the docs' migration path),
      mirroring the text fallback; the client header comment
      records the new doc facts.
      **Gaps filled:**
      - Aspect-ratio choice: select with 1:1, 9:16, 16:9, 4:3, 3:4
        (`IMAGE_ASPECT_RATIOS` + `isImageAspectRatio` in
        `packages/media/src/imagegen.ts`; `imagePromptForRatio`
        builds the prompt suffix for the chosen ratio). The panel
        no longer silently uses the open design's preset ratio.
      - Example prompts: three clickable chips (Bangla/English
        via i18n) that fill the prompt field.
      - Preview + actions: the generated image now previews first
        (prompt + ratio shown) with Add to design / Save to
        library / Attach to Composer / Download PNG — instead of
        silently landing in a design.
      - Media library: new `apps/web/src/lib/mediaLibrary.ts`
        (per-workspace localStorage, capped at 10 images — one
        generated PNG is often 0.5–1.5 MB and localStorage is
        ~5 MB — oldest dropped past the cap; `dataUrlByteSize`
        for the Composer budget check). The Media page has a
        library section: saved images with Add to design /
        Attach to Composer / Delete. Attach reuses the Studio
        handoff, so the Composer's 2 MB demo budget and "too
        big" message apply; the Media page pre-checks the size
        and refuses oversize images before the handoff.
      - No-key state: unchanged and verified — the setup card
        shows and no image is ever faked.
      **Output format — honest limit:** the Gemini API has no
      format parameter (it returns PNG); there is no JPG option
      on the API. JPG remains available through the Studio
      export (PNG/JPG), as before. The preview Download saves
      the PNG (extension follows the returned mime type).
      **Pricing — read the docs, not assumed:** the model page's
      pricing table lists Free Tier "Not available" for image
      input/output ($0.039/image paid). The UI says "your own
      free key" (the key is free); it does not promise free
      images. A user on a free-only key may find image calls
      billed/denied — worth a live check with the real key
      before promising image generation as free.
      **Not verified live:** no live Gemini image call was made
      from this repo (mocked calls only in tests, per the task);
      the generate → preview → save/attach flow is proven by
      build + typecheck + tests, not by a browser click-through.
      No Worker was redeployed, no scheduler/draft/post touched,
      no migration added, no workflow touched.
- Verification (all run 2026-12-02): full suite **528 passed,
      1 skipped** (was 515; +2 ai image-fallback tests, +4 media
      aspect-ratio tests, +7 web media-library tests; the skip is
      the pre-existing Phase 7 headless FFmpeg export test);
      `pnpm typecheck` passes for ai + media + web (run
      per-package); `pnpm --filter @social-hub/web build` passes.
      Remote head verified 834b48b before pushing; tag v0.2.0
      untouched.

## White-label branding — single-instance (2026-12-02)

- [x] **White-label branding done (2026-12-02, commits
      2702f26, 0df7513, fd12d5b, af81e9b, cde77f1).**
      **SINGLE-INSTANCE scope, stated plainly:** one install of
      Social Hub = one brand. The user can rebrand their own
      instance (custom app name, logo, primary color) and give each
      workspace its own display name + logo for its dashboard.
      This is NOT multi-tenant custom domains and NOT a separate
      white-label app for clients — no custom-domain or
      multi-tenant code exists, and the Settings card says so in
      both languages.
      **Code:** `packages/media/src/branding.ts`
      (`InstanceBranding` + `WorkspaceBranding`,
      `validateInstanceBranding` / `validateWorkspaceBranding`,
      `effectiveBrand`, `InstanceBrandingStore` /
      `WorkspaceBrandingStore` on the Brand Kit storage pattern) +
      `apps/web/src/lib/branding.tsx` (`BrandingProvider` /
      `useBranding`, localStorage stores, `readLogoFile` via
      `arrayBuffer()` so it is testable in Node) + a new
      "Branding" section in Settings (app name ≤50 chars, logo
      upload, 7 preset swatches + custom color input, "hide
      Social Hub branding" toggle, workspace display name + logo
      for the current workspace, Save/Reset with status notes).
      **Rules:** name ≤50 chars, logo must be a `data:image/…`
      URL ≤200 KB decoded (refused before reading, with a clear
      message), color must be `#RRGGBB`. The toggle is the on/off
      switch: with it OFF the default Social Hub branding is shown
      even when custom values are saved; with it ON and a field
      unset, that field falls back to the default.
      **Applied to:** sidebar (custom name + logo, name in the
      brand color when custom), top bar (brand on small screens,
      where the sidebar is hidden), login screen (custom name +
      logo), workspace dashboard header (workspace display name +
      logo when set), PDF analytics reports (`buildPdfReportData`
      takes an optional `brand` / `primaryColor`; the renderer
      draws the brand header in the brand color via `hexToRgb` —
      the Analytics page passes the effective brand).
      All new strings in `i18n/bn.ts` + `en.ts` together
      (`branding.*`); no hardcoded UI text.
      **Honest status — live vs demo:** branding is LOCAL
      (localStorage, same demo/live pattern as the Brand Kit —
      the stored shapes are ready for Supabase
      `instance_branding` / `workspace_branding` tables, but no
      migration was added and no table exists yet, so live mode
      currently uses the same localStorage brand). The brand
      applies immediately in the running app (context, no reload
      needed). No Worker was redeployed, no scheduler/draft/post
      touched, no workflow touched, tag v0.2.0 untouched.
      **Not verified live:** no browser click-through was
      possible from this VM — verified instead by build +
      typecheck + tests (below) and the header/login/dashboard/
      PDF wiring sharing the one `effectiveBrand` resolver the
      tests cover. The user should open Settings → Branding once
      in a real browser, set a name/logo, and check the sidebar,
      login screen and a PDF export.
- Verification (all run 2026-12-02): full suite **561 passed,
      1 skipped** (was 528; +21 media branding tests, +2 core
      PDF brand tests, +7 web branding-store/logo tests, +3 web
      PDF brand/color tests; the skip is the pre-existing Phase 7
      headless FFmpeg export test); `pnpm typecheck` passes for
      media + core + web (run per-package); web production build
      passes. Remote head was still 3d58cbc at push time — no
      rebase needed; tag v0.2.0 untouched. Vercel auto-deploys
      the push.

## Phase 10 follow-up #3 — Metrics Worker typecheck fix (2026-12-02)

- [x] **Fix done (2026-12-02, coordinator).** Adding the 11 new
      platforms broke CI on every main push: `backend/workers/
      metrics/src/metrics.ts(85,5)` — `Type 'PlatformId' is not
      assignable to type 'MetricPlatform'` (the 6-platform union
      in `packages/core/src/metrics.ts` could not hold the 11 new
      ids). Fix: `MetricPlatform` is now an alias of `PlatformId`
      (`packages/core/src/metrics.ts`) — `@social-hub/core`
      already depends on `@social-hub/providers` and imports
      `PlatformId` in bulk/rss, so there is no new dependency and
      no cycle; no exhaustive switch over the union existed
      anywhere. Adding a provider can never break this typecheck
      again. Verified: metrics-worker + core typecheck pass, full
      suite **561 passed, 1 skipped**, all 16 packages typecheck,
      web production build passes.

## Phase 10 follow-up #4 — Free image generation via Pollinations (2026-12-02)

Gemini image output is paid-only ($0.039/image, no free tier), so the
Creative Studio's Gemini image option can never be free. Pollinations
is now the DEFAULT image provider — free with no key — and Gemini
stays as the second, honestly-labelled paid option.

- New provider `packages/ai/src/pollinations.ts`: `GET
  https://image.pollinations.ai/prompt/{prompt}?width&height&model=flux&seed&nologo=true`
  returns the image bytes. Verified live 2026-12-02 from this VM
  (256x256 test: HTTP 200, image/jpeg, 9,769 bytes, no key).
  **The current docs' host `gen.pollinations.ai` answers 401
  without a key** ("A valid API key is required") — so this provider
  uses the legacy `image.pollinations.ai` host on purpose, not
  `gen.pollinations.ai`. Docs: APIDOCS.md `GET /image/{prompt}`
  (model `flux` = `black-forest-labs/flux.1-schnell` alias; width/
  height 64–8192, sides divisible by 8; seed -1…2147483647; identical
  requests may be served from a shared cache — a random seed per
  call forces a fresh image). Anonymous tier is throttled (~1
  request per 15 s) and may carry a watermark; `nologo=true` asks
  for none. No key is ever sent. Errors map to `PollinationsError`
  kinds: `rate_limited` (429, retry hint 15 s), `network`,
  `server`, `empty_response`, `invalid_response`.
- UI (`apps/web/src/pages/Media.tsx`): provider picker in the image
  panel — "Pollinations — free, no key" (DEFAULT) vs "Gemini —
  paid API ($0.039/image)", each with an honest note. The Gemini
  key-setup card only shows for Gemini without a key; Pollinations
  needs no key at all. The existing preview + Save to library +
  Attach to Composer + Download flow is reused unchanged for both
  providers (preview caption now shows the provider name).
- i18n (`bn.ts`/`en.ts`): `imageProviderLabel`,
  `imageProviderPollinations(/Note)`, `imageProviderGemini(/Note)`,
  `imageRateLimited`; `imageGenSubtitle` no longer promises free
  Gemini images. A 429 shows a friendly "wait a few seconds and
  try again" message (bn/en).
- Tests: 8 new mocked-fetch tests
  (`packages/ai/src/__tests__/pollinations.test.ts` — URL shape,
  all 5 aspect-ratio sizes, JPEG data URL, 429/server/network/
  invalid/empty, empty prompt) + 2 picker-rule tests
  (`apps/web/src/lib/imageProvider.test.ts`). Full suite 580
  passed, 12 skipped (11 live-connect, 1 FFmpeg), 0 failed;
  typecheck 16/16; web build passes.
- Follow-up: registering at auth.pollinations.ai would remove the
  anonymous throttle/watermark — a user choice, not done here. If
  Pollinations ever retires the legacy host, switch the base URL to
  `gen.pollinations.ai` and require a key (the 401 above proves the
  new host is not anonymous).

## Phase 10 follow-up #5 — Google Flow shortcut (2026-12-02)

Google Flow (flow.google.com) is Google's AI filmmaking studio and
another genuinely free image/video route: every Google account gets
50 free Flow credits a day, no subscription, no card — about five
4–8 second Veo 3.1 Lite clips at 720p per day, plus Nano Banana
images inside Flow at 0 credits. **There is no Flow API, key, or
SDK** — Google publishes none — so this is a guided handoff only,
never an integration: the Creative Studio links out to Flow, the
user creates clips/images there for free, downloads them, and
uploads them into Social Hub. Do NOT build any unofficial
token-scraping or third-party wrapper integration.

- UI (`apps/web/src/pages/Media.tsx`, image panel): a "Google Flow
  — free AI video" card explaining the free tier in plain language
  (50 credits/day, ~5 short clips/day, no card, images free inside
  Flow, and that Social Hub cannot make Flow videos itself because
  there is no Flow API). Buttons: "Open Google Flow ↗" (opens
  https://flow.google.com in a new tab) and "Copy prompt" (copies
  the current prompt field's text; disabled while the prompt is
  empty; shows a copied / could-not-copy notice). Hint: "Download
  your clip or image from Flow, then upload it here (Media library
  / Attach to Composer)."
- Helpers: `apps/web/src/lib/flow.ts` (`GOOGLE_FLOW_URL`,
  `GOOGLE_FLOW_FREE_CREDITS_PER_DAY = 50`) and
  `apps/web/src/lib/clipboard.ts` (`copyTextToClipboard` — async
  Clipboard API first, hidden-textarea + `execCommand("copy")`
  fallback, returns false on failure so the UI can say "copy it
  manually").
- i18n (`bn.ts`/`en.ts`): `flowTitle`, `flowBody`, `flowOpen`,
  `flowCopyPrompt`, `flowCopied`, `flowCopyFailed`, `flowHint`.
- Tests: 4 clipboard tests (Clipboard API path, execCommand
  fallback, rejected-API + failed-fallback, no-API-no-document)
  + 4 Flow tests (URL is flow.google.com, 50 credits/day, all 7
  Flow keys present and non-empty in both locales, body states
  the free tier in both languages). Full suite 666 passed, 12
  skipped (11 live-connect, 1 FFmpeg), 0 failed; typecheck 16/16;
  web build passes.

## Live setup — 11 Phase 10 platforms (2026-12-02)

- [x] **Live-setup research + verification harness done
      (2026-12-02, commits 50076a7, f65c850).** Four research
      workers verified each platform's CURRENT official setup docs
      (fetched 2026-12-02) and produced exact browser playbooks for
      the parent agent (which owns the device browser — subagents
      cannot browse). No account was created, no credential obtained
      or written, no Worker was redeployed, tag v0.2.0 untouched,
      the scheduled private YouTube test post untouched.
- [x] **Read-only live-connect harness**
      (`packages/providers/src/__tests__/live-connect.test.ts`):
      each platform's `connect()` (profile fetch only — never
      publishes) runs only when its credentials are in the
      environment, otherwise skipped, so CI stays green. Run:
      `set -a; source .env; pnpm --filter @social-hub/providers
      test -- live-connect`. Env names are the canonical ones
      (`TELEGRAM_BOT_TOKEN`, `BSKY_HANDLE`/`BSKY_APP_PASSWORD`,
      `TUMBLR_*`, `PINTEREST_*`, `MASTODON_INSTANCE`/
      `MASTODON_ACCESS_TOKEN`, `VK_*`, `VIMEO_*`,
      `GOOGLE_BUSINESS_*`, `THREADS_*`, `REDDIT_*`,
      `WOOCOMMERCE_*`). Providers tests 225 passed / 11 skipped;
      typecheck passes.
- **Per-platform verdicts (2026-12-02):**
  - **Telegram — SETUP-POSSIBLE.** User creates a Telegram
    account (phone + SMS), a channel, a bot via @BotFather, makes
    the bot a channel admin. Keys: `TELEGRAM_BOT_TOKEN`,
    `TELEGRAM_CHAT_ID`. Free, no review. Verify: `getMe`.
  - **Bluesky — SETUP-POSSIBLE.** Account at bsky.app (email +
    phone SMS), then an app password (Settings → App Passwords;
    leave DM access unchecked). Keys: `BSKY_HANDLE`,
    `BSKY_APP_PASSWORD` (name already used in `bluesky.ts`).
    Free, no review. Note: adapter assumes ~2h access-JWT life;
    official docs say "a few minutes" — re-check at wiring time.
  - **Tumblr — SETUP-POSSIBLE (app now; OAuth needs code
    first).** Account (email only), app at tumblr.com/oauth/apps.
    Keys: `TUMBLR_CLIENT_ID`, `TUMBLR_CLIENT_SECRET` (+
    server-stored tokens). Free, no review. **Code gap:** no
    Tumblr callback route exists yet — either build
    `/auth/tumblr/callback` (page + Worker endpoint, mirroring
    YouTube) or do a manual code exchange (copy `?code=` from the
    redirect URL). Access tokens last 42 min; refresh tokens
    rotate on every refresh.
  - **Pinterest — SETUP-POSSIBLE (Trial/sandbox only).**
    Business account + app (developers.pinterest.com) + Trial
    approval; a public privacy-policy URL is required in the app
    form (Social Hub has none yet — must publish one, e.g. on
    the Vercel site). Trial Pins are visible only to the owner;
    **public Pins need Standard access via a video review** of
    the OAuth flow + a live Pin. Keys: `VITE_PINTEREST_CLIENT_ID`,
    `PINTEREST_CLIENT_SECRET`, `PINTEREST_ACCESS_TOKEN`,
    `PINTEREST_REFRESH_TOKEN`, optional `PINTEREST_BOARD_ID`.
  - **Mastodon — SETUP-POSSIBLE (easiest).** Account on any
    instance (email only; suggested default mastodon.social).
    Fastest path: Preferences → Development → New application →
    copy "Your access token" (no client id/secret needed).
    Keys: `MASTODON_INSTANCE`, `MASTODON_ACCESS_TOKEN`. Free,
    no review. Tokens never expire.
  - **VK — BLOCKED.** User must create a VK account with their
    own phone number + SMS OTP (official VK mobile app for
    foreign numbers; desktop signup is aimed at local +7
    numbers). vk.com reachability from this VM unverified —
    confirm in the device browser. Keys: `VITE_VK_CLIENT_ID`,
    `VK_CLIENT_SECRET`, `VK_ACCESS_TOKEN`, optional
    `VK_OWNER_ID`.
  - **Vimeo — SETUP-POSSIBLE.** Account (email) + app
    (developer.vimeo.com). Free to call, but uploads need
    **upload-access approval (up to 5 business days)** — request
    it on the app page AND submit a support ticket (approval
    sometimes only lands after the ticket). Personal access
    token path skips OAuth entirely. Keys: `VIMEO_CLIENT_ID`,
    `VIMEO_CLIENT_SECRET`, `VIMEO_ACCESS_TOKEN`,
    `VITE_VIMEO_CLIENT_ID`.
  - **Google Business — BLOCKED.** Needs a Business Profile
    listing **verified and active 60+ days** + a business
    website + Basic API Access approval (0→300 QPM). User has
    no listing and no business website; earliest eligibility
    ~65+ days. Caveat: the brand (মজার ধামাকা) is a content
    brand with no physical business — a listing may not qualify
    at all. The GCP project "Social Hub" can be reused (its
    Project Number, not ID, goes on the form). Keys:
    `GOOGLE_BUSINESS_CLIENT_ID`, `GOOGLE_BUSINESS_CLIENT_SECRET`,
    `VITE_GOOGLE_BUSINESS_CLIENT_ID`, optional
    `GOOGLE_BUSINESS_LOCATION_NAME`.
  - **Threads — BLOCKED (on the Apon account; workaround
    exists).** Meta developer registration needs a reachable
    phone/email code; the Apon account cannot receive one
    (temp-mail + pending phone, no credit card). Workaround: a
    different, user-controlled Facebook account (own phone
    +8801617086747 / banglaforce71@gmail.com) + a public Threads
    profile (likely via Instagram in Bangladesh — no Instagram
    account known). Keys: `THREADS_CLIENT_ID` (Threads App ID,
    NOT the main App ID), `THREADS_APP_SECRET`, `THREADS_ACCESS_TOKEN`,
    `THREADS_USER_ID`, `VITE_THREADS_CLIENT_ID`. Doc
    discrepancy: adapter uses `threads.net/oauth/authorize`,
    current guides use `threads.com/oauth/authorize` — verify at
    wiring time.
  - **Reddit — IMPOSSIBLE.** New public Data API requests
    closed **2026-10-31** (announced 2026-09-30, r/redditdev);
    access removal starts 2027-01-12; remaining public access
    ends **March 2027**. No new app can get a key. Devvit is a
    separate rebuild (per-subreddit app, only subreddits the
    user moderates) — not a Settings connect flow. Do NOT build
    a Reddit connect flow.
  - **WooCommerce — BLOCKED (needs a store; none exists).**
    Needs a WordPress site + WooCommerce plugin (plugin free;
    hosting ~$3–15/mo + domain ~$10–20/yr) → Read/Write REST
    API key from the store admin. Keys: store URL +
    `WOOCOMMERCE_CONSUMER_KEY`/`WOOCOMMERCE_CONSUMER_SECRET`,
    optional `WOOCOMMERCE_PRODUCT_ID`. Publishes product
    announcements, not social posts; no metrics.
- **Cross-cutting — the connect path is BUILT and MERGED
  (2026-12-02; was a follow-up, now done in code):** Settings
  connect flows + per-platform callback pages + Worker OAuth
  exchange endpoints (mirroring `youtubeOAuth.ts`, tokens stored
  server-side) + `buildRegistry` wiring now exist for all 10
  platforms (see the two entries below + the merge note after
  them). What is still NOT done, and needs the parent/user: apply
  migration 0009 in the Supabase dashboard SQL editor, redeploy
  the scheduler Worker with the new Worker secrets, and create
  each platform's developer app / credentials per the playbooks
  above. No live connect has happened yet — every flow is covered
  only by mocked tests. Callback URLs follow the YouTube pattern:
  `https://social-hub-murex-psi.vercel.app/auth/<platform>/callback`.
- **Web-side connect flow for the 10 Phase 10 platforms done
      (2026-12-02, branch `connect-web-10-platforms`, merged to
      main 2026-12-02).** `apps/web/src/lib/platformConnect.ts`
      (authorize-URL builders via each adapter's `beginOAuth`,
      code-exchange + credential-verify POSTers to the scheduler
      Worker, contract `POST /oauth/<platform>/callback|verify` +
      Supabase JWT → `{ok:true, accountName|displayName}` or
      `{ok:false, error, code}`), generic callback page
      `apps/web/src/pages/OAuthCallback.tsx` (Tumblr, Pinterest, VK,
      Vimeo, Google Business, Threads — mirrors YouTubeCallback) with
      routes in `App.tsx`, Settings cards for all 10 (OAuth Connect
      buttons; token forms for Telegram/Bluesky/Mastodon/WooCommerce
      + Vimeo PAT — credentials go only to the Worker, never stored
      in the browser), i18n in `bn.ts` + `en.ts`, `.env.example`
      gains the six `VITE_*_CLIENT_ID` names, `docs/API_NOTES.md`
      gains the connect-flow contract. Reddit deliberately has no
      connect flow. **Not live-verified:** no real client id or
      credential exists yet — authorize URLs, exchanges and verifies
      are covered only by mocked tests (web 57 passed, 18 new);
      the Worker side of the contract is built in parallel by Worker
      B. `pnpm -r typecheck` passes; web `build` passes.
- Verification (2026-12-02): providers **225 passed / 11
  skipped** (11 = live-connect tests, skipped without
  credentials); `pnpm typecheck` passes for providers; remote
  main head f65c850 (harness commits 50076a7, f65c850).

- **Worker side — 10-platform live connect (2026-12-02, branch
  `connect-worker-10-platforms`, merged to main 2026-12-02; Worker
  redeploy still pending — see the merge note below).**
  `backend/workers/scheduler/src/platformOAuth.ts` mirrors
  `youtubeOAuth.ts`: `POST /oauth/:platform/callback` for the 6 OAuth
  platforms (Tumblr, Pinterest, VK, Vimeo, Google Business, Threads
  — code exchange at each platform's CURRENT official token endpoint,
  verified 2026-12-02, account verified via the profile endpoint,
  tokens stored server-side) and `POST /oauth/:platform/verify` for
  the 5 token platforms (Telegram `getMe`, Bluesky `createSession`,
  Mastodon `verify_credentials`, Vimeo `/me` with a personal access
  token, WooCommerce `system_status`). New migration
  `0009_platform_oauth_tokens.sql` (one generic table, RLS on, NO
  policies — service role only; apply in the Supabase dashboard SQL
  editor, never from this VM). `buildRegistry` now wires all 10
  platforms (due-peek first, per-platform connect only when due, a
  platform that cannot connect stays unregistered so its targets stay
  pending); YouTube wiring unchanged. Bluesky always refreshes its
  short-lived JWT before connect; a failed refresh means "reconnect
  needed", never failed. Rotated refresh tokens (Tumblr, Pinterest,
  Bluesky) are persisted back to storage (new `currentCredentials`
  getter on `BaseProvider`). Reddit: NO flow built (no new Data API
  keys since 2026-10-31). **All tests mocked — no live platform or
  Supabase call was ever made; no Worker was redeployed.** Scheduler
  tests 94/94, typecheck passes. Worker secrets are listed in
  `backend/workers/scheduler/README.md` (names only).

- **Connect flows MERGED to main (2026-12-02).** Branches merged:
  `connect-web-10-platforms` (`eb5ee59`), `connect-worker-10-platforms`
  (`be2de21`), `connect-docs-fixes` (`869dffe`, merged as `6b6865f`),
  plus coordinator commits `75eb782` + `e5d2dc7` + `5234608`.
  Docs re-check fixes from `connect-docs-fixes` (all verified against
  current official docs 2026-12-02, recorded in `docs/API_NOTES.md`):
  Bluesky access JWT lasts "a few minutes", not ~2h — the adapter
  now trusts no fixed lifetime (2-minute trust window, refresh
  before connect/publish, refresh-once + retry on 401; the two
  official sources disagree, so no lifetime is assumed); Tumblr
  missing-`expires_in` fallback is now 2520s (42 min, per the docs'
  example); Pinterest/VK/Vimeo/Google Business/Mastodon/Telegram/
  WooCommerce match their current docs (no change). **Threads host
  adjudication:** the adapter first used `threads.net`, Worker C
  switched it to `threads.com` from Meta's "Get Access Tokens" page,
  a coordinator fix (`75eb782`) reverted it to `threads.net`, and a
  direct re-fetch of that official page (updated 2026-08-12, crawled
  2026-11-05) settled it — the page shows ONLY
  `threads.com/oauth/authorize` and `graph.threads.com/oauth/access_token`
  (zero occurrences of `threads.net`), so `e5d2dc7` restored the
  `.com` hosts and fixed the web test expectation instead; the Worker
  token URLs followed in `5234608` (profile call stays on
  `graph.threads.net/v1.0`, the adapter's API base — both hosts work
  per the official overview). **Final verification on the merged
  tree: full suite 658 passed / 12 skipped (11 = live-connect tests
  without credentials, 1 = media headless-export skip), typecheck
  16/16, web build passes.** Tag `v0.2.0` untouched; the scheduled
  private YouTube test post untouched. **Remaining before any live
  connect (needs the parent's go-ahead):** (1) apply migration 0009
  in the Supabase dashboard SQL editor; (2) redeploy the scheduler
  Worker with the new secrets (`README.md` lists names only — the
  values come from each platform's developer app, none exists yet);
  (3) create the developer apps / credentials per the playbooks and
  connect each platform from Settings. Vercel auto-deploys the web
  side from main; the Worker does NOT auto-deploy.

- **Scheduler Worker REDEPLOYED (2026-12-02, ~22:03 Dhaka).**
  `deploy_workers.py social-hub-scheduler`: bundle 197,778 bytes,
  `modified=2026-12-02T16:03:11.018816Z` (verified via the
  Cloudflare API list endpoint — same timestamp, handlers
  `scheduled` + `fetch`, cron `* * * * *`), secrets set:
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SCHEDULER_SECRET,
  YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET. Read-only health
  check: GET the Worker URL returns its own JSON
  `{"error": "Use POST /run (add ?dry_run=1 to simulate)."}` —
  live and responding; no post scheduled or published.
  **Migration 0009 NOT applied — BLOCKED:** PostgREST still
  returns 404 `PGRST205` for `platform_oauth_tokens`, and the
  Supabase pg-meta endpoint `POST /pg/query` returns 404
  `{"error":"requested path is invalid"}` from this VM, so the
  SQL cannot be applied without a browser. Apply
  `backend/supabase/migrations/0009_platform_oauth_tokens.sql`
  in the Supabase dashboard SQL editor, then re-check
  `GET /rest/v1/platform_oauth_tokens?select=id&limit=1`
  (expect HTTP 200 `[]` — RLS denies anonymous rows, which is
  correct). **Unset Worker secrets:** PINTEREST_CLIENT_ID and
  VK_CLIENT_ID — no Pinterest/VK developer apps exist yet; do not
  invent values, set them when the apps exist.

## Desktop release fix (2026-12-02)

- **Root cause of runs 46694895390 / 46778524369 (all 3 OSes
  failed):** `release-desktop.yml` ran `tauri build` without
  building the web app first, so `apps/web/dist` was missing.
  Fix: new step `pnpm --filter @social-hub/web build` before
  `tauri-action`.
- **Signing keys created:** Tauri keypair generated in the VM
  (`tauri signer generate`); private key + password stored as
  GitHub secrets `TAURI_SIGNING_PRIVATE_KEY` /
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (verified in
  `gh secret list`). Backup lives next to the Android keystore
  at `~/workspace/social-hub-release/` (`social-hub.key`,
  `social-hub.key.pub`, `social-hub.key.password.txt`) — private
  key is NOT in the repo. The public key is now in
  `apps/desktop/src-tauri/tauri.conf.json`
  `plugins.updater.pubkey`, and the updater endpoint owner
  placeholder was replaced with `bulbulewu`.
- **Run:** dispatched via `workflow_dispatch` (run ID in the
  workstream report); per-OS outcomes recorded there.
- **Run 46922976517 FAILED (Linux + Windows; macOS cancelled
  without starting):** the web build now succeeds (both the new
  workflow step AND `beforeBuildCommand` build `apps/web/dist`),
  but Tauri still reported "Unable to find your web assets".
  Real cause: `frontendDist` in Tauri 2 is relative to the
  `src-tauri` dir, so `../../apps/web/dist` resolved to
  `apps/apps/web/dist` (does not exist). Fixed to
  `../../../apps/web/dist` (verified: resolves to
  `apps/web/dist/index.html`). Retry dispatched after this fix —
  run 46925754724.
- **Run 46925754724 FAILED on all 3 OSes (same error):** the
  frontendDist fix WORKED — the Rust build now compiles
  `social-hub v0.2.0` — but the build script fails with
  `Permission single-instance:default not found` (tauri-build
  validates `capabilities/default.json` against the plugins'
  permission sets; every other plugin's `:default` is listed,
  single-instance is not). `tauri-plugin-single-instance = "2"`
  IS in Cargo.toml and main.rs does call
  `.plugin(tauri_plugin_single_instance::init(...))`, so the
  plugin is wired — only the capability entry is wrong. The
  single-instance plugin exposes no commands, so it has no
  permission set. **Likely fix (NOT applied — retry round used
  up): delete `"single-instance:default"` from
  `apps/desktop/src-tauri/capabilities/default.json`, commit,
  re-dispatch. Signing keys + secrets were never reached — the
  build fails before signing, so the new secrets are still
  untested.**
- **Run 46926729613 FAILED on all 3 OSes (6 Rust compile errors,
  head 1c802d7):** the capability fix worked (build script passed),
  but `main.rs` did not compile against current crates (tauri
  2.13.0, updater 2.14.1, dialog 2.9.0): `generate_context!`
  panicked — `icons/icon.png` was RGB, not RGBA; `tauri::tray`
  unresolved — `tray-icon` feature not enabled; no
  `SingleInstanceExt` in `tauri-plugin-single-instance` 2 (crate
  exports only `init`/`destroy`); `handle.updater()` returns
  `Result<Updater>` so `.check()` cannot be called on it;
  `MessageDialogBuilder::new(handle, …)` expects `Dialog`, not
  `&AppHandle`; `handle.emit` needs `use tauri::Emitter`.
  Windows also failed: `icons/icon.ico` was never generated.
- **Fix round 2 (2026-12-02, head 1c802d7 → this commit):**
  `Cargo.toml` enables `tray-icon`; `main.rs` drops the bogus
  `SingleInstanceExt` import, adds `Emitter` + dialog `DialogExt`,
  unwraps `handle.updater()` before `.check()`, uses
  `handle.dialog().message(…).title(…).buttons(…).blocking_show()`,
  and clones the handle for the `on_open_url` move closure (a 7th
  error, E0505, that only surfaced once `Emitter` was in scope).
  Icons: `icon.png` converted RGB → RGBA (PIL), `pnpm tauri icon`
  regenerated the set — `icon.ico` + `icon.icns` now exist.
  **Local verification: `cargo check` in `apps/desktop/src-tauri`
  PASSES** (rustup stable 1.100.1 installed in the VM + the CI
  Linux system deps; resolved versions match CI exactly: tauri
  2.13.0, updater 2.14.1, dialog 2.9.0). `Cargo.lock` is now
  committed so CI pins the same versions. `.gitignore` now covers
  `apps/desktop/src-tauri/target/` + `gen/` (tauri-build output).
  Re-dispatched `release-desktop.yml` after this commit — run ID
  and per-OS outcomes in the workstream report.
- **Run 46929377790 FAILED (head 001a514 — the 6 Rust errors are
  FIXED):** Linux compiled + bundled + **signed** (`.sig` files for
  .deb/.rpm/.AppImage/.tar.gz — the `TAURI_SIGNING_*` secrets WORK)
  but tauri-action then failed creating a draft release tagged
  `main` (`workflow_dispatch` → `github.ref_name` = `main`):
  `403 Resource not accessible by integration`. The token CAN
  create releases — run 46921899749 (tag push) created the v0.2.0
  draft — so the `main` tag itself is the problem. Windows failed
  earlier at bundling: `Couldn't find a .ico icon` — `bundle.icon`
  listed only `icons/icon.png`, and the bundler only looks at the
  listed files. macOS never ran: queued ~15 min, then cancelled
  with no steps (cause unknown, possibly cancelled externally).
- **Fix round 2b (2026-12-02):** `tauri.conf.json` `bundle.icon`
  is now the standard 5-file list (`32x32.png`, `128x128.png`,
  `128x128@2x.png`, `icon.icns`, `icon.ico`); `release-desktop.yml`
  uses tag `v0.2.0` (existing draft release) on `workflow_dispatch`
  instead of `main`. `cargo check` still passes. Re-dispatched —
  run ID and per-OS outcomes in the workstream report.
- **Run 46932048646 FAILED on all 3 OSes at the SAME final step
  (head bc9037a) — the builds themselves are now GREEN:** Windows
  built MSI + NSIS .exe (signed, `.sig` present), Linux built .deb
  + .AppImage (signed), macOS built .dmg + .app + .tar.gz (signed)
  — the `.ico`/`.icns` fix worked. All three then failed in
  tauri-action's release upload: `Couldn't find release with tag
  v0.2.0. Creating one.` → `##[error]Resource not accessible by
  integration` (403 on release creation). **Root cause:**
  `release-desktop.yml` has NO `permissions:` block, so its
  `GITHUB_TOKEN` gets the repo default (read-only): a read-only
  token cannot SEE a draft release via the API (hence "couldn't
  find") and cannot create one (hence 403). Proof by contrast:
  `release-android.yml`, `api-watch.yml`, `api-canary.yml` all
  declare `permissions: contents: write`, and release-android
  created the v0.2.0 draft + uploaded `app-release.apk` fine.
  **Fix (NOT applied — 2 CI cycles used up, STOP per workstream
  cap):** add `permissions:\n  contents: write` to the top of
  `.github/workflows/release-desktop.yml` (same pattern as the
  other three workflows), commit, re-dispatch. No code changes
  needed — the next dispatch should upload all three platforms'
  signed artifacts to the v0.2.0 draft release.

## Phase 10 finish-up — Drive zip (2026-12-02)

- **Phase 10 Drive zip DONE 2026-12-02 23:29 +06:** clean archive of
  remote main head `98d4d7d0ba534acb87613abccd42489590f188cb`
  (`git archive`, tracked files only — verified: no `.env`, no
  `node_modules`, no keystore/credential files inside; the only
  "keystore" hits are source files `packages/ai/src/keystore.ts` and
  `packages/media/src/keystore.ts`, which contain no keys).
  `~/workspace/social-hub-phase10.zip` — 1,322,627 bytes, 537 files.
  Uploaded to Drive folder "Viral SM Dashboard automation"
  (vo3bulbul03@gmail.com), file ID
  `1FYM-fqmMKrwqQWJheFHdSXu8ZMA1XTNh`, verified by listing:
  name + size (1,322,627, matches local) + parent
  `15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ` all confirmed. Tag v0.2.0
  was NOT moved (still at f922762).

## Phase 11 — Missing ViralDashboard features (2026-12-03)

Re-audit 2026-12-02 22:32 (live viraldashboard.io vs code): 12/69
features full (4 proven live), 36 partial, 21 missing. User approved
2026-12-03 06:32: "add all the buildable features". Built as 15
feature branches (`phase11/<slug>`, one commit each) plus the Phase 10
leftovers branch, all merged into main (head `594a681`, pushed
2026-12-03). **Full verification on merged main: 991 tests passed,
12 skipped (pre-existing), 0 failed; typecheck 17/17 packages, 0
errors; web build passes (PWA precache 20 entries); extension build
passes (470 KB).** Migrations 0010–0019 are code-only — apply in the
Supabase dashboard SQL Editor in order (direct Postgres from this VM
is impossible: egress proxy breaks SSL). No secrets in code or commits.

- [x] **11.1 Content queues.** `packages/core/src/queues.ts`
      (timezone-aware cadence math: daily / every-N-days / times-per-week,
      `computeNextRun`), migration `0010_queues.sql` (`queues` +
      `queue_items`, RLS), scheduler drains due queues before the due
      pass (only already-approved `scheduled` posts; drafts /
      `pending_approval` marked `skipped`; exactly-once via claim
      locks), Queues page + route/nav. Needs migration 0010 + scheduler
      redeploy (done 2026-12-03) to go live.
- [x] **11.2 Evergreen recycling.** Migration `0011_evergreen.sql`
      (posts: `is_evergreen`, `recycle_interval_days` 1–365 default 30,
      `evergreen_paused`, `last_published_at`; workspaces master
      `evergreen_paused`). Scheduler re-queues due evergreen posts
      through the normal publish path (no re-approval; dry-run
      support; failed recycle marks post `failed`). Composer checkbox
      + interval picker (7/14/30/60/90 days); Calendar evergreen list
      with next recycle dates, Pause/Resume, master toggle. Needs
      migration 0011 + scheduler redeploy (done 2026-12-03).
- [x] **11.3 AI layout suggestions.** Creative Studio section:
      2–4 ranked layouts per platform (IG/FB/YouTube/X/TikTok) with
      one-click Apply via existing `resizeDesign`; Gemini ideas
      (mocked JSON mode) with preset-based fallback that works with no
      key (no key → `[]`, never faked). Mocked tests only.
- [x] **11.4 Sentiment analysis.** `packages/core/src/sentiment.ts`:
      Gemini BYOK classification with local Bangla/English keyword
      fallback (negation-aware), score −1…+1; badges on inbox
      threads/messages (with source label) + "Analyze with AI" button
      per thread; sentiment summary in Analytics. Computed on the fly
      — no migration, no Worker change. Gemini path mocked only.
- [x] **11.5 AI translation.** `packages/ai/src/translate.ts`: 30
      target languages; `GeminiClient.translateCaption` (hashtag/name/
      tone preservation in prompt; no-key throws `no_key`, never
      faked); Composer AI Studio translate section with language
      picker, editable translated-text alternative, "Use translation
      in post" (appends, never silently overwrites), clear no-key
      notice. Mocked tests only. Hashtag/name preservation is
      prompt-enforced, not code-enforced.
- [x] **11.6 KPI goals + usage display.** Migration
      `0012_kpi_goals.sql` (`kpi_goals`, one goal per metric, RLS).
      Goals: followers, reach, posts/week, engagement rate with
      achieved/on_track/behind/no_data status (pace-based); Analytics
      Goals section with progress bars; followers progress uses a
      hand-entered current value (never invented). Usage display
      (honest BYOK replacement for "AI credits"): shared
      `recordAiUsage` helper wired into Gemini + Pollinations call
      sites (counts successful live calls only); Settings Usage
      section (week/month/all-time per provider, by-feature
      breakdown, clear button) stating counts are local-only, not a
      bill. Until migration 0012 is applied goals live in localStorage
      only; usage counts are per-browser localStorage, not synced.
- [x] **11.7 Scheduled report delivery.** Migration
      `0013_report_schedules.sql` (`report_schedules` +
      `report_archives`, RLS). Pure schedule logic (daily/weekly/
      monthly, UTC, period math); metrics Worker job (nightly 02:00
      UTC cron + `POST /run-reports`) generating branded PDF
      (dependency-free renderer, Bengali transliterated) / CSV from
      the metrics table. Delivery: (a) in-app archive — implemented
      (private `report-archives` Storage bucket, downloadable list);
      (b) email — implemented conditionally via Resend API only,
      sends only when both an email destination and `RESEND_API_KEY`
      are configured, otherwise archives and records
      `email_not_configured`; (c) Drive — documented-only by design
      (no Drive OAuth; UI shows 3 manual steps). SMTP is NOT
      implemented (Workers have no SMTP client). Still needed:
      migration 0013 applied; **`report-archives` bucket created in
      the Supabase dashboard** (scheduled-report uploads fail without
      it); metrics Worker redeploy (done 2026-12-03); email needs
      `RESEND_API_KEY` + `REPORT_FROM_EMAIL` secrets.
- [x] **11.8 AI auto-replies, test mode.** Core: `AutomationRule`
      gains `autoReplyMode: "test" | "live"` + `aiReply`;
      `evaluateAutoReply`/`applyAutoReplyDecision`; test-mode returns
      `would_send`, never touches engine state (no cap burn, no
      dedupe); live `send` only when all gates pass. Migration
      `0014_auto_reply_log.sql` (code-only): `auto_reply_log` table;
      `workspaces.live_auto_replies_enabled` (default false) +
      `live_auto_replies_confirmed_at`;
      `automation_rules.auto_reply_mode` (default `'test'`).
      Existing rule rows backfilled to `'live'` (they were live Phase 8
      Comment-to-DM rules) but still need the workspace opt-in before
      anything sends again. Inbox Worker uses `evaluateAutoReply`;
      test-mode logs `would_send`, never calls DM sender; live
      without opt-in logs `blocked`. UI: Inbox Auto-replies section
      (two-step live enable: toggle → warning + confirm; test-mode
      log; per-rule sent/would-send counts vs cap); Automations rule
      form mode selector (Test default) + "Draft DM with AI". Guards:
      live send requires rule mode live + workspace opt-in + Phase 8
      checks (opt-out, dedupe, 1 DM/sender/24h, 20/day cap). Needs
      migration 0014 + inbox Worker redeploy (done 2026-12-03).
- [x] **11.9 Bulk operations + 1-hour rollback.**
      `packages/core/src/bulkOps.ts`: snapshot-first bulk
      reschedule/delete with exact restore (deleted posts
      re-inserted); published-post delete refused unless explicitly
      confirmed; posts the scheduler is publishing refused; undo
      window exactly 1 hour with live mm:ss countdown banner. Shared
      `BulkBar` UI in Composer + Calendar with pre-confirm summaries.
      Migration `0015_bulk_snapshots.sql` (`bulk_operations`, RLS).
      No Worker redeploy needed (web + DB only). Demo mode works
      fully without the migration.
- [x] **11.10 Per-workspace kill switch.** Scheduler gate:
      `runScheduler` reads paused workspace IDs first, before any
      claim, skips every target (no claim, no provider call); skipped
      targets stay `pending`, posts stay `scheduled`, publish on next
      run after resume — nothing dropped. `buildRegistry` also
      filters paused workspaces from its due peek. Migration
      `0016_kill_switch.sql`: `workspaces.publishing_paused` +
      `SECURITY DEFINER` function `set_workspace_publishing_paused`
      (owner/editor can toggle without widening UPDATE policy; web app
      always calls the RPC). Settings red kill-switch section with
      confirm step for pausing; `PausedBanner` on Dashboard +
      Composer; approvers/viewers see owner/editor-only note. Needs
      migration 0016 + scheduler redeploy (done 2026-12-03).
- [x] **11.11 Outbound webhooks.** Migration `0017_webhooks.sql`
      (`webhook_subscriptions` + `webhook_deliveries`, RLS). Shared
      core `packages/core/src/webhooks.ts`: events `post.published`,
      `post.failed`, `inbox.message_received` (+ `webhook.test`);
      HMAC-SHA256 signing (`X-Social-Hub-Signature`,
      `X-Social-Hub-Event`, `X-Social-Hub-Timestamp`, 5-min replay
      guard, constant-time compare); retries 5xx/429/network up to 3
      attempts with exponential backoff; `dispatchWebhooks` never
      throws. Scheduler fires once per post on rollup to
      published/failed (deduped per run); new `POST /webhooks/test`
      route (JWT + workspace membership check, returns `{ok,
      httpStatus, attempts}`). Inbox Worker notifies once per newly
      stored message (never on dedupe redelivery; `ctx.waitUntil` so
      Meta's 200 is never delayed). Settings Webhooks card:
      add/remove, event checkboxes, signing secret shown once with
      copy, delivery log, test-send button. Caveat: signing secret
      lives in `webhook_subscriptions.signing_secret` with RLS
      member-read (a workspace member querying directly could read
      it; web app never selects the column; stronger hardening would
      be a separate server-only secrets table — noted in migration
      comment). Needs migration 0017 + scheduler + inbox Worker
      redeploys (done 2026-12-03). All mocked fetch, no real webhook
      sent.
- [x] **11.12 + 11.13 REST API Worker + scoped API keys.** Migration
      `0018_api_keys.sql` (`api_keys` table — SHA-256 hash + 12-char
      prefix `shub_…` only, scopes `read:posts`/`write:posts`/
      `publish`/`analytics`, no delete policy, revocation only). New
      Worker `social-hub-api` in `backend/workers/api/`
      (`@social-hub/api-worker`): endpoints mirror MCP server's 6
      tools + list accounts (`POST /v1/drafts`, `POST /v1/posts`,
      `GET /v1/posts/scheduled`, `GET /v1/metrics`, `POST
      /v1/posts/:id/reschedule`, `POST /v1/posts/:id/publish-now`
      with `{confirm:true}`, hands off to scheduler — never publishes
      directly; `GET /v1/accounts`; `/` + `/health` no auth). Bearer
      auth with scope enforcement (401/403/400/404/429), 60 req/min
      per key. Key generation is client-side (WebCrypto SHA-256,
      shown once). Settings "REST API keys" card: generate/list/
      revoke. **DEPLOYED LIVE 2026-12-03 ~01:04:
      `https://social-hub-api.bulbulworka1.workers.dev`** — health 200
      `{"ok":true,"service":"social-hub-api","version":"0.2.0"}`,
      unauthenticated `GET /v1/accounts` → 401. Migration 0018
      code-only — until applied, key creation fails and authenticated
      calls 500. Deploy helper `deploy_workers.py` extended with
      `social-hub-api` + `SOCIAL_HUB_REPO`/`SOCIAL_HUB_DOTENV` env
      overrides.
- [x] **11.14 Client-facing dashboards.** Migration
      `0019_share_links.sql` (`share_links` table — token hash only,
      + `SECURITY DEFINER` function `get_shared_dashboard` returning
      only `{workspaceName, linkName, summary, scheduledPosts}`).
      Public `/share/:token` route (checked before the auth gate):
      summary cards, per-platform table, scheduled-posts list; no
      nav, no write actions, no token shown; invalid/revoked/disabled
      → plain "link unavailable" page. Settings management
      (owner-only): create, copy-once, revoke (immediate). Security
      limits: tokens never stored (only hash), so a link can be copied
      only once at creation; migration never run on a real DB — verify
      `get_shared_dashboard` returns null for bad hashes when
      applying; demo-mode links only work in the creator's browser;
      pages never rendered in a browser (no Playwright run). Needs
      migration 0019 applied.
- [x] **11.15 Custom domain.** NOT a code feature for this
      single-instance app: `docs/CUSTOM_DOMAIN.md` (Bangla+English:
      own a domain → Vercel dashboard → project → Settings → Domains
      → add DNS record Vercel shows (A for apex, CNAME to
      `cname.vercel-dns.com` for subdomains) → wait for propagation +
      automatic HTTPS; troubleshooting table; free on Vercel Hobby;
      explicit "what the app does NOT do") + Settings
      `CustomDomainCard` after white-label card: current app URL
      (`VITE_APP_URL` or default
      `https://social-hub-murex-psi.vercel.app`), 5-step summary,
      no-automation note, link to guide. No DNS automation, no domain
      purchase, no Worker redeploy, no migration.
- [x] **Phase 10 leftovers — platform coverage (all 17).** Metrics:
      new `packages/providers/src/metrics.ts`
      (`metricsAvailability()` — single source of truth, grounded in
      each adapter's own `doGetMetrics()`). Live-capable (official
      per-post endpoint, needs the user's connected credential):
      facebook, instagram, youtube, x, pinterest, threads, bluesky,
      tumblr, vk, mastodon, vimeo. Not_available (no endpoint; honest
      zeros): linkedin, tiktok, google_business, telegram,
      woocommerce. Never: reddit. Metrics Worker short-circuits
      no-endpoint/Reddit targets to a new `unavailable` outcome
      (no provider call, no snapshot, never a fake number); report
      gains an `unavailable` count. Live path still registers no
      providers (live tokens live behind the scheduler's token loader;
      duplicating it would drift — follow-up: share the scheduler's
      `loadPlatformTokens`/`connectPlatformProvider` with the metrics
      worker to go live). Listening: `ListeningPlatform` is now all
      17. Official endpoints (verified against docs): youtube
      (`search.list`, key + quota), bluesky
      (`app.bsky.feed.searchPosts`, public AppView, no key), mastodon
      (`/api/v2/search`, token + `read:search`, instance-dependent),
      threads (keyword search, `threads_keyword_search` permission —
      own-posts-only until approved, 2,200 queries/24h), vk
      (`newsfeed.search`, token), vimeo (`/videos?query=`, token).
      Not_available (10): facebook, instagram, x (search not on free
      tier), tiktok, linkedin, pinterest, google_business, telegram,
      tumblr (tag search only), woocommerce. Never: reddit. Metrics
      worker listening generalized to per-platform `fetchMentions`;
      live-wired: YouTube (key-gated) + Bluesky (public). MCP tools:
      `MCP_PLATFORMS` = all 16 non-Reddit platforms; reddit refused
      everywhere with `REDDIT_UNAVAILABLE_ERROR` (mentions
      2026-10-31). Extension popup: 16 selectable chips + Reddit
      shown disabled ("reddit (unavailable)"). api-watch: 5 → 16
      sources (Meta covers facebook+instagram); Reddit is a
      watch-only public docs page, labelled as such — no Data API
      calls; Bluesky public canary added (no key needed). No Worker
      redeployed by this branch (metrics Worker redeploy above covers
      it), no migration.

**NOT built by design** (not applicable to this free BYOK app):
revenue share / sub-account billing (no billing exists), SLA
tracking, SSO/SAML, employee advocacy, white-label mobile app
(ViralDashboard's own is "coming soon" too; the Android app stays
the Social Hub app), transparent AI credits (no credit system —
11.6's usage display is the replacement).

**Merge notes (coordinator, 2026-12-03).** 15 branches merged one by
one into main (`phase11-merge` worktree, fast-forwarded, head
`594a681`). Real collisions fixed at merge time: (1) both queues
(11.1) and report scheduling (11.7) exported `computeNextRun` from
`@social-hub/core` — the report one is now
`computeReportNextRun` (6 files); (2) kill switch (11.10) made
`PostStore.listPausedWorkspaceIds()` required and added
`DueTarget.workspaceId` — the queues/evergreen test stores gained
the method (returns `[]`) and the fixtures gained `workspaceId`;
(3) webhooks (11.11) refactored `updatePostStatus` to return
`{status, platforms}` and added `settlePost` — merged with
evergreen's `last_published_at` stamp (`markPostPublished(postId,
nowIso)`); (4) webhooks tests in `scheduler.test.ts` updated to the
kill-switch store's `post_ws_active_*` / `ws_active` ids; (5) shared
`TargetStatus` now requires `platform` — evergreen/queues test
stores' `listTargetsForPost` fixed. Every merge was re-verified with
the affected packages' tests + typecheck before committing. The
shared `~/workspace/social-hub` checkout still holds mixed
uncommitted batch-1 leftovers on `phase11/layout-suggestions` — the
branches (now all merged) are the source of truth; reset it to
`origin/main` before using it again.

**Worker redeploys (2026-12-03, from merged main `594a681`):**
scheduler 302,261 bytes, inbox 151,167 bytes, metrics 146,957
bytes — all verified by the deploy script (`verified:
id=social-hub-<name>`). Read-only health check after redeploy: all
three Worker roots answer HTTP 404 (no GET / route by design) and
the inbox webhook with a wrong verify token answers 403 — Workers
live with the new code. No test post was published. NOTE: the first
deploy attempt ran without `SOCIAL_HUB_REPO` set and deployed the
stale shared checkout (`~/workspace/social-hub`,
`phase11/layout-suggestions`) for the scheduler, and failed the
inbox bundle — re-run from the merge worktree with
`SOCIAL_HUB_REPO` + `SOCIAL_HUB_DOTENV` fixed all three. Always set
both env vars when deploying from a worktree.

**Still to apply (parent, via Supabase dashboard SQL Editor, in
order):** migrations 0010–0019 (`backend/supabase/migrations/`),
then create the private `report-archives` Storage bucket. Until
then the Phase 11 features run in localStorage/demo mode or fail
gracefully (API keys 500, report email archives-only, goals
local-only).

**Phase 11 Drive zip (2026-12-03):** `social-hub-phase11.zip`
(1,591,337 bytes, `git archive` of main `66298f2`, no `.env` /
`node_modules`) uploaded to Drive folder "Viral SM Dashboard
automation" (vo3bulbul03@gmail.com), file ID
`1Zufv054V_lXzYQChBY2FMZktQHPxsjem`, verified by listing: name +
size + parent `15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ` all confirmed.

## Next

- **Browser Back button fix (2026-12-03 23:12):** the web app is an SPA with no URL routing — menu clicks only changed React state, so Back exited the app to about:blank (verified live 2026-12-03). Fixed: `App.tsx` Shell now pushes a history entry carrying `{ page }` on every internal navigation (URL unchanged, no hash routing), restores the page from history state on `popstate`, and seeds the first entry with `{ page: "dashboard" }`; same-page clicks push nothing (guarded by a ref, also covers double-clicks). OAuth callback pages (`YouTubeCallback`, `OAuthCallback`) mark the entry they leave behind as `{ page: "dashboard" }` so Back from Settings after OAuth lands on the Dashboard. The public `/share/:token` page and callback paths are excluded from seeding — Back there still leaves the page, as it should. New `isPageId` guard in `lib/pages.ts` + `lib/pages.test.ts` (2 tests). Verified: web typecheck passes, web build passes, web tests 127 passed + 2 new passed; 3 `reportSchedules.test.ts` failures are pre-existing on clean `b379e9f` (demo-mode storage, unrelated). Full-browser check not possible in the VM — verify live: open the app, click Media, press Back → Dashboard.
- **Phase 11 follow-ups (2026-12-03) — DONE 2026-12-03 23:04:** migrations 0010–0019 applied in the Supabase dashboard SQL Editor via the user's Chrome (0010–0018 first pass; 0019 re-run with the exact file text after the first attempt entered a wrong `preview_post`/`media_urls` fragment that exists nowhere in the repo — the file itself was correct, `posts.media` is jsonb). Private `report-archives` Storage bucket created. Verification query returned all 7 tables (api_keys, kpi_goals, queue_items, queues, report_archives, report_schedules, share_links). `get_shared_dashboard` returns `null` for a bad token hash (verified via REST anon call). Phase 11 features are now live on the database, not localStorage/demo mode. Remaining follow-up for metrics live: share the scheduler's `loadPlatformTokens`/`connectPlatformProvider` with the metrics Worker so live-capable platforms report real numbers.
- **Launch checklist (`docs/GUIDE-BN.md` §10):** create the empty
  public GitHub repo `social-hub` (the user must do this — the Muse
  GitHub App cannot create repos), push this code, apply migrations
  0001–0005 in the Supabase dashboard SQL editor (in order), deploy
  the web app to Cloudflare Pages and the four Workers with their
  secrets, create the user's own Meta/Google developer apps and pass
  App Review where required, tag `v0.1.1` and check the Update
  Center / desktop updater / Android APK / extension update paths,
  run the Playwright e2e suite on a PC with internet access, and
  re-check Phase 7's Video export in a real browser (open Video →
  a template → Export, confirm the 30 s 9:16 MP4 downloads and
  plays with captions). Phase 9 follow-ups still open: per-account
  DM tokens via Supabase Vault; `new_post` / `schedule` rule
  triggers; two-user RLS isolation test once the migrations are
  applied; Firefox add-on id placeholder.

## Rules

Every AI agent working on this repo must read `AGENTS.md` first
(10 rules + prompt structure). All user-facing text lives in i18n files.
No API keys, tokens or passwords in code — `.env` only, never committed.

## 2026-12-04 — TikTok live OAuth connect wired (PKCE) + public /terms page

- TikTok OAuth connect built end-to-end, mirroring X (commit
  pattern of ead1ac5): `packages/providers/src/tiktok.ts`
  `beginOAuth` now takes a real S256 PKCE challenge (live authorize
  without a challenge throws) and `doRefreshToken` POSTs
  `https://open.tiktokapis.com/v2/oauth/token/` with `client_key` +
  `client_secret` in the form body — NOT HTTP Basic auth (Login Kit
  docs) — rotating both tokens (access 24h); web side
  `apps/web/src/lib/platformConnect.ts` generalizes the PKCE
  helpers (`pkceVerifierKey` / `takePkceCodeVerifier`, X wrappers
  kept), adds `"tiktok"` to OAUTH_PLATFORMS / CONNECT_PLATFORMS /
  `VITE_TIKTOK_CLIENT_KEY`, and the generic `OAuthCallback.tsx`
  page sends `codeVerifier` for X and TikTok; scheduler
  `platformOAuth.ts` gains the `"tiktok"` case in
  `requireOAuthSecrets` (Worker secrets `TIKTOK_CLIENT_KEY` /
  `TIKTOK_CLIENT_SECRET`, public key accepted from the callback
  body), `exchangeTikTok` (form code exchange + `code_verifier`,
  verify via `GET /v2/user/info/?fields=open_id,display_name` —
  the v2 user-info endpoint is GET-only with `fields` as a query
  param (POST returned 404 and broke the connect — fixed 2026-12-04),
  refresh token required), `buildProvider` (default inbox/draft mode — the
  adapter refuses Direct Post until the app passes TikTok's audit,
  so a connected account never publishes a private surprise post),
  and `CONNECT_PLATFORMS` — so `buildRegistry` registers TikTok
  accounts for due posts automatically. `index.ts` passes
  `codeVerifier` through (already generic). TikTok app already
  exists ("Mojar Dhamaka Social Hub", App ID 7715334475957159954,
  Login Kit + Content Posting API, redirect
  https://social-hub-murex-psi.vercel.app/auth/tiktok/callback);
  keys are in `.env` as TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET /
  VITE_TIKTOK_CLIENT_KEY (never in chat/commits). TikTok account
  itself is @mojar_dhamaka_bd (mojar_dhamaka was taken).
- Public /terms page added: apps/web/src/pages/Terms.tsx + App.tsx
  /terms route before the auth gate, no login, no app chrome
  (same pattern as /privacy). Bilingual static legal text lives in
  the page file (exception to the i18n rule — it is a legal
  document, not UI copy). TikTok's app form requires a public
  terms-of-service URL:
  https://social-hub-murex-psi.vercel.app/terms
- App icon upscaled to 1024x1024 for the TikTok app form:
  apps/web/public/icon-1024.png (from icon-512.png, PIL LANCZOS),
  copy at ~/workspace/social-hub-tiktok-icon-1024.png.
- NOT yet done (parent): scheduler Worker redeploy with the
  TikTok secrets (deploy_workers.py scheduler spec + secrets map
  need TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET) + Vercel env var
  `VITE_TIKTOK_CLIENT_KEY` (Production) + redeploy (needs the
  user's 2FA code) + the Settings OAuth connect step. Until then
  the Connect button is disabled (no client key in the web bundle)
  and TikTok stays demo. TikTok posting still needs the Content
  Posting API audit for Direct Post — without it, videos go to the
  creator's inbox as drafts.
- Tests: provider PKCE + form-body refresh tests, web PKCE async
  authorize / verifier / exchange tests, scheduler TikTok callback
  (PKCE + form auth + missing-verifier 400 + refused code 502 +
  no-refresh 400) and TikTok refresh-before-connect tests — all
  mocked, no live TikTok call made. Providers 243 passed / 11
  skipped, scheduler 143 passed, web 136 passed + 3 failed — the
  3 are the known pre-existing reportSchedules.test.ts demo-mode
  failures (uuid "ws-1"), verified failing identically on clean
  main. Typecheck all packages pass; web build passes (PWA
  precache 21 entries).
- TikTok connect fix (2026-12-04 18:12): the first live connect
  attempts failed at the callback with
  `account_verify_failed: could not verify the TikTok account
  (TikTok API returned 404)` — TikTok's authorization itself
  worked (fresh code, scopes user.info.basic + video.upload).
  Root cause: the Worker (`exchangeTikTok`) and the adapter
  (`fetchAccount`) both called `POST /v2/user/info/` with a JSON
  body, but TikTok's v2 user-info endpoint is GET-only with
  `fields` as a query param — POST has no route there, hence 404
  (the v1 API on open-api.tiktok.com was POST; v2 is GET).
  Fixed to `GET /v2/user/info/?fields=open_id,display_name` in
  `platformOAuth.ts` + `tiktok.ts`; the scheduler mock now
  answers 404 to non-GET user/info calls and both test suites
  assert GET + the `fields` query param, so a method regression
  fails instead of passing against mocks (verified: reverting
  the two source files makes 1 test fail in each suite).
  Also fixed the stale local `.env` VITE_TIKTOK_CLIENT_KEY (16
  chars) to the sandbox key (18 chars, matches
  TIKTOK_SANDBOX_CLIENT_KEY). Scheduler Worker redeployed with
  the fix; connect retry is the parent's next step.
- TikTok FILE_UPLOAD fix (2026-12-04 18:35): connect worked, but
  the first draft publish failed — the scheduler marked the target
  `auth: tiktok: Please review our URL ownership verification
  rules at …/content-posting-api-media-transfer-guide/#pull_from_url`.
  Root cause: `tiktok.ts` `doPublish` hardcoded
  `source: "PULL_FROM_URL"` with the Supabase media URL, but
  TikTok only pulls from a domain/URL prefix the app has verified
  ownership of (here: the Vercel domain) — Supabase Storage can
  never be a verified TikTok property, so every PULL_FROM_URL
  publish fails 403 `url_ownership_unverified`. Fixed to
  `FILE_UPLOAD`: init takes `source_info: {source: "FILE_UPLOAD",
  video_size, chunk_size, total_chunk_count}` and returns
  `publish_id` + `upload_url`; the Worker fetches the media in
  10 MB Range chunks (HEAD content-length first, 1-byte Range
  probe fallback — the whole file is never held in memory) and
  PUTs each chunk to the upload_url with
  `Content-Range: bytes {first}-{last}/{total}` (206 per chunk,
  201 on the last; `total_chunk_count = floor(size / chunk_size)`,
  final chunk carries trailing bytes; under-5 MB videos go up as
  a single chunk). Fixtures now return `upload_url` + answer chunk
  PUTs with 201; the inbox/direct tests assert FILE_UPLOAD, the
  chunk plan, both Content-Range headers, and that no request
  carries PULL_FROM_URL (regression guard proven: reverting the
  source makes exactly those 2 tests fail). `docs/API_NOTES.md`
  TikTok section updated. Scheduler Worker redeployed with the
  fix; the draft retest is the parent's next step.

## 2026-12-04 — X live OAuth connect wired (PKCE)

- X OAuth connect built end-to-end, mirroring Tumblr/Pinterest:
  `packages/providers/src/x.ts` `beginOAuth` now takes a real S256
  PKCE challenge (the old `"CHALLENGE_FROM_PKCE"` placeholder is
  gone — live authorize without a challenge throws) and
  `doRefreshToken` authenticates a confidential client with HTTP
  Basic auth (`client_id:client_secret`); web side
  `apps/web/src/lib/platformConnect.ts` generates the PKCE pair
  (`generatePkcePair`, verifier in sessionStorage, single-use via
  `takeXCodeVerifier`), adds `"x"` to OAUTH_PLATFORMS /
  CONNECT_PLATFORMS / `VITE_X_CLIENT_ID`, and the generic
  `OAuthCallback.tsx` page sends `codeVerifier` with the code;
  scheduler `platformOAuth.ts` gains the `"x"` case in
  `requireOAuthSecrets` (Worker secrets `X_CLIENT_ID` /
  `X_CLIENT_SECRET`, public id accepted from the callback body),
  `exchangeX` (Basic-auth code exchange + `GET /2/users/me`
  verify, refresh token required), `buildProvider`, and
  `CONNECT_PLATFORMS` — so `buildRegistry` registers X accounts
  for due posts automatically. `index.ts` passes `codeVerifier`
  through. X app already exists ("Mojar Dhamaka Social Hub", app
  ID 33706902, OAuth 2.0 confidential Web App, Read+write,
  callback https://social-hub-murex-psi.vercel.app/auth/x/callback);
  keys are in `.env` as X_CLIENT_ID / X_CLIENT_SECRET /
  X_API_KEY / X_API_KEY_SECRET / X_BEARER_TOKEN / VITE_X_CLIENT_ID
  (never in chat/commits).
- NOT yet done (parent): scheduler Worker redeploy with the X
  secrets + Vercel env var `VITE_X_CLIENT_ID` (Production) +
  redeploy (needs the user's 2FA code) + the Settings OAuth
  connect step. Until then the Connect button is disabled (no
  client id in the web bundle) and X stays demo.
- Tests: provider PKCE + Basic-auth refresh tests, web PKCE pair /
  async authorize / verifier / exchange tests, scheduler X
  callback (PKCE + Basic auth + missing-verifier 400 + refused
  code 502 + no-refresh 400) and X refresh-before-connect tests —
  all mocked, no live X call made.

## 2026-12-04 — Platform live-connect: Tumblr connected; public /privacy page

- Tumblr CONNECTED 2026-12-04 10:26: account mojar-dhamaka
  (https://www.tumblr.com/mojar-dhamaka), OAuth app "Social Hub"
  registered, scheduler Worker secrets TUMBLR_CLIENT_ID +
  TUMBLR_CLIENT_SECRET set (deploy_workers.py scheduler spec
  extended), Vercel env VITE_TUMBLR_CLIENT_ID (Production, Config
  type) + redeploy Ready (DyE86vB5u8hRYuvjyu9BLWMceDya). Settings
  shows "Tumblr Connected: মজার ধামাকা". Live platforms now 6:
  YouTube, Mastodon, Telegram, Bluesky, Vimeo, Tumblr.
- Public /privacy page added (commit 6477a23): apps/web/src/pages/
  Privacy.tsx + App.tsx /privacy route before the auth gate, no
  login, no app chrome. Bilingual static legal text lives in the
  page file (exception to the i18n rule — it is a legal document,
  not UI copy). Typecheck + build pass; web tests 127 passed, 3
  failed — the 3 are the known pre-existing reportSchedules.test.ts
  demo-mode failures (uuid "ws-1"), unchanged. Live verified:
  https://social-hub-murex-psi.vercel.app/privacy serves the new
  bundle (contains the policy text). Pinterest requires this URL
  for its app form.
- Vimeo caveat (2026-12-04 09:01): connected, but the token lacks
  the upload scope — Vimeo disables it while the upload-access
  request is under review (up to 5 business days). After approval,
  regenerate the token WITH upload scope and re-enter it in
  Settings; until then Vimeo uploads are refused.

## 2026-12-04 — v0.2.1 desktop updater fix (published release)

- v0.2.1 (commit 6aee5f5, tag v0.2.1): the v0.2.0 desktop release had
  no updater artifacts and was a draft, so the Tauri updater endpoint
  (releases/latest/download/latest.json) 404'd. Fix:
  `apps/desktop/src-tauri/tauri.conf.json` bundle now has
  `"createUpdaterArtifacts": true` (plugins.updater untouched), and
  `.github/workflows/release-desktop.yml` now has
  `releaseDraft: false` (tagName dispatch fallback untouched).
  Version bumped 0.2.0 → 0.2.1 in root package.json,
  apps/web/package.json, tauri.conf.json, apps/web/src/index.ts
  APP_VERSION, apps/extension/package.json, release/version.json +
  release/changelog.json (new v0.2.1 entry, no download URLs), and the
  synced copies apps/web/public/release/version.json +
  changelog.json (the web app serves these as /release/version.json).
- Verification before push: web typecheck pass, web build pass,
  update-client tests 21/21 pass.
- Release Desktop run 47373968504 (tag push v0.2.1) green in 14m19s —
  all three matrix jobs success (Linux, macOS, Windows). Release
  "Social Hub v0.2.1" is PUBLISHED (not draft):
  latest.json + Social.Hub_0.2.1_aarch64.dmg,
  Social.Hub_0.2.1_amd64.AppImage (+ .sig), .deb (+ .sig),
  _x64-setup.exe (+ .sig), _x64_en-US.msi (+ .sig).
  https://github.com/bulbulewu/social-hub/releases/latest/download/latest.json
  resolves (302 → 200) and latest.json v0.2.1 covers
  windows-x86_64 (+ -msi, -nsis) and linux-x86_64 (+ -appimage, -deb),
  each with a signature.
- GAP — macOS has NO latest.json entry: bundle targets are only
  ["msi","nsis","dmg","appimage","deb"], and a .dmg is not a Tauri
  updater artifact, so no darwin platform was generated (no .dmg.sig
  either). The .dmg is on the release for manual download, but macOS
  in-app updates will not work. Likely fix: add "app" to bundle
  targets so a signed .app.tar.gz is produced — NOT done in v0.2.1,
  needs a decision + a v0.2.2.
- Android: the v0.2.1 tag also triggered Release Android run
  47373968456 — SUCCESS, signed release APK built. BUT the APK
  (app-release.apk) went to a SEPARATE DRAFT release (id 469409294,
  name "v0.2.1", tag v0.2.1, draft=true), not to the published
  "Social Hub v0.2.1" release — release-android.yml uses
  `draft: true`, and it created its draft before the desktop run
  published its own release for the same tag. The AAB is kept as
  workflow artifact social-hub-v0.2.1-aab. The APK needs moving onto
  the published release (or the Android workflow changing to
  draft:false / upload into the existing release) — NOT done here.
- Known remaining version drift (not touched in v0.2.1): Cargo.toml,
  apps/desktop/package.json + src/index.ts DESKTOP_CONFIG.version,
  apps/android/package.json, apps/extension version constants
  (src/index.ts, wxt.config.ts, background.ts, sidepanel/main.tsx),
  packages/*/package.json and backend workers still say 0.2.0.

## 2026-12-04 — v0.2.2 macOS updater artifact fix (published release)

- v0.2.2 (tag v0.2.2; version-bump content landed in commit 08fd792
  together with the Google Search Console verification file — the
  commit message says only "Google Search Console domain verification
  file", do not amend it): bundle `targets` in
  `apps/desktop/src-tauri/tauri.conf.json` now include `"app"`, so the
  macOS build produces a signed `.app.tar.gz` (+ `.sig`) and
  latest.json gains `darwin-aarch64` (+ `-app`) entries. The .dmg alone
  is not a Tauri updater artifact, which is why v0.2.1 had no darwin
  entry. Updater plugin block untouched.
- Version synced 0.2.1/0.2.0 → 0.2.2 everywhere: all 18 package.json
  files, APP_VERSION, DESKTOP_CONFIG.version, Cargo.toml,
  tauri.conf.json, Android versionName 0.2.2 / versionCode 3, extension
  version constants (src/index.ts, wxt.config.ts, background.ts,
  sidepanel/main.tsx), API worker VERSION, release/version.json +
  changelog.json (new v0.2.2 entry; download map added after the
  release in commit b8d0c4c) and the synced public copies. Left
  untouched on purpose: Tumblr User-Agent string (`SocialHub/0.2.0`)
  + its test, update-client test fixtures (they test version
  comparison, not the app version), and historical release entries.
- Verification before push: web typecheck pass, web build pass (PWA
  precache 22 entries), update-client tests 21/21 pass.
- Release Desktop run 47378659670 (tag push v0.2.2) green in ~9m07s —
  all three matrix jobs success. Release "Social Hub v0.2.2" is
  PUBLISHED (not draft), 14 assets: latest.json +
  Social.Hub_aarch64.app.tar.gz (+ .sig) + .dmg,
  .AppImage (+ .sig), .deb (+ .sig), _x64-setup.exe (+ .sig),
  _x64_en-US.msi (+ .sig), app-release.apk,
  social-hub-extension-v0.2.2.zip.
  https://github.com/bulbulewu/social-hub/releases/latest/download/latest.json
  resolves 302 → 200 and latest.json v0.2.2 covers darwin-aarch64 (+
  -app), windows-x86_64 (+ -msi, -nsis) and linux-x86_64 (+ -appimage,
  -deb), each with a signature. macOS in-app updates now work.
- Android: Release Android run 47378659674 green in ~3m51s, signed
  release APK built (8,628,560 bytes, versionCode 3). As in v0.2.1 the
  APK first landed in a SEPARATE DRAFT release (id 469439984, tag
  v0.2.2) — moved onto the published release via the API (asset
  upload, size verified) and the draft deleted. The AAB is kept as
  workflow artifact social-hub-v0.2.2-aab. Extension zip rebuilt
  locally (`wxt zip`, 142,098 bytes, Chrome MV3) and uploaded to the
  published release.
- Download map: release/version.json + changelog.json (root + public
  copies) now point at the v0.2.2 assets; all 6 download URLs verified
  HTTP 200 (windows .msi, macos .dmg, linux .deb, AppImage, Android
  APK, extension zip).
- Note: the API worker VERSION string is 0.2.2 in code but the
  deployed Worker was NOT redeployed in this release — its /health
  still reports 0.2.0 until the next Worker deploy. No Worker
  redeploy was needed for this fix.

## 2026-12-05 — B4 Updates Download button + B5 Composer confirm step (live in v0.2.2)

Full practical re-test (overnight curl/API 21/21 pass + morning browser
test B1–B9) found 2 fails. Both fixed, verified live in production
(bundle index-DOkpMgUX contains the new strings).

### B4 — Updates page showed NO Download button (commit e55ebb5)

- Root cause: `evaluateUpdates()` in packages/update-client returned
  only releases NEWER than the installed version, so at 0.2.2 (= latest)
  `result.releases` was empty and Updates.tsx rendered the "noReleases"
  text with zero release cards — the Download button code existed but
  was never reached. The earlier claim that the button "enables when the
  download map exists" was wrong in the live app.
- Fix: new `allReleases` field on UpdateCheckResult (all valid releases,
  newest first); `releases`/`updateAvailable`/`severity`/`blocked`
  semantics unchanged. Updates.tsx now renders cards from
  `allReleases`, each with ONE button PER platform asset
  (Windows .msi, macOS .dmg, Linux .deb, Linux AppImage, Android .apk,
  extension .zip, web) with i18n labels; entries without a download map
  keep the graceful disabled button + note. UpdateScreen uses
  `allReleases[0] ?? releases[0]`. Also added explicit `appImage` to
  ReleaseDownload (the key the JSON files already use).
- Stale i18n fixed (bn + en): `updates.checkNote`, `sourceNotLive`,
  `downloadNotAvailable` no longer claim "no GitHub repo yet" — the repo
  bulbulewu/social-hub exists and the production bundle already
  contains VITE_GITHUB_REPO, so `resolveSource()` already picks the
  GitHub source. No env rewiring was needed.
- 0.2.0 download map NOT added: all 6 v0.2.0 asset URLs return HTTP
  404 — draft-release assets are not publicly downloadable via
  /releases/download/ (control check: v0.2.2 .msi returns 200). The
  0.2.0 card shows the disabled button until that draft is published
  or deleted (owner decision, not done here).
- Tests: update-client 25/25 pass (+4 new); new Updates.test.ts 3/3
  (0.2.2 yields 6 labelled buttons; 0.2.0 yields none; changelog copy
  agrees with version.json). Web typecheck + build pass; web tests 139
  passed + 3 pre-existing reportSchedules failures (verified identical
  on clean main via stash). No live browser render was possible
  (no browser in VM; Playwright Chromium download failed) — verified
  via built bundle + vite preview serving /release/version.json.

### B5 — Composer had NO Confirm step (commit 091ef9a)

- Root cause: Composer.tsx `schedule()` called `createPost()`
  immediately — clicking "Schedule" created the scheduled post at once
  (a live browser test accidentally created a test post this way).
- Fix: the Schedule/Submit button now opens a confirmation dialog
  (existing Modal from components/ui.tsx) showing the post text
  (truncated at 200 chars), selected platform labels, and the scheduled
  date/time formatted in the chosen timezone (or the "no schedule time
  — saves as draft" text). Confirm runs the previous save logic;
  Cancel (also backdrop / ✕) creates nothing and leaves the form
  intact. Edit path preserved: confirming while editing calls
  `updatePost` (with an explicit note), never `createPost`. "Require
  approval before publishing" default (ON) and all approval behaviour
  untouched. New pure helpers in apps/web/src/lib/scheduleConfirm.ts
  (+ 9 tests) and 6 new `composer.confirm*` i18n keys (bn + en).
- Date picker: repo-wide search found NO app-side date-picker button
  or component — the Composer field is a native `<input type="date">`
  and "Show date picker" is Chrome's own accessible name for the
  native calendar-indicator button. Nothing to fix in the app; no
  custom date picker built.
- Tests: web typecheck + build pass; new scheduleConfirm tests 9/9;
  full web suite 148 passed + 3 pre-existing reportSchedules failures
  (verified identical on clean main via stash). No DOM test harness
  exists in the web app (vitest `environment: node`, no jsdom /
  Testing Library), so no click-through component test was possible
  without adding dependencies — behaviour is tested through the pure
  helpers the dialog calls. A live-browser click check of the dialog
  is still owed.

### Related: Android workflow draft flag (commit 3979bb0)

- `.github/workflows/release-android.yml`: `draft: true` → `false`,
  so future APKs land directly on the published release instead of a
  separate draft that has to be moved by hand (the v0.2.1/v0.2.2 dance).
  YAML validated; pushed to main.

### Token-expiry investigation: Bluesky / Tumblr / X "Connected" with expired access tokens (2026-12-05)

- Question: Settings shows Bluesky, Tumblr and X as "Connected" even
  though their access tokens expired overnight (2026-12-04/05), with
  no error or reconnect prompt. Is the display wrong?
- Verdict: (a) — the display is CORRECT. No code change. An expired
  access token is the NORMAL state for all three platforms, and every
  one refreshes automatically on next use:
  - Bluesky access JWT lasts only "a few minutes" (official docs);
    the stored `expires_at` is 2 min after connect
    (`BLUESKY_ACCESS_JWT_MAX_AGE_MS`, packages/providers/src/bluesky.ts).
  - Tumblr access tokens last ~42 min (`expires_in` 2520s, docs example).
  - X access tokens last 2h (`expires_in` 7200s fallback).
- Refresh-on-use evidence (read-only; no post/publish/connect was
  performed, no token value printed or copied):
  - `BaseProvider.publish()` (packages/providers/src/base.ts)
    refreshes whenever `tokenExpired` before publishing; on refresh
    failure it sets in-memory `needsReconnect` and refuses to publish
    (never a silent demo success). Bluesky `connect()` also refreshes
    a stale session first and retries once on 401; Tumblr
    `doRefreshToken()` uses the `refresh_token` grant (form-encoded,
    client_id + client_secret); X `doRefreshToken()` uses the
    `refresh_token` grant with HTTP Basic auth and rotates both tokens.
  - Scheduler `connectPlatformProvider()`
    (backend/workers/scheduler/src/platformOAuth.ts): Bluesky ALWAYS
    refreshes before connect; Tumblr/X refresh when expired or within
    5 min; rotated tokens are persisted by `persistRefreshedTokens()`
    (a stale stored refresh token would otherwise break the NEXT run).
    On refresh/connect failure it returns null and targets stay
    pending — never failed for our own token problem.
  - Settings (apps/web/src/pages/Settings.tsx) shows "Connected" from
    `social_accounts.status = 'active'` + `display_name` only; it
    never reads `platform_oauth_tokens.expires_at` and never verifies.
    That is the right signal: the ACCOUNT is connected; the short-lived
    access token is refreshed server-side on next use. Adding an
    "expired" warning for a merely-expired access token would be a
    FALSE warning.
  - Tests (mocked HTTP, run 2026-12-05): providers bluesky 18/18,
    tumblr 16/16, x-linkedin-tiktok 24/24 (58 passed); scheduler
    platformOAuth 49/49 — including "bluesky: refreshes the short-lived
    JWT before connect, and persists the rotated tokens", "bluesky: a
    failed refresh stays pending (null)", "tumblr: refreshes an expired
    token with the refresh_token grant before connect", "tumblr: does
    not refresh a token that is still valid", "x: refreshes an expired
    token with Basic auth, rotates both tokens, and connects".
- Known gap (NOT fixed here — separate feature, one prompt = one
  feature): if a refresh itself FAILS (revoked/expired refresh token),
  `needsReconnect` lives only in provider memory — it is never
  persisted to the DB and nothing surfaces it, so Settings keeps
  showing "Connected" while scheduled targets silently stay pending.
  Fixing that means persisting a failure state (e.g. flip
  `social_accounts.status` or add a token-health field in
  `connectPlatformProvider()` on refresh failure) and showing a
  reconnect prompt in Settings — a new prompt, with tests, not this one.
- Still owed: a live-browser check that Settings shows "Connected" as
  before (no new status was added, so nothing visually changed), and a
  live publish after an overnight expiry would be the end-to-end proof
  that refresh works against the real platforms (mocked tests only
  prove the code path).

## 2026-12-05 — Landing page Bangla letters + API Worker redeploy (v0.2.2)
- Landing page (bn.ts `landing.paymentNote`): "bKash বা Nagad" → "বিকাশ বা নগদ". English (en.ts) unchanged: "Pay with bKash or Nagad...".
- Other Latin words in the Bangla landing strings left as-is (reported, not changed): product name "Social Hub", platform names (YouTube, Facebook, ...), "Gemini", "PDF", "BYOK", and the contact email address — all proper names/acronyms, not payment brands.
- Verification: `npm run typecheck` pass, `npm run build` pass (PWA, 22 precache entries). Web tests: 151/154 passed; the 3 failures in `src/lib/reportSchedules.test.ts` are PRE-EXISTING — they fail identically on the clean tree (verified via `git stash`).
- API Worker redeploy: /health reported 0.2.0 before redeploy; redeployed with `deploy_workers.py social-hub-api`; /health now reports 0.2.2.

## 2026-12-05 — Dashboard "Connected accounts" showed 0 while Settings showed 8 (commit f20197a)

- Root cause: the Dashboard card hardcoded `value="0"` with the "Demo data" subtitle, while Settings read the real connected state from Supabase `social_accounts` (`status = 'active'`, per workspace). Two different sources, so the pages disagreed.
- Fix: new shared hook `apps/web/src/lib/connectedAccounts.ts` — `loadConnectedAccountNames(db, workspaceId)` (pure, injectable: `social_accounts` select `provider, display_name`, `workspace_id` + `status = 'active'`) + `useConnectedAccounts()` (current workspace via `useAuth`; empty in demo mode since there is no Supabase client). Dashboard now shows `Object.keys(connectedNames).length` with subtitle "Live" in live mode and "Demo data" in demo mode (existing `liveModeLabel` / `demoDataLabel` i18n keys, bn + en — no new strings). Settings was refactored to the same hook (its inline query deleted; `onTokenConnected` now calls `markConnected`), so both pages can never drift apart again. No number is faked: demo mode honestly shows 0.
- Tests: 3 new tests in `connectedAccounts.test.ts` (fake Supabase client: exact query asserted, rows without provider/display_name skipped, null/empty data → {}). No DOM harness exists (vitest `environment: node`), so the count itself is covered through the loader the card reads.
- Verification: web typecheck + build pass; web tests 151 passed + 3 pre-existing `reportSchedules.test.ts` failures (verified identical on clean main via `git stash`: 148 passed + same 3 failed).
- Still owed: live-browser check signed in as the user — Dashboard must show 8 (YouTube, Mastodon, Telegram, Bluesky, Vimeo, Tumblr, X, TikTok) with the "Live" subtitle, matching Settings.

## 2026-12-05 — Privacy policy: "Google user data" section (Google verification prep)

- Why: the /privacy page never named the `youtube.upload` / `youtube.readonly` scopes or described Google user-data handling (retention, deletion on disconnect, Limited Use) — the most commonly rejected item in Google verification.
- Fix: new "Google user data" section in `apps/web/src/pages/Privacy.tsx` (English, exact text from the verification checklist §1a, + a Bangla translation in the same pattern as the rest of the page). Names both scopes, what each is used for, that no other Google data is read, server-side refresh-token storage (service-role only), immediate deletion on disconnect, no sale/share/transmission, and adherence to the Google API Services User Data Policy including Limited Use. "Last updated" moved to 5 December 2026 in both languages.
- Verification: web typecheck + build pass; web tests 151 passed + 3 pre-existing `reportSchedules.test.ts` failures (same known failures).
- Follow-up fix: headless mobile check (390px) found the two long scope URLs overflowed/clipped on narrow screens — fixed with `break-all` on both paragraphs (commit b879ec5), re-verification pending.

## 2026-12-05 — v0.2.3: Android/desktop apps ran in DEMO mode — VITE_ keys missing from CI builds (published release)

- Bug (reported by the user with a phone screenshot): the v0.2.2 release APK opened on the login page with "ডেমো মোড — Supabase কী দিলে লাইভ হবে". Root cause: `apps/web/src/lib/supabase.ts` goes live only when `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` are baked into the web bundle at build time (Vite inlines `import.meta.env`), but `.github/workflows/release-android.yml` built the web app with NO `VITE_` env vars at all. The Vercel web app worked only because Vercel has the env vars. Proven: the v0.2.2 APK's extracted web bundle (`assets/public/`) contains 0 occurrences of the Supabase host.
- Fix (commit 4e5ae91, tag v0.2.3): 7 public client-side vars set as GitHub repo secrets (`gh secret set`: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_YOUTUBE_CLIENT_ID — value copied from `YOUTUBE_CLIENT_ID` in `.env` — VITE_TUMBLR_CLIENT_ID, VITE_X_CLIENT_ID, VITE_TIKTOK_CLIENT_KEY (still the sandbox key, same as the live web app), VITE_GITHUB_REPO=bulbulewu/social-hub; values read from `~/workspace/social-hub/.env`, never printed or committed) and passed as `env` on the web-build step of `.github/workflows/release-android.yml`, `.github/workflows/release-desktop.yml` (both the explicit web-build step AND the tauri-action step, which re-runs `beforeBuildCommand` itself) and `.github/workflows/build-android-debug.yml` (same gap — debug APKs would also have been demo-only). The extension has NO CI build (`ci.yml` only typechecks; the zip is built manually), so there was nothing to fix there — but the extension DOES read the same two Supabase vars (`apps/extension/src/lib/auth.ts`), so its zip is now built locally with the vars set (see below).
- Version bump to 0.2.3 everywhere the v0.2.2 bump touched (same file list: package.json files, build.gradle, Cargo.toml, tauri.conf.json, index.ts/APP_VERSION files, extension entrypoints + wxt.config.ts, worker package.json files, `release/version.json` + `release/changelog.json` and the `apps/web/public/release/` copies with a new 0.2.3 entry + `"latest": "0.2.3"`), plus `versionCode` 3 → 4 in `build.gradle` (so Android installs over v0.2.2) and the two tests that assert the latest release (`Updates.test.ts`, `update-client.test.ts`) updated to 0.2.3. `packages/ai|core|mcp-server|media|update-client` package.json files were NOT bumped — the v0.2.2 bump did not touch them either.
- Releases: Release Android run 47488005564 green (~3m), Release Desktop run 47488005668 green (~5m, all 3 matrix jobs). Tag v0.2.3 = commit 4e5ae91. GitHub release https://github.com/bulbulewu/social-hub/releases/tag/v0.2.3 (14 assets; note the release title is "v0.2.3", not "Social Hub v0.2.3" — the Android workflow's `action-gh-release` created it without a name; cosmetic only). Extension zip `social-hub-extension-v0.2.3.zip` (142.59 kB, built locally with the VITE_ vars, Supabase host present once in its bundle) uploaded to the release by hand, same as v0.2.2.
- Verification (all checked 2026-12-05, NOT trusted from CI logs alone):
  - v0.2.3 APK (8,633,344 bytes): extracted `assets/public/` bundle contains the Supabase host `https://tgygecjtzbbjakuleffv.supabase.co` 5 times (v0.2.2 extracted bundle: 0 — the control). NOTE: grepping the raw APK binary proves nothing (zip entries are deflated); always extract first.
  - Signing cert SHA-256 fingerprint of the v0.2.3 APK is E9:6F:6B:3F:32:43:99:B9:99:EA:19:79:B0:4C:DF:07:3C:17:97:57:A6:A3:62:E6:88:C0:A0:B9:7B:6F:40:50 — identical to v0.2.2 (subject C=BD, O=Social Hub, CN=Bulbul Ahmed). Same release keystore + versionCode 4 > 3, so it installs OVER v0.2.2 with NO uninstall needed.
  - Desktop: all 3 matrix jobs green; `latest.json` on the release reports version 0.2.3 with signed entries for all 8 platforms. Direct bundle check was NOT possible — the Tauri binary embeds the frontend assets compressed (no bundle strings at all are greppable in the binary, not even UI text), so the desktop proof is the CI log: all 7 VITE_ vars were set (masked `***`) on both the explicit web-build step and the tauri-action step (3 jobs), plus the identical Android build proving the bake works.
  - Tests: web 151 passed + 3 pre-existing `reportSchedules.test.ts` failures (known, identical on clean main); all other packages pass (providers 243 + 11 skipped, scheduler 143, core 197, ai 71, media 103, api 33, inbox 31, metrics 18, api-watch 8, mcp-server 11, rss 2, update-client 25); typecheck 17/17.
- Drive: `social-hub-v0.2.3-release.apk` (8,633,344 bytes, file ID 1a5GFYY5jBERkDEunyCc_XdfV7I5FcZTH) + `social-hub-v0.2.3.zip` source (1,651,704 bytes, file ID 1cw4GWSj0RP4865l9NSVFhvzGF5MdxaXN) uploaded to "Viral SM Dashboard automation" (15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ) and verified listed.
- Still owed: the user installs v0.2.3 over v0.2.2 on the phone and confirms the login page no longer shows demo mode (Google sign-in works, Dashboard shows 8 + "Live").

## 2026-12-05 — v0.2.4: Google sign-in returns to the app + two mobile cosmetic fixes (published release)

- Bug 3 (reported by the user on a voice call): in the installed Android app, tapping Google sign-in opened the system browser (Chrome) and after login the user stayed in Chrome — the app never got the session. Root cause: `apps/web/src/lib/auth.tsx` called `supabase.auth.signInWithOAuth` with `redirectTo: window.location.origin` (always the Vercel web origin), and there was NO custom URL scheme, NO `@capacitor/app` usage, NO `appUrlOpen` listener anywhere in the web app (the `initAndroid()` listener in `apps/android/src/index.ts` is never called by the web bundle, and `capacitor.config.ts` sets no scheme).
- Fix 3 (commit 5aadf4e, folded into v0.2.4): new `apps/web/src/lib/nativeAuth.ts` — native `redirectTo` is exactly `com.socialhub.app://auth/callback` (the URL whitelisted in the Supabase dashboard, done separately by a voice-call agent; do NOT invent another scheme/URL); `App.addListener("appUrlOpen")` via `@capacitor/app` exchanges the returned `?code=` with `supabase.auth.exchangeCodeForSession` (PKCE; the code verifier lives in the WebView's localStorage) or sets the session from `#access_token`/`#refresh_token`; `App.getLaunchUrl()` covers a cold start from the deep link; the listener registers once at app startup in the native path only (`registerNativeAuthListener` in the AuthProvider init effect). `auth.tsx` `signInWithGoogle` uses `googleOAuthRedirectTo()` (native → deep link, web → `window.location.origin`, unchanged). `AndroidManifest.xml` gained an intent-filter (action VIEW, categories DEFAULT + BROWSABLE, data scheme `com.socialhub.app`, host `auth`, path `/callback`); the older `socialhub://auth` filter is kept. `@capacitor/core` + `@capacitor/app` added to `apps/web/package.json` (already in the lockfile via apps/android). 11 new tests in `nativeAuth.test.ts` (redirect selection, callback parsing incl. rejections of other schemes/hosts/paths, PKCE + hash completion, listener registration once + cold start).
- Bug 1 (user screenshot 13:03): white blank area below the last Settings card ("চেহারা ও ভাষা") in dark mode. Root cause: `index.css` set `height: 100%` on `html, body, #root` but never a `body` background; the dark background lived only on the inner App div. Fix (commit c344bb0): `body` now carries the theme background — light `#f8fafc` (slate-50), dark `#020617` (slate-950) under the `.dark` variant. Verified: built bundle CSS contains both rules; headless 390px check proved body background in dark mode = `rgb(2, 6, 23)` = #020617.
- Bug 2 (user screenshot 12:44): landing language toggle truncated "English" to "Engl" at ~390px. Fix (commit c344bb0, `Landing.tsx`): header wraps (`flex-wrap gap-2`), `shrink-0` on app name/toggle/sign-in, `whitespace-nowrap` on both toggle buttons + sign-in link, tighter mobile padding (`px-2.5 sm:px-3`). 2 new tests in `Landing.test.ts` (body background rules + toggle classes). Headless 390px visual check of the toggle itself is STILL incomplete (localhost blocked by Chrome's Local Network Access check; `file://` routing shows AuthPage, not the landing page) — the fix is proven by test + bundle CSS; confirm visually on the user's phone.
- Version bump to 0.2.4 (commit d424172, tag v0.2.4): same file list as the 0.2.3 bump, `versionCode` 4 → 5, new 0.2.4 entries in `release/version.json` + `release/changelog.json` (root + web-public copies), `Updates.test.ts` + `update-client.test.ts` latest-release assertions updated.
- Releases: Release Android run 47494674191 green (~3m), Release Desktop run 47494674231 green (~8m, all 3 matrix jobs); CI run 47494671649 green. Tag v0.2.4 = commit d424172. GitHub release https://github.com/bulbulewu/social-hub/releases/tag/v0.2.4 (14 assets, published 2026-12-05T07:36:41Z; extension zip uploaded by hand, same as v0.2.3). Extension zip `social-hub-extension-v0.2.4.zip` (142,591 bytes, built locally with all 7 VITE_ vars, Supabase host present in its popup chunk).
- Verification (all checked 2026-12-05, NOT trusted from CI logs alone):
  - v0.2.4 APK (8,637,998 bytes, SHA-256 `3f17d4b1dca19766dfe4973480d62fbd5f96ee897623d59087e98871735e36ed`): extracted `assets/public/` bundle contains the Supabase host 2 times and `com.socialhub.app://auth/callback` 1 time.
  - Signing cert SHA-256 fingerprint is E9:6F:6B:3F:32:43:99:B9:99:EA:19:79:B0:4C:DF:07:3C:17:97:57:A6:A3:62:E6:88:C0:A0:B9:7B:6F:40:50 — identical to v0.2.2/v0.2.3 (subject C=BD, O=Social Hub, CN=Bulbul Ahmed).
  - AndroidManifest.xml parsed from the APK (minimal AXML parser, `/tmp/parse_axml.py`): `versionCode 5`, `versionName 0.2.4`, package `com.socialhub.app`, and a `<data>` element with scheme `com.socialhub.app`, host `auth`, path `/callback` (plus the older `socialhub://auth` filter kept). versionCode 5 > 4, so it installs OVER v0.2.3 with NO uninstall needed.
  - `latest.json` on the release reports version 0.2.4 with signed entries for all 8 platforms.
  - Tests: web 164 passed + 3 pre-existing `reportSchedules.test.ts` failures (known, identical on clean main); all other packages pass (providers 243 + 11 skipped, scheduler 143, core 197, ai 71, media 103, api 33, inbox 31, metrics 18, api-watch 8, mcp-server 11, rss 2, update-client 25); typecheck all packages; web build passes (PWA precache 23 entries).
- Drive: `social-hub-v0.2.4-release.apk` (8,637,998 bytes, file ID 19pL7mPwG0mke6UdLesRaCubUiZHGtvCC) + `social-hub-v0.2.4.zip` source (1,660,873 bytes, file ID 1pQSnQb_3REraQ3oa73LwRKKEzZ6WzoBk) uploaded to "Viral SM Dashboard automation" (15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ) and verified listed.
- Still owed: the user installs v0.2.4 over v0.2.3 on the phone and tries Google sign-in INSIDE the installed app — that end-to-end proof cannot be tested headlessly. If it still stays in Chrome, the next things to check are (a) whether `com.socialhub.app://auth/callback` is actually whitelisted in the Supabase dashboard (the voice-call agent's step) and (b) the `appUrlOpen` event firing on the device.

## 2026-12-05 — Published YouTube video showed "Pending" with no URL (web/server fix, no version bump)

- Bug (reported by the user with a screenshot): the Day 2 video "শাশুড়ি বনাম বউ: রিমোট যুদ্ধ" published to YouTube and is LIVE at https://www.youtube.com/shorts/CjLBvA-Vn_U (655 views, 8 likes as of 13:42), but Social Hub's Composer showed its YouTube line as "Pending" with no live URL.
- Root cause (proven from the DB + code, NOT the scheduler): the upload itself worked. `posts.last_published_at` is 2026-12-05T05:00:34Z — the scheduler published the video at ~11:00 Dhaka (after a publish-now, which sets `scheduled_at = now`) and marked the target published with `external_id = CjLBvA-Vn_U`. Then an edit of the post at 11:17 Dhaka (target row `created_at` 05:17:02Z) wiped the evidence: `updatePost` in `apps/web/src/lib/posts.tsx` (live branch) DELETEd every `post_targets` row for the post and re-inserted them all as "pending" whenever the platform set was edited — the local/demo branch already kept existing targets, the live branch did not. The post stayed "published" while its only target went back to "pending" with `external_id = null`. Two more gaps on the same path: `loadLivePosts` never loaded `external_id` at all, and the Composer rendered only `platform: status` text with no URL; the bulk-undo restore also dropped `external_id`.
- Fix (commit e052876, pushed to main; Vercel auto-deployed, NO scheduler Worker change needed — `markPublished` already stores `external_id` — and NO version bump/release, this is a server/web fix):
  - New `apps/web/src/lib/targetRebuild.ts`: pure plan — KEEP rows for still-selected platforms with the same active account (published evidence survives the edit untouched), DELETE only removed platforms / rows whose account changed, INSERT a fresh "pending" row only for newly added platforms (6 tests in `targetRebuild.test.ts`, incl. the regression case: a published YouTube row is never deleted or re-inserted).
  - `apps/web/src/lib/posts.tsx`: live `updatePost` uses the plan; `loadLivePosts` now maps `external_id` onto the target; bulk-undo restore keeps `external_id`.
  - New `apps/web/src/lib/publishedUrl.ts`: live URL from `external_id` — YouTube `https://www.youtube.com/watch?v=<id>`, X `https://x.com/i/web/status/<id>`; TikTok publish ids have no URL shape (return null). (4 tests.)
  - `apps/web/src/pages/Composer.tsx`: published targets with a URL show a "🔗 <Platform>: লাইভ দেখুন / View live" link under the status line; i18n keys `composer.viewLive` added (bn + en).
  - `packages/core/src/bulkOps.ts`: `BulkTargetLike` gains `externalId` so snapshots keep it.
  - Backfill (Supabase REST, service role, targeted to the one row): `post_targets b48826af-189a-41bf-af13-06f0b32a261b` → status `published`, `external_id = CjLBvA-Vn_U`, `published_at = 2026-12-05T05:00:34+00:00` (the real publish time from `last_published_at`), error null. No other rows touched.
- Verification (checked 2026-12-05): web 174 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`); core 197 passed; typecheck 17/17; web build passes. Live Vercel bundle `assets/index-CI5IJF10.js` contains "View live" + "watch?v=" + `external_id` (14×). DB row re-read after deploy: status `published`, `external_id = CjLBvA-Vn_U`, `published_at = 2026-12-05T05:00:34+00:00`. Both https://www.youtube.com/shorts/CjLBvA-Vn_U and https://www.youtube.com/watch?v=CjLBvA-Vn_U return HTTP 200.
- Honest notes: the UI links to the YouTube **watch** URL, not the Shorts URL — the app cannot tell from the stored video id alone whether a video is a Short, and the watch URL is the universally valid live URL for any YouTube video id (same video). The visual check of the Composer line in a signed-in browser is still owed (no live-browser access from this agent) — the DB row + the deployed bundle prove the data and the code, the user/parent should confirm the link renders in the Composer.

## 2026-12-05 — v0.2.5: Settings header clipped on phones + Google sign-in stayed in Chrome (published release)

- Bugs (reported by the user 2026-12-05 14:00, v0.2.4 INSTALLED, light mode, ~390px screenshots): (1) Settings content clipped on the LEFT — card text cut mid-word at the left edge, hamburger half off-screen, page looked shifted right / horizontally scrollable; (2) the "চেহারা ও ভাষা" card clipped at its BOTTOM edge — the লাইট মোড button and বাংলা/English toggle cut through the middle; (3) a large white blank area below that card. The "English" label itself rendered in full — the v0.2.4 toggle fix worked.
- Step 1 — the v0.2.4 APK DID contain the body-background fix (extracted `assets/public/assets/index-BIMKAann.css`: `body{background-color:#f8fafc}` + `.dark body{background-color:#020617}`). Pixel analysis of the user's screenshot: the "white band" colour is (249,250,252) = #f8fafc exactly — the fix IS in effect; the band is empty page background, not pure white. So bug 3 was not a missing-CSS/packaging problem.
- Headless reproduction (headed Chrome 158 under Xvfb, CDP): every navigation to 127.0.0.1/localhost is refused by Chrome's Private Network Access check ("127.0.0.1 is blocked") and no flag lifts it on this policy-managed build; a PNA-aware server did not help (Chrome sends no request at all). Breakthrough: the built app loads via `file://` (absolute asset paths rewritten to relative; state-based routing works; demo mode forced by building with all 7 VITE_ vars empty; demo session seeded via localStorage + reload — `Page.addScriptToEvaluateOnNewDocument` does NOT fire on file://). Keep working files in `~/workspace/.tmp-025/` — /tmp is wiped aggressively in this VM.
- Root cause, MEASURED before the fix (demo build, 360px + 390px, light + dark): the header language toggle was crushed to 2px wide at 360px (14px at 390px) — its container's `overflow-hidden` makes `min-width:auto` compute to zero, so flex shrinks it to nothing, while its buttons still lay out full-width and "English" sticks out past the viewport; the brand collapsed to 0px wide at 360px (8px at 390px) because its container has `min-w-0`; the workspace switcher cannot shrink below its longest word (~186px). The header only "fits" by destroying the toggle and the brand. On the user's phone (most likely ~360 CSS px or smaller under Android display-size scaling, with wider Android fonts) the header's min-content (~540px) exceeds the viewport, the document gains horizontal scroll, and the page sits scrolled right — the left clip. The language card did NOT reproduce as broken headlessly (at max scroll in all 4 combos it is fully visible, 16px gap below, `scrollHeight == innerHeight`) — bugs 2+3 remain unproven as code defects; the most likely phone-side causes are the horizontal-scroll state and/or the `h-full` chain resolving shorter than the screen in the WebView.
- Layout fix (commit a1038c2): `TopBar.tsx` — hamburger/theme/bell get `shrink-0`; workspace switcher container/button/name get `min-w-0` (name keeps `max-w-40 truncate`); badge/chevron `shrink-0`; header language toggle becomes `hidden ... sm:flex` (hidden on phones — the Settings "চেহারা ও ভাষা" card carries the same control); both dropdowns get `max-w-[calc(100vw-2rem)]`. `App.tsx` — outer div `flex h-full` → `flex h-dvh overflow-x-clip` (dynamic viewport height; no descendant can ever make the document horizontally scrollable). `index.css` — `body` gains `overflow-x: hidden` (no `position: sticky` exists in the app). `capacitor.config.ts` — top-level `backgroundColor: '#f8fafc'` so WebView overscroll/before-first-paint matches the light theme.
- Layout fix VERIFIED headlessly after the fix (same 4 combos + a live-name check with "Test Workspace"): brand visible 46–61px, switcher truncated 133–155px, toggle hidden by design, `docSW == viewport`, `headerSW == viewport`, 0 right-overflow elements; language card fully visible with 16px below it, `mainBottom == innerHeight == scrollHeight`. Screenshot `~/workspace/.tmp-025/m2-360-light-top.png` confirms ☰ + "Socia…" + switcher + 🌙 + 🔔 all fit.
- Deep-link root cause (user report, v0.2.4 installed: Google sign-in still stayed in Chrome). Supabase whitelist VERIFIED in place (dashboard, read-only): exactly 2 Redirect URLs — `https://social-hub-murex-psi.vercel.app/**` and `com.socialhub.app://auth/callback` — Site URL `https://social-hub-murex-psi.vercel.app`. Code-level cause: auth-js v2.119.2 `signInWithOAuth` does `window.location.assign(result.data.url)` in the WebView when `skipBrowserRedirect` is not set, and `capacitor.config.ts` has NO `server.allowNavigation`, so Capacitor's WebViewClient hands the Supabase authorize navigation to the SYSTEM browser (Chrome). The return leg then depended entirely on Chrome handing the `com.socialhub.app://auth/callback?code=...` redirect back to the app — unreliable in this shape — and the app had no fallback when the callback never arrived (`completeNativeOAuthCallback` errors were swallowed with `void`, no pending-OAuth state, no resume check, no user hint).
- Deep-link fix (commit a1038c2): `@capacitor/browser` 8.0.5 installed in `apps/web/package.json` AND `apps/android/package.json` (pinned to the Capacitor 8 line; 9.0.2 exists but was not taken). `nativeAuth.ts` rewritten — `startNativeGoogleOAuth(supabase)`: `signInWithOAuth` with `skipBrowserRedirect: true` + deep-link `redirectTo`, then `Browser.open({url})` (Chrome Custom Tab, the Capacitor-documented OAuth pattern; the tab closes itself on the custom-scheme redirect and the app resumes via `appUrlOpen`). Pending-OAuth flag in localStorage (`sh_native_oauth_pending_v1`, 15-minute TTL): set at sign-in, cleared on success; `closeNativeBrowser()` (`Browser.close()`, never throws) on success; on callback failure the flag is KEPT so the Auth page can show its retry hint. The listener also accepts MainActivity's `socialhub:deep-link` window CustomEvent (second path for the same ACTION_VIEW intent); cold start via `App.getLaunchUrl()`. `auth.tsx` `signInWithGoogle` calls it when `isNativeApp()`, else the unchanged web redirect. `Auth.tsx` shows the pending hint box (`role="status"`, native + pending + not demo mode) with retry/cancel buttons and the new i18n strings (`auth.nativeOAuthPending/Retry/Cancel`, bn + en). Web flow unchanged. The AndroidManifest intent-filter was already verified from the actual v0.2.4 APK binary (custom Python AXML parser): versionCode 5, versionName 0.2.4, package `com.socialhub.app`; MainActivity `exported=true`, `launchMode=2` (singleTask); intent-filter VIEW + DEFAULT + BROWSABLE with `<data scheme="com.socialhub.app" host="auth" path="/callback">` — correct, nothing shadows it.
- Tests: `nativeAuth.test.ts` 19 tests (was 11 — pending-flag lifecycle, Custom Tab flow, tab-open failure clears pending, `socialhub:deep-link` event path, success clears pending + closes the tab, failure keeps pending; `/** @vitest-environment jsdom */` docblock — vitest's default environment is node, no `localStorage`/`window`; `@capacitor/browser` mocked). New `TopBar.test.ts` 4 tests (`renderToStaticMarkup` + `createElement` — vitest include is `src/**/*.test.ts` only, environment node, so no JSX/DOM; hooks mocked, real `bn` strings): toggle has `hidden` + `sm:flex` + `shrink-0`; switcher button/name have `min-w-0`; brand has `truncate`; both dropdowns carry `max-w-[calc(100vw-2rem)]` (asserted from source — dropdowns only render when open). Result: 23/23 pass (TopBar 4/4, nativeAuth 19/19).
- Version bump to 0.2.5 (commit c0d4046, tag v0.2.5): same 29-file list as the 0.2.4 bump, `versionCode` 5 → 6, new 0.2.5 entries in `release/version.json` + `release/changelog.json` (root + web-public copies), `Updates.test.ts` + `update-client.test.ts` latest-release assertions updated.
- Releases: CI run 47501412773 green; Release Android run 47501418262 green (~2m); Release Desktop run 47501418212 — the Linux (ubuntu-22.04) job FAILED first at the `latest.json` upload step ("Not Found - update-a-release-asset") AFTER uploading .deb/.AppImage/.sig successfully — a race: macOS/Windows had already uploaded `latest.json` and the tauri-action's update of the existing asset 404'd. The build itself was fine. Re-ran the failed job only (`gh run rerun --failed`) — all 3 matrix jobs green. Tag v0.2.5 = commit c0d4046. GitHub release https://github.com/bulbulewu/social-hub/releases/tag/v0.2.5 (14 assets, published 2026-12-05T08:56:52Z; extension zip uploaded by hand, same as v0.2.3/v0.2.4).
- Verification (all checked 2026-12-05, NOT trusted from CI logs alone):
  - v0.2.5 APK (8,713,275 bytes, SHA-256 `7697f292523517530dcc1ec321d99cb2492dcbdc260a2437baadeacc37293b2e`): extracted `assets/public/` bundle contains the Supabase host 5 times (live mode, not demo), `com.socialhub.app://auth/callback` 1 time, `background-color:#f8fafc` + `#020617`, `.h-dvh{height:100dvh}`, `overflow-x:clip`, `overflow-x:hidden`, `skipBrowserRedirect` 11×, `sh_native_oauth_pending_v1` 1×, `socialhub:deep-link` 2×, the `Browser` Capacitor plugin registration, and the fixed TopBar toggle classes (`hidden shrink-0 ... sm:flex`).
  - Signing cert SHA-256 fingerprint is E9:6F:6B:3F:32:43:99:B9:99:EA:19:79:B0:4C:DF:07:3C:17:97:57:A6:A3:62:E6:88:C0:A0:B9:7B:6F:40:50 — identical to v0.2.2/v0.2.3/v0.2.4 (subject C=BD, O=Social Hub, CN=Bulbul Ahmed). Verified with a rebuilt Python APK-signing-block parser (`~/workspace/.tmp-025/verify_apk.py` — the /tmp copies were wiped; note apksigner's v2 signer lays the first length field over digest+cert+attrs, so the cert must be found by scanning for the DER SEQUENCE, not by the textbook offset walk).
  - AndroidManifest.xml parsed from the v0.2.5 APK (same parser): `versionCode 6`, `versionName 0.2.5`, package `com.socialhub.app`, and a `<data>` element with scheme `com.socialhub.app`, host `auth`, path `/callback` (plus the older `socialhub://auth` filter kept). versionCode 6 > 5, so it installs OVER v0.2.4 with NO uninstall needed.
  - `latest.json` on the release reports version 0.2.5 with signed entries for all 8 platforms. All 6 download URLs in the version.json map return HTTP 200 with sizes matching the release assets.
  - Extension zip `social-hub-extension-v0.2.5.zip` (142,492 bytes, built locally with all 7 VITE_ vars, Supabase host present 1× in its popup chunk). NOTE: the first build used the wrong .env path (`../.env` from `apps/extension` — no such file, 0 Supabase hits) and was rebuilt with `../../.env` before uploading.
  - Tests: web 186 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`, identical on clean main throughout); all other packages pass (scheduler 143, update-client 25, etc.); typecheck all packages; web build passes.
- Drive: `social-hub-v0.2.5-release.apk` (8,713,275 bytes, file ID 1Om4wHecptX2R1je2D0LTxR3AYDdAO3l7) + `social-hub-v0.2.5.zip` source (1,676,247 bytes, file ID 1Jea39nthREJClp2j7dXKxZKjBEBrQOTT) uploaded to "Viral SM Dashboard automation" (15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ) and verified listed.
- Still owed (honest): the user installs v0.2.5 over v0.2.4 on the phone and checks (1) Google sign-in INSIDE the installed app returns to the app after login (the device OAuth flow cannot be proven headlessly — the Custom Tab + pending-hint fix is code- and bundle-verified only); (2) the Settings page shows fully with no left clipping and no white band at the bottom (the header overflow is measured-fixed headlessly, but the exact installed-app WebView rendering on the user's phone — viewport width, Android font scaling — cannot be proven from this VM; bugs 2+3 never reproduced headlessly as code defects). If sign-in still stays in Chrome, the next suspects are device-side: the Custom Tab not closing on the custom-scheme redirect, or the `appUrlOpen` event not firing on that device.

## 2026-12-05 — v0.2.6: "পাসওয়ার্ড ভুলে গেছেন?" (forgot password) on the login page (published release)

- User report (2026-12-05 15:45): "I can login to my Gmail using my PW but can't login to the Social Hub using that gmail PW". Correct behaviour, wrong expectation: the Gmail password is Google's own password — the app's email+password sign-in is a separate Supabase password. The app had NO forgot/reset flow at all (grep-verified: no forgot/resetPassword in auth.tsx or the login pages), so there was no way to set or regain the app's password.
- Feature (commit 1e33db3):
  - Login page (`apps/web/src/pages/Auth.tsx`): a "পাসওয়ার্ড ভুলে গেছেন? / Forgot password?" link under the sign-in form (live mode only). It asks for the account email and calls `supabase.auth.resetPasswordForEmail` with redirectTo `<web origin>/reset-password`, then shows a "link sent" message. Supabase never reveals whether the email has an account, so the UI always shows "sent" on a no-error response.
  - New `/reset-password` page (`apps/web/src/pages/ResetPassword.tsx`, rendered before the auth gate in App.tsx — the user arrives from the email while signed out): the supabase-js client (detectSessionInUrl, the default) consumes the recovery hash (`#access_token=...&type=recovery`) and establishes the recovery session; the user sets a new password (min 6 chars, confirmation) via `updateUser`. Expired/used/direct links show a plain message with a resend form. Works for a Google-OAuth-created account too — it gains email+password sign-in as well. Demo mode shows a "needs live mode" message instead.
  - New `apps/web/src/lib/passwordReset.ts` (redirectTo builder, email/password validation, recovery-hash parsing, request/update wrappers — all never-throw) + 17 tests in `passwordReset.test.ts`; `requestPasswordReset` added to the AuthContext; i18n keys `auth.forgot*` / `auth.reset*` (bn + en).
  - Redirect URL is covered by the dashboard whitelist `https://social-hub-murex-psi.vercel.app/**` (verified 2026-12-05) — NO dashboard change was needed. The reset page opens in the browser from the email link (expected); after setting the password the user signs in to the app with email + new password. The reset email uses Supabase's built-in email (2/hour free-plan limit, same as buyer invites).
- Version bump to 0.2.6 (commit 3e88b54, tag v0.2.6): same 29-file list as the 0.2.5 bump, `versionCode` 6 → 7, new 0.2.6 entries in `release/version.json` + `release/changelog.json` (root + web-public copies), `Updates.test.ts` + `update-client.test.ts` latest-release assertions updated (the sed bump dropped "0.2.5" from the update-client versions list — fixed back in by hand).
- Releases: CI on main green; Release Android run 47507607026 green; Release Desktop run 47507607023 green (all 3 matrix jobs, no rerun needed this time). Tag v0.2.6 = commit 3e88b54. GitHub release https://github.com/bulbulewu/social-hub/releases/tag/v0.2.6 (14 assets, published 2026-12-05T10:09:31Z; extension zip uploaded by hand, same as v0.2.3–v0.2.5).
- Verification (all checked 2026-12-05, NOT trusted from CI logs alone):
  - v0.2.6 APK (8,716,087 bytes, SHA-256 `29818516dfc394c175bdf715cdf017a31d74cd6fa19fe0cb6e041651d9cdb636`): extracted `assets/public/` bundle contains the Supabase host 2× (live mode), `reset-password` 2×, `resetPasswordForEmail` 1×, `com.socialhub.app://auth/callback` 1×, "পাসওয়ার্ড ভুলে গেছেন" 1×, and `#020617` in the CSS.
  - Signing cert SHA-256 fingerprint is E9:6F:6B:3F:32:43:99:B9:99:EA:19:79:B0:4C:DF:07:3C:17:97:57:A6:A3:62:E6:88:C0:A0:B9:7B:6F:40:50 — identical to v0.2.2–v0.2.5. Verified with the Python APK parser (`~/workspace/.tmp-025/verify_apk.py`).
  - AndroidManifest.xml parsed from the v0.2.6 APK: `versionCode 7`, `versionName 0.2.6`, package `com.socialhub.app`, intent-filter `com.socialhub.app`/`auth`/`/callback` present. versionCode 7 > 6, so it installs OVER v0.2.5 with NO uninstall needed.
  - `latest.json` on the release reports version 0.2.6 with signed entries for all 8 platforms. All 6 download URLs in the version.json map return HTTP 200 with sizes matching the release assets (android 8,716,087; extension 142,588).
  - Extension zip `social-hub-extension-v0.2.6.zip` (142,588 bytes, built locally with all 7 VITE_ vars, Supabase host present 1× in its popup chunk). NOTE: the first `wxt zip` ran WITHOUT the env vars (`wxt zip` rebuilds), producing a 0-hit zip — rebuilt with the vars exported (same trap as v0.2.5's wrong .env path). Always pass the env to the zip command itself.
  - Tests: web 203 passed (incl. 17 new passwordReset tests) + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`, identical on clean main throughout); all other packages pass (ai 71, core 197, mcp-server 11, media 103, providers 243, update-client 25, api 33, api-watch 8, inbox 31, metrics 18, rss 2, scheduler 143); typecheck 17/17; web build passes (PWA precache 24 entries). Live web app already serves 0.2.6 (`/release/version.json` → `"latest": "0.2.6"`, checked by curl).
- Drive: `social-hub-v0.2.6-release.apk` (8,716,087 bytes, file ID 1EVyBjWr74kPf4tulaMnt-IlEx6nOFY58) + `social-hub-v0.2.6.zip` source (1,713,803 bytes, file ID 1CcgQC2biVqy2b9rIykocgqYwMeBBXSA_) uploaded to "Viral SM Dashboard automation" (15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ) and verified listed.
- Still owed (honest): the user installs v0.2.6 and tries the reset flow on the phone — the end-to-end email round-trip (Supabase sends the link, the user opens it, sets a password, signs in with email + new password) cannot be proven headlessly; the code path is unit-tested and bundle-verified only. Also note the reset email shares Supabase's built-in 2/hour limit — if the user requests resets (or buyer invites) in a burst, later emails may be dropped until the hour passes.

## 2026-12-05 — v0.2.7 Workstream A: YouTube Growth data model + Analytics scope + multi-account OAuth (code only, not released)

- Migration `backend/supabase/migrations/0020_youtube_growth.sql` (CODE ONLY — the user applies it in the Supabase dashboard SQL editor): `tracked_youtube_channels` (unique workspace+channel, source 'connected'/'tracked', set_updated_at trigger), `youtube_growth_snapshots` (unique channel+date; watch_hours_12m + subs_gained_28d nullable; videos/stuck_video_ids/promo_drafts jsonb), `youtube_growth_seen_videos` (composite PK). RLS: channels member-select + owner/editor write (migration 0003 pattern); snapshots + seen videos member-select ONLY (service role writes, like metrics). JSON contract documented in the migration header: video `{videoId, title, publishedAt, thumbnailUrl, url, views, views28d|null, subsGained28d|null, promoDraftPostId|null}`, promo draft `{videoId, postId, createdAt, targets:[providers]}`. Seeds (only place channel literals appear, ON CONFLICT DO NOTHING): মজার ধামাকা from the live youtube_oauth_tokens row (source 'connected', owner vo3bulbul03@gmail.com); VoiceofDeenDastaan UC0yNmCu6sbwCTj2LHKD_WMA / @VoiceofDeenDastaan (source 'tracked', owner rafiytauto@gmail.com) per workspace with an active YouTube account.
- `packages/providers/src/youtube.ts`: new exported `YT_ANALYTICS_SCOPE` (yt-analytics.readonly) added to beginOAuth (now upload + readonly + analytics); header doc notes pre-change tokens lack the scope and need a re-consent (prompt=consent already set).
- New `packages/providers/src/youtubeAnalytics.ts` (`YouTubeAnalyticsClient`, injectable http, exported from the providers index): `getWatchHours12m` (estimatedMinutesWatched, 365d, minutes/60, null on 403/any error) and `getVideoStats28d` (per video, bounded to first 10, dimensions=video, metrics=views,subscribersGained, 28d; per-video failures skipped, never throws). 10 tests in `youtubeAnalytics.test.ts` (success, 403 → null/empty, network error → null/empty, empty ids → no call, 10-id bound).
- `backend/workers/scheduler/src/youtubeOAuth.ts` MULTI-ACCOUNT FIX: the callback now matches BY CHANNEL — looks up `youtube_oauth_tokens` by `channel_id=eq.<id>`; found → updates that channel's account + token rows in place (re-consent); not found → INSERTs a fresh social_accounts + token row and never touches other channels' rows. The old (workspace, provider=youtube) first-row PATCH would have overwritten the মজার ধামাকা connection when a second channel connected. `INSUFFICIENT_SCOPE_MESSAGE` now names all three permissions. Tests: same-channel re-consent updates in place (extended), NEW test "creates a NEW account row for a second channel" asserting the old channel's rows are never PATCHed.
- Verification: providers 253 passed (243 + 10 new), scheduler 144 passed (143 + 1 new); typecheck clean for both packages. Web package not run (untouched; the 3 known pre-existing reportSchedules.test.ts failures are web-only). Migration NOT applied (direct Postgres blocked — user applies in dashboard). No version bump (parallel v0.2.7 workstreams; release bump happens at release time).
- NOTE for other workstreams: parallel Workstream C file `apps/web/src/lib/youtubeGrowth.ts` appeared untracked in the working tree during this run — left untouched and uncommitted; it is not part of this commit.

## 2026-12-05 — v0.2.7 Workstream C: YouTube Growth section web UI (code only, not released)

- New `apps/web/src/lib/youtubeGrowth.ts` (+ 18 tests in `youtubeGrowth.test.ts`): types matching migration 0020 exactly (verified against `0020_youtube_growth.sql` — table/column names unchanged); `parseChannelInput` (@handle, bare handle, youtube.com/@handle, youtube.com/channel/UC…, raw UC… id); `loadTrackedChannels` + `loadLatestSnapshots` (latest + previous per channel, injectable db, connectedAccounts.ts pattern); `previewChannel` (POST /growth/youtube/preview, JWT from `supabase.auth.getSession()` — same pattern as YouTubeCallback — never throws); `addTrackedChannel` (source 'tracked') + `removeTrackedChannel`; pure snapshot math (`trendDelta`, `topVideo`, `computeStuckVideos` per the contract definition, `stuckVideosForSnapshot` prefers stored ids); `demoGrowthFixtures` (the two seed channels, labelled demo). Missing-table errors (PGRST205/42P01) return `{setupPending: true}` instead of throwing.
- New `apps/web/src/components/YouTubeGrowth.tsx`: one card per tracked channel (subs/views/video count, progress bars to 1,000 subs + 4,000 watch hours — watch-hours bar only when `watch_hours_12m` is present, else a connect-owner hint, never a fake number); per-video list (lifetime views, 28-day views + subs gained, else "—"); weekly report block (top video, stuck videos with the plain contract wording, subs/views trend vs previous snapshot); "ড্রাফট দেখুন" link to Composer when `promo_drafts` has entries; owner-connect hint — re-connect/Analytics wording for already-connected channels, named owner email otherwise; add-channel form (preview → confirm with resolved title/stats; on preview failure falls back to the typed input, metrics run fills title/stats later); remove with `window.confirm` (ReportSchedules pattern); Facebook Page card — not connected, "Meta app is parked on developer phone verification" (PROGRESS wording); setup-pending card naming `backend/supabase/migrations/0020_youtube_growth.sql`.
- Wired into `apps/web/src/pages/Dashboard.tsx` below the quick-actions card, before recent activity; demo mode shows the fixtures with the demo label.
- `apps/web/src/pages/Privacy.tsx`: yt-analytics.readonly added to the Google scope list in both English ("three Google OAuth scopes") and Bangla ("তিনটি"), with the monetisation-progress purpose line.
- `apps/web/src/pages/Settings.tsx`: YouTube card now has a one-line hint (`providers.youtubeAnalyticsHint`) that re-connecting also grants the Analytics permission for watch hours in Growth. Connect flow unchanged.
- i18n: all new strings under `growth.*` in bn.ts + en.ts (plus `providers.youtubeAnalyticsHint`); no hardcoded UI text in the component.
- Verification: web tests 221 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (untouched file, identical on clean main); `tsc --noEmit` clean; web production build passes. No version bump (parallel v0.2.7 workstreams).
- Coordinator notes: migration 0020 already exists in-repo (Workstream A, commit 1b239ba) and the UI's file path + table/column names were verified against it — no contract change needed. POST /growth/youtube/preview is NOT in the scheduler yet (grep-verified) — the add form's typed-input fallback covers this until the scheduler workstream lands it. Live end-to-end check (real Supabase + deployed preview endpoint) still owed.

## 2026-12-05 — v0.2.7 Workstream B: metrics-worker growth engine + scheduler preview endpoint + worker redeploys (code + deploy, not released)

- New `backend/workers/metrics/src/growth.ts` (+ 14 tests in `growth.test.ts`): nightly growth job, wired into the metrics Worker's `scheduled()` run after the metrics pull (own try/catch — never fails the nightly run) and exposed as read-only-safe manual `POST /run-growth` (same METRICS_SECRET auth; `?dry_run=1` reads only, no writes). Per tracked channel (all workspaces): public stats via the Data API key (channels.list + uploads playlistItems latest 20 + videos.list); owner-token channels refresh through `YouTubeProvider` ({clientId, clientSecret, refreshToken}, demoMode:false) and read `YouTubeAnalyticsClient` watch-hours-12m + 28d per-video stats (latest 10) — nulls stay null, never zero; failed refresh degrades to public stats only, channel NOT marked disconnected. Weekly snapshot (insert when no snapshot in the last 6 days; snapshot_date = today UTC): top video = most subsGained28d (fallback most lifetime views), stuck ids per the contract (recent 90d, min 3, views < 50% of median), videos jsonb in the exact 0020 shape. New-video detection every run: ONE promo draft post per unseen video (`{title}\nhttps://www.youtube.com/watch?v=<id}`, media thumb-<id>, status 'draft', scheduled_at null — never auto-published) + one post_targets row per ACTIVE account with provider facebook/instagram/telegram/x; video marked seen even if draft creation fails; seen videos never draft twice; no snapshot this run → new drafts upserted into the latest snapshot's promo_drafts (merge by videoId). `posts.created_by` = `workspaces.created_by` (workspace owner) — NOTE: the live RSS worker's store OMITS created_by (posts.created_by is NOT NULL), so its draft insert would violate the constraint; this job does it correctly. Graceful degradation: missing 0020 tables (PGRST205/42P01 detected from the PostgREST error body) or missing YOUTUBE_API_KEY skips the growth job only, with a clear log.
- New `backend/workers/scheduler/src/growthPreview.ts` (+ 12 tests in `growthPreview.test.ts`): `POST /growth/youtube/preview` — {workspaceId, input} + Supabase JWT → {channelId, handle, title, thumbnailUrl, subscribers, totalViews, videoCount} (counts null when YouTube hides them) or {error} with a plain message. Auth is the EXACT `/oauth/youtube/callback` pattern (JWT → /auth/v1/user → workspace_members). Input parsing mirrors the web UI's `parseChannelInput` (@handle, bare handle, youtube.com/@handle, youtube.com/channel/UC…, raw UC… id); resolution via channels.list forHandle/id with YOUTUBE_API_KEY. Route test through the worker's fetch handler included.
- `~/workspace/custom-connectors/custom.cloudflare/bin/deploy_workers.py`: scheduler secrets += YOUTUBE_API_KEY; metrics secrets += YOUTUBE_CLIENT_ID + YOUTUBE_CLIENT_SECRET (all three already in the repo .env; secrets_map already carried them). wrangler.toml header comments updated for both workers.
- Verification: metrics tests 32 passed (18 existing + 14 new), scheduler tests 156 passed (144 existing + 12 new); typecheck clean for metrics, scheduler and providers. No existing Scheduler/AI Writer/Analytics/RSS behaviour touched (RSS worker untouched).
- Deploy (2026-12-05 ~11:25 UTC): `deploy_workers.py social-hub-scheduler social-hub-metrics` — both uploaded + verified by the script (scheduler 328,997 bytes, modified 2026-12-05T11:25:38Z; metrics 192,638 bytes, modified 2026-12-05T11:25:51Z; crons * * * * * / 0 2 * * *; all secrets set incl. the three new ones; workers.dev subdomain enabled). Live check: metrics worker answers GET / with the new message listing POST /run-growth; scheduler answers GET / with its /run message. The POST /growth/youtube/preview live check (and the authenticated POST /run-growth?dry_run=1 read-only check) did NOT complete — the curl to the preview endpoint hung and the approval for that live check timed out unanswered, so it was not retried; the coordinator/user still needs to approve a retry of that live verification.
- Coordinator notes: (1) Contract names unchanged — all 0020 table/column/JSON names used exactly as specified. (2) `BaseProvider` has NO public `credentials` getter — the refreshed credentials are exposed as `currentCredentials`; the code uses that. (3) RSS worker latent bug (see above) — its `createPost` omits `posts.created_by`; worth a fix in a later workstream, not touched here. (4) Live end-to-end check still owed: real Supabase JWT → POST /growth/youtube/preview, and POST /run-growth?dry_run=1 with METRICS_SECRET (read-only) once migration 0020 is applied — until then the growth job will log `tables_missing` and skip.

## 2026-12-05 — v0.2.7: YouTube Growth section on the Dashboard (published release)

- Feature (commits 1b239ba Workstream A, 290db24 Workstream C, 11eda90 Workstream B):
  - Dashboard Growth section — one card per tracked YouTube channel: subscribers, total views, video count, progress bars to 1,000 subscribers and 4,000 watch hours, per-video views + subscribers gained in the last 28 days, and a weekly in-app report (top video, stuck videos, trend vs previous week). Generic tracked-channels list: add any channel by handle, channel URL or channel ID; remove any channel. The two seed channels are মজার ধামাকা (connected, owner vo3bulbul03@gmail.com) and VoiceofDeenDastaan (tracked, owner rafiytauto@gmail.com) — no channel ID/handle/email is hardcoded in the growth code (seeds in migration 0020 only).
  - Owner analytics: `yt-analytics.readonly` added to the YouTube OAuth flow (provider beginOAuth + scheduler exchange + Privacy page scope list EN/BN + Settings re-consent hint). Watch hours + per-video subs gained render only when that channel's owner OAuth with the Analytics scope is connected; otherwise public stats + a plain hint naming the owning Google account. Multi-account OAuth fix: the callback now matches by channel_id — a second channel creates a new social_accounts row instead of overwriting the first.
  - Weekly in-app report: the metrics worker's nightly run stores a weekly snapshot per channel (insert when no snapshot in the last 6 days); the Growth section shows the latest snapshot. NO chat delivery of any kind.
  - New-video promo drafts: the nightly growth job detects unseen uploads per tracked channel and creates ONE draft post per new video (title + watch link + thumbnail media, status 'draft', scheduled_at null — never auto-published) with targets for active facebook/instagram/telegram/x accounts. FB/IG have no accounts (Meta blocked), so no FB/IG targets yet — the UI labels that honestly.
  - Facebook Page card in the Growth section: "not connected", honest reason (Meta app parked on developer phone verification). No fake numbers.
- Version bump to 0.2.7 (commit 2899552, tag v0.2.7): same 29-file list as the 0.2.6 bump, `versionCode` 7 → 8, new 0.2.7 entries in `release/version.json` + `release/changelog.json` (root + web-public copies), `Updates.test.ts` + `update-client.test.ts` latest-release assertions updated.
- Releases: CI run 47515860933 green; Release Android run 47515863090 green; Release Desktop run 47515863148 green (all 3 matrix jobs, no rerun needed). Tag v0.2.7 = commit 2899552. GitHub release https://github.com/bulbulewu/social-hub/releases/tag/v0.2.7 (14 assets, published 2026-12-05T11:45:34Z; extension zip uploaded by hand, same as v0.2.3–v0.2.6).
- Verification (all checked 2026-12-05, NOT trusted from CI logs alone):
  - v0.2.7 APK (8,724,971 bytes, SHA-256 `35403b0e8d39edc8ba7a39d0e5ab1e8a6ff69c91d1e7462e6ccd0789e6fe12a5`): extracted `assets/public/` bundle contains the Supabase host 5× (live mode), `com.socialhub.app://auth/callback` 1×, `YouTube Growth` 1×, `growth` 10×, `tracked_youtube_channels` 3×, `youtube_growth_snapshots` 1×, `yt-analytics.readonly` 5×, `reset-password` 2×, `resetPasswordForEmail` 2×, "পাসওয়ার্ড ভুলে গেছেন" 1×.
  - Signing cert SHA-256 fingerprint is E9:6F:6B:3F:32:43:99:B9:99:EA:19:79:B0:4C:DF:07:3C:17:97:57:A6:A3:62:E6:88:C0:A0:B9:7B:6F:40:50 — identical to v0.2.2–v0.2.6. Verified with the Python APK parser (`~/workspace/.tmp-025/verify_apk.py`).
  - AndroidManifest.xml parsed from the v0.2.7 APK: `versionCode 8`, `versionName 0.2.7`, package `com.socialhub.app`, intent-filter `com.socialhub.app`/`auth`/`/callback` present. versionCode 8 > 7, so it installs OVER v0.2.6 with NO uninstall needed.
  - `latest.json` on the release reports version 0.2.7 with signed entries for all 8 platforms. All 6 download URLs in the version.json map return HTTP 200 with sizes matching the release assets (android 8,724,971; extension 142,524).
  - Extension zip `social-hub-extension-v0.2.7.zip` (142,524 bytes, built locally with all 7 VITE_ vars, Supabase host present 1× in its popup chunk). NOTE: `VITE_GITHUB_REPO` is NOT in the repo `.env` (grep: 0 hits) — the first zip was built without it, which would have made the extension fall back to its bundled (stale) release files for update checks; rebuilt with `VITE_GITHUB_REPO=bulbulewu/social-hub` exported. Always pass the env to the zip command itself.
  - Tests (integration run on merged main): 1143 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`, identical on clean main throughout) — web 221, providers 253, scheduler 156, metrics 32, core 197, ai 71, media 103, api 33, api-watch 8, inbox 31, rss 2, mcp-server 11, update-client 25; typecheck 17/17; web build passes (PWA precache 24 entries). Live web app already serves 0.2.7 (`/release/version.json` → `"latest": "0.2.7"`).
- Drive: `social-hub-v0.2.7-release.apk` (8,724,971 bytes, file ID 1HHb5wx-vS4m-cnFg8RMkn-2dyXC0qDeq) + `social-hub-v0.2.7.zip` source (1,770,543 bytes, file ID 1qqcAdS2sQlIJN5VLYfxMkkoOpVxgvi44) uploaded to "Viral SM Dashboard automation" (15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ) and verified listed.
- Still owed (honest — user steps + checks that cannot be proven headlessly):
  1. **Migration 0020 must be run by the user** in the Supabase dashboard SQL editor (`backend/supabase/migrations/0020_youtube_growth.sql`) — until then the Growth section shows a setup-pending card and the nightly growth job logs `tables_missing` and skips (by design). After applying it, the two seed channels appear; the first nightly metrics run (02:00 UTC) fills the first snapshot + detects new videos.
  2. **Connect VoiceofDeenDastaan**: in the user's browser, signed in to Google as rafiytauto@gmail.com → Social Hub Settings → YouTube → Connect → accept all three permissions (upload videos, read channel, view YouTube Analytics). **Re-connect মজার ধামাকা the same way** (Google as vo3bulbul03@gmail.com) — its existing token predates the Analytics scope, so watch hours stay blank until re-consent. The multi-account fix keeps both connections side by side.
  3. **Google verification scope list changed**: the OAuth flow now requests `yt-analytics.readonly` in addition to `youtube.upload` + `youtube.readonly` (Privacy page updated in-app). The user's verification submission checklist should mention the new scope.
  4. **Live end-to-end checks owed**: POST /growth/youtube/preview with a real Supabase JWT, and POST /run-growth?dry_run=1 with METRICS_SECRET (read-only) once migration 0020 is applied — the earlier live preview check hung and its approval timed out unanswered, so it was not retried.
  5. **RSS worker latent bug** (found by Workstream B, not fixed here): its `createPost` omits `posts.created_by` (NOT NULL, no default) — a live RSS draft insert would violate the constraint. Worth a fix in a later workstream.
  6. **Phone check**: install v0.2.7 over v0.2.6 and confirm the Growth section renders (after migration 0020), plus re-check the v0.2.5 items still owed (Google sign-in returning to the app; Settings no-clipping/no-white-band).

## 2026-12-05 — Post-v0.2.7 follow-ups: Growth auto-link + RSS created_by (no version bump)

Workers + docs only — no web-app client code changed, so **no v0.2.8**: the installed app and web app are unchanged and need no reinstall. Both fixes are server-side (Cloudflare Workers) and live after redeploy.

- FIX 1 — Growth auto-link on YouTube OAuth connect (commit `8798d10`): `backend/workers/scheduler/src/youtubeOAuth.ts` — after the `encrypted_token_ref` PATCH in `runCallback`, a best-effort `linkTrackedYouTubeChannel()` upserts the `tracked_youtube_channels` row for (workspace_id, channel_id): existing row → PATCH `{ social_account_id, source: "connected", title }`; no row → POST the row with `source: "connected"`. Generic for any channel, including re-consent. `owner_account_email` is NEVER written from the JWT: the JWT email is the Social Hub sign-in email (bulbulworka1@gmail.com), not the channel owner's Google account (মজার ধামাকা owner vo3bulbul03@gmail.com; VoiceofDeenDastaan owner rafiytauto@gmail.com), and Google returns no owner email with YouTube-only scopes — the existing value is preserved, NULL on insert. Best-effort: wrapped in try/catch; if the growth tables do not exist yet (migration 0020 not applied) or the upsert fails, it logs and the callback still returns 200 with the token stored. Tests: `youtubeOAuth.test.ts` 20 tests (3 new: new-channel POST, re-consent PATCH preserving owner_account_email, tables-missing still 200).
- FIX 2 — RSS `created_by` latent bug (commit `0767393`, found in the v0.2.7 build): `backend/workers/rss/src/store.ts` — `SupabaseRssStore.createPost` now looks up `workspaces.created_by` for the feed's workspace (same REST pattern as the file) and includes `created_by` in the `posts` insert, the way the metrics growth job does. A workspace with no `created_by` throws a clear error naming the feed and workspace instead of a cryptic NOT NULL violation. Tests: new `backend/workers/rss/src/store.test.ts` (4 tests, mocked fetch); `rss.test.ts` unchanged.
- Docs: `~/workspace/social-hub-google-verification-checklist.md` (outside the repo) updated for the v0.2.7 scope change — scopes are now `youtube.upload` + `youtube.readonly` + `yt-analytics.readonly`, with a paste-ready justification for the new scope; §1a (privacy policy) marked DONE in v0.2.7, §1b (Data Access page must list all three scopes) still needs the owner.
- Closed v0.2.7 owed items: migration 0020 was run by the user in the Supabase dashboard SQL Editor on 2026-12-05 19:07 ("Success. No rows returned"); VoiceofDeenDastaan was connected by the user the same evening (token created 13:32 UTC) — both tracked rows now read `source: "connected"` (verified via REST). Note: at connect time the tracked row did NOT link itself (that is exactly FIX 1); it was linked manually via REST before this fix shipped.
- Verification (merged main, 2026-12-05): scheduler tests 159/159 (10 files), RSS tests 6/6 (2 files), web 221 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`, identical on clean main); typecheck 17/17; web build passes (PWA precache 24 entries).
- Deploy (2026-12-05 ~13:41 UTC): `deploy_workers.py social-hub-scheduler social-hub-rss` — both uploaded + verified by the script (scheduler handlers scheduled+fetch; RSS 105,656 bytes, modified 2026-12-05T13:41:33Z, cron */15 * * * *; all secrets set; workers.dev subdomain enabled). Metrics worker untouched (no redeploy needed).
- Live checks: POST /growth/youtube/preview retried once from the VM — hung again (20 s timeout, empty reply; the VM egress proxy blocks *.workers.dev, same as before) and was NOT forced further, per instructions. End-to-end proof still owed: the auto-link is exercised on the user's next YouTube connect/re-consent — verify the tracked row afterwards via REST; the preview/dry-run growth checks still need a real Supabase JWT.

## 2026-12-05 — Multi-workspace Phase A, Workstream 1 (BACKEND): migration 0021 + server-side limit enforcement + workspace helpers

- Migration `backend/supabase/migrations/0021_workspace_limit_101.sql` (NOT applied — parent applies via Supabase dashboard SQL editor; direct Postgres is blocked from the VM). Additive only, no UPDATE/DELETE of existing rows, no RLS changes, no touch to Test Workspace / connected accounts / demo posts / schedules.
  - `workspaces.description text NOT NULL DEFAULT ''` (new column).
  - Limit trigger `enforce_workspace_limit` (BEFORE INSERT on workspaces, function `public.enforce_workspace_limit`): counts rows with `created_by = NEW.created_by` (per-user advisory lock serialises concurrent inserts); 101st insert succeeds, 102nd raises an exception whose message starts with the literal `workspace_limit_reached`. The number 101 must match `MAX_WORKSPACES` in `apps/web/src/lib/workspaces.ts`.
  - Unique index `workspaces_creator_name_unique_idx` on `(created_by, lower(btrim(name)))` — trimmed, case-insensitive, per creator; Bengali + English names allowed. Wrapped in a DO block: on pre-existing duplicates it logs a NOTICE naming them and continues without the index (migration never aborts).
  - Partial unique index `social_accounts_one_per_platform_idx` on `(workspace_id, provider) WHERE provider <> 'youtube'` — YouTube EXEMPT because Test Workspace already holds two active `youtube` rows (মজার ধামাকা + VoiceofDeenDastaan, v0.2.7 multi-channel, matched by channel in `youtubeOAuth.ts`). Also DO-block guarded. Safe for other providers: `platformOAuth.ts` `storeConnection` PATCHes the existing row in place, never inserts a second one. Note: the index counts rows of any status, so reconnects must keep updating the existing row.
  - Cascade audit: every direct `workspace_id` FK to workspaces across 0001–0020 already declares ON DELETE CASCADE (21 tables: workspace_members, social_accounts, posts, rss_feeds, inbox_messages, automation_rules, automation_runs, inbox_opt_outs, metrics, keyword_monitors, queues, kpi_goals, report_schedules, report_archives, auto_reply_log, bulk_operations, webhook_subscriptions, webhook_deliveries, api_keys, share_links, tracked_youtube_channels) — NO constraint changes were needed. Indirectly covered via parent cascades: post_targets → posts, rss_seen → rss_feeds, queue_items → queues/posts, youtube_oauth_tokens + platform_oauth_tokens → social_accounts, youtube_growth_snapshots + youtube_growth_seen_videos → tracked_youtube_channels. A verification-only DO block in the migration re-checks this at apply time (NOTICE if any direct FK ever lacks CASCADE; changes nothing).
- TypeScript `apps/web/src/lib/workspaces.ts`: `MAX_WORKSPACES = 101` (single source of truth in app code); `normalizeWorkspaceName` (trim + collapse internal whitespace); `validateWorkspaceName` (max 100 chars after normalizing; errors `empty` / `too-long`); `MAX_WORKSPACE_NAME_LENGTH = 100`; `createLiveWorkspace(db, { userId, name, description? })` — insert exactly as before (client UUID, no `.select()` — the 2026-11-30 fix is untouched), then a best-effort separate description update that SWALLOWS all failures (the column only exists after 0021; pre-migration the create still succeeds and the description is dropped). Error union extended: `limit-reached` (trigger message contains `workspace_limit_reached`) and `duplicate-name` (PostgREST 23505 on the name index). `WorkspaceDb` gained an optional `update()` (real Supabase client has it; minimal fakes may omit it) and `code?: string` on the error shape. `apps/web/src/lib/auth.tsx` was NOT changed — it passes only `{ userId, name }` today; the UI workstream wires `description` through.
- Tests: `workspaces.test.ts` 18 tests (was 4) — limit/duplicate error mapping, description update success / skipped when empty / failure-or-throw does not fail the create / works with no `update()` at all, normalize + validate incl. Bengali names and >100 chars. NEW `workspaces.migration.test.ts` — the REAL migration SQL executed against real Postgres in-process via `@electric-sql/pglite` (new devDependency `^0.6.1`, installed with pnpm; `pnpm add -D` updated `package.json` + `pnpm-lock.yaml`): 101st insert succeeds, 102nd raises `workspace_limit_reached`, second user unaffected, trimmed/case-insensitive duplicate name rejected (same name for another creator allowed), duplicate non-YouTube provider rejected, duplicate YouTube allowed (2 rows), description default `''` + updatable, and migration does NOT abort with pre-existing duplicate names/accounts (DO-block path; trigger still lands). PGlite needs minimal stand-ins of the 0001 `workspaces`/`social_accounts` tables because 0001 references `auth.users`, which does not exist in PGlite.
- Verification: targeted tests 23/23 pass (18 unit + 5 migration); full web suite 240 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (verified identical on clean main via `git stash`); `tsc --noEmit` clean; web build passes (PWA precache 24 entries).
- Still owed: apply migration 0021 in the Supabase dashboard SQL editor (parent's step — NOT done by this workstream); UI workstream consumes the contracts (`workspace_limit_reached` message, 23505 + `workspaces_creator_name_unique_idx`, partial-index YouTube exemption, `MAX_WORKSPACES`/`validateWorkspaceName`/`description?` on `createLiveWorkspace`).

## 2026-12-05 — Multi-workspace Phase A, Workstream 2 (UI): switcher count/limit, rename/delete, last-used workspace, empty state

- RLS finding (checked in `backend/supabase/migrations/0001_init.sql`): `workspaces_update_owner` and `workspaces_delete_owner` policies ALREADY exist (owner role required) — rename/delete work for owners with NO new migration. No 0022 migration needed. Cascade re-confirmed: every `workspace_id` FK carries ON DELETE CASCADE (no FK without it found).
- NEW `apps/web/src/lib/workspaceManage.ts` (Workstream 1's `workspaces.ts` untouched): last-used memory in localStorage, key `sh_last_workspace_v1:<userId>` (per-user, so shared browsers don't leak; documented choice: instant, no migration, per-device — a DB preference row would sync across devices but needs a new table + RLS, not worth it for this release); `resolveCurrentWorkspaceId` (keep current → stored last-used if still listed → first; unknown stored id falls back to first); `formatCountLabel` (`{count}`/`{max}` template); `isLastWorkspace` guard; `typedConfirmMatches` (exact, no trim/case folding); `isDuplicateWorkspaceName` (normalized, case-insensitive, excludes self); `renameLiveWorkspace` / `deleteLiveWorkspace` against an injectable db (23505 → `duplicate-name`, other failures incl. RLS → `rename-failed`/`delete-failed`, never a fake success).
- `apps/web/src/lib/auth.tsx`: `createWorkspace(name, description?)` — description now wired through to `createLiveWorkspace`, plus a UI backstop returning `limit-reached` at 101 workspaces (server trigger is the enforcement); new `renameWorkspace(id, name)` (validate → duplicate pre-check → live rename, demo mode via localStorage) and `deleteWorkspace(id)` (last-workspace guard FIRST, demo + live, after deleting the current workspace switches to the first remaining one); `switchWorkspace` only sets state + saves last-used (never signs out, never reloads — pinned by test); load paths (live + demo + demo sign-in) restore the last-used workspace via `resolveCurrentWorkspaceId`.
- `apps/web/src/components/TopBar.tsx`: switcher button shows the count (`N / 101`, imported `MAX_WORKSPACES`, never hardcoded); dropdown header shows the full count label; "+ New workspace" disabled at 101 with the limit text (`Limit reached — 101 workspaces maximum`, i18n); per-workspace ✏️ rename / 🗑️ delete buttons (owner only, stopPropagation so they never also switch); new `RenameWorkspaceModal` (same validation + duplicate handling as create) and `DeleteWorkspaceModal` (must TYPE the exact workspace name; confirm stays disabled on mismatch; last-workspace error shown). Create modal: description field (optional), inline empty/too-long validation, error mapping `duplicate-name` → "a workspace with this name already exists", `limit-reached` → limit message, at-limit belt-and-braces disable.
- `apps/web/src/pages/Dashboard.tsx`: amber banner at the top when the current workspace has 0 connected accounts ("No accounts connected yet in this workspace — connect Facebook, Instagram, YouTube and the others from Settings.", button → Settings). A new workspace starts with no `social_accounts` rows, so it shows this until the first account connects.
- i18n: 20 new `workspace.*` keys + `dashboard.noAccountsTitle/noAccountsBody` in both `bn.ts` and `en.ts` (all UI text via i18n, nothing hardcoded).
- LAST-WORKSPACE DELETE GUARD (deliberate decision, documented in `workspaceManage.ts` + `auth.tsx`): deleting the final workspace is refused with a clear message — the app assumes at least one workspace exists (Dashboard, Settings, connect flows all read `currentWorkspace`), so inventing a "no workspace" state across the whole app was not worth it. Rename it instead, or create a second workspace first and then delete this one.
- Tests: NEW `workspaceManage.test.ts` (21 tests: last-used save/load per-user, restore/fallback, count label, delete guard, typed confirm, duplicate check, live rename/delete incl. 23505 + RLS + missing-method honesty, switch-does-not-sign-out source pin); `TopBar.test.ts` extended (11 tests: count render `1 / 101`, MAX_WORKSPACES import, limit disable, rename/delete actions, create validation + error mapping, delete typed-confirm, bn/en i18n parity). Full web suite: 268 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (verified identical on the clean tree via `git stash`); `tsc --noEmit` clean; web build passes (PWA precache 24 entries).
- NOT touched, per contract: `workspaces.ts` / `workspaces.test.ts`, migration 0021, `Settings.tsx`, any lib data module (posts/queues/inbox/etc.), TikTok keys, Google verification, OAuth deep link, Meta app. No existing data changed — "Test Workspace", connected accounts, demo posts and schedules untouched.
- Still owed (next workstream): isolation audit of page queries + per-workspace Settings. Live hands-on verification of rename/delete against real Supabase RLS still owed (unit-tested against fakes only); migration 0021 still to be applied by the parent via the Supabase dashboard SQL editor.

## 2026-12-05 — Multi-workspace Phase A, Workstream 3 (ISOLATION AUDIT): every page + setting scoped to the current workspace

- Scope: read-only audit of every `.from()` live query and every demo/local store in `apps/web/src`, plus `backend/workers/scheduler/src` connect flows and read-only RLS verification of migrations 0001–0021. Code-only fixes; NO new migration, NO change to any existing data (Test Workspace, connected accounts, demo posts, schedules untouched). Forbidden files untouched: migration 0021, `lib/workspaces.ts` / `workspaces.test.ts`, `components/TopBar.tsx`, `lib/auth.tsx`.
- NEW shared module `apps/web/src/lib/demoStore.ts`: `scopedDemoKey(base, wsId)` → `<base>:<wsId>`, `migrateLegacyDemoKey` (one-time: copy bare legacy key into the owning workspace's scoped key if scoped absent, remove bare key), `readScopedDemo` / `writeScopedDemo` (JSON) and `readScopedRawDemo` / `writeScopedRawDemo` (plain strings — approval "on"/"off" and timezone ids were stored raw, and `JSON.parse("off")` throws, so these two settings need the raw variants). Legacy owner = first demo workspace if one exists, else the workspace open at upgrade time.
- Fixes (11 gaps + 1 found while testing):
  1. `lib/posts.tsx` — demo refresh filtered `!p.workspaceId || p.workspaceId === wsId`, so Phase-1 migrated drafts (workspaceId `""`) showed in EVERY workspace. New pure helpers `assignOrphanDemoPosts` (stamps `""` to the first workspace once, persisted) + `filterDemoPostsForWorkspace` (strict). Approval (`sh_approval_required_v1`) + timezone (`sh_timezone_v1`) were single global keys; now per-workspace scoped keys with one-time legacy migration, defaults approval ON / `Asia/Dhaka`, and a `useEffect [workspaceId]` reload on switch.
  2. `lib/inbox.tsx` — 7 global demo keys (`sh_inbox_threads_v1`, rules, runs, replies, engine, auto-reply log, live opt-in) with no filtering at all. New `loadDemoInboxLists` / `saveDemoInboxLists` / engine-state load/save (scoped + legacy migration; threads re-seed when stored list empty, rules keep an explicitly-emptied list empty). Live-mode saved replies also read the global key — now scoped. `persistDemo` takes `workspaceId`; engine state reloads on workspace change.
  3. `lib/bio.tsx` + `pages/Bio.tsx` — `saveBioPage` overwrote the single `sh_bio_page_v1` key wholesale. Storage is now `Record<workspaceId, BioPage>` under the same key with legacy single-page migration (legacy `""` page claimed by the first loading workspace — claim PERSISTED on load; other workspaces' pages preserved). `Bio.tsx` reloads on workspace switch (was stale `useState` initializer).
  4. `lib/keywordMonitors.ts` (new) + `pages/Analytics.tsx` — monitors were global with hardcoded `workspaceId: "demo"`. New `load/saveKeywordMonitors` (claim/preserve pattern) + `createKeywordMonitorToStore`. Analytics CompetitorsSection + GoalsSection gained `useEffect [workspaceId]` reloads (they had stale `useState` initializers and would have copied the old workspace's goals/competitors into the new one on save). Underlying `competitors.ts` / `kpiGoals.ts` / `mediaLibrary.ts` / branding were already correctly scoped.
  5. `lib/rssFeeds.ts` (new) + `pages/Automations.tsx` — `StoredFeed` had NO workspaceId field; feeds were global. Now stamped per workspace with load/save claim/preserve + `createRssFeedToStore`; page reloads on switch. Seen-map stays keyed by feed id (transitively scoped once ids are unique per workspace).
  6. `lib/shareLinks.ts` + `components/ShareLinksSection.tsx` — demo public dashboard listed every workspace's scheduled posts (`status === "scheduled"` only); now filtered by `workspaceId` (passed through `resolveShareToken`). Demo `revokeShareLink` matched by id only; now scoped by workspaceId.
  7. `lib/reportSchedules.ts` — demo `saveSchedule` update found the row by id only, then overwrote it with the current workspaceId (could steal/move another workspace's schedule). Now finds by id AND workspaceId; throws `Error("not_found")` otherwise.
  8. Usage counts — `packages/core/src/usage.ts` `UsageEntry` gained optional `workspaceId`; `recordUsage(..., workspaceId?)` stamps it; `summarizeUsage(..., workspaceId?)` filters (unattributed legacy entries excluded from scoped summaries). `apps/web/src/lib/usage.ts` gained module-level `setUsageWorkspaceId` / `getUsageWorkspaceId`; recorders accept a `getWorkspaceId` getter. `lib/ai.tsx` `useAi()` sets the usage workspace from `useAuth().currentWorkspace`. `pages/Media.tsx` Pollinations recorder passes the current workspace id. `pages/Settings.tsx` `UsageSection({ workspaceId })` reloads on switch; reset clears only that workspace. (Gemini BYOK key stays user-level by design.)
  9. `backend/workers/scheduler/src/youtubeOAuth.ts` step 5 — token-by-channel reuse looked up `youtube_oauth_tokens` by `channel_id` globally and PATCHed the owning account/token rows. Connecting the same channel in a second workspace would steal/mutate workspace A's rows. Now the owning `social_accounts` row's `workspace_id` is checked first; reuse only on match, otherwise fresh rows are inserted. `linkTrackedYouTubeChannel` was already scoped.
  10. `lib/queues.ts` — new pure `filterDemoQueuesForWorkspace` (strict); `lib/queuesStore.tsx` refresh uses it (was an inline filter).
  11. RAW-STRING BUG (found by the new tests): approval/timezone legacy values are raw strings, so the first scoped implementation (`JSON.parse`) silently fell back to defaults. Fixed with the raw scoped helpers in `demoStore.ts`.
  12. CLAIM-PERSISTENCE BUG (found by the new tests): `loadKeywordMonitors` / `loadRssFeeds` claimed legacy rows in memory only — a workspace switch before any save let the next workspace claim the same rows. Both now PERSIST the claim inside the load (bio already did this correctly).
- Already scoped, no fix needed (verified by reading): Dashboard, Composer, Calendar/Planner, Queues page, Automations rules, Inbox page, Published (all via the scoped stores above); live reads in posts, queues, inbox, connectedAccounts, youtubeGrowth, apiKeys, reportSchedules, shareLinks, webhooks (all `.eq("workspace_id", wsId)`); `platformOAuth.ts` `storeConnection` PATCHes the existing `(workspace_id, provider)` row in place for all 10 platforms + X + TikTok; `platformConnect.ts` OAuth state carries the workspace id; live updates/deletes by id only rely on RLS (verified below). Intentionally global (not changed): theme + language, Gemini BYOK key, avatar key, MCP token hash (per-install), instance branding, demo analytics rows + Growth fixtures (labelled demo/fake, same in every workspace), Studio export handoff, Updates `connectedPlatforms()` demo filler.
- GAP FOUND, NOT FIXED (needs `lib/auth.tsx`, forbidden — Workstream 1–2 owned): demo members (`sh_demo_members_v1`) are global — `loadDemoMembers()` / `saveDemoMembers(list)` are called with no workspace argument and `inviteMember` appends globally in demo mode. Proposed fix: give `loadDemoMembers` / `saveDemoMembers` a workspaceId parameter and store `Record<workspaceId, DemoMember[]>` (same pattern as bio), threading `currentWorkspace.id` through the auth demo paths.
- RLS coverage (read-only verification of migrations 0001–0021): ALL tables have RLS enabled; policies restrict rows to workspace members via `public.is_workspace_member(workspace_id)` / `has_workspace_role(...)` or joins through parent tables (`post_targets` via posts, `queue_items` via queues, `rss_seen` via rss_feeds, snapshots/seen-videos via tracked channels). `youtube_oauth_tokens` + `platform_oauth_tokens` have RLS ON with ZERO policies on purpose — service-role-only, browser never sees token values. Write-only-by-worker tables (`automation_runs`, `metrics`, `report_archives`, `webhook_deliveries`, `auto_reply_log`, `youtube_growth_snapshots`, `youtube_growth_seen_videos`, `rss_seen`) have member-select-only policies, no client write policies — OK by design. **No SQL gap found — no new migration written.** Live RLS behaviour still needs a browser-session check after migration 0021 is applied (parent's step).
- Tests: NEW `apps/web/src/lib/workspaceIsolation.test.ts` (25 tests: demoStore scoping + legacy migration; posts filter/orphan/approval/timezone; bio per-workspace + legacy claim; inbox scoped lists + legacy migration; queues filter; connected-accounts + tracked-channels + snapshots via fake dbs asserting the workspace filter is the FIRST `eq()`; share-link dashboard filter + scoped revoke; report-schedule cross-workspace update refused; monitors/RSS per-workspace + legacy claim persistence; usage summaries + scoped clear) and `lib/usage.test.ts` extended (2 workspace tests). Worker `youtubeOAuth.test.ts` extended (1 new test: same channel in another workspace creates a fresh account row, no PATCH to the old one; re-consent tests pass `accountWorkspaceById`). Caution: test files display redacts the JWT — the real stub token is `good-jwt`; never copy `<redacted>` into code.
- Verification: web suite 295 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`, verified identical on the clean tree via `git stash`); worker suite 160/160 (10 files); `tsc --noEmit` clean for web, worker and core; web build passes (PWA precache 24 entries). No secrets in the diff.
- Still owed: live hands-on verification (parent's browser session after migration 0021 is applied) that RLS actually blocks cross-workspace reads/writes in the live app; the demo-members gap above (needs an `auth.tsx` change); `queuesStore.applyLocal` still drops orphan queues on demo mutation (queues are always created with a workspaceId, so orphans should not exist — noted, not changed).

## 2026-12-05 — Multi-workspace Phase A, coordinator fix: demo members scoped per workspace (closes WS3 gap)

- Gap found by Workstream 3, fixed by the coordinator (commit `fdc2298`): demo members (`sh_demo_members_v1`) were global — `loadDemoMembers()` / `saveDemoMembers(list)` took no workspace argument and `inviteMember` appended globally in demo mode. Now stored as `Record<workspaceId, DemoMember[]>` with a one-time legacy claim (flat list claimed by the first workspace that loads it, same pattern as bio/demo posts, claim persisted on load); `apps/web/src/lib/auth.tsx` threads the current workspace id through the demo init / sign-in / invite paths and reloads members when the current workspace changes (new `useEffect [appMode, currentWorkspaceId]`, demo-only — live mode keeps its own member state via `workspace_members`/RLS). Live-mode member handling is untouched. Tests: `workspaceIsolation.test.ts` +4 (per-workspace invisibility, legacy claim once, replace-only-own-list, empty-id guards) — 29/29 in that file. With this fix, the WS3 "gap found, NOT fixed" item is closed; no isolation gaps remain known.

## 2026-12-05 — Multi-workspace Phase A DONE: version bump to 0.2.8 (code only — NO tag, NO GitHub release yet)

- Feature: 100 more workspaces (101 total per user) — Workstream 1: migration 0021 + server-side trigger + name uniqueness + `MAX_WORKSPACES = 101`; Workstream 2: switcher count/limit, rename/delete, last-used workspace, empty state; Workstream 3: per-workspace isolation audit (11 gaps fixed + YouTube OAuth cross-workspace steal fixed); coordinator: demo-members scoping fix (above). Full per-workstream records are in the three sections directly above.
- Version bump to 0.2.8 (commit to follow this section): same 29-file list as the 0.2.7 bump (`2899552`); Android `versionCode` 8 → 9; new 0.2.8 entries in `release/version.json` + `release/changelog.json` (root + web-public copies, `latest` → `0.2.8`); `Updates.test.ts` + `update-client.test.ts` latest-release assertions updated (note: the update-client `allReleases` expectation now lists both `0.2.8` and `0.2.7` — a blanket version replace drops the old version from that list, which is wrong; the list is cumulative).
- Final verification on merged main (2026-12-05): web suite 299 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`); workers: api 33, api-watch 8, inbox 31, metrics 32, rss 6, scheduler 160, ai 71, core 197, mcp-server 11, media 103 (+1 skipped), providers 253 (+11 skipped), update-client 25 — total 1,229 passed, 3 failed (pre-existing), 12 skipped. Typecheck 17/17. Web build passes (PWA precache 24 entries). PGlite migration tests (workspaces.migration.test.ts, 5 tests) execute the REAL 0021 SQL: 101st insert OK, 102nd raises `workspace_limit_reached`, duplicate names/providers handled, DO-block path does not abort.
- PHASE A DELIVERABLE COMPLETE — what remains (Phase B, parent's steps): (a) apply migration 0021 in the Supabase dashboard SQL editor; (b) live check in a real browser session: create "Test Workspace 2", verify Test Workspace still shows its 8 connected accounts, switch to the new workspace and verify 0 connected accounts, delete the test workspace, verify Test Workspace untouched — also verify rename/delete against live RLS and that live RLS blocks cross-workspace reads/writes; (c) then tag v0.2.8 + GitHub release (APK + Drive + desktop/extension assets) following the v0.2.7 pattern. NO git tag and NO GitHub release were created in Phase A.

## 2026-12-05 — v0.2.8 live bugfix: Rename/Delete workspace hang + Dashboard first-load flash (NO version bump)

- LIVE BUG (found in the parent's live check 2026-12-05 20:23–20:31, device Chrome, signed in as bulbulworka1@gmail.com, live Vercel v0.2.8): Rename workspace and Delete workspace both HUNG — typing the name enabled the button, clicking it disabled the button and the dialog stayed open indefinitely, no error, no success, no change after reload (retried twice each). Create workspace WORKED (counter 1/101 → 2/101, empty state correct). Test Workspace (8 accounts) untouched.
- ROOT CAUSE (proven, not guessed): `lib/workspaceManage.ts` `renameLiveWorkspace` / `deleteLiveWorkspace` extracted the query-builder methods UNBOUND (`const update = db.from("workspaces").update; await update({...}).eq(...)`). The real @supabase/postgrest-js `PostgrestQueryBuilder.update()` / `.delete()` read `this` (they call `this.cloneRequestState()`), so an unbound call throws `TypeError: Cannot read properties of undefined (reading 'cloneRequestState')` inside the async function — the promise REJECTED. `auth.tsx` awaited it, and the TopBar modals only had bare `.then((err) => ...)` with no rejection handler, so `setBusy(false)` never ran: button stayed disabled forever. Verified empirically against the installed postgrest-js 2.119.2 (unbound update/delete throw; bound `.insert()` works — which is why Create worked: `createLiveWorkspace` calls `.insert()` as a method). WHY THE 21 EXISTING TESTS MISSED IT: `FakeManageDb`'s update/delete are arrow-function closures with no `this` dependence, so unbound extraction worked fine against the fake.
- FIX (3 layers, so the hang can never recur from any layer):
  1. `lib/workspaceManage.ts` — `renameLiveWorkspace` / `deleteLiveWorkspace` now call `query.update(...)` / `query.delete()` as METHODS on the object `from()` returns, and wrap everything in try/catch so they NEVER reject (a throw maps to `'rename-failed'` / `'delete-failed'`). The `WorkspaceManageDb` interface documents the unbound-call warning.
  2. `lib/auth.tsx` — `createWorkspace` / `renameWorkspace` / `deleteWorkspace` live calls wrapped in try/catch; they return error strings, never reject (their contract is `Promise<string | null>`).
  3. `components/TopBar.tsx` — Create/Rename/Delete modal submit handlers rewritten from bare `.then()` to async/await with try/finally, so `busy` always clears and an unexpected throw shows the failure message instead of hanging. Same latent hang existed in the Create modal (a network throw in create would have hung it too) — fixed there as well. No UI/layout/label changes; error strings already mapped to existing i18n messages.
- SECOND BUG (same live check): on first Dashboard load the app briefly rendered all-zero counts AND the "No accounts connected yet" banner before live data arrived. FIX: `lib/connectedAccounts.ts` `useConnectedAccounts` now returns `loading` (starts true when Supabase is configured, clears on settle or on load error — never spins forever); `lib/posts.tsx` `PostsState` gains `loading` (starts true in live mode, set in `refresh()` with try/finally); `pages/Dashboard.tsx` shows a loading state (`strings.common.loading`, existing bn/en key) instead of the banner while loading, "…" in the four count cards, and gates the recent-activity empty text + bottom EmptyState on `!loading`. No new i18n keys needed.
- TESTS: NEW regression tests in `workspaceManage.test.ts` (4): a `this`-sensitive class-based fake client mimicking postgrest-js — rename/delete resolve against it, and never reject when the query throws. Verified they FAIL on the pre-fix code (all 4 failed) and PASS after (25/25 in the file). `TopBar.test.ts` +1 pin test (all three modals clear `busy` in a `finally`, no bare `.then((err) =>`); the old create-modal source pin updated to the new awaited call shape. `connectedAccounts.test.ts` +3 pin tests (hook `loading` contract, posts `loading` in refresh finally, Dashboard gating). Full verification on merged main: web suite 307 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`); packages 660 passed + 12 skipped, 0 failed; typecheck 17/17; web build passes (PWA precache 24 entries).
- NOT touched, per contract: migration 0021, the 101 limit/trigger, TikTok keys, Google verification, OAuth deep link, Meta app, `feature/meta-graph-api` branch, Test Workspace and all existing accounts/posts/schedules. No version bump, no tag, no release (v0.2.8, Vercel auto-deploys this fix).
- LEFTOVER LIVE STATE: the empty test workspace "Test Workspace 2" still exists in the live DB (counter 2/101) — NOT deleted by this fix (no direct DB writes from the VM). It must now be deletable through the normal UI delete flow.
- Still owed (parent's steps): live re-check in the user's Chrome after Vercel redeploys — rename a workspace, delete "Test Workspace 2" via the UI, verify Test Workspace untouched and the counter back to 1/101, verify the Dashboard first load shows the loading state (no zero-count/banner flash) — then tag + release v0.2.8.

## 2026-12-05 — v0.2.8: 100 more workspaces (101 total) + rename/delete fix (published release)

- Feature (commits 01958b6 WS1, bdfaa2b WS2, 41e5ed2 WS3, fdc2298 demo-members fix, 9a5faf9 + 42e00e4 version bump, d702637 live bugfix):
  - 101-workspace limit: `MAX_WORKSPACES = 101` (single constant, `apps/web/src/lib/workspaces.ts`); switcher shows the count (`N / 101`); "+ New workspace" disabled at 101 with "Limit reached — 101 workspaces maximum". Server-side enforcement: migration 0021 trigger `enforce_workspace_limit` — 101st insert succeeds, 102nd raises `workspace_limit_reached` (per-user advisory lock serialises concurrent inserts). Names unique per user (trimmed, case-insensitive, `workspaces_creator_name_unique_idx`), Bengali + English allowed; partial unique index `social_accounts_one_per_platform_idx` (YouTube exempt — Test Workspace already holds two active `youtube` rows, matched by channel).
  - Switcher + management: per-workspace ✏️ rename / 🗑️ delete (delete requires typing the exact workspace name; last-workspace delete refused with a clear message); switching never signs out and reloads only that workspace's data; last-used workspace remembered per user in localStorage (`sh_last_workspace_v1:<userId>`); create form has name (required) + optional description; new workspace starts empty (0 accounts, Demo mode) with the "No accounts connected yet" banner.
  - Isolation audit (WS3): 11 gaps fixed + YouTube OAuth cross-workspace steal fixed (token-by-channel reuse now checks the owning row's `workspace_id`); demo posts/inbox/bio/keyword monitors/RSS feeds/share links/report schedules/queues/usage all scoped per workspace with one-time legacy claim/preserve migration; RLS verified on migrations 0001–0021 (all tables RLS-enabled, no SQL gap — no new migration). Demo members scoped per workspace (coordinator fix fdc2298).
- Migration 0021 applied live 2026-12-05 20:22 (parent, Supabase dashboard SQL Editor — "Success. No rows returned" pattern, same as 0020).
- LIVE BUG found + fixed before release: in the parent's live check 2026-12-05 20:23–20:31 (device Chrome, live Vercel), Rename and Delete both HUNG (button disabled forever, dialog stuck) — root cause: `workspaceManage.ts` extracted `update`/`delete` unbound from the postgrest query builder (`this.cloneRequestState()` threw); unit fakes hid it (no `this` dependence). Fix d702637 (3 layers: bound method calls + never-reject wrappers in `workspaceManage.ts`, try/catch in `auth.tsx`, async/await + try/finally in TopBar modals) + Dashboard first-load loading state (no zero-count/banner flash). Regression tests: `workspaceManage.test.ts` 25/25 (4 new, fail on pre-fix code), `TopBar.test.ts` +1 pin, `connectedAccounts.test.ts` +3 pins.
- LIVE RE-CHECK PASSED 2026-12-05 20:41–20:43 (parent, device Chrome, live Vercel): rename works, delete of "Test Workspace 2" works, counter back to 1/101, Test Workspace untouched with its 8 connected accounts.
- Version bump to 0.2.8 (commits 9a5faf9 + 42e00e4, tag v0.2.8 = commit d702637): same 29-file list as the 0.2.7 bump; Android `versionCode` 8 → 9; new 0.2.8 entries in `release/version.json` + `release/changelog.json` (root + web-public copies, `latest` → `0.2.8`); `Updates.test.ts` + `update-client.test.ts` latest-release assertions updated.
- Releases: CI run 47531919163 green (main, d702637); Release Android run 47532585723 green; Release Desktop run 47532585756 green (all 3 matrix jobs, no rerun needed). Tag v0.2.8 = commit d702637. GitHub release https://github.com/bulbulewu/social-hub/releases/tag/v0.2.8 (14 assets, published 2026-12-05T14:51:24Z; extension zip uploaded by hand, same as v0.2.3–v0.2.7).
- Verification (all checked 2026-12-05, NOT trusted from CI logs alone):
  - v0.2.8 APK (8,730,583 bytes, SHA-256 `882f49cd84e8b3771b83dc00de994cbc23156532c3204d8aecaf98fdd4fd182b`): extracted `assets/public/` bundle contains the Supabase host 5× (live mode), `workspaces` 36× (case-insensitive), `101` 46×, `101 workspaces` 2×, `Limit reached` 1×, `No accounts connected yet` 2×, `YouTube Growth` 9×, `reset-password` 5×. (`MAX_WORKSPACES` the identifier is minified away in the production bundle — the user-visible workspace strings are what the bundle carries; the constant exists in source at `apps/web/src/lib/workspaces.ts:29`.)
  - Signing cert SHA-256 fingerprint is E9:6F:6B:3F:32:43:99:B9:99:EA:19:79:B0:4C:DF:07:3C:17:97:57:A6:A3:62:E6:88:C0:A0:B9:7B:6F:40:50 — identical to v0.2.2–v0.2.7. Verified with the Python APK parser (`~/workspace/.tmp-025/verify_apk.py`).
  - AndroidManifest.xml parsed from the v0.2.8 APK: `versionCode 9`, `versionName 0.2.8`, package `com.socialhub.app`, intent-filter `com.socialhub.app`/`auth`/`/callback` present. versionCode 9 > 8, so it installs OVER v0.2.7 with NO uninstall needed.
  - `latest.json` on the release reports version 0.2.8 with signed entries for all 8 platforms. All 6 download URLs in the version.json map return HTTP 200 with sizes matching the release assets (msi 5,353,472; dmg 4,688,365; deb 6,366,682; AppImage 84,625,912; android 8,730,583; extension 142,524).
  - Extension zip `social-hub-extension-v0.2.8.zip` (142,524 bytes, built locally with all 7 VITE_ vars exported to the zip command, Supabase host present 1× in its popup chunk `chunks/popup-C7VFLc1S.js`).
  - Tests (release run on merged main): 1,237 passed + only the 3 known pre-existing `reportSchedules.test.ts` failures (`invalid input syntax for type uuid: "ws-1"`, identical on clean main throughout) — web 307, ai 71, core 197, mcp-server 11, media 103 (+1 skipped), providers 253 (+11 skipped), update-client 25, api 33, api-watch 8, inbox 31, metrics 32, rss 6, scheduler 160; typecheck 17/17; web build passes (PWA precache 24 entries). Live web app already serves 0.2.8 (`/release/version.json` → `"latest": "0.2.8"`).
- Drive: `social-hub-v0.2.8-release.apk` (8,730,583 bytes, file ID 1bvqvVS-E9nj9e6z5T4xQFJiaWj8aWm7o) + `social-hub-v0.2.8.zip` source (1,830,852 bytes, file ID 1oXprUb4lkZ5l7tTE1om_KIJfE5Vpq2Cj) uploaded to "Viral SM Dashboard automation" (15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ) and verified listed. No old Drive file deleted.
- Still owed (honest — user steps + checks that cannot be proven headlessly):
  1. **Phone check**: install v0.2.8 over v0.2.7 and confirm the workspace switcher shows "1 / 101", the Growth section still renders, plus re-check the v0.2.5 items still owed (Google sign-in returning to the app; Settings no-clipping/no-white-band).
  2. **Meta integration (v0.2.9, branch `feature/meta-graph-api`)**: NOT merged, NOT in this release — code only, on its own branch. Do not merge it here.
  3. **No migration 0022**: none was needed — WS2/WS3 found the RLS policies and cascades already in place. Do not apply any 0022 unless a later workstream writes one.

## 2026-12-05 — Meta Graph API integration (Facebook + Instagram) — branch `feature/meta-graph-api`, NOT merged (parent merges as v0.2.9 after workspaces v0.2.8 ships)

Code-complete, mocked tests only. **No Meta app exists** (developer phone verification in progress as of 2026-12-05; no App ID/secret, no Page token, no IG tokens) — **no live Meta call was ever made and no Live state is faked**: until the user supplies the Worker secrets, every Meta status shows Not done and Connect stays disabled. No version bump/tag/release on this branch. Worktree: `~/workspace/social-hub-meta`. Detail records: `docs/meta-providers-PROGRESS.md`, `docs/meta-scheduler-PROGRESS.md`, `docs/meta-web-PROGRESS.md`.

### What was built (all 7 user requirements, as code + mocked tests)
- **Providers** (`packages/providers/src/facebook.ts`, `instagram.ts`): server-token connect mode — FB verifies the Page token via `GET /{page-id}?fields=id,name` (never `/me/accounts`); IG moved to the Instagram Login path (scopes exactly `instagram_business_basic,instagram_business_content_publish,pages_show_list,pages_read_engagement`, authorize host `instagram.com/oauth/authorize`, API host `graph.instagram.com/v26.0`), 3-step container flow unchanged, BUSINESS/CREATOR-only check + Page-link check (`GET /{page-id}?fields=instagram_business_account`). Shared error mapping: Graph code 190 → kind `auth`, exact message `Page token expired — generate a new long-lived token`; HTTP 429 or codes 4/17/32 → kind `rate_limited` with `retryAfterMs` from `Retry-After`. `PublishResult` gains optional `url` (FB post URL; IG permalink best-effort). `ProviderCredentials` gains optional `pageId` (base.ts, one line).
- **Scheduler** (`backend/workers/scheduler/src/meta.ts` [new], `index.ts`, `scheduler.ts`, `supabaseStore.ts`): Env gains six optional `META_*` fields; `POST /meta/status|connect|test-post|live` (JWT → `/auth/v1/user` → workspace membership, same pattern as growth preview). Status returns booleans only (appId/appSecret/pageId/pageToken/igUserId/igToken + per-token validity via one cheap GET each + per-platform ready/liveVerified/liveEnabled). Connect verifies the Page/IG account and upserts only the `social_accounts` row (no `platform_oauth_tokens` row — tokens live only in Worker env). Test post publishes a labelled `🧪 Social Hub test post — please ignore. <timestamp>` (FB text via `/feed`; IG via the container flow with the app icon as image) — on success only, sets `live_verified` + creates the published posts/post_targets rows (labels `["Voice of Deen Dastaan","test"]`); on failure returns the exact error and writes nothing. Live toggle: OFF anytime, ON only with a verified row. `buildRegistry` registers the Meta provider from env secrets when FB/IG targets are due (YouTube + CONNECT_PLATFORMS paths untouched). **Meta-only rate-limit rule**: a rate-limited FB/IG target breaks immediately, stays PENDING (no `markFailed`), reported `skipped` — kept in the queue (claim lock goes stale after 10 min, then a later run reclaims it). `markPublished` gains optional `url` → `post_targets.external_url`.
- **Migration `0022_meta_graph_api.sql`** (NOT applied — parent applies via the SQL Editor after 0021): `posts.labels text[] NOT NULL DEFAULT '{}'`, `post_targets.external_url text NULL`, `platform_live_status` table (workspace_id, platform CHECK facebook/instagram, live_verified, verified_at, test_post_id, live_enabled default true, UNIQUE(workspace_id, platform)), RLS members-SELECT only, no client writes. Additive only.
- **Deploy script** (`~/workspace/custom-connectors/custom.cloudflare/bin/deploy_workers.py`, outside the repo, uncommitted by nature): scheduler secrets list gains the six `META_*` names; missing Meta secrets are skipped with a report, never fail the deploy, never write an empty value. **Deploy NOT run.**
- **Web UI** (`apps/web/src/lib/metaStatus.ts` [new], `Settings.tsx`, `Composer.tsx`, `posts.tsx`, `publishedUrl.ts`, i18n bn+en): "Meta setup" panel with checklist (a) create your own Meta app, (b) request `pages_manage_posts` + `instagram_business_content_publish` + App Review, (c) Worker secrets — each Done/Not done from status booleans (item (b) Done = both tokens valid, the only observable proof). Meta branch on the FB/IG Settings cards: per-secret green/red dots (names only), Connect enabled only when that platform's secrets exist (else the exact missing items are named), Demo/Live switch (effective Live = ready && liveVerified && liveEnabled; ON disabled unless verified), Settings-only "Send test post" (success shows the real post id + link; not ready reports `setup incomplete — missing: …`; never a fake success), token-expired text when the Worker reports an invalid token. Composer: per-selected-platform Live/Demo note for FB/IG + the Instagram note "Links are not clickable in Instagram captions — put the YouTube link in the Story link sticker or in bio." New posts get labels `["Voice of Deen Dastaan"]` (existing posts untouched). Published list: FB → `https://www.facebook.com/{externalId}`, IG → stored `external_url` only, never fabricated.

### Verification (coordinator re-ran everything on the merged branch, 2026-12-05)
- Typecheck **17/17**. Web build passes (PWA precache 24 entries). Scheduler worker bundles locally via esbuild (369,924 bytes, `/meta/*` routes + `platform_live_status` present); no deploy run.
- Tests, **1,205 passed, 12 skipped, 0 failed**: providers 272 passed | 11 skipped (21 files; facebook.test.ts 21, instagram.test.ts 19), scheduler 183 passed (11 files; meta.test.ts 23 incl. real providers over mocked HTTP transport), web 233 passed, 0 failed (33 files; metaStatus 21, publishedUrl 8, labels-on-create 3), core 197, ai 71, media 103 | 1 skipped, rss 6, metrics 32, inbox 31, api 33, api-watch 8, mcp-server 11, update-client 25. The 3 known pre-existing `reportSchedules` failures did NOT reappear (3/3 pass). One pre-existing environment error only: `nativeAuth.test.ts` forks-worker failure (jsdom/canvas native binding missing in this VM) — verified pre-existing on the clean tree; it makes `pnpm -r test` exit non-zero with 0 test failures.
- Cross-workstream contract check: the web client was verified against the real scheduler handlers (one real mismatch found + fixed: test-post `url` is optional — Instagram's permalink is best-effort). No version files changed; no workspaces code touched; no existing account/platform behaviour changed (YouTube, TikTok, X, Bluesky, Telegram, Tumblr, Mastodon, Vimeo untouched).

### Known limitations / decisions to confirm
- **DMs**: `sendDirectMessage` still targets `graph.facebook.com` and needs `instagram_manage_messages` / `instagram_business_manage_messages`, which is NOT in the new IG scope list — DMs will fail with an Instagram Login token until that scope is added. Unchanged and still tested; needs a scope decision later.
- **Page-link check uses the same single `accessToken`** for the `graph.facebook.com` Page lookup and the `graph.instagram.com` IG lookup — the Worker must supply a token valid for both, or a future `pageAccessToken` field is needed.
- **IG 190 message reuses the Facebook wording verbatim** (`Page token expired — generate a new long-lived token`); consider an IG-specific wording later.
- **`pages_show_list,pages_read_engagement` in the IG Login scope list** are Facebook permissions, included verbatim per the user's spec; whether Instagram's authorize endpoint accepts them is unverified (live check impossible without an app).
- **Checklist item (b)** Done = both tokens valid (no App Review status field exists in the `/meta/status` contract).
- Test-post button stays clickable when not ready (a disabled button cannot report the missing items); the Worker enforces setup-incomplete server-side too.

### Still owed (parent / user — NOT on this branch)
1. **Apply migration 0022** in the Supabase dashboard SQL Editor, after 0021 (workspaces). Until then the Meta endpoints fail on the missing tables (by design, with a clear error).
2. **User unblocks Meta**: finish developer phone verification → create the Meta app → add products/permissions → submit App Review for `pages_manage_posts` + `instagram_business_content_publish` → put `META_APP_ID`, `META_APP_SECRET`, `META_PAGE_ID`, `META_PAGE_ACCESS_TOKEN`, `META_IG_USER_ID`, `META_IG_ACCESS_TOKEN` in `.env` (Worker secrets) → parent redeploys the scheduler → Settings → Connect each platform → "Send test post" → Live.
3. **Live verification** (impossible until step 2): status → Connect → test post → Go live, hands-on in the user's Chrome; real FB post id + IG media id/permalink; token-expired + rate-limit behaviour against the real Graph API.
4. Parent merges this branch as v0.2.9 after workspaces v0.2.8 ships (version bump/tag/release + APK at merge time, not here).

## 2026-12-11 — v0.2.9: Meta Graph API merged to main (published release)

Merge `feature/meta-graph-api` → main as v0.2.9 (tag `v0.2.9` = commit `c6ba253`; main tip after the release merge is `ed508a7`, which additionally merges the api-watch bot commits — tag stays on the release commit, same as v0.2.8). **Facebook/Instagram are NOT Live in this release**: no Meta app secrets exist yet, so Settings shows Meta setup Not done and Connect stays disabled. Migration 0022 is NOT applied.

- Merge commit `84787c4` "Merge branch 'feature/meta-graph-api'." Merge base `d58eeee`; main-only commits since the base were the workspace Phase A commits (`01958b6`–`fe652c7`). Branch diff 29 files, 4,589 insertions. Conflicts resolved by hand: `apps/web/src/lib/posts.tsx` (kept HEAD's workspace helpers AND the branch's `NEW_POST_LABELS` + `buildPostInsertRow`; a shared trailing `}` had to be restored after git dropped `loadTimezoneFor`'s closing brace — vitest parse error proved it) and `docs/PROGRESS.md` (v0.2.8 record first, then the Meta record).
- Fail-soft for unapplied migration 0022, commit `1e3e328` (supersedes the branch record's "endpoints fail on the missing tables"): (1) web `createPost` retries the insert without `posts.labels` when PostgREST reports the missing column (`PGRST204` / "Could not find" + `'labels'`) — other errors are never retried; (2) scheduler `getLiveStatus` returns `null` instead of throwing when `platform_live_status` is missing, so `/meta/status` still returns its readiness booleans; (3) scheduler `markPublished` retries once without `post_targets.external_url` when the column is missing, so a successful publish is still recorded (WordPress/Blogger already return a URL today). `loadLivePosts` (`select("*")`) and the web `metaStatus.ts` client already failed soft. Tests added: `posts.test.ts` +4, `meta.test.ts` +2 (real `SupabaseMetaStore` over a 404ing fetch), `supabaseStore.test.ts` +3.
- Typecheck fix found by the full run (commit `c6ba253`, part of the bump): `posts.tsx` `supabase` possibly null inside the insert callback — captured the narrowed client as `const db = supabase` before the callback.
- Version bump to 0.2.9 (commit `c6ba253`, same 29-file list as the 0.2.8 bump `9a5faf9`); Android `versionCode` 9 → 10; new 0.2.9 entries in `release/version.json` + `release/changelog.json` (root + web-public copies, `latest` → `0.2.9`, honest wording: Meta code ready, setup Not done until secrets exist, app keeps working without migration 0022); `Updates.test.ts` + `update-client.test.ts` latest-release assertions updated (cumulative `allReleases` list now `0.2.9` + `0.2.8` + …).
- Verification (clean worktree `/tmp/sh-v029` at the release commit, because the shared tree was being edited concurrently by two other agents — see below): typecheck **17/17**; full suite **1,301 passed, 12 skipped, 0 failed** (mcp-server 11, api 33, ai 71, update-client 25, api-watch 8, providers 272 | 11 skipped, media 103 | 1 skipped, core 197, rss 6, inbox 31, metrics 32, scheduler 189, web 323). The 3 known pre-existing `reportSchedules` failures did NOT reappear in the clean run (3/3 pass — they are pglite/demo-mode flakes). `pnpm -r test` still exits 1 only because of the pre-existing `nativeAuth.test.ts` forks-worker environment error (jsdom/canvas native binding missing in this VM), 0 test failures. Web production build passes (dist `version.json` latest 0.2.9); extension build passes (manifest 0.2.9).
- Releases: CI run 48800020986 green; Release Android run 48799850754 green; Release Desktop run 48799850831 green (all 3 matrix jobs). Tag `v0.2.9` = commit `c6ba253`. GitHub release https://github.com/bulbulewu/social-hub/releases/tag/v0.2.9 (14 assets, extension zip uploaded by hand, same as v0.2.3–v0.2.8).
- APK verified from the release (8,735,275 bytes, SHA-256 `bcf0db9839eaa58ca1abb67aa8082e41b235afb7176285c64698eb017da8093f`): binary `AndroidManifest.xml` parsed — package `com.socialhub.app`, `versionCode 10`, `versionName 0.2.9`; APK Signature Scheme v2 certificate SHA-256 fingerprint `E9:6F:6B:3F:32:43:99:B9:99:EA:19:79:B0:4C:DF:07:3C:17:97:57:A6:A3:62:E6:88:C0:A0:B9:7B:6F:40:50` — identical to v0.2.8 (same release key, subject C=BD, O=Social Hub, CN=Bulbul Ahmed); bundle contains the Supabase host (`tgygecjtzbbjakuleffv`) and `assets/public/release/version.json` latest `0.2.9`. Installs over v0.2.8 (versionCode 10 > 9).
- Extension zip `social-hub-extension-v0.2.9.zip` (144,182 bytes, built in the clean worktree with all 7 `VITE_` vars from `.env`, Supabase host present in the popup chunk, manifest 0.2.9).
- Drive: `social-hub-v0.2.9-release.apk` (8,735,275 bytes, file ID `1LZ9EEOjXObNYPeR8c1-IY8T0qTr0tHfO`) + `social-hub-v0.2.9.zip` source (1,866,524 bytes, file ID `1LouivouUHMGcF0TIJShr5NhWMSVaDmwF`) uploaded to "Viral SM Dashboard automation" (15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ) and verified listed. No old Drive file deleted.
- Scheduler deployed 2026-12-11 ~14:27 UTC from the clean worktree (`SOCIAL_HUB_REPO=/tmp/sh-v029`, scheduler only): bundle 370,581 bytes, cron `* * * * *`, all 12 existing secrets set, **all six `META_*` secrets skipped with a report (not set — no Meta app exists yet), deploy did not fail**. Live probe: `POST /meta/status` without a workspaceId returns 400 `workspaceId is required`; with a workspaceId but no Bearer token returns `invalid session — sign in again` (expected auth gate) — the `/meta/*` routes are live.
- NOT touched, per contract: migration 0022 (not applied), Test Workspace and all existing accounts/demo posts/schedules, `backend/workers/metrics` (separate agent's snapshots fix lives on branch `fix/metrics-snapshots`, commit `f1c67ca`, not merged). No secrets in code, commits, or chat; `.env` never committed.

### Concurrency note (2026-12-11, for the parent)
Two other agents edited the shared tree `~/workspace/social-hub` while this merge/release ran: a Blogger workstream (branch `feature/blogger`, new `packages/providers/src/blogger.ts` + `blogger.test.ts`, `blogger` added to `PlatformId`/`PLATFORM_IDS` — 18th platform — plus edits to providers `access/base/fixtures/index/metrics/mock/registry/types` and scheduler `platformOAuth.ts`) and a metrics-snapshots workstream (branch `fix/metrics-snapshots`, edits to `backend/workers/metrics`, scheduler `index.ts`, providers tests, web i18n). Both switch the tree's checked-out branch (the bump commit first landed on `feature/blogger` as `9102162` and was cherry-picked onto main as `c6ba253`; the origin/main merge first landed on `fix/metrics-snapshots` as `ed508a7` and was fast-forwarded onto main). Their uncommitted work was left untouched throughout. Consequence: a full test/typecheck run in the shared tree was polluted (providers `metrics.test.ts` failed on `PLATFORM_IDS` length 18 vs 17; `fixtures.ts`/`Settings.tsx` type errors from the missing `blogger` record entries) — all verification numbers above come from the clean worktree `/tmp/sh-v029` instead. The shared tree still holds their uncommitted work; do not run a release from it until they commit.

### Still owed (parent / user)
1. **Apply migration 0022** (`backend/supabase/migrations/0022_meta_graph_api.sql`) in the Supabase dashboard SQL Editor — adds `posts.labels`, `post_targets.external_url`, `platform_live_status`. The app works without it (fail-soft above), but labels, stored post URLs, and Live verification need it.
2. **User unblocks Meta** (own Chrome — the user's manual session reaches the Apps list; automation is gated): the Meta app "Mojar Dhamaka Social Hub" (App ID 1510869784245671) exists; still owed are the App secret, Page long-lived token, and IG user ID/token. Then put the six `META_*` values in Worker secrets, redeploy the scheduler, apply migration 0022, Settings → Connect each platform → "Send test post" → Live.
3. **Live verification** (impossible until step 2): status → Connect → test post → Go live in the user's Chrome; real FB post id + IG media id/permalink; token-expired + rate-limit behaviour against the real Graph API. Note the live `/meta/status` endpoint requires a signed-in Supabase JWT — verify the Settings panel shows "Not done" in the browser.
4. **User installs v0.2.9 on the phone** (Drive APK above, installs over v0.2.8): confirm switcher "1 / 101", Growth section renders, Google sign-in returns to the app, Settings no left-clipping/no white band.
5. Metrics-snapshots fix (`fix/metrics-snapshots`, commit `f1c67ca`) is a separate agent's work — merge/redeploy is that workstream's call, not this release's.

## Blogger — 18th platform (branch `feature/blogger`, 2026-12-11)

- **What it is:** Blogger becomes a real, connectable Social Hub platform — the 18th — publishing text posts (with images) to the user's own Blogger blog via the official Blogger API v3. Built from scratch: v0.2.8 had NO Blogger platform anywhere (Settings showed 17 platforms, Composer/AI Studio had no Blogger option); only the article-shaped `BloggerProvider` in `packages/providers/src/blog.ts` existed (Composer draft → WordPress/Blogger/Medium, used by the Bio page) — that class is untouched.
- **Provider** (`packages/providers/src/blogger.ts` [new], `BloggerSocialProvider`): base `https://www.googleapis.com/blogger/v3`; `POST /blogs/{blogId}/posts?isDraft=false` with `{title, content}` → `{id, url}`; `GET /users/self/blogs` at connect discovers the first blog (configurable `blogId` in credentials skips discovery at publish time). Title convention like YouTube: the post's first line is the title, the rest is the content as simple HTML (`<p>` blocks, `<br>` line breaks); attached images embedded as `<img>` tags. Video attachments refused (validation error — Blogger posts cannot carry video). Text guarded at 5,000 characters in the Composer (the API documents no per-post text limit). Token refresh via the Google `refresh_token` grant (`https://oauth2.googleapis.com/token`, form-encoded, client_id + client_secret); `invalid_grant`/`invalid_client` map to 401. `getMetrics()` returns honest zeros — Blogger API v3 has no per-post metrics endpoint (page views are blog-level only). Demo mode answers from new `bloggerRules()` fixtures (`packages/providers/src/fixtures.ts`). Registered in `createRealRegistry()` (now 18 adapters); `PROVIDER_ACCESS.blogger` = free, scope `https://www.googleapis.com/auth/blogger`; `metrics.ts` `NOT_AVAILABLE.blogger` with the honest note; `mock.ts` capabilities `{text: true, image: true, video: false, carousel: false, schedulingNative: false}`; `PLATFORM_IDS`/`PLATFORM_NAMES`/`PLATFORM_LIMITS` extended (limit 5,000, note "post"). `docs/API_NOTES.md` gains a Blogger section (official docs fetched 2026-12-11).
- **Scheduler OAuth** (`backend/workers/scheduler/src/platformOAuth.ts`): `OAUTH_PLATFORMS` + `CONNECT_PLATFORMS` gain `blogger` (now 13 connect platforms); `exchangeBlogger` exchanges the code at the Google token endpoint, requires a refresh token (adapter requests `access_type=offline` + `prompt=consent`), verifies via `GET /users/self/blogs` — 400 `no_blogger_blog` when the Google account has no blog — and stores `{blogId}` in `extra`. **Reuses the shared Google OAuth client (`YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET`)** — no `BLOGGER_*` secrets exist; `requireOAuthSecrets` blogger case reads the YouTube pair; `buildProvider` constructs `BloggerSocialProvider` with the stored blog id. **No migration needed** — tokens live in `platform_oauth_tokens` (migration 0009, plain-text `provider`). No deploy change — `deploy_workers.py` already ships the `YOUTUBE_*` scheduler secrets. Scheduler `index.ts` header comment updated (11-platform connect, Blogger reuses the YouTube client).
- **Web** (`apps/web/src/lib/platformConnect.ts`, `demo.ts`, `Composer.tsx`, i18n bn+en): `OAUTH_PLATFORMS`/`CONNECT_PLATFORMS` gain `blogger`; `OAUTH_CLIENT_ID_ENV.blogger = "VITE_YOUTUBE_CLIENT_ID"` (public client id, no new Vercel var); `oauthProviderFor` blogger case returns `BloggerSocialProvider`. Settings renders the Blogger card automatically (`PLATFORM_IDS.map` + `PROVIDER_ACCESS` + `providers.steps.blogger` in bn+en — free, enable Blogger API v3, add the redirect URI, sign in with Google, first line = title). `DEMO_PLATFORMS` + labels gain blogger, so the Composer/Automations/Queues platform list includes it. Composer shows a title hint when Blogger is selected (`composer.bloggerTitleHint`, bn+en). Landing title becomes "18 platforms + blogs" (`platformsTitle` bn+en). The generic `/auth/blogger/callback` page needs no new code (the shared OAuth callback page derives the platform from the path; redirect URI `https://social-hub-murex-psi.vercel.app/auth/blogger/callback`).
- **Count updates (18 everywhere):** `metrics.test.ts` (18 platforms), `phase9.test.ts` listening (6 official + 11 not_available + Reddit never — blogger is `not_available`, no keyword-search endpoint), `x-linkedin-tiktok.test.ts` + 11 provider test files (full registry list now ends `…, "woocommerce", "blogger"`), `metrics` worker test (targets 18, unavailable 7 incl. blogger, no snapshot for blogger), `api-watch` config.json + test (17 sources, 18 platforms — new `blogger-api` source: Blogger API v3 docs), `mcp-server` `MCP_PLATFORMS` (18 minus Reddit) + create-draft description, plus the 17→18 comments in `metrics.ts`, `listening.ts`, `metrics` worker `index.ts`/`metrics.ts`, `Analytics.tsx`, i18n en. Deliberately NOT extended: `LAYOUT_PLATFORM_IDS` (AI layout image sizes — Blogger is a text blog, not a design canvas) and `live-connect.test.ts` `LIVE_PLATFORMS` (env-driven live options — Blogger needs no separate env vars).
- **Verification (2026-12-11, on this branch):** full suite — providers 288 passed | 11 skipped, core 197, ai 71, media 103 | 1 skipped, mcp-server 11, update-client 25, api 33, api-watch 8, inbox 31, rss 6, metrics 32, scheduler 192, web 341 passed + **3 failed (only the known pre-existing `reportSchedules.test.ts` `invalid input syntax for type uuid: "ws-1"` failures, identical on clean main)**. New tests: `blogger.test.ts` 16 (title split, HTML escaping, authorize URL incl. scope/offline/consent, connect discovery, publish body + `isDraft=false`, image embed, video/empty refusal, configured blog id, token refresh grant, zero metrics, demo fixtures, registry + access), scheduler `platformOAuth.test.ts` 52 (blogger callback exchange + stored blog id, no-blog refusal, missing-secret refusal, coverage case; Google token stub now splits Blogger vs Google Business by client id / redirect_uri). Typecheck **17/17**. Web production build passes (PWA precache 24 entries). No version bump/tag/release on this branch; not merged to main.
- **Still owed (parent / user — Google Cloud Console, NOT on this branch):**
  1. **Enable Blogger API v3** in Google Cloud project `gen-lang-client-0568606183` (owner `vo3bulbul03@gmail.com`): APIs & Services → Library → search "Blogger API" → Enable.
  2. **Add the redirect URI** `https://social-hub-murex-psi.vercel.app/auth/blogger/callback` to the existing OAuth client (the same one YouTube uses — APIs & Services → Credentials → OAuth 2.0 Client IDs → the Web client): Authorized redirect URIs → Add URI → Save. No new OAuth client, no new `.env` values, no new Vercel var, no Worker redeploy, no migration.
  3. **Live verification** (impossible until steps 1–2): Settings → Blogger → Connect (Google sign-in as `bulbulworka1@gmail.com`, accept the Blogger permission) → the existing blog "মজার ধামাকা" (https://mojar-dhamaka.blogspot.com/, id `1449555590143897670`) should appear as the connected account → publish one scheduled post from the Composer and check the real post URL on blogspot; token-expiry refresh after an hour.

## 2026-12-12 — Growth snapshot fix + Blogger merged to main and deployed (no version bump)

User approved 2026-12-12 18:43 Asia/Dhaka ("হ্যাঁ, মার্জ + deploy করো"): merge both finished branches → resolve the doc conflict → full tests → deploy only if tests pass. No version bump, no tag/release, no Blogger test post (separate approval). Done in a fresh clean worktree (`/tmp/sh-merge`) from `origin/main` `86040ce` (main had moved since v0.2.9 only by api-watch bot status-JSON commits); the shared tree was not touched.

- Merge `fix/metrics-snapshots` (`f1c67ca`) → merge commit `927f8ac`, no conflicts (metrics `growth.ts` + `growth.test.ts` only).
- Merge `feature/blogger` (`2c07353`) → merge commit `22ccff2`. Exactly one conflict, `docs/PROGRESS.md` at the file tail: kept BOTH records (v0.2.9 release record first, then the Blogger branch record), removed only the conflict markers. All code auto-merged.
- Verification (clean worktree): full suite **1,328 passed, 12 skipped, 0 failed** (api 33, mcp-server 11, ai 71, update-client 25, api-watch 8, providers 288 | 11 skipped, media 103 | 1 skipped, core 197, rss 6, inbox 31, metrics 38, scheduler 192, web 325). `pnpm -r test` exits 1 only from the known pre-existing `nativeAuth.test.ts` forks-worker environment error (missing canvas native binding); the 3 known `reportSchedules` failures did not appear. Note: the Blogger branch record's "web 341 + 3" was counted in the contaminated shared tree — `apps/web` is byte-identical between the branch tip and merged main, and the clean count is web 325. Typecheck **17/17**. Web production build passes (PWA precache 24 entries).
- Pushed `86040ce..22ccff2` to `origin/main`. Vercel auto-deploy verified live: `https://social-hub-murex-psi.vercel.app` serves 200, `/release/version.json` latest still `0.2.9` (no bump, by design), and the served JS bundle contains the Blogger code ("18 platforms + blogs", `auth/blogger/callback`) — the Blogger card is now in Settings.
- Workers redeployed from the merged worktree (`SOCIAL_HUB_REPO=/tmp/sh-merge`): **scheduler** bundle 380,918 bytes, cron `* * * * *`, 12 secrets set, all six `META_*` skipped with a report (absent from `.env` — dashboard-set Meta secrets untouched); **metrics** bundle 195,967 bytes, cron `0 2 * * *`, 6 secrets set. Both verified via the Cloudflare API.
- Still owed: Blogger Connect in Settings (Google sign-in as `bulbulworka1@gmail.com`; blog `1449555590143897670`) + a test post only with separate user approval; Growth snapshot verification after tonight's 02:00 UTC metrics run (Voice of Deen Dastaan snapshot + watch-hours/subs fields should populate now that the fix is deployed and the YouTube Analytics API is enabled); duplicate tracked-channel row and 59 promo-draft cleanup decisions still with the user.

## 2026-12-12 — Instagram adapted to Unified Login system-user token (graph.facebook.com), scheduler redeployed

Meta no longer offers "API setup with Instagram login" for newer apps (verified live 2026-12-12): the app "Mojar Dhamaka Social Hub" (1510869784245671) issued a Unified-login Business Integration System User Access Token (SUAT, never expires) for @mojar_dhamaka_bd (IG ID 17841418998815831) with `instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_messages` (+ ads perms) — no `instagram_business_*` scopes. The code still validated/published via `graph.instagram.com` (Instagram Login design), which this token cannot use. Adapted per Meta's official Unified Login migration + permissions docs (updated Oct 2026: API host `graph.facebook.com`, permission family `instagram_*`, explicit IG professional account id as the request object) and the Content Publishing guide (identical container → `status_code` poll → `media_publish` flow on both hosts). Done in a fresh clean worktree (`/tmp/sh-ig-unified`) from `origin/main` `a4b03af`; the shared tree was not touched. Commit `af3d925`, pushed to `origin/main`. No version bump, no tag/release, no test post (separate approval).

- **Provider** (`packages/providers/src/instagram.ts`): `INSTAGRAM_GRAPH_HOST` is now `graph.facebook.com` (alias of `GRAPH_HOST`) — container create/status/publish, permalink, metrics, and account verification all move hosts; flow, 190 → token-expired mapping, and rate-limit behaviour unchanged. The IG User node on this host has **no `account_type` field** (Instagram Login only), so the lookup is `GET /{ig-user-id}?fields=id,username` and the BUSINESS/CREATOR check is gone — professional status is proven by the Page-link check (only a Business/Creator account appears as a Page's `instagram_business_account`). The Page-link check now uses `credentials.pageAccessToken` when supplied (new optional field in `base.ts`): the SUAT carries no `pages_*` permission, so reading the Page node needs the Page token. `beginOAuth` returns null (Instagram Login authorize flow retired; Unified onboarding needs a dashboard `config_id` this deployment does not use — connect is via Worker secrets), and there is no `/me` discovery: a missing IG user id fails clearly naming `META_IG_USER_ID`.
- **Scheduler** (`backend/workers/scheduler/src/meta.ts`): `/meta/status` IG token validation and `fetchIgAccount` move to `graph.facebook.com` (`fields=id,username`); the `not_professional` connect branch is removed (a personal/unlinked account now fails the Page-link check as `not_linked`); `registerMetaPlatform` passes `META_PAGE_ACCESS_TOKEN` through as `pageAccessToken` for the provider's Page-link check. Route comment in `index.ts` updated.
- **Web text**: Settings Meta checklist (i18n bn+en) and `PROVIDER_ACCESS.instagram` scopes now name `instagram_content_publish` / `instagram_basic` instead of the retired `instagram_business_*` names; `metaStatus.ts` comment updated. No UI layout change. `docs/API_NOTES.md` Instagram section updated to the Unified Login reality.
- **Verification (clean worktree):** full suite **1,326 passed, 12 skipped, 0 failed** (api 33, mcp-server 11, ai 71, update-client 25, api-watch 8, providers 287 | 11 skipped, media 103 | 1 skipped, core 197, rss 6, inbox 31, metrics 38, scheduler 191, web 325). Net −2 vs the 1,328 merge run: the CREATOR/PERSONAL account_type tests and the `not_professional` test are removed, a missing-IG-user-id test is added. `pnpm -r test` exits 1 only from the known pre-existing `nativeAuth.test.ts` canvas environment error. Typecheck **17/17**. Web production build passes (PWA precache 24 entries). Tests assert IG validation + container flow hit `graph.facebook.com` only (never `graph.instagram.com`, no `account_type` field) and that the Page-link check sends the Page token.
- **Deploy:** scheduler only, from the worktree (`SOCIAL_HUB_REPO=/tmp/sh-ig-unified`, `SOCIAL_HUB_DOTENV=~/workspace/social-hub/.env`): bundle 380,151 bytes, uploaded 2026-12-12T14:36:23Z, cron `* * * * *`, 12 secrets set, all six `META_*` reported "secret absent (skipped — not set)" — dashboard-set Meta secrets (incl. the SUAT in `META_IG_ACCESS_TOKEN`) untouched. Bundle verified: 0× `graph.instagram.com`, 0× `instagram_business_content_publish`. Web app auto-deploys from `main` on Vercel (checklist text change only).
- **Still owed / unverified:** live token validation via the Settings Meta panel (IG token valid dot + Connect) — the first real Graph call with the SUAT; migration 0022; test posts only with separate user approval; App Review for `pages_manage_posts` + `instagram_content_publish`. Whether `instagram_basic` alone would have read the Page's `instagram_business_account` is moot now (Page token is used), but the SUAT's publish path itself is unproven until the approved test post returns a real media id.

## 2026-12-12 — Fix: Instagram Connect "Illegal invocation" (unbound global fetch), scheduler redeployed

Live bug found 2026-12-12 21:21 Asia/Dhaka from Workers Logs: `POST /meta/connect` (instagram) threw "Illegal invocation: function called with incorrect `this` reference", surfacing as the generic "Meta connect failed — try again". Root cause in `backend/workers/scheduler/src/meta.ts`: `resolveDeps` stored the global `fetch` unbound (`deps.fetchImpl ?? fetch`) and the Instagram Page-link check called it as a method (`await d.fetchImpl(...)`), so `this` was the deps object and Workers' fetch threw. Facebook connect and `/meta/status` worked because they pass `fetchImpl` as a parameter and call it plainly. Deterministic, IG-only. Commit `2456106`, pushed to `origin/main`. No version bump, no tag/release, no Connect click / test post by the agent (parent retries Connect after deploy).

- **Fix** (`meta.ts` only): new `defaultFetch` arrow wrapper `(input, init) => fetch(input, init)`, used as the default in `resolveDeps` and in `SupabaseMetaStore`'s constructor (its `this.fetchImpl` is only passed plainly into `sbRest`, verified — hardened anyway). Injected test doubles untouched.
- **Audit** (all workers + packages): the only stored-fetch method call in the Workers was `meta.ts`'s Page-link check. Every other `?? fetch` / `= fetch` default (scheduler `growthPreview`/`platformOAuth`/`youtubeOAuth`/`webhookTest`, metrics `growth`/`reports`, core `webhooks`) is passed as a parameter and called plainly — safe. `packages/update-client` already wraps its default fetch in an arrow; `packages/ai` defaults to its own arrow `fetchAiHttp`. No other latent instance found; nothing else changed.
- **Regression test** (`meta.test.ts`, +1): stubs a this-sensitive global fetch (throws TypeError "Illegal invocation" unless `this` is undefined/globalThis) and runs IG connect with NO injected `fetchImpl` — fails on the pre-fix code, passes with the wrapper.
- **Verification (clean worktree `/tmp/sh-ig-fetch-fix`):** full suite **1,327 passed, 12 skipped, 0 failed** (scheduler 192 incl. the new test; providers 287 | 11 skipped, media 103 | 1 skipped, core 197, web 325, ai 71, metrics 38, api 33, inbox 31, update-client 25, mcp-server 11, api-watch 8, rss 6). `pnpm -r test` exits 1 only from the known pre-existing `nativeAuth.test.ts` canvas environment error. Typecheck **17/17**. Web production build passes.
- **Deploy:** scheduler only (`SOCIAL_HUB_REPO=/tmp/sh-ig-fetch-fix`, `SOCIAL_HUB_DOTENV=~/workspace/social-hub/.env`): bundle 380,221 bytes, uploaded 2026-12-12T15:27:14Z, cron `* * * * *`, verified via Cloudflare API. `META_IG_USER_ID`/`META_IG_ACCESS_TOKEN` re-set from `.env` (same values); `META_APP_ID`/`META_APP_SECRET`/`META_PAGE_ID`/`META_PAGE_ACCESS_TOKEN` reported "secret absent (skipped — not set)" — dashboard-only secrets preserved, not cleared. Deployed bundle verified to contain the `defaultFetch` wrapper wired into `resolveDeps` + `SupabaseMetaStore`.
- **Still owed:** retry Instagram Connect in Settings (parent/user) — first live proof of this fix; migration 0022; App Review (`pages_manage_posts` + `instagram_content_publish`); test posts only with separate user approval. Instagram must not be called Live until Connect + an approved test post return real IDs.

## 2026-12-12 — Fix: IG Page-link check falls back to IG token (Graph omits linkage fields without instagram_basic), scheduler redeployed

After the Illegal-invocation fix, Instagram Connect reached the Page-link check and failed `not_linked` ("Instagram account is not linked to this Facebook Page") even though @mojar_dhamaka_bd (17841418998815831) is linked to the মজার ধামাকা Page (1550495281469703). Graph API Explorer diagnostic (User token with `pages_show_list` + `pages_read_engagement` + `pages_manage_posts` + `instagram_basic`): `GET /1550495281469703?fields=id,name,instagram_business_account` returns `instagram_business_account.id = 17841418998815831`, and `connected_instagram_account` returns the same id — the linkage exists. Root cause: Graph field-level permission filtering silently OMITS the linkage fields for a token without `instagram_basic`; the stored Page token carries only `pages_*` + `public_profile`, so the single Page-token read saw neither field. The IG system-user token does carry `instagram_basic`. Commit `0b158f9`, pushed to `origin/main`. No version bump, no tag/release, no Connect click / test post by the agent (parent retries Connect after deploy).

- **Scheduler** (`backend/workers/scheduler/src/meta.ts`): new `checkIgPageLink` helper — requests `fields=instagram_business_account,connected_instagram_account`, tries the Page token first, then retries with the IG token (`META_IG_ACCESS_TOKEN`); either field returning the IG id on either attempt proves the link. A failed/erroring attempt never aborts the check while the other token can still succeed; only when no attempt matches is the existing `not_linked` error thrown, with the observed field values (ids/statuses only, never tokens) logged via `console.error`. IG account fetch `token_expired` mapping preserved.
- **Provider** (`packages/providers/src/instagram.ts`, `base.ts` comment): `verifyPageLink` gets the identical fallback — Page token first (when `pageAccessToken` supplied), then the IG token (`accessToken`); either linkage field accepted; same not-linked error message. Credential shapes unchanged (used by scheduler publishing registration via `registerMetaPlatform`).
- **Tests (+9):** scheduler `meta.test.ts` +5 (Page-token read omits fields → IG token proves link, attempt order/tokens asserted; `connected_instagram_account` match accepted; neither token matches → `not_linked` with observed ids logged and no token values in the log; Page-token 403 then IG-token match → success; Page token proves link → exactly one read, no retry). Provider `instagram.test.ts` +4 (same fallback/connected/neither/403 scenarios). Test env tokens made distinct (`page-secret`/`ig-secret`) so the stub can tell attempts apart.
- **Verification (clean worktree `/tmp/sh-ig-link-fix`):** full suite **1,336 passed, 12 skipped, 0 failed** (scheduler 197, providers 291 | 11 skipped, media 103 | 1 skipped, core 197, web 325, ai 71, metrics 38, api 33, inbox 31, update-client 25, mcp-server 11, api-watch 8, rss 6). `pnpm -r test` exits 1 only from the known pre-existing `nativeAuth.test.ts` canvas environment error; no `reportSchedules` failures. Typecheck **17/17**. Web production build passes.
- **Deploy:** scheduler only (`SOCIAL_HUB_REPO=/tmp/sh-ig-link-fix`, `SOCIAL_HUB_DOTENV=~/workspace/social-hub/.env`): bundle 382,234 bytes, uploaded 2026-12-12T15:41:55Z, cron `* * * * *`, verified via Cloudflare API. `META_IG_USER_ID`/`META_IG_ACCESS_TOKEN` re-set from `.env` (same values); `META_APP_ID`/`META_APP_SECRET`/`META_PAGE_ID`/`META_PAGE_ACCESS_TOKEN` reported "secret absent (skipped — not set)" — dashboard-only secrets preserved, not cleared. Bundle verified to contain the two-field link check (7× `connected_instagram_account`, 0× `graph.instagram.com`).
- **Still owed:** retry Instagram Connect in Settings (parent/user) — first live proof of this fix; App Review (`pages_manage_posts` + `instagram_content_publish`); test posts only with separate user approval. Instagram must not be called Live until Connect + an approved test post return real IDs.

## 2026-12-12 — Fix: Settings Meta card badge shows "Live mode" when effectively live (web only)

Cosmetic bug verified live 2026-12-12 22:29 Asia/Dhaka: after Facebook + Instagram Connect, approved test posts (FB `1550495281469703_122103989901574696`, IG `17970314516983360`) and Live switch ON both, the Settings platform-card header badge still read "Demo mode". Root cause: the header badge in `apps/web/src/pages/Settings.tsx` (`PLATFORM_IDS` map) unconditionally rendered `strings.providers.demoMode` for every platform, ignoring the `/meta/status` live state that the card body already used correctly. Commit `531a835`, pushed to `origin/main` (Vercel auto-deploys web). No scheduler redeploy (web-only), no version bump/tag.

- **Fix:** new pure helper `metaBadgeState(platform, status)` in `apps/web/src/lib/metaStatus.ts` — `"live"` only when effectively live (ready + test-post verified + Live switch on, via `metaEffectiveLive`), else `"demo"` (connected-but-unverified, live-disabled, not ready, or no status). Settings header badge for facebook/instagram now renders green "Live mode" / "লাইভ মোড" (new `providers.liveMode` i18n key, bn+en parity) when live, amber "Demo mode" otherwise. Other platforms' badge behavior unchanged; no layout change.
- **Tests (+3):** `metaStatus.test.ts` `metaBadgeState` — live only when ready+verified+enabled; demo when switch off, unverified, or not ready; demo with null status.
- **Verification (clean worktree `/tmp/sh-badge-fix`):** full suite **1,339 passed, 12 skipped, 0 failed** (web 328 incl. +3, scheduler 197, providers 291 | 11 skipped, media 103 | 1 skipped, core 197, ai 71, metrics 38, api 33, inbox 31, update-client 25, mcp-server 11, api-watch 8, rss 6). `pnpm -r test` exits 1 only from the known pre-existing `nativeAuth.test.ts` canvas environment error. Typecheck **17/17**. Web production build passes.
- **Still owed:** visual confirmation of the green "Live mode" badge on the deployed web app (parent/user); App Review (`pages_manage_posts` + `instagram_content_publish`) for production/other users.

## 2026-12-12 — Release v0.3.0 (versionCode 11): Facebook + Instagram Live, Blogger connected

Packages everything merged since v0.2.9: Blogger 18th platform (`22ccff2`), Growth snapshot fix (`927f8ac`), Instagram Unified Login adaptation (`af3d925`), IG connect fetch fix (`2456106`), IG Page-link token fallback (`0b158f9`), Settings Live-mode badge fix (`531a835`). Facebook Page মজার ধামাকা + Instagram @mojar_dhamaka_bd are Live in production (connected, approved test posts published and verified 2026-12-12, Live switch on); Blogger connected. Bump commit `456bbd8`, tag `v0.3.0`.

- **Version bump:** 0.3.0 in the same 29 files as the 0.2.9 bump (root + app/worker/package `package.json`s, Tauri `Cargo.toml`/`tauri.conf.json`, extension `wxt.config.ts` + entrypoints, web/desktop/extension/worker `index.ts` version strings, Android `versionName "0.3.0"` + `versionCode 10 -> 11`); new 0.3.0 entries in `release/version.json` + `release/changelog.json` and the `apps/web/public/release/` copies (`latest -> 0.3.0`, Bangla+English); latest-release tests updated (`Updates.test.ts`, `update-client.test.ts` cumulative list now starts 0.3.0).
- **Verification (clean worktree `/tmp/sh-release-030` from `origin/main`):** full suite **1,339 passed, 12 skipped, 0 failed** (exit 1 only from the known pre-existing `nativeAuth.test.ts` canvas environment error); typecheck **17/17**; web production build passes. GitHub Actions on the tag: CI, Release Android, Release Desktop all green.
- **GitHub Release:** https://github.com/bulbulewu/social-hub/releases/tag/v0.3.0 — 14 assets (signed `app-release.apk`, desktop msi/exe/dmg/deb/AppImage + signatures + `latest.json`, `social-hub-extension-v0.3.0.zip` built locally and uploaded). Bangla+English release notes.
- **APK verified:** `com.socialhub.app`, versionCode 11, versionName 0.3.0, signer cert SHA-256 `e96f6b3f…6f4050` — same keystore as all previous releases, installs over v0.2.9.
- **Drive** (folder "Viral SM Dashboard automation"): `social-hub-v0.3.0-release.apk` (8,737,707 bytes, MD5 `558be956960c2f2a40668ad815981e67`) https://drive.google.com/file/d/1PYpptZZ0jb-WRbH49r9PMzrwjhaBR-QQ/view?usp=drivesdk and source `social-hub-v0.3.0.zip` (git archive of the tag, no `.env`/node_modules, 1,963,544 bytes, MD5 `89a6732e5748b3bf1e2c72e5b2d1804c`) https://drive.google.com/file/d/17u06_d89t-cGDsqG09f74eQ0XHjC3tce/view?usp=drivesdk — both verified by folder listing, MD5s match local files.
- **Still owed:** user installs v0.3.0 APK on phone + verifies; App Review (`pages_manage_posts` + `instagram_content_publish`) for production/other users; Blogger test post needs user approval.

## v0.4.0 Phase 1 — per-workspace Meta connections + honest status (2026-12-15)

Critical bug fixed in code: Meta was single-tenant (one global Page/IG
in scheduler Worker secrets), so every workspace "connected" the same
মজার ধামাকা Page. Verified live before the fix: Test Workspace FB+IG
live-verified; Voice of Deen Dastaan workspace held an active FB
`social_accounts` row for the same Page with no live verification.

- **Data model:** migration `0023_per_workspace_meta_connections.sql`
  adds `meta_workspace_connections` (unique workspace+platform; Page/IG
  id, display name from Graph, AES-256-GCM ciphertext+nonce+key
  version, linked Page id, expected name, verified_at). RLS enabled
  with **no policies** — service role only; the browser can never read
  even ciphertext. `social_accounts` stays the member-visible identity
  row (name+id); disconnect revokes it instead of deleting, preserving
  post history.
- **Encryption:** `@social-hub/core` `metaCrypto` — AES-256-GCM,
  random 96-bit nonce, AAD binds ciphertext to workspace+platform+
  external id, key from Worker secret `META_TOKEN_ENCRYPTION_KEY`
  (32 bytes hex/base64, short passphrases rejected). Worker secrets
  now hold app-level values only (Meta App ID/Secret + encryption
  key); tokens are never returned to the web client or logged.
- **Connect flow:** Settings Meta card takes that workspace's own
  Page ID + Page token (IG: IG user id + token + linked Page id).
  Preview fetches identity from Graph and saves nothing; the UI asks
  "Connect Facebook Page: <name> (<id>) to workspace <name>?" —
  Cancel saves nothing, Confirm re-verifies server-side (changed
  identity → 409, nothing saved) then encrypts+saves. Connect never
  sends a test post. Token platforms got the same preview/confirm;
  OAuth-callback platforms still save after platform consent and show
  identity afterwards (documented limitation). Full OAuth Page
  selector is not in this phase (Meta App Review scope) — credential
  intake with identity confirmation is the safe path.
- **Test Workspace preservation:** strict legacy claim — only a
  workspace whose active account exactly matches the legacy global
  account AND already test-post-verified it (`live_verified`) may
  claim. `seedLegacyClaim()` runs server-side from status/scheduler/
  test-post/live paths once migration+key exist: reads the legacy
  Worker secret, verifies identity on Graph, encrypts into that
  workspace's row; the value never passes through chat/UI/logs.
  Manual claim preview/confirm (owner-only) also exists. Voice is
  never seeded. After the seed, legacy global Page/IG Worker secrets
  can be removed (api-watch canary still reads the legacy Page token
  read-only until then).
- **Scheduler/inbox resolution:** providers keyed by social account;
  Meta credentials resolve by post workspace + platform + exact
  account, live switch honoured. No connection / wrong account /
  live off = fail closed, target stays pending — never another
  workspace's or the global token. Inbox DM senders resolve the same
  way; ambiguous same-Page-in-two-workspaces webhook routing goes
  only to the test-post-verified workspace, else skipped.
- **Pre-migration safety:** code deploys safely before 0023 is
  applied — status reports `migrationRequired`, connect/claim fail
  with a clear error, and the legacy global token is used ONLY for
  the already-verified workspace+account (Test Workspace publishing
  keeps working; Voice fails closed). Once the table exists there is
  no global publishing fallback.
- **Disconnect:** every connected platform in Settings, with
  confirmation, current workspace only (Meta token row deleted,
  account revoked, live status reset; other platforms' stored tokens
  deleted by exact account). Legacy wrong-link warning + expected-
  name mismatch warning offer Disconnect; nothing auto-removes.
- **Honest status:** Live badge / Dashboard connected count only for
  connected + Graph-verified + live-enabled in the CURRENT workspace;
  Settings/Dashboard always show account name+ID; scheduled/published
  counts are workspace-scoped with a Live/Demo label; empty
  workspace = 0. Separate "Send test post" button with destination
  confirmation; result shows real post id+link or the exact error.
- **Verification (mocked Graph, no live publishing):** acceptance
  A–E + scheduler isolation + encryption covered in
  `backend/workers/scheduler/src/meta.test.ts`,
  `accountDisconnect.test.ts`, `platformOAuth.test.ts`,
  `packages/core/src/__tests__/metaCrypto.test.ts`,
  `apps/web/src/lib/metaStatus.test.ts`,
  `connectedAccounts.test.ts`. Full suite 1,332 passed, 12 skipped,
  0 failed (exit 1 only from the known pre-existing `nativeAuth`
  canvas environment error); typecheck 17/17; web build passes.
- **Deploy order / still owed:** apply migration 0023 in the Supabase
  SQL editor (direct Postgres TLS is blocked from this VM — NOT yet
  applied), deploy scheduler+inbox Workers (sets
  `META_TOKEN_ENCRYPTION_KEY`), open Settings in Test Workspace once
  (or wait for a scheduled post) so the claim seed runs, verify the
  identity shown, disconnect the wrong মজার ধামাকা link from the
  Voice workspace, then connect Voice's own Page/IG with the
  confirmation dialog. No version bump/tag in this phase.

## v0.4.0 Phase 2 — calendar + bulk schedule (2026-12-15)

Spec item 6. No new migration, no Worker change, no version bump.

- **Calendar:** month + week views, current workspace only, local
  timezone (workspace setting, default Asia/Dhaka) shown on the page;
  chips carry time, platform(s), status, text and link preview.
  Drag a scheduled/draft/pending/failed post to another day to
  reschedule (time of day kept); click a chip for the detail panel —
  keyboard date+time edit, Edit in Composer, or Cancel schedule with
  a confirmation dialog. Published posts, posts being published
  right now (fresh scheduler lock), cancelled posts and past times
  are refused with an honest Bangla/English message — guarded in the
  UI (`lib/calendarPosts.ts`) AND in the data layer
  (`posts.tsx reschedulePost/cancelScheduledPost`: workspace-scoped
  update, optimistic move with rollback via refresh on failure).
  Cancel = draft + `scheduled_at=null` + `cancelled` label (labels
  write falls back gracefully before migration 0022); history and
  targets are kept, published history can never be cancelled away,
  and a cancelled post cannot be dragged back (re-schedule via the
  Composer, which clears the label and restores scheduled/pending
  status). Drafts dragged onto a day become scheduled (or pending
  approval when approval is required and the mover cannot approve).
  Workspace switch clears posts/selection/detail/notice immediately
  and a slow load for the old workspace can never overwrite the new
  one. Honest empty state when nothing is scheduled.
- **Bulk schedule (Automations):** paste one post per line
  (`YYYY-MM-DD HH:mm | text | link`, link optional, format shown in
  the UI) or upload CSV `date,time,text,link` (legacy
  timezone/platforms/media_url columns still accepted; quoted commas
  and newlines handled). Preview shows ALL rows before anything is
  saved; rows are editable (date/time/text/link) and removable;
  Cancel saves nothing; scheduling needs the explicit Confirm.
  Accounts are selected from the CURRENT workspace's connected
  account list (name + id shown; multiple accounts per platform
  supported; Facebook/Instagram only when per-workspace
  live-verified, otherwise shown disabled as unverified; demo mode
  platforms labelled demo). Targets are created for the exact
  selected account ids, re-validated server-side against the
  workspace's active rows — another workspace's account can never be
  targeted. A row whose targets cannot be created is reported
  failed and its orphan post removed (no fake "scheduled"); partial
  platform failures are reported per row. Duplicate warning for the
  same link+platform already scheduled/published/pending in this
  workspace or repeated in the batch, naming row, platform and the
  existing post status; default Skip duplicates (drops only the
  duplicate platforms), Override schedules anyway. Past/invalid
  date/time/link rejected per row; links preserved exactly; hard
  limit 100 rows per import with a clear error. Approval-required
  workspaces send bulk posts for approval (owner/approver schedules
  directly). Workspace switch clears paste/preview/selection/results.
- **Core:** `packages/core/src/bulkSchedule.ts` (paste/CSV parsers,
  validation, duplicate detection, schedule plan) — pure and shared.
- **Verification (mocked, no live publishing):** Acceptance F in
  `packages/core/src/__tests__/bulkSchedule.test.ts` (bulk 3
  preview→schedule with workspace-scoped targets, duplicate
  skip/override incl. partial-platform skip, CSV quoted/invalid,
  paste parser, workspace isolation, limit) and
  `apps/web/src/lib/calendarPosts.test.ts` (Dhaka day/time mapping,
  drag guards incl. published/publishing/cancelled/past, cancel-one
  of three, data-layer wiring pins). Full suite 1,359 passed, 12
  skipped, 0 failed (exit 1 only from the known pre-existing
  `nativeAuth` canvas environment error); typecheck all packages;
  web build passes.
- **Still owed:** migration 0023 (Phase 1) not yet applied — Phase 2
  code needs no migration and is backward-compatible before it.
  Vercel auto-deploys the web app on push to main; no Worker deploy
  needed (no Worker code changed). No live test posts were made.

## v0.4.0 Phase 3 — analytics + Bangla caption + approval/safety/audit (2026-12-15)

Spec items 7–9. Migration `0024_analytics_safety_audit.sql` added
(NOT applied — apply after 0023 in the Supabase SQL editor; all
code is backward-compatible before it). No version bump/tag.

- **Analytics (real, per published target):** Analytics page now
  leads with the current workspace's published targets (platform,
  account name+ID, published time, post link/ID, reach/views/
  likes/comments/shares) from stored `metrics` snapshots, plus
  7/28-day per-platform summary totals. Refresh on demand via
  scheduler Worker `POST /analytics/refresh` (JWT + membership,
  max 50 targets): providers resolve ONLY from that workspace+
  account's own credentials (Phase 1 loaders shared with the
  scheduler via `registerForTargets`; no global/other-workspace
  fallback, no mock fallback ever). Field honesty:
  `metricFieldsFor` (providers) — a field the platform does not
  expose is null/"—", never 0 (Facebook reach/views unavailable,
  Instagram likes/comments only, YouTube views/likes/comments,
  etc.; LinkedIn/TikTok/Telegram/Blogger/Google Business/
  WooCommerce have no per-post endpoint and report unavailable
  with the reason; Reddit never). Snapshots persist one per
  (target, UTC day) with `fetched_at`; partial failures report
  per target with sanitized category/message. Nightly metrics
  Worker uses the same normalization. Demo/unverified targets
  are labelled and carry no numbers. YouTube Growth: add by
  @handle/URL/ID (existing preview) + duplicate handle/channel
  detection before insert and on unique violation, preview shows
  channel name+ID+subs/views/videos, watch-hours missing state
  names the exact `yt-analytics.readonly` owner scope — never
  fabricated from public data.
- **Bangla AI caption helper:** Composer section — title/link
  (+ existing text) → Gemini BYOK free tier → Bangla caption +
  exactly 5 hashtags + one comment question, all editable;
  Insert only fills the composer text (never schedules/publishes;
  normal approval flow still applies). No key = honest setup
  message, no demo/fake text; malformed output rejected
  (`parseBanglaCaptionResponse`). bn/en loading/error states.
- **Approval + safety:** approval toggle + timezone move
  server-side (`workspace_safety_settings`, migrated from the
  browser setting on first load; pre-0024 the browser setting +
  legacy status-only scheduler rule apply). Posts carry
  `approved_by/approved_at` stamps (backfilled for existing
  scheduled/published); editor schedules land in
  `pending_approval` across Composer/Calendar drag/bulk, and the
  scheduler fails closed for scheduled-but-unapproved posts in
  approval-required workspaces. Duplicate guard: identical
  normalized text+link+platform/account within 24h
  (scheduled/published/pending, same workspace, incl. within a
  bulk batch) blocks in Composer/bulk/Calendar AND server-side
  in the scheduler, unless explicitly overridden
  (`duplicate_override`); Phase 2 bulk link warning unchanged.
  Rate guard: >5 posts/day/platform (workspace timezone, default
  Asia/Dhaka) warns with platform/day/counts and needs explicit
  confirmation in Composer/bulk/Calendar; scheduler reports
  `rateWarnings` (warn-only, never blocks). Audit log
  (`audit_log`, append-only RLS, sanitized metadata, no secrets):
  connect/disconnect/test-post, schedule/submit/approve/reject/
  reschedule/cancel, duplicate/rate overrides, approval-setting
  change, analytics refresh, YouTube channel add/remove, and
  scheduler-written published/failed system rows; Settings shows
  the current workspace's log with an action filter and honest
  empty/setup-pending/demo states.
- **Verification (mocked APIs, no live publishing, Gemini
  mocked):** core safety/postAnalytics, ai captionHelper,
  scheduler safety + analyticsRefresh, metrics normalization,
  web phase3 lib tests. Full suite 1,404 passed, 12 skipped,
  0 failed (exit 1 only from the known pre-existing `nativeAuth`
  canvas environment error); typecheck all packages; web build
  passes.
- **Still owed:** apply migration 0023, then 0024, in the
  Supabase SQL editor; deploy scheduler + metrics Workers.
  Before 0024: approval stays browser-local (scheduler legacy
  rule), audit writes fail soft/UI shows setup-pending, stored
  snapshots use legacy columns (UI re-derives unavailable
  fields). No live test posts were made.

## 2026-12-15 — Release v0.4.0 (versionCode 12): per-workspace Meta, calendar/bulk, analytics, Bangla caption, approval/audit

Packages v0.4.0 Phases 1–3: per-workspace encrypted Meta connections + identity confirmation + Disconnect + honest Dashboard counts (Phase 1, through `0d11324`), calendar month/week drag-reschedule/edit/cancel + bulk paste/CSV preview with duplicate warning (Phase 2, `b9b15c8`), real analytics refresh + 7/28-day summary, YouTube handle add + honest watch-hours permission state, Bangla AI caption helper (BYOK Gemini), optional approval, duplicate/rate guards, audit log (Phase 3, `c14eb4e`). Bump commit `3092fef`, tag `v0.4.0`.

- **⚠️ Setup pending (migrations NOT applied):** Supabase migrations `0023` then `0024` must be applied in the SQL editor to activate per-workspace Meta storage, server-side approval settings and the audit log. Until then backward-compatible fallbacks / setup-pending states apply and Voice workspace Meta fails closed. Existing Test Workspace Mojar Dhamaka connection is preserved via the verified legacy fallback/claim seed after migration.
- **Version bump:** 0.4.0 in the same 29 files as the 0.3.0 bump (root + app/worker/package `package.json`s, Tauri `Cargo.toml`/`tauri.conf.json`, extension `wxt.config.ts` + entrypoints, web/desktop/extension/worker `index.ts` version strings, Android `versionName "0.4.0"` + `versionCode 11 -> 12`); new 0.4.0 entries in `release/version.json` + `release/changelog.json` and the `apps/web/public/release/` copies (`latest -> 0.4.0`, Bangla+English, migration setup note in `what_to_do`); latest-release tests updated (`Updates.test.ts`, `update-client.test.ts` cumulative list now starts 0.4.0).
- **Verification (clean worktree `~/workspace/.worktrees/social-hub-v040-release` from `origin/main`):** full suite **1,404 passed, 12 skipped, 0 failed** (exit 1 only from the known pre-existing `nativeAuth.test.ts` canvas environment error); typecheck **17/17**; web production build passes. GitHub Actions on the tag: CI, Release Android, Release Desktop (macOS/Windows/Ubuntu) all green.
- **GitHub Release:** https://github.com/bulbulewu/social-hub/releases/tag/v0.4.0 — 14 assets (signed `app-release.apk`, desktop msi/exe/dmg/deb/AppImage + signatures + `latest.json`, `social-hub-extension-v0.4.0.zip` built locally and uploaded). Bangla+English release notes with the migration setup warning.
- **APK verified:** `com.socialhub.app`, versionCode 12, versionName 0.4.0, signer cert SHA-256 `e96f6b3f…6f4050` — same keystore as all previous releases, installs over v0.3.0.
- **Drive** (folder "Viral SM Dashboard automation"): `social-hub-v0.4.0-release.apk` (8,762,739 bytes, MD5 `46e087787f9a318d3d44fedd0e92c064`) https://drive.google.com/file/d/199523A1QesFcTCGO5TdjhP1T517VXp4k/view?usp=drivesdk and source `social-hub-v0.4.0.zip` (git archive of the tag, no `.env`/node_modules, 2,099,147 bytes, MD5 `54e7da0b01dd2fbfebb0d22616ecb582`) https://drive.google.com/file/d/1Z2BXQyxMIJi8bSOpu_3Xv3eb50OxgIpX/view?usp=drivesdk — both verified by folder listing, MD5s match local files.
- **Workers:** no redeploy for the version bump (same as v0.3.0 pattern; scheduler + metrics Phase 3 code was already deployed and verified before the release).
- **Still owed:** apply migrations 0023 then 0024 in the Supabase SQL editor; user installs v0.4.0 APK on phone + verifies; Test Workspace Settings opened once after migration so the claim seed runs; Voice workspace disconnect wrong link + connect its own Page/IG.

## 2026-12-16 — Fix: Growth section Facebook Page card shows real per-workspace state

Dashboard YouTube Growth section's Facebook Page card was hardcoded "Not connected — the Meta app is parked on developer phone verification" even when Facebook was connected Live in the same workspace. Now Dashboard passes its existing `useMetaStatus` result into `YouTubeGrowth`; new pure `metaCardState()` helper in `apps/web/src/lib/metaStatus.ts` maps this workspace's status to connected (name + id, "— Live" only when `metaEffectiveLive`), legacy shared link (named, reconnect hint), not-connected (honest generic Settings hint), or unknown/loading. Stale i18n text replaced in bn/en; new `facebookConnected`/`facebookConnectedLive`/`facebookLegacy` strings. Tests: new `metaCardState` case in `metaStatus.test.ts` (connected/live, connected/not-live, legacy, empty, null, stale-text-gone). Full suite **1,405 passed, 12 skipped, 0 failed** (exit 1 only from known pre-existing `nativeAuth` canvas environment error); typecheck pass; web production build passes.

## 2026-12-18 — Commercial-readiness audit (Phase A): LinkedIn connect, needs_reconnect, green suite

User target: Social Hub 100% workable, commercial grade. Audit of origin/main (42a5fb9) + live site/workers. Live: https://social-hub.bulbulhub.com 200 (title/assets/manifest/sw/version.json 0.4.0 all 200); workers scheduler/rss/inbox/metrics alive (404 guidance on GET /), api 200 but reports version 0.2.2 — deployed API worker is stale vs code 0.4.0, redeploy owed. Fixes (3 commits):
- `65dc860` tests/CI: pnpm overrides drop optional node-canvas (jsdom/linkedom) — nativeAuth.test.ts (19 tests) had never run and `pnpm -r test` exited 1 with 0 failures; CI gained a test job (was typecheck-only).
- `aef392e` LinkedIn: adapter existed but no connect flow (disabled "needs key" button, scheduler never registered it). Now full OAuth wiring like other platforms (VITE_LINKEDIN_CLIENT_ID + Worker LINKEDIN_CLIENT_SECRET, redirect /auth/linkedin/callback, author urn:li:person:{sub}); refresh token stored when granted, never required (LinkedIn grants it only to approved partners). Reddit disabled button now honestly says unavailable. Extension popup gains Blogger.
- `619b5d2` needs_reconnect: permanent auth/refresh failure flips social_accounts.status (allowed since 0001, never set) and Settings shows a bn/en reconnect warning instead of a false Live badge; LinkedIn refresh fails honestly instead of base-class fake +60d expiry.
Full suite **1,431 passed, 12 skipped, 0 failed, exit 0**; typecheck 17/17; web build passes. NOT fixed (documented): metrics worker registers no live providers in prod (nightly metrics/listening beyond YouTube/Bluesky mentions unwired — needs shared token loader); inbox worker META_APP_SECRET presence unverified (code returns 500 without it); deployed workers may lag code (api 0.2.2 proven) — redeploy all workers + set LINKEDIN_* secrets + VITE_LINKEDIN_CLIENT_ID to activate LinkedIn; buyer onboarding still depends on Supabase invite-only toggle + custom SMTP (seller tasks); platform-review blocks unchanged (Meta/TikTok/Google/Pinterest/Reddit).

## 2026-12-18 — Phase C competitor-gap features + Release v0.5.0 (versionCode 13)

User target: 100% workable, commercial grade (Phase B gap report
`~/workspace/social-hub-competitor-gaps-2026-12-18.md`). Five features,
one commit each on `phase-c/v0.5.0`, merged to main, bump `a552a04`,
tag `v0.5.0`. Migration `0025_phase_c.sql` added (NOT applied — apply
after 0023/0024; all code fail-soft before it).

- **1 Composer power pack (`9e6ea04`):** first-comment scheduling —
  `postFirstComment` on Facebook (`/{post}/comments`,
  pages_manage_engagement), Instagram (`/{media}/comments`,
  instagram_manage_comments), YouTube (`commentThreads.insert`,
  youtube.force-ssl scope added to OAuth), LinkedIn
  (`/rest/socialActions/{urn}/comments`); other platforms honestly
  "unsupported" in UI + recorded as such. Scheduler posts it right
  after publish with an exactly-once claim
  (`post_targets.first_comment_*`), failure never fails the publish,
  retry pass for pending/stale claims. Hashtag groups + saved
  captions/signatures (`hashtag_groups`/`saved_captions` tables,
  labelled browser fallback pre-migration), one-click insert.
- **2 UTM + campaign (`9996866`):** core `buildUtmUrl`
  (source/medium/campaign slugified incl. Bangla, replaces old utm_*,
  rejects non-http), Composer UTM fieldset with preview/insert,
  `posts.campaign` tag + post-list filter/chip.
- **3 Health + onboarding (`23850c9`):** Settings connection health
  center (every connection: status, token expiry, last verified —
  non-secret metadata columns stamped by Worker on connect/publish;
  status-only honest fallback, demo labelled), Dashboard
  getting-started checklist (connect platform / free Gemini key /
  first post, progress, per-workspace dismiss).
- **4 Reliability (`0ec2595`):** failed-post alert center on
  Dashboard+Composer (failed targets + failed first comments),
  Bangla/English reason + next step from core `explainPlatformError`
  (original error kept), one-click Retry through the normal
  approval rule; first-comment retry resets to pending.
- **5 Backup + autosave (`41fcd56`):** Settings workspace
  export/import JSON (posts/groups/captions/settings, whitelist
  fields only — tokens/keys never included, secret-like keys refused
  on import, restored posts are drafts only); composer per-workspace
  autosave draft recovery with restore notice + discard.
- **Deferred honestly (not faked):** real bio hosting + click
  analytics, client approval link v2, AI repurposing.
- **Verification:** full suite **1,475 passed, 12 skipped, 0 failed,
  exit 0**; typecheck 17/17; web production build passes; CI on main
  green. No live publishing/test posts; provider/scheduler tests are
  mocked-HTTP only — first comment is NOT yet live-verified on any
  platform (needs token comment permission; YouTube reconnect once
  for the new scope).
- **Workers redeployed** 2026-12-18 from the phase-c worktree via
  `deploy_workers.py` (scheduler/rss/inbox/metrics/api, all uploaded
  + verified, crons set). **API worker now reports version 0.5.0**
  live (was stale 0.2.2). Web live at social-hub.bulbulhub.com,
  `/release/version.json` latest 0.5.0.
- **⚠️ Inbox `META_APP_SECRET` MISSING** (verified by Cloudflare API
  secret-name listing, presence only): scheduler has it, inbox does
  not, and it is not in `.env`, so it could not be copied (secret
  values are write-only). Inbox webhook signature verification will
  fail until the Meta app secret is re-collected and set on
  `social-hub-inbox`. Also still absent on scheduler:
  LINKEDIN/PINTEREST/VK/VIMEO/GOOGLE_BUSINESS/THREADS client secrets
  (LinkedIn connect stays inactive until LINKEDIN_CLIENT_SECRET +
  VITE_LINKEDIN_CLIENT_ID are set).
- **GitHub Release:** https://github.com/bulbulewu/social-hub/releases/tag/v0.5.0
  — 14 assets (signed `app-release.apk`, desktop msi/exe/dmg/deb/
  AppImage/app.tar.gz + signatures + `latest.json`,
  `social-hub-extension-v0.5.0.zip` built locally and uploaded).
  Bangla+English notes with the migration setup warning. APK
  verified: `com.socialhub.app`, versionName 0.5.0 (versionCode 13),
  8,780,475 bytes, MD5 `a26febb11fae5073694869a3691a5a29`.
- **Drive** (folder "Viral SM Dashboard automation"
  15XLuI0eh4y17DqFJnbrNDDrl0OpoarEQ): `social-hub-v0.5.0-release.apk`
  https://drive.google.com/file/d/18ejpC9U06Thh0gR-z1zt_aJushbMn9Jx/view?usp=drivesdk
  and source `social-hub-v0.5.0.zip` (git archive of the tag, no
  `.env`/node_modules, 2,138,966 bytes, MD5
  `4d3c0408dce13060d7a5275694a3ecd4`)
  https://drive.google.com/file/d/1ZWD3Yl_AmgFK5L8ShU-D7bt_TwWA6Wb4/view?usp=drivesdk
  — both verified by folder listing, MD5s match local files.
- **Buyer guide** `~/workspace/social-hub-buyer-guide-draft.md`
  updated to v0.5.0 (download links, new-feature steps, seller tasks:
  inbox META_APP_SECRET, migration 0025).
- **Still owed:** apply migrations 0023 → 0024 → 0025; set inbox
  META_APP_SECRET; LinkedIn secrets; user phone APK v0.5.0 install +
  web eye test; live first-comment test per platform (with his
  approval); Supabase invite-only + custom SMTP (seller tasks);
  platform reviews unchanged (Meta/TikTok/Google/Pinterest/Reddit).

## v0.5.1 — Trial / activation gate (2026-12-18)

- **Commercial model (user request):** shop APK download, 3-day free
  trial, then a purchased activation key = lifetime access.
  `app_id` on the shared licence server: `social-hub`.
- **Scheduler Worker `POST /licence`** (`src/licence.ts`): proxies
  only `start_trial` / `validate_key` to the licence server (it sends
  no CORS headers), `app_id` forced to `social-hub`, body fields
  whitelisted; verdict passed through. CORS now also allows the
  Capacitor origin `https://localhost` (+ `capacitor://localhost`).
- **Web gate** (`lib/entitlement.ts` pure state machine +
  `components/LicenceGate.tsx`): after Supabase login in live mode,
  non-owner users need an active trial or lifetime key. Owner
  `bulbulworka1@gmail.com` always passes (never gated); demo mode
  ungated. Entitlement + persistent device id in localStorage;
  lifetime key re-validated on load with 7-day offline grace; trial
  expiry enforced from stored `expires_utc`; trial countdown banner
  inside the app; expired-trial gate keeps workspaces/data intact.
  Gate screen (bn/en i18n): trial form (name + mobile/email),
  activation form (username + key), buy button
  (shop.bulbulhub.com/product/social), APK link
  (shop.bulbulhub.com/download/social-hub.apk), sign-out.
- **Signup UI already existed** (email signup + Google on Auth page);
  Supabase server-side is still invite-only — seller must enable
  signups in the Supabase dashboard (Authentication → Providers →
  Email / "Allow new users to sign up") before trial users can
  create accounts. Not verified live.
- **Version 0.5.1** (Android versionCode 14), same 29-file bump
  pattern; release/version+changelog entries (root + web-public,
  latest → 0.5.1, Android download now the shop APK URL).
- **Verification:** full suite **1,493 passed, 12 skipped, 0 failed,
  exit 0** (new: 7 licence-proxy + 11 entitlement tests); typecheck
  all packages exit 0; web production build passes. Owner bypass is
  unit-tested; logging in as the owner was not done from here.
