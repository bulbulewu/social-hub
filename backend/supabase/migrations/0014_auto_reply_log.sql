-- 0014_auto_reply_log.sql — AI auto-replies with test mode (Phase 11).
--
-- auto_reply_log: one row per auto-reply evaluation, so the UI can
-- show exactly what WOULD have been sent in test mode (message,
-- recipient, rule, timestamp) and what was actually sent or blocked
-- in live mode. `status` is would_send | sent | blocked; `mode` is
-- the rule's mode at evaluation time (test | live); `reason` is the
-- engine reason (test_mode | live_not_enabled | matched | daily_cap |
-- dedupe | opted_out | opted_out_now | window_closed |
-- per_user_limit | no_match | send_failed). `reply_text` is the exact text that
-- would have gone out (or did go out) — with {name} already filled in.
--
-- workspaces.live_auto_replies_enabled: the explicit per-workspace
-- opt-in for LIVE auto-sends. Default false — nothing is ever
-- auto-sent unless a workspace owner/editor deliberately enables it
-- (two-step: toggle + confirm in the UI). live_auto_replies_confirmed_at
-- records when the opt-in was confirmed.
--
-- automation_rules.auto_reply_mode: 'test' | 'live' per rule.
-- Default 'test' for new rows. Existing rows are backfilled to 'live':
-- they were created as live Comment-to-DM rules (Phase 8) and behaved
-- live, so changing them to test silently would break live rules that
-- already send. They still need the workspace opt-in before anything
-- is sent again (the engine gates every live send on it), so the
-- backfill changes no sending behaviour until the opt-in is granted.
-- automation_rules.ai_reply: true when the rule's DM text was drafted
-- by Gemini (BYOK) rather than typed by hand.
--
-- RLS: same rule as every other workspace table (migration 0001) —
-- members read the log; the inbox Worker writes with the service role
-- key and bypasses RLS on purpose (no client insert/update policy,
-- like automation_runs in 0004).
--
-- APPLY in the Supabase dashboard SQL editor. Direct Postgres is
-- blocked from this VM, so this migration is code only — it is NEVER
-- applied by the agent that wrote it.
create table if not exists public.auto_reply_log (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  rule_id uuid references public.automation_rules (id) on delete set null,
  trigger_ref text not null,
  recipient_id text not null,
  recipient_name text,
  provider text not null check (provider in ('facebook', 'instagram')),
  reply_text text,
  mode text not null default 'test' check (mode in ('test', 'live')),
  status text not null check (status in ('would_send', 'sent', 'blocked')),
  reason text not null,
  created_at timestamptz not null default now()
);
create index if not exists auto_reply_log_workspace_idx
  on public.auto_reply_log (workspace_id, created_at desc);
create index if not exists auto_reply_log_rule_idx
  on public.auto_reply_log (rule_id, created_at desc);

alter table public.workspaces
  add column if not exists live_auto_replies_enabled boolean not null default false,
  add column if not exists live_auto_replies_confirmed_at timestamptz;

alter table public.automation_rules
  add column if not exists auto_reply_mode text not null default 'test'
    check (auto_reply_mode in ('test', 'live')),
  add column if not exists ai_reply boolean not null default false;

-- Backfill: every row present now predates Phase 11 and was a live
-- Comment-to-DM rule, so mark them all 'live'. Rows created after
-- this migration get the 'test' default unless the UI sets 'live'.
update public.automation_rules set auto_reply_mode = 'live';

alter table public.auto_reply_log enable row level security;

-- auto_reply_log: members read (the log is evidence); the Worker
-- writes with the service role key, so no client insert/update policy.
create policy "auto_reply_log_select_member" on public.auto_reply_log
  for select using (public.is_workspace_member(workspace_id));
