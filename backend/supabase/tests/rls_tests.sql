-- Social Hub — RLS tests for migration 0001
-- Phase 1, Prompt 1.2. Run AFTER applying 0001_init.sql, against a real
-- Supabase project (there is none yet — these tests are NOT runnable in
-- demo mode; they document exactly what to verify once a project exists).
--
-- How to run:
--   1. Create two test users in Supabase Auth (user A and user B).
--   2. As A: create a workspace, add yourself as owner, add one post,
--      one social_account and one post_target (SQL in §B, run as A via the
--      Supabase SQL editor with "Run as user A" / a session JWT).
--   3. Run this file as a Postgres superuser/service-role (RLS bypassed)
--      for the structural checks in §A, then run the §B queries as user B
--      and confirm every SELECT returns 0 rows and every write fails.
--
-- §A — Structural checks (run as service role; each DO block RAISES if
-- the expectation fails, so a silent run = all checks passed).
-- ---------------------------------------------------------------------------

-- A1. RLS is enabled on every table.
do $$
declare
  t text;
  missing text[] := '{}';
begin
  for t in select unnest(array[
    'profiles', 'workspaces', 'workspace_members',
    'social_accounts', 'posts', 'post_targets'
  ]) loop
    if not exists (
      select 1 from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t and c.relrowsecurity
    ) then
      missing := missing || t;
    end if;
  end loop;
  if array_length(missing, 1) > 0 then
    raise exception 'RLS NOT enabled on: %', array_to_string(missing, ', ');
  end if;
  raise notice 'A1 OK — RLS enabled on all 6 tables';
end $$;

-- A2. At least one policy exists per table per operation family we rely on.
do $$
declare
  expected constant text[] := array[
    'profiles', 'workspaces', 'workspace_members',
    'social_accounts', 'posts', 'post_targets'
  ];
  t text;
  n int;
begin
  foreach t in array expected loop
    select count(*) into n from pg_policies
    where schemaname = 'public' and tablename = t;
    if n < 3 then
      raise exception 'Table % has only % policies (expected >= 3)', t, n;
    end if;
  end loop;
  raise notice 'A2 OK — every table has >= 3 policies';
end $$;

-- A3. Check constraints hold the exact enum values from the spec.
do $$
begin
  -- posts.status
  perform 1 from pg_constraint
  where conname = 'posts_status_check' and conrelid = 'public.posts'::regclass;
  if not found then raise exception 'posts status check constraint missing'; end if;
  -- workspace_members.role
  perform 1 from pg_constraint
  where conname = 'workspace_members_role_check'
    and conrelid = 'public.workspace_members'::regclass;
  if not found then raise exception 'workspace_members role check constraint missing'; end if;
  -- social_accounts.status
  perform 1 from pg_constraint
  where conname = 'social_accounts_status_check'
    and conrelid = 'public.social_accounts'::regclass;
  if not found then raise exception 'social_accounts status check constraint missing'; end if;
  -- post_targets.status + uniqueness
  perform 1 from pg_constraint
  where conname = 'post_targets_status_check'
    and conrelid = 'public.post_targets'::regclass;
  if not found then raise exception 'post_targets status check constraint missing'; end if;
  perform 1 from pg_constraint
  where conname = 'post_targets_post_id_social_account_id_key'
    and conrelid = 'public.post_targets'::regclass;
  if not found then raise exception 'post_targets (post_id, social_account_id) unique key missing'; end if;
  raise notice 'A3 OK — status/role check constraints + post_targets uniqueness present';
end $$;

-- A4. Helper functions exist (policies depend on them).
do $$
begin
  perform 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'is_workspace_member';
  if not found then raise exception 'is_workspace_member() missing'; end if;
  perform 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'has_workspace_role';
  if not found then raise exception 'has_workspace_role() missing'; end if;
  perform 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'handle_new_user';
  if not found then raise exception 'handle_new_user() missing'; end if;
  raise notice 'A4 OK — helper functions present';
end $$;

-- A5. No table stores a plaintext token column.
-- (social_accounts must expose only encrypted_token_ref, never a token.)
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'social_accounts'
      and column_name in ('token', 'access_token', 'plaintext_token', 'secret')
  ) then
    raise exception 'social_accounts has a plaintext token column — forbidden';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'social_accounts'
      and column_name = 'encrypted_token_ref'
  ) then
    raise exception 'social_accounts.encrypted_token_ref missing';
  end if;
  raise notice 'A5 OK — no plaintext token column; encrypted_token_ref present';
end $$;

-- A6. Migration 0007: the workspace creator can SELECT the row they
-- just created (before the membership row exists). Without this, an
-- insert().select() returns zero rows and the app cannot confirm the
-- workspace was saved (bug 2026-11-30: workspaces vanished on reload).
do $$
declare
  qual text;
begin
  select pg_get_expr(pol.qual, pol.polrelid) into qual
  from pg_policy pol
  join pg_class c on c.oid = pol.polrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'workspaces'
    and pol.polname = 'workspaces_select_member';
  if qual is null then
    raise exception 'workspaces_select_member policy missing';
  end if;
  if qual not like '%created_by = auth.uid()%' then
    raise exception 'workspaces_select_member does not let the creator read their own row: %', qual;
  end if;
  raise notice 'A6 OK — workspaces_select_member covers the creator (0007)';
end $$;

-- §B — Behavioural tests (run as user B; every statement must return
-- 0 rows / fail). Replace the UUIDs with the rows user A created.
-- Expected result for EACH query: 0 rows. Expected result for each
-- INSERT/UPDATE/DELETE: "new row violates row-level security policy".
-- ---------------------------------------------------------------------------
-- -- B1 profiles:   select * from public.profiles where id = '<A-user-id>';  -- 0 rows
-- -- B2 workspaces: select * from public.workspaces where id = '<A-workspace-id>';  -- 0 rows
-- -- B3 members:    select * from public.workspace_members where workspace_id = '<A-workspace-id>';  -- 0 rows
-- -- B4 accounts:   select * from public.social_accounts where workspace_id = '<A-workspace-id>';  -- 0 rows
-- -- B5 posts:      select * from public.posts where workspace_id = '<A-workspace-id>';  -- 0 rows
-- -- B6 targets:    select * from public.post_targets where post_id = '<A-post-id>';  -- 0 rows
-- -- B7 write as B into A's workspace (must FAIL):
-- --   insert into public.posts (workspace_id, body, created_by)
-- --   values ('<A-workspace-id>', 'intruder post', '<B-user-id>');
-- -- B8 update as B (must FAIL / 0 rows affected):
-- --   update public.posts set body = 'intruder' where id = '<A-post-id>';
-- -- B9 creator read (migration 0007, run as A right after creating a
-- -- workspace but BEFORE inserting the membership row): the creator
-- -- must see their own row — select returns 1 row. As user B the
-- -- same select must still return 0 rows (B2 above).
-- --   select * from public.workspaces where id = '<A-workspace-id>';
--
-- One SQL test per table (B1–B6) + write tests (B7–B8) = coverage for all
-- 6 tables. DONE WHEN (Prompt 1.2): two test users cannot read each
-- other's workspace data — verified by B1–B6 returning 0 rows as user B.
