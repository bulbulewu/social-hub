-- Social Hub — migration 0005: post metrics + keyword monitors
-- (Phase 9, Prompt 9.1).
--
-- metrics: one row per (published post target, fetch date) — the
-- nightly metrics Worker (backend/workers/metrics) pulls each
-- published post's numbers from its provider's getMetrics() and
-- upserts here. `fetched_at` is the snapshot time; the Analytics
-- page aggregates the latest snapshot per post. Unique per
-- (post_target_id, fetched date) so a rerun on the same day never
-- duplicates a snapshot.
--
-- keyword_monitors: the user's listening keywords (see
-- packages/core/src/listening.ts). Only YouTube has a free official
-- search endpoint today; monitors for other platforms are stored
-- but report not_available and are never scraped. `last_alert_id`
-- tracks the newest mention already alerted, so an alert is never
-- sent twice.
--
-- RLS: same rule as every other workspace table (migration 0001) — a
-- user sees a row only if they are a member of the workspace. The
-- metrics Worker uses the service role key and bypasses RLS on
-- purpose (it writes snapshots for all workspaces).
--
-- DEPENDENCY: migrations 0001–0004 must be applied first. Like the
-- others, apply via the Supabase dashboard SQL editor — direct
-- Postgres TLS is blocked from this VM (see docs/PROGRESS.md).

create table if not exists public.metrics (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  post_target_id uuid references public.post_targets (id) on delete set null,
  provider text not null,
  external_id text not null,
  reach integer not null default 0 check (reach >= 0),
  impressions integer not null default 0 check (impressions >= 0),
  likes integer not null default 0 check (likes >= 0),
  comments integer not null default 0 check (comments >= 0),
  shares integer not null default 0 check (shares >= 0),
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
-- One snapshot per (target, day): a rerun on the same day upserts
-- instead of duplicating. (Expression unique INDEX — a UNIQUE
-- constraint cannot hold an expression.)
-- NOTE: fetched_at::date is NOT immutable (timestamptz→date depends on
-- the session timezone), so Postgres refuses it in an index (42P17).
-- Pin the day to UTC — the metrics Worker also works in UTC — which
-- IS immutable.
create unique index if not exists metrics_target_day_idx
  on public.metrics (post_target_id, external_id, ((fetched_at AT TIME ZONE 'UTC')::date));
create index if not exists metrics_workspace_fetched_idx
  on public.metrics (workspace_id, fetched_at desc);
create index if not exists metrics_post_idx
  on public.metrics (post_id, fetched_at desc);

create table if not exists public.keyword_monitors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  keyword text not null check (char_length(keyword) > 0 and char_length(keyword) <= 100),
  platform text not null default 'any'
    check (platform in ('any', 'youtube', 'facebook', 'instagram', 'x', 'tiktok', 'linkedin')),
  enabled boolean not null default true,
  last_alert_id text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists keyword_monitors_workspace_idx
  on public.keyword_monitors (workspace_id, enabled);

drop trigger if exists set_updated_at on public.keyword_monitors;
create trigger set_updated_at before update on public.keyword_monitors
  for each row execute function public.set_updated_at();

-- Keyword alerts surface in the Inbox as their own channel, so the
-- inbox_messages channel check gains 'keyword_alert' (Phase 9).
-- The constraint name is the auto-generated one from migration 0004.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'inbox_messages_channel_check'
  ) then
    alter table public.inbox_messages drop constraint inbox_messages_channel_check;
    alter table public.inbox_messages
      add constraint inbox_messages_channel_check
      check (channel in ('comment', 'message', 'keyword_alert'));
  end if;
end $$;

-- ===========================================================================
-- Row Level Security — members-only, like migration 0001
-- ===========================================================================
alter table public.metrics enable row level security;
alter table public.keyword_monitors enable row level security;

-- metrics: members read; the Worker writes with the service role key,
-- so no client insert/update policy (clients never write metrics).
create policy "metrics_select_member" on public.metrics
  for select using (public.is_workspace_member(workspace_id));

-- keyword_monitors: members read; owner/editor manage.
create policy "keyword_monitors_select_member" on public.keyword_monitors
  for select using (public.is_workspace_member(workspace_id));
create policy "keyword_monitors_insert_editor" on public.keyword_monitors
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
create policy "keyword_monitors_update_editor" on public.keyword_monitors
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
create policy "keyword_monitors_delete_editor" on public.keyword_monitors
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));
