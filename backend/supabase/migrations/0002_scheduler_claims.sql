-- Social Hub — migration 0002: scheduler idempotency claims
-- Phase 2, Prompt 2.3. Applies to a Supabase (Postgres) project.
--
-- The Cloudflare Worker scheduler (backend/workers/scheduler) runs every
-- minute and can fire twice for the same post (overlapping cron runs).
-- To guarantee a post is never published twice, the Worker *claims* a
-- post_target before publishing: it sets locked_at + attempt_id only
-- where the row is still pending and unlocked (or the lock is stale).
-- Only the worker that wins the claim publishes; the loser skips the row.
-- locked_at is cleared when the target is marked published/failed.
-- A lock older than 10 minutes is treated as stale (crashed run) and
-- may be claimed again.

alter table public.post_targets
  add column if not exists locked_at timestamptz,
  add column if not exists attempt_id text,
  add column if not exists external_id text;

create index if not exists post_targets_due_idx
  on public.post_targets (status, locked_at)
  where status = 'pending';

-- No RLS change: the Worker uses the service role key (server-side only,
-- never in the repo) and bypasses RLS; client policies from 0001 are
-- untouched.
