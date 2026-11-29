-- Social Hub — migration 0003: RSS auto-post tables (Phase 3, Prompt 3.4)
--
-- rss_feeds: one row per feed the user added (URL, template, frequency,
-- target platforms, draft vs scheduled).
-- rss_seen: guids already turned into posts — the dedupe record. A
-- second Worker run over the same feed finds every guid here and
-- creates nothing.
-- RLS: same rule as every other workspace table (migration 0001) —
-- a user sees a row only if they are a member of the workspace.

create table if not exists public.rss_feeds (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  url text not null,
  template text not null default '{title}\n{link}',
  frequency text not null default 'daily' check (frequency in ('hourly', 'daily', 'weekly')),
  platforms text[] not null default '{}',
  mode text not null default 'draft' check (mode in ('draft', 'scheduled')),
  schedule_delay_minutes integer not null default 60,
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rss_seen (
  id uuid primary key default gen_random_uuid(),
  feed_id uuid not null references public.rss_feeds (id) on delete cascade,
  guid text not null,
  created_at timestamptz not null default now(),
  unique (feed_id, guid)
);

create index if not exists rss_seen_feed_id_idx on public.rss_seen (feed_id);

alter table public.rss_feeds enable row level security;
alter table public.rss_seen enable row level security;

create policy "rss_feeds_select_member" on public.rss_feeds
  for select using (public.is_workspace_member(workspace_id));
-- Phase 9 security fix: writes used to allow ANY workspace member,
-- including viewers (who are read-only everywhere else). Now
-- owner/editor only, like posts. The RSS Worker uses the service
-- role key and bypasses RLS, so its writes are unaffected.
drop policy if exists "rss_feeds_insert_member" on public.rss_feeds;
create policy "rss_feeds_insert_editor" on public.rss_feeds
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "rss_feeds_update_member" on public.rss_feeds;
create policy "rss_feeds_update_editor" on public.rss_feeds
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "rss_feeds_delete_member" on public.rss_feeds;
create policy "rss_feeds_delete_editor" on public.rss_feeds
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

create policy "rss_seen_select_member" on public.rss_seen
  for select using (
    exists (
      select 1 from public.rss_feeds f
      where f.id = rss_seen.feed_id
        and public.is_workspace_member(f.workspace_id)
    )
  );
drop policy if exists "rss_seen_insert_member" on public.rss_seen;
create policy "rss_seen_insert_editor" on public.rss_seen
  for insert with check (
    exists (
      select 1 from public.rss_feeds f
      where f.id = rss_seen.feed_id
        and public.has_workspace_role(f.workspace_id, array['owner', 'editor'])
    )
  );
