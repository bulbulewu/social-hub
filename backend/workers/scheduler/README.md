# Scheduler Worker — README

Cloudflare Worker that publishes due Social Hub posts every minute
(Phase 2, Prompt 2.3).

## How it works

1. **Cron Trigger** (`* * * * *`, see `wrangler.toml`) fires `scheduled()`.
2. `runScheduler` (in `src/scheduler.ts`) lists due targets from Supabase
   (`posts` status `scheduled`, `scheduled_at <= now`, target `pending`).
3. Each target is **claimed** first (`locked_at` + `attempt_id`, migration
   `0002_scheduler_claims.sql`): a second overlapping cron run loses the
   claim and skips the row. This is the exactly-once guarantee, together
   with the provider-side idempotency key (`PostInput.id` = target id).
4. The matching provider's `publish()` runs with retry + exponential
   backoff (transient / rate-limited only; permanent errors fail at once).
5. `post_targets` is updated to `published` (with `external_id`) or
   `failed` (with `error`); the parent post rolls up to `published` when
   all its targets are published, `failed` when all have settled failed.

## Secrets (Worker secrets only — never in the repo)

| Secret | Purpose |
| --- | --- |
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key (bypasses RLS on purpose) |
| `SCHEDULER_SECRET` | Optional Bearer token for manual `POST /run` |
| `ALLOW_MOCK_PUBLISH` | Set to `true` ONLY for local testing |
| `DRY_RUN` | Set to `true` to log only, change nothing |

Set them with `wrangler secret put <NAME>`.

## Honest status

- **No Cloudflare account, no Supabase project, no platform
  credentials exist yet.** This Worker has never been deployed.
- **No real provider is registered by default.** Without
  `ALLOW_MOCK_PUBLISH=true` the Worker skips every due post and
  publishes nothing. Real adapters (Facebook, Instagram, YouTube…)
  land in Phase 3.
- The exactly-once behaviour is proven by the local harness
  (`src/scheduler.test.ts`): in-memory store + MockProvider, 20 due
  posts, run twice + concurrently — each publishes exactly once.

## Run the tests

```sh
pnpm --filter @social-hub/scheduler test
pnpm --filter @social-hub/scheduler typecheck
```

## Deploy (when a Cloudflare account exists)

```sh
npx wrangler deploy
curl -X POST "https://<worker>/run?dry_run=1" \
  -H "Authorization: Bearer $SCHEDULER_SECRET"
```
