-- 0022_meta_graph_api.sql — Meta Graph API (Facebook Page + Instagram
-- professional account) via Worker secrets (Workstream B).
--
-- posts.labels: free-form labels on a post (the Meta test post is
-- labelled ["Voice of Deen Dastaan", "test"]; the web UI may let the
-- user label posts for filtering later). Additive only.
--
-- post_targets.external_url: the public permalink of the published
-- post, when the platform returns one (see scheduler markPublished).
-- Additive only.
--
-- platform_live_status: one row per (workspace, platform) recording
-- whether a real test post has ever landed on that platform
-- (live_verified + verified_at + test_post_id) and whether live
-- publishing is currently enabled for it (live_enabled). The
-- scheduler Worker writes this table with the service role key after
-- a successful Meta test post; the web app reads it to gate the
-- "Go live" switch. live_enabled defaults true so a workspace that
-- never touched the switch is not blocked once verified — the switch
-- only ever turns publishing OFF until a verified test post exists.
--
-- RLS: members SELECT only (same pattern as youtube_growth_snapshots
-- in migration 0020). NO client write policies: the scheduler Worker
-- writes with the service role key, like the metrics table in
-- migration 0005.
--
-- No Meta app exists yet (developer phone verification is still in
-- progress as of 2026-12-05) and no live Meta call has ever been
-- made from this repo — this migration only prepares the schema so
-- the integration works when the user supplies the Worker secrets.
--
-- APPLY in the Supabase dashboard SQL editor, after 0021. Direct
-- Postgres is blocked from this VM (TLS fails), so this migration is
-- code only — it is NEVER applied by the agent that wrote it.

alter table public.posts
  add column if not exists labels text[] not null default '{}';

alter table public.post_targets
  add column if not exists external_url text;

create table if not exists public.platform_live_status (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram')),
  live_verified boolean not null default false,
  verified_at timestamptz,
  test_post_id text,
  live_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, platform)
);

drop trigger if exists set_updated_at on public.platform_live_status;
create trigger set_updated_at before update on public.platform_live_status
  for each row execute function public.set_updated_at();

-- ===========================================================================
-- Row Level Security
-- ===========================================================================
alter table public.platform_live_status enable row level security;

-- platform_live_status: member-select ONLY — no client write
-- policies (the scheduler Worker writes with the service role key).
create policy "platform_live_status_select_member" on public.platform_live_status
  for select using (public.is_workspace_member(workspace_id));
