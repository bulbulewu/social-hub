# Inbox Worker — Meta webhook receiver (Phase 8)

Receives Facebook Page + Instagram webhooks, stores comments/messages
in Supabase (`inbox_messages`), and runs the automation rules from
`@social-hub/core` — at most one DM per keyword comment, with opt-out,
dedupe, daily cap (default 20/day) and messaging-window enforcement.

**NOT DEPLOYED — no Cloudflare account exists.** The code + the local
test harness below are the deliverable; deployment is a PC/owner step.

## How it works

- `GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...`
  — Meta's verification handshake (token must equal `META_VERIFY_TOKEN`).
- `POST /webhook` — Meta event delivery. The raw body is verified
  against `X-Hub-Signature-256` (HMAC-SHA256, app secret) *before*
  parsing. Each entry's account id is resolved to a workspace via
  `social_accounts.external_account_id` (migration 0004); unknown
  accounts are skipped, never stored under a wrong workspace.
- `src/inboxWorker.ts` — env-agnostic core: store → evaluate (core
  rule engine) → send at most one DM via the Meta provider adapters
  → log the run in `automation_runs`. A failed send is logged as
  `dm_failed` and does NOT count as sent, so a redelivery can retry.
- `src/supabaseStore.ts` — Supabase REST store (service role key).

## Local test harness (no account, no Supabase, no Meta app)

```sh
pnpm --filter @social-hub/inbox-worker test   # 15 tests: exactly-one-DM,
                                              # dedupe, opt-out, cap,
                                              # non-keyword, signature
                                              # verification, handshake
```

## Deploy (owner step, needs a Cloudflare account)

```sh
cd backend/workers/inbox
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put META_APP_SECRET
npx wrangler secret put META_VERIFY_TOKEN        # invent a random token
npx wrangler secret put META_PAGE_ACCESS_TOKEN   # optional: Comment-to-DM
npx wrangler secret put META_PAGE_ID
npx wrangler deploy
```

Then in Meta for Developers → your app → Webhooks: subscribe to
`feed` (Page comments) and `messages`, set the callback URL to
`https://<worker>/webhook` and the verify token to `META_VERIFY_TOKEN`.

## Meta setup the user still has to do (no app exists yet)

1. Create a Meta developer app (Meta for Developers) — Development
   mode works on the developer's own Pages; public use needs App
   Review (`pages_messaging` for Facebook DMs,
   `instagram_manage_messages` for Instagram DMs) + Business
   verification. No review fee, but it takes time and documents.
2. Connect a Page (Facebook) / Professional account (Instagram) and
   store the Page/IG id in `social_accounts.external_account_id`
   (the app does this when the account connects).
3. Subscribe the Worker URL as the webhook (above) and apply
   migration `0004_inbox.sql` in the Supabase dashboard SQL editor.
4. Until then, everything runs in demo/mock mode: the web Inbox
   shows labelled demo threads, and no real DM is ever sent.
