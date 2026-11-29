# পরের ধাপ — প্রম্পট ১.১ (Google AI Studio Build মোডে কপি করুন)

**অবস্থা (২০২৬-১১-২৮):** ফেজ ০ শেষ ✅ — PRD তৈরি (প্রম্পট ০.১), pnpm + turborepo মনোরেপো সেটআপ শেষ (প্রম্পট ০.২, `pnpm install` আর `pnpm -r typecheck` পাস, প্রথম git কমিট 8812a9f)। এখনো কোনো ফ্রেমওয়ার্ক বসানো হয়নি — শুধু খালি প্যাকেজ।

**এখন:** ফেজ ১, প্রম্পট ১.১ — ওয়েব UI শেল। Google AI Studio খুলে **Build মোড** বেছে নিন, নিচের পুরো ব্লকটা কপি করে বসান।

```text
CONTEXT: We are building 'Social Hub' — a free-forever (BYOK) Social Media All-in-One app: web (PWA), desktop (Tauri 2), Android (Capacitor), browser extension (WXT MV3). Phase 0 is done: PRD exists (personas, 11 modules, MVP vs later, free-tier risks) and a pnpm + turborepo monorepo exists with placeholder packages only — no app frameworks installed yet. This step is a standalone UI prototype only; it will later be brought into apps/web in the monorepo.

GOAL: Build a responsive web app (React + Vite + TypeScript + Tailwind) called 'Social Hub' — the UI shell only. Layout: left sidebar (Dashboard, Composer, Calendar, Inbox, Media, Analytics, Automations, Settings, Updates), top bar with workspace switcher and a bell icon. Each page shows a proper empty-state screen. Add dark/light theme and a Bangla/English toggle using an i18n file (default Bangla). Make it an installable PWA with an offline shell.

CONSTRAINTS: Use a clean modern design, mobile-first, keyboard accessible. Use mock data only, no backend, no API calls, no API keys or secrets anywhere. All Bangla/English text lives in i18n files, never hardcoded. One prompt = one feature — build only the shell in this step, no scheduler, auth, or publishing logic yet.

DONE WHEN: The sidebar navigates to all 9 pages, each shows its empty state, the theme toggle and Bangla/English toggle both work, and the app installs as a PWA and loads its shell offline.

FIRST: Show a short plan and wait for my OK before writing code.
```

## প্রম্পট ১.১-এর পর যা করবেন

1. AI Studio-তে প্রোটোটাইপটা চালিয়ে দেখুন — ৯টি পাতা, খালি অবস্থা (empty state), থিম আর ভাষা বদল, PWA ইনস্টল — সব ঠিক আছে কি না।
2. আউটপুট / এক্সপোর্ট করা কোডটা Muse-কে পাঠান — মিলিয়ে দেখে `apps/web/`-এ আনার ধাপ সাজিয়ে দেবে।
3. তারপর প্রম্পট ১.২ (Antigravity, Supabase Auth + ওয়ার্কস্পেস) — **তার আগে** Supabase প্রজেক্ট বানিয়ে URL আর anon key `.env`-এ রাখতে হবে। সব প্রম্পট আছে: `docs/GUIDE-BN.md` — ফেজ ০–৯, প্রম্পট ০.১ থেকে ৯.৫ পর্যন্ত।

## মনে রাখার ছোট কথা

- Git পরিচয় ঠিক আছে — Bulbul Ahmed <vo3bulbul03@gmail.com>।
- `.env` কখনো GitHub-এ যাবে না।
