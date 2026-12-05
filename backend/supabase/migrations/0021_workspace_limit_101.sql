-- 0021_workspace_limit_101.sql — multi-workspace Phase A, Workstream 1 (backend).
--
-- ADDITIVE ONLY. No UPDATE/DELETE of existing rows, no dropped tables or
-- columns, no RLS policy changes. Every risky statement is wrapped in a
-- DO block that catches its failure, logs a NOTICE, and lets the rest of
-- the migration continue — this file must never abort partway.
--
-- APPLY in the Supabase dashboard SQL editor. Direct Postgres is blocked
-- from this VM, so this migration is code only — it is NEVER applied by
-- the agent that wrote it.
--
-- Contents:
--   1. workspaces.description column (new, default '').
--   2. Server-side 101-workspace limit: BEFORE INSERT trigger on
--      workspaces. The number 101 MUST match MAX_WORKSPACES in
--      apps/web/src/lib/workspaces.ts (the single source of truth in
--      app code). The trigger raises an exception whose message starts
--      with the literal `workspace_limit_reached`; client code matches
--      on that literal (see createLiveWorkspace -> 'limit-reached').
--   3. Unique workspace name per creator (trimmed, case-insensitive).
--   4. One social account per platform per workspace — EXCEPT YouTube.
--   5. Cascade audit (verification only — see the DO block at the end).
--
-- "Test Workspace" is NOT touched by any statement here: no row is
-- updated or deleted, and the YouTube exemption in (4) exists precisely
-- because Test Workspace already holds TWO active `youtube`
-- social_accounts rows (মজার ধামাকা + VoiceofDeenDastaan), which the
-- v0.2.7 multi-channel YouTube feature deliberately allows.

-- ---------------------------------------------------------------------------
-- 1. workspaces.description
-- ---------------------------------------------------------------------------
alter table public.workspaces
  add column if not exists description text not null default '';

-- ---------------------------------------------------------------------------
-- 2. 101-workspace limit trigger (server-side enforcement)
--
-- Counts the creator's existing workspaces BEFORE the new row lands, so
-- the 101st insert for a user succeeds (count is 100) and the 102nd
-- fails — even for a direct API insert that bypasses the app UI.
-- A per-user advisory lock serialises concurrent inserts for the same
-- creator, so two simultaneous 102nd inserts cannot both slip past
-- the count check. (Advisory locks are transaction-scoped here and
-- released automatically; they lock nothing else.)
-- ---------------------------------------------------------------------------
create or replace function public.enforce_workspace_limit()
returns trigger
language plpgsql
as $$
declare
  v_count integer;
begin
  -- Serialise inserts per creator; concurrent inserts for *other*
  -- users are unaffected.
  perform pg_advisory_xact_lock(hashtext(new.created_by::text));
  select count(*) into v_count
    from public.workspaces
   where created_by = new.created_by;
  if v_count >= 101 then
    -- Message MUST start with the literal `workspace_limit_reached`:
    -- apps/web/src/lib/workspaces.ts maps it to 'limit-reached'.
    -- The number 101 MUST match MAX_WORKSPACES there.
    raise exception 'workspace_limit_reached: user % already has % workspaces (max 101)',
      new.created_by, v_count;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_workspace_limit on public.workspaces;
create trigger enforce_workspace_limit
  before insert on public.workspaces
  for each row execute function public.enforce_workspace_limit();

-- ---------------------------------------------------------------------------
-- 3. Unique workspace name per creator (trimmed, case-insensitive)
--
-- Bengali + English names are both allowed, e.g. "Voice of Deen
-- Dastaan" vs "voice of deen dastaan" collide, as do "  Foo  " and
-- "foo". If pre-existing duplicate names make the index fail, the DO
-- block logs a NOTICE naming the duplicates and the migration
-- continues WITHOUT the index (a later cleanup + re-run can add it).
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  begin
    create unique index if not exists workspaces_creator_name_unique_idx
      on public.workspaces (created_by, lower(btrim(name)));
  exception when others then
    raise notice '0021: workspaces_creator_name_unique_idx NOT created (%). Pre-existing duplicate workspace names per creator:',
      sqlerrm;
    for r in
      select created_by,
             lower(btrim(name)) as normalized_name,
             count(*) as row_count,
             string_agg(name, ' | ') as names
        from public.workspaces
       group by created_by, lower(btrim(name))
      having count(*) > 1
    loop
      raise notice '0021: duplicate workspace name: created_by=%, normalized_name=%, rows=%, names=%',
        r.created_by, r.normalized_name, r.row_count, r.names;
    end loop;
  end;
end $$;

-- ---------------------------------------------------------------------------
-- 4. One social account per platform per workspace — EXCEPT YouTube
--
-- CRITICAL: Test Workspace ALREADY has TWO active `youtube`
-- social_accounts rows (মজার ধামাকা + VoiceofDeenDastaan). The v0.2.7
-- multi-channel YouTube feature deliberately allows several YouTube
-- accounts per workspace (see backend/workers/scheduler/src/
-- youtubeOAuth.ts: matched by channel, not by workspace), so a plain
-- unique (workspace_id, provider) index would FAIL on existing data
-- and break this migration. The partial index below exempts YouTube
-- (`where provider <> 'youtube'`) for exactly that reason.
--
-- Safe for the other providers: the non-YouTube OAuth callback
-- (backend/workers/scheduler/src/platformOAuth.ts storeConnection)
-- looks up the existing (workspace_id, provider) row and PATCHes it
-- in place — it never inserts a second row for the same platform —
-- so no live reconnect flow can trip this index. Note the index
-- counts rows of ANY status (including 'revoked' / 'needs_reconnect'):
-- reconnecting must keep updating the existing row, not inserting.
-- ---------------------------------------------------------------------------
do $$
begin
  begin
    create unique index if not exists social_accounts_one_per_platform_idx
      on public.social_accounts (workspace_id, provider)
      where provider <> 'youtube';
  exception when others then
    raise notice '0021: social_accounts_one_per_platform_idx NOT created (%). Duplicate non-YouTube (workspace_id, provider) rows exist; see pg_indexes / re-run after cleanup.',
      sqlerrm;
  end;
end $$;

-- ---------------------------------------------------------------------------
-- 5. CASCADE AUDIT (verification only — no DDL changes made here)
--
-- Every table with a workspace_id FK to public.workspaces was grepped
-- across backend/supabase/migrations/0001..0020. RESULT: every direct
-- workspace_id FK already declares ON DELETE CASCADE, so NO
-- constraint had to be dropped/recreated by this migration. Deleting
-- a workspace therefore already deletes all of its rows below.
--
--   table                          | cascade | action
--   -------------------------------|---------|--------
--   workspace_members (0001)       | yes     | none
--   social_accounts (0001)         | yes     | none
--   posts (0001)                   | yes     | none
--   rss_feeds (0003)               | yes     | none
--   inbox_messages (0004)          | yes     | none
--   automation_rules (0004)        | yes     | none
--   automation_runs (0004)         | yes     | none
--   inbox_opt_outs (0004)          | yes     | none
--   metrics (0005)                 | yes     | none
--   keyword_monitors (0005)        | yes     | none
--   queues (0010)                  | yes     | none
--   kpi_goals (0012)               | yes     | none
--   report_schedules (0013)        | yes     | none
--   report_archives (0013)         | yes     | none
--   auto_reply_log (0014)          | yes     | none
--   bulk_operations (0015)         | yes     | none
--   webhook_subscriptions (0017)   | yes     | none
--   webhook_deliveries (0017)      | yes     | none
--   api_keys (0018)                | yes     | none
--   share_links (0019)             | yes     | none
--   tracked_youtube_channels (0020)| yes     | none
--
-- Indirectly covered (no workspace_id of their own; cascade through
-- their parent, all ON DELETE CASCADE): post_targets -> posts,
-- rss_seen -> rss_feeds, queue_items -> queues/posts,
-- youtube_oauth_tokens + platform_oauth_tokens -> social_accounts,
-- youtube_growth_snapshots + youtube_growth_seen_videos ->
-- tracked_youtube_channels. (evergreen is columns on posts/workspaces,
-- not a table; 0002/0007/0008/0011/0016 add no workspace_id FK.)
--
-- The DO block below re-verifies this at apply time: if any direct
-- workspace_id FK ever lacks ON DELETE CASCADE it is reported with a
-- NOTICE (and the migration still completes). It changes nothing.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select conrelid::regclass::text as table_name,
           conname as constraint_name,
           pg_get_constraintdef(oid) as definition
      from pg_constraint
     where contype = 'f'
       and confrelid = 'public.workspaces'::regclass
       and pg_get_constraintdef(oid) not like '%ON DELETE CASCADE%'
  loop
    raise notice '0021 cascade audit: % (constraint %) does NOT cascade: %',
      r.table_name, r.constraint_name, r.definition;
  end loop;
end $$;
