# AGENTS.md — Social Hub

Rules for every AI agent working on this repo (vibe coding). Read this before writing code.

1. One prompt = one feature. Never ask for the whole app in one prompt.
2. Before code, show a short plan and wait for my OK: "FIRST: Show a short plan and wait for my OK before writing code."
3. After every prompt, run build/test, then `git commit`.
4. No API key, token or password in code — only `.env` or a secret manager. `.env` is never committed to GitHub.
5. Paste the platform's current official docs page text into the prompt; never let the AI guess an API method.
6. All Bangla/English text lives in i18n files, never hardcoded.
7. Every platform adapter has its own test with mocked API calls.
8. Run what the AI built and check it yourself — do not trust a "success" message alone.
9. If a task fails twice, open a new chat with a summary of the problem + the last working code.
10. At the end of every phase, update `docs/PROGRESS.md` so a new chat can pick up the state by reading it.

Prompt structure for every prompt:
```
CONTEXT: <what we are building, what finished before>
GOAL: <one result for this step>
CONSTRAINTS: <tech stack, free-tier limits, what not to touch>
DONE WHEN: <verification, e.g. "npm test passes, X is visible in preview">
FIRST: Show a short plan and wait for my OK before writing code.
```

Stack: React + Vite + TypeScript + Tailwind · Tauri 2 (desktop) · Capacitor (Android) · WXT MV3 (extension) · Supabase + Cloudflare Workers (free tiers) · Gemini API, BYOK only · FFmpeg.wasm (video, in browser).
