-- Social Hub — migration 0004: Unified Inbox + Automation Rules
-- (Phase 8, Prompt 8).
--
-- inbox_messages: one row per incoming comment / direct message from a
-- connected Page / Instagram account, delivered by the inbox Worker
-- (backend/workers/inbox) from Meta webhooks. `external_id` is the
-- platform comment/message id — the dedupe key: the same webhook
-- delivered twice must never create two rows (unique per account).
-- `status`: new | replied | done. `assigned_to` is a workspace member
-- (auth.users id) or null. `ai_draft` holds a Gemini-drafted reply
-- that a human has NOT approved yet — it is never auto-sent.
--
-- automation_rules: If/Then rules (SocialBu-style). `trigger` is one
-- of keyword_comment | new_post | schedule. `conditions` and `actions`
-- are jsonb (see packages/core/src/inbox.ts for the exact shape:
-- conditions { platform, accountId, textContains }; actions are an
-- array of { kind: send_dm, text } | { kind: add_tag, tag } |
-- { kind: notify, note } | { kind: queue_repost }).
-- `daily_cap` defaults to 20 DMs/day per workspace (PRD).
--
-- automation_runs: the run log — one row per rule evaluation, so the
-- UI can show exactly what happened ("dm_sent" vs "no_dm: dedupe").
--
-- inbox_opt_outs: senders who wrote STOP / UNSUBSCRIBE. The Worker
-- checks this table before any DM; a row here means never message
-- that sender again. Unique per (workspace, provider, sender_id).
--
-- RLS: same rule as every other workspace table (migration 0001) — a
-- user sees a row only if they are a member of the workspace. The
-- inbox Worker uses the service role key and bypasses RLS on purpose
-- (it writes webhook deliveries for all workspaces).
--
-- DEPENDENCY: migrations 0001–0003 must be applied first (workspaces
-- table + is_workspace_member()). Like 0001–0003, this file is applied
-- via the Supabase dashboard SQL editor — direct Postgres TLS is
-- blocked from this VM (see docs/PROGRESS.md).

-- The inbox Worker (backend/workers/inbox) routes a webhook to a
-- workspace by the platform account id (Page id / IG user id) it
-- arrived for, so social_accounts gains that external id. (No token
-- lives here — only the id; tokens stay server-side, encrypted.)
alter table public.social_accounts
  add column if not exists external_account_id text;
create index if not exists social_accounts_external_idx
  on public.social_accounts (provider, external_account_id);

create table if not exists public.inbox_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null check (provider in ('facebook', 'instagram')),
  social_account_id uuid references public.social_accounts (id) on delete set null,
  external_id text not null,
  thread_id text,
  sender_id text not null,
  sender_name text,
  body text not null default '',
  channel text not null default 'comment' check (channel in ('comment', 'message')),
  post_external_id text,
  status text not null default 'new' check (status in ('new', 'replied', 'done')),
  assigned_to uuid references auth.users (id) on delete set null,
  tags text[] not null default '{}',
  ai_draft text,
  ai_draft_approved boolean not null default false,
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (social_account_id, external_id)
);
create index if not exists inbox_messages_workspace_status_idx
  on public.inbox_messages (workspace_id, status, received_at desc);
create index if not exists inbox_messages_thread_idx
  on public.inbox_messages (workspace_id, thread_id, received_at);

create table if not exists public.automation_rules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  trigger text not null check (trigger in ('keyword_comment', 'new_post', 'schedule')),
  keyword text,
  conditions jsonb not null default '{}'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  enabled boolean not null default true,
  daily_cap integer not null default 20 check (daily_cap >= 0),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists automation_rules_workspace_idx
  on public.automation_rules (workspace_id, enabled);

create table if not exists public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid references public.automation_rules (id) on delete set null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  trigger_ref text not null,
  action text not null,
  result text not null,
  created_at timestamptz not null default now()
);
create index if not exists automation_runs_workspace_idx
  on public.automation_runs (workspace_id, created_at desc);

create table if not exists public.inbox_opt_outs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null check (provider in ('facebook', 'instagram')),
  sender_id text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, provider, sender_id)
);

drop trigger if exists set_updated_at on public.inbox_messages;
create trigger set_updated_at before update on public.inbox_messages
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.automation_rules;
create trigger set_updated_at before update on public.automation_rules
  for each row execute function public.set_updated_at();

-- ===========================================================================
-- Row Level Security — members-only, like migration 0001
-- ===========================================================================
alter table public.inbox_messages enable row level security;
alter table public.automation_rules enable row level security;
alter table public.automation_runs enable row level security;
alter table public.inbox_opt_outs enable row level security;

-- inbox_messages: members read; owner/editor/approver write.
create policy "inbox_messages_select_member" on public.inbox_messages
  for select using (public.is_workspace_member(workspace_id));
create policy "inbox_messages_insert_writer" on public.inbox_messages
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
create policy "inbox_messages_update_writer" on public.inbox_messages
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
create policy "inbox_messages_delete_writer" on public.inbox_messages
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- automation_rules: members read; owner/editor manage.
create policy "automation_rules_select_member" on public.automation_rules
  for select using (public.is_workspace_member(workspace_id));
create policy "automation_rules_insert_editor" on public.automation_rules
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
create policy "automation_rules_update_editor" on public.automation_rules
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
create policy "automation_rules_delete_editor" on public.automation_rules
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- automation_runs: members read (the run log is evidence); the Worker
-- writes with the service role key, so no client insert/update policy.
create policy "automation_runs_select_member" on public.automation_runs
  for select using (public.is_workspace_member(workspace_id));

-- inbox_opt_outs: members read; owner/editor write (manual opt-out too).
create policy "inbox_opt_outs_select_member" on public.inbox_opt_outs
  for select using (public.is_workspace_member(workspace_id));
create policy "inbox_opt_outs_insert_editor" on public.inbox_opt_outs
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
create policy "inbox_opt_outs_delete_editor" on public.inbox_opt_outs
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));
