# Social Hub — Architecture (placeholder)

This file will hold the canonical architecture from Phase 1 onward:
apps (web / desktop / android / extension), shared packages
(core / ui / providers / ai / media / update-client), backend
(Supabase + Cloudflare Workers), and the two-layer update system
(app updates + platform API watcher).

Until then, the architecture reference is docs/GUIDE-BN.md section 3
and the product spec is docs/PRD.md.

The update payloads served to the apps follow the schema in
docs/GUIDE-BN.md section 5 (`release/version.json`,
`release/changelog.json`, `release/platform-status.json`).
