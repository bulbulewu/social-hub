# Social Hub — PRD (Product Requirements Document)

**App:** Social Hub — Social Media All-in-One, free-forever (BYOK)
**Platforms:** Web (PWA) · Desktop (Tauri 2, Windows/macOS/Linux) · Android (Capacitor) · Browser extension (WXT, Manifest V3)
**Date:** 2026-11-28 · **Status:** Phase 0 — PRD done, repo setup next (Prompt 0.2)
**Model:** BYOK — the user brings their own free Gemini API key and their own platform accounts. The app itself is free; server cost is near-zero (Supabase + Cloudflare Workers free tiers, FFmpeg.wasm in the browser).
**Language:** UI in Bangla (default) + English, via i18n files. All user-facing text is in i18n files, never hardcoded.

> বাংলা সংক্ষেপ: একটাই অ্যাপে Facebook, Instagram, YouTube, TikTok, X, LinkedIn, Threads/Bluesky/Mastodon, WordPress/Blogger/Medium — পোস্ট শিডিউল, ক্যালেন্ডার, AI লেখা, ডিজাইন, ভিডিও, ইনবক্স, অ্যানালিটিক্স। AI আর প্ল্যাটফর্মের জন্য ইউজার নিজের ফ্রি কী/অ্যাকাউন্ট আনবে — তাই সারা জীবন ফ্রি রাখা যায়।

## 1. Personas

1. **Bulbul — solo creator / small business owner (primary).** Posts in Bangla and English, 3–5 platforms, wants one dashboard, no monthly fee, approval before anything goes live.
2. **Agency / multi-brand user.** Manages several brands/clients, needs workspaces, roles (owner/editor/approver/viewer), white-label, client approval flow.
3. **Viewer / approver.** Only reviews and approves drafts, never publishes directly.

## 2. User stories (per module)

### Core Scheduler
- As a creator, I can write one post and schedule it to Facebook, Instagram, YouTube, TikTok, X and LinkedIn, with per-platform previews and character limits, so I do not open six apps.
- As an editor, I submit a draft; as an approver, I approve or reject it with a comment; nothing publishes without approval (default ON).

### Visual Calendar
- As a creator, I can see a week/month calendar, drag a post to a new time, and click to edit it.

### Bulk & RSS
- As a creator, I can import 100 posts from a CSV (with row-level validation errors) and auto-create drafts from RSS feeds without duplicates.

### Workspaces & Team
- As an agency user, I can create a workspace per brand/client, invite members by email with roles, and keep each workspace's data separate (RLS).

### AI Studio (writing)
- As a creator, I can generate a caption per platform (tone, length, Bangla/English), hashtags, rewrites, and a 30-day content plan from 5 questions — using my own free Gemini key, stored locally encrypted.
- As a creator, I can ask "what was my best post last month?" and get an answer from my real analytics rows (Ask-Your-Data, read-only queries only, no raw SQL access for the model).

### Creative Studio
- As a creator, I can design a post in a layer editor (text, shapes, images, undo/redo, platform presets), use my Brand Kit (logo, 3 colours, 2 fonts), and use free stock photos (Unsplash/Pexels, own key, attribution kept).

### Video & Avatar
- As a creator, I can make a 30-second 9:16 faceless video (slides + voiceover + auto-captions) with FFmpeg.wasm in the browser, from 10 Reels/Shorts templates.
- Avatar talking video is Phase 7 later, BYOK only — the UI shows "Add your key to enable" until then.

### Inbox & Automation
- As a creator, I can read comments/messages from all connected Pages/Instagram in one threaded inbox, reply, assign, and use saved replies.
- As a creator, I can set If/Then rules (e.g. comment containing keyword X → send ONE DM with the link, add a tag, notify me), with a run log, daily cap, opt-out keyword, and human approval for AI replies by default.

### Analytics & Listening
- As a creator, I can see reach, engagement, best-time heatmap, top posts, and per-platform comparison, and export CSV/PDF.
- Keyword monitoring uses only official search/mention endpoints where they exist. No scraping, no auto-commenting on third-party posts.

### Extras
- Link-in-bio page + QR code, published as a static page; WordPress/Blogger/Medium publishing; MCP server so Claude/ChatGPT can create drafts, schedule, and read metrics (publish_now needs confirmation, every call logged).

### Update Center (user requirement)
- As a user, when a platform (Facebook, YouTube, etc.) changes its API, or a new app version exists, I get a notification in Bangla that clearly says what changed, which feature is affected, and exactly what I need to do (e.g. "অ্যাপটি ১.৪.০-এ আপডেট করুন, সেটিংস → YouTube → পুনরায় লগইন করুন").
- Severity is `optional` or `required`; below `minSupported` the app shows an Update screen instead of normal use.

## 3. MVP vs later

**MVP (Phases 0–5):** web shell + auth + workspaces, scheduler + calendar + provider interface, Facebook/Instagram + YouTube (own keys), bulk CSV + RSS, desktop + Android + extension shells, Update Center (app updates), AI writer (BYOK Gemini), 30-day planner.
**Later (Phases 6–9):** Creative Studio, Video Studio, Inbox + Comment-to-DM + rules, Analytics + Listening, Bio pages + blog publishing, MCP server, platform API watcher (canary + changelog diff).
**Explicitly later / optional:** X and TikTok publishing (paid/audit-gated — disabled card with setup steps, never a silent failure), Avatar video (BYOK adapter stub in MVP).

## 4. Non-goals

- No scraping of social feeds, no fake clicks, no bulk unsolicited messaging, no auto-commenting for spam (account-ban risk).
- No server-side AI cost for the developer: no shared AI credits, no unlimited free generation for everyone.
- No storing plaintext platform tokens on the client; tokens live server-side, encrypted.
- No publishing without approval by default.

## 5. Free-tier risks

| Risk | Impact | Mitigation |
|---|---|---|
| Meta App Review refused/delayed | Facebook/Instagram posting blocked for public users | Each user uses their own Developer-mode app first; draft/share mode fallback; review guide + screen recording |
| YouTube quota (default 10,000 units/day) | Uploads blocked when quota is used | Per-user own Google Cloud key (BYOK); quota meter in Settings with a clear Bangla message |
| X API paid / very limited free | X posting limited | Optional plugin; disabled card with setup steps |
| TikTok audit required | Direct posting blocked until audit | Draft/inbox upload mode first |
| Free-tier limits change | Supabase/Workers/Gemini limits move | Plugin architecture + api-watch watcher + pre-written "feature paused" message |
| Automation → spam flag | Account restricted/banned | Rate limits, opt-out, daily cap, human approval default |

## 6. What to cut if a platform API is unavailable

- If a platform has no usable API: keep its card disabled with step-by-step setup instructions; never fake success.
- If AI key/quota is missing: AI features show "Add your free Gemini key" (5-minute Bangla guide), the rest of the app still works.
- If Avatar provider is unavailable: faceless video (slides + voiceover + captions) stays; avatar stays a BYOK stub.
- If a store rejects the app: distribute via GitHub Releases (APK / EXE / DMG / extension zip) — no store fee needed.

## 7. Done-when (Phase 0)

- PRD.md exists in `docs/` (this file) and is under 4 pages.
- Repo setup (Prompt 0.2) passes `pnpm install` and `pnpm -r typecheck`.
- Every later prompt follows the structure in `docs/GUIDE-BN.md` §6: CONTEXT / GOAL / CONSTRAINTS / DONE WHEN / FIRST show a plan and wait for OK.
