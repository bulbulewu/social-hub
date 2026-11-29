-- Social Hub — migration 0001: core tables + Row Level Security
-- Phase 1, Prompt 1.2. Applies to a Supabase (Postgres) project.
-- Run with: supabase db push   (or psql against your project)
--
-- SECURITY: no plaintext platform tokens are stored anywhere here.
-- social_accounts.encrypted_token_ref holds only a *reference* to a token
-- encrypted server-side (e.g. Supabase Vault / Worker secret). The client
-- never sees a token value.
-- RLS rule of thumb: a user sees a row only if they are a member of the
-- workspace that owns it. Two users in different workspaces see nothing
-- of each other (see backend/supabase/tests/rls_tests.sql).

create extension if not exists "pgcrypto";

-- Keep updated_at fresh.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- profiles — one row per auth user, created automatically on signup
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', new.email))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- workspaces
-- ---------------------------------------------------------------------------
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- workspace_members — role: owner | editor | approver | viewer
-- ---------------------------------------------------------------------------
create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'approver', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

-- ---------------------------------------------------------------------------
-- social_accounts — connected platform accounts (token stored encrypted,
-- server-side only; this table keeps only a reference to it)
-- ---------------------------------------------------------------------------
create table if not exists public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null,
  display_name text,
  encrypted_token_ref text,
  status text not null default 'active'
    check (status in ('active', 'needs_reconnect', 'revoked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- posts
-- ---------------------------------------------------------------------------
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  body text not null default '',
  media jsonb not null default '[]'::jsonb,
  status text not null default 'draft'
    check (status in ('draft', 'pending_approval', 'scheduled', 'published', 'failed')),
  scheduled_at timestamptz,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists posts_workspace_scheduled_idx
  on public.posts (workspace_id, scheduled_at) where status = 'scheduled';

-- ---------------------------------------------------------------------------
-- post_targets — one row per (post, social account)
-- ---------------------------------------------------------------------------
create table if not exists public.post_targets (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'published', 'failed')),
  error text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (post_id, social_account_id)
);

-- ---------------------------------------------------------------------------
-- Helper functions (SECURITY DEFINER so RLS policies can read membership)
-- NOTE: these are `language sql`, so Postgres validates their bodies at
-- creation time — they MUST come after the tables they query
-- (workspace_members), otherwise creation fails with 42P01
-- "relation public.workspace_members does not exist".
-- ---------------------------------------------------------------------------
create or replace function public.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = auth.uid()
  );
$$;

create or replace function public.workspace_role(p_workspace_id uuid)
returns text
language sql
security definer
stable
as $$
  select wm.role from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.user_id = auth.uid()
  limit 1;
$$;

create or replace function public.has_workspace_role(
  p_workspace_id uuid, p_roles text[]
)
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = auth.uid()
      and wm.role = any (p_roles)
  );
$$;

-- updated_at triggers
drop trigger if exists set_updated_at on public.profiles;
create trigger set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.workspaces;
create trigger set_updated_at before update on public.workspaces
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.social_accounts;
create trigger set_updated_at before update on public.social_accounts
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.posts;
create trigger set_updated_at before update on public.posts
  for each row execute function public.set_updated_at();

-- ===========================================================================
-- Row Level Security — users only see rows of workspaces they belong to
-- ===========================================================================
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.social_accounts enable row level security;
alter table public.posts enable row level security;
alter table public.post_targets enable row level security;

-- profiles: own row, plus profiles of people sharing a workspace with you
-- (so member lists can show names).
drop policy if exists "profiles_select_own_or_shared" on public.profiles;
create policy "profiles_select_own_or_shared" on public.profiles
  for select using (
    id = auth.uid()
    or exists (
      select 1 from public.workspace_members wm1
      join public.workspace_members wm2
        on wm2.workspace_id = wm1.workspace_id
      where wm1.user_id = auth.uid() and wm2.user_id = profiles.id
    )
  );
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());
drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (id = auth.uid());

-- workspaces: members can read; only the creator (owner) can change/delete.
drop policy if exists "workspaces_select_member" on public.workspaces;
create policy "workspaces_select_member" on public.workspaces
  for select using (public.is_workspace_member(id));
drop policy if exists "workspaces_insert_creator" on public.workspaces;
create policy "workspaces_insert_creator" on public.workspaces
  for insert with check (created_by = auth.uid());
drop policy if exists "workspaces_update_owner" on public.workspaces;
create policy "workspaces_update_owner" on public.workspaces
  for update using (public.has_workspace_role(id, array['owner']))
  with check (public.has_workspace_role(id, array['owner']));
drop policy if exists "workspaces_delete_owner" on public.workspaces;
create policy "workspaces_delete_owner" on public.workspaces
  for delete using (public.has_workspace_role(id, array['owner']));

-- workspace_members: members can read the roster; only owners manage it.
-- (The creator adds themselves as owner right after creating a workspace;
-- the app inserts that row with the workspace owner's session.)
drop policy if exists "members_select_member" on public.workspace_members;
create policy "members_select_member" on public.workspace_members
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "members_insert_owner_or_self_first" on public.workspace_members;
create policy "members_insert_owner_or_self_first" on public.workspace_members
  for insert with check (
    user_id = auth.uid()
    and not exists (select 1 from public.workspace_members m where m.workspace_id = workspace_members.workspace_id)
    or public.has_workspace_role(workspace_id, array['owner'])
  );
drop policy if exists "members_update_owner" on public.workspace_members;
create policy "members_update_owner" on public.workspace_members
  for update using (public.has_workspace_role(workspace_id, array['owner']))
  with check (public.has_workspace_role(workspace_id, array['owner']));
drop policy if exists "members_delete_owner_or_self" on public.workspace_members;
create policy "members_delete_owner_or_self" on public.workspace_members
  for delete using (
    public.has_workspace_role(workspace_id, array['owner']) or user_id = auth.uid()
  );

-- social_accounts: members read; owner/editor write.
drop policy if exists "social_accounts_select_member" on public.social_accounts;
create policy "social_accounts_select_member" on public.social_accounts
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "social_accounts_write_editor" on public.social_accounts;
create policy "social_accounts_write_editor" on public.social_accounts
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "social_accounts_update_editor" on public.social_accounts;
create policy "social_accounts_update_editor" on public.social_accounts
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "social_accounts_delete_editor" on public.social_accounts;
create policy "social_accounts_delete_editor" on public.social_accounts
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- posts: members read; owner/editor/approver write (viewer is read-only).
-- Approvers can change status (approve/reject); editors create drafts.
drop policy if exists "posts_select_member" on public.posts;
create policy "posts_select_member" on public.posts
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "posts_insert_writer" on public.posts;
create policy "posts_insert_writer" on public.posts
  for insert with check (
    created_by = auth.uid()
    and public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver'])
  );
drop policy if exists "posts_update_writer" on public.posts;
create policy "posts_update_writer" on public.posts
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
drop policy if exists "posts_delete_writer" on public.posts;
create policy "posts_delete_writer" on public.posts
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- post_targets: readable by workspace members; writable by owner/editor.
drop policy if exists "post_targets_select_member" on public.post_targets;
create policy "post_targets_select_member" on public.post_targets
  for select using (
    exists (
      select 1 from public.posts p
      where p.id = post_targets.post_id
        and public.is_workspace_member(p.workspace_id)
    )
  );
drop policy if exists "post_targets_insert_writer" on public.post_targets;
create policy "post_targets_insert_writer" on public.post_targets
  for insert with check (
    exists (
      select 1 from public.posts p
      where p.id = post_targets.post_id
        and public.has_workspace_role(p.workspace_id, array['owner', 'editor'])
    )
  );
drop policy if exists "post_targets_update_writer" on public.post_targets;
create policy "post_targets_update_writer" on public.post_targets
  for update using (
    exists (
      select 1 from public.posts p
      where p.id = post_targets.post_id
        and public.has_workspace_role(p.workspace_id, array['owner', 'editor'])
    )
  )
  with check (
    exists (
      select 1 from public.posts p
      where p.id = post_targets.post_id
        and public.has_workspace_role(p.workspace_id, array['owner', 'editor'])
    )
  );
drop policy if exists "post_targets_delete_writer" on public.post_targets;
create policy "post_targets_delete_writer" on public.post_targets
  for delete using (
    exists (
      select 1 from public.posts p
      where p.id = post_targets.post_id
        and public.has_workspace_role(p.workspace_id, array['owner', 'editor'])
    )
  );
