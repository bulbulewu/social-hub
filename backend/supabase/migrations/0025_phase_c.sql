-- 0025_phase_c.sql — Phase C commercial-gap features (v0.5.0).
--
-- Adds, additively only:
--   posts.first_comment          first-comment text posted right after
--                                publish where the platform API allows
--   posts.campaign               campaign tag for grouping/filtering
--   post_targets.first_comment_* per-target first-comment outcome
--                                (pending/publishing/published/failed/
--                                unsupported + platform comment id +
--                                error + last attempt time for the
--                                stale-claim retry)
--   social_accounts.token_expires_at / last_verified_at
--                                non-secret connection-health metadata
--                                the browser may read (token VALUES
--                                stay in the service-role-only tables)
--   hashtag_groups               saved hashtag groups per workspace
--   saved_captions               saved captions / signatures
--
-- No credentials live in these tables/columns. The scheduler Worker
-- writes first-comment outcomes + health stamps with the service
-- role; the browser uses the RLS policies below.
--
-- APPLY AFTER 0024, in the Supabase dashboard SQL editor. All code is
-- backward-compatible before it: optional post columns are dropped
-- on insert/update when missing, hashtag groups / saved captions
-- fall back to this-browser storage, and the health panel shows
-- status only. This migration is code only — it is NEVER applied by
-- the agent that wrote it.

alter table public.posts
  add column if not exists first_comment text,
  add column if not exists campaign text;

alter table public.post_targets
  add column if not exists first_comment_status text
    check (first_comment_status in
      ('pending', 'publishing', 'published', 'failed', 'unsupported')),
  add column if not exists first_comment_id text,
  add column if not exists first_comment_error text,
  add column if not exists first_comment_attempted_at timestamptz;

create index if not exists post_targets_first_comment_idx
  on public.post_targets (first_comment_status)
  where first_comment_status in ('pending', 'publishing');

alter table public.social_accounts
  add column if not exists token_expires_at timestamptz,
  add column if not exists last_verified_at timestamptz;

-- ---------------------------------------------------------------------------
-- hashtag_groups — one row per saved group (name + hashtag text)
-- ---------------------------------------------------------------------------
create table if not exists public.hashtag_groups (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  hashtags text not null default '',
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hashtag_groups_workspace_idx
  on public.hashtag_groups (workspace_id);

-- ---------------------------------------------------------------------------
-- saved_captions — reusable caption text and signatures
-- ---------------------------------------------------------------------------
create table if not exists public.saved_captions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  body text not null default '',
  kind text not null default 'caption'
    check (kind in ('caption', 'signature')),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists saved_captions_workspace_idx
  on public.saved_captions (workspace_id);

drop trigger if exists set_updated_at on public.hashtag_groups;
create trigger set_updated_at before update on public.hashtag_groups
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.saved_captions;
create trigger set_updated_at before update on public.saved_captions
  for each row execute function public.set_updated_at();

-- ===========================================================================
-- Row Level Security — same conventions as 0010: workspace members read;
-- owner/editor/approver write (viewer is read-only).
-- ===========================================================================
alter table public.hashtag_groups enable row level security;
alter table public.saved_captions enable row level security;

drop policy if exists "hashtag_groups_select_member" on public.hashtag_groups;
create policy "hashtag_groups_select_member" on public.hashtag_groups
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "hashtag_groups_insert_writer" on public.hashtag_groups;
create policy "hashtag_groups_insert_writer" on public.hashtag_groups
  for insert with check (
    created_by = auth.uid()
    and public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver'])
  );
drop policy if exists "hashtag_groups_update_writer" on public.hashtag_groups;
create policy "hashtag_groups_update_writer" on public.hashtag_groups
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
drop policy if exists "hashtag_groups_delete_writer" on public.hashtag_groups;
create policy "hashtag_groups_delete_writer" on public.hashtag_groups
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));

drop policy if exists "saved_captions_select_member" on public.saved_captions;
create policy "saved_captions_select_member" on public.saved_captions
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "saved_captions_insert_writer" on public.saved_captions;
create policy "saved_captions_insert_writer" on public.saved_captions
  for insert with check (
    created_by = auth.uid()
    and public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver'])
  );
drop policy if exists "saved_captions_update_writer" on public.saved_captions;
create policy "saved_captions_update_writer" on public.saved_captions
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
drop policy if exists "saved_captions_delete_writer" on public.saved_captions;
create policy "saved_captions_delete_writer" on public.saved_captions
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
