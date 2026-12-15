-- 0024_analytics_safety_audit.sql — v0.4.0 Phase 3 (spec items 7-9):
-- real per-post analytics, approval + safety, audit log.
--
-- APPLY ORDER: after 0023 (per-workspace Meta connections), in the
-- Supabase dashboard SQL editor. Direct Postgres is blocked from
-- this VM, so this migration is code only — it is NEVER applied by
-- the agent that wrote it. All Phase 3 code is backward-compatible
-- before it is applied:
--   * approval setting falls back to the per-workspace browser
--     setting (the pre-0024 behaviour) and the scheduler keeps the
--     legacy status-only rule (pending_approval never publishes);
--   * audit writes fail soft and the audit UI shows an honest
--     "setup pending" state;
--   * analytics refresh still runs and reports real numbers in its
--     response; stored snapshots use the old columns until the
--     nullable columns below exist.
--
-- WHAT:
-- 1. workspace_safety_settings — the approval toggle + workspace
--    timezone move server-side (they were browser-localStorage
--    only, so the scheduler could not enforce them). One row per
--    workspace; the web app creates it from the existing local
--    setting on first load after this migration, so nobody's
--    current choice flips. Missing row = not migrated yet.
-- 2. posts.approved_by / approved_at / duplicate_override — who
--    approved a post and when (the scheduler fails closed for a
--    scheduled-but-unapproved post in an approval-required
--    workspace), and the explicit duplicate-override flag.
--    Existing scheduled/published posts are backfilled as approved
--    at creation time so nothing already queued stops publishing.
-- 3. metrics nullable fields + views + unavailable_fields — a
--    metric a platform does not expose is stored NULL
--    (unavailable), never 0; a real 0 stays 0.
-- 4. audit_log — per-workspace who did what, when. Sanitized
--    metadata only (see @social-hub/core sanitizeAuditMetadata);
--    never tokens/secrets. Members read their workspace's log;
--    members insert only rows naming themselves as actor; the
--    Workers write system rows (published/failed) with the
--    service role. No update/delete policies: append-only.

-- ---------------------------------------------------------------------------
-- 1. Workspace safety settings
-- ---------------------------------------------------------------------------
create table if not exists public.workspace_safety_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  approval_required boolean not null default true,
  timezone text not null default 'Asia/Dhaka',
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.workspace_safety_settings enable row level security;

drop policy if exists "safety_settings_select_member" on public.workspace_safety_settings;
create policy "safety_settings_select_member" on public.workspace_safety_settings
  for select using (public.is_workspace_member(workspace_id));
-- Owner/approver manage the approval toggle (same roles that can
-- approve posts); editors/viewers can read but not change it.
drop policy if exists "safety_settings_insert_approver" on public.workspace_safety_settings;
create policy "safety_settings_insert_approver" on public.workspace_safety_settings
  for insert with check (
    public.has_workspace_role(workspace_id, array['owner', 'approver'])
  );
drop policy if exists "safety_settings_update_approver" on public.workspace_safety_settings;
create policy "safety_settings_update_approver" on public.workspace_safety_settings
  for update using (
    public.has_workspace_role(workspace_id, array['owner', 'approver'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['owner', 'approver'])
  );

drop trigger if exists set_updated_at on public.workspace_safety_settings;
create trigger set_updated_at before update on public.workspace_safety_settings
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Post approval stamp + duplicate override
-- ---------------------------------------------------------------------------
alter table public.posts
  add column if not exists approved_by uuid references auth.users (id) on delete set null;
alter table public.posts
  add column if not exists approved_at timestamptz;
alter table public.posts
  add column if not exists duplicate_override boolean not null default false;

-- Backfill: posts already scheduled/published under the old rules
-- count as approved (by their creator, at creation time) so the
-- scheduler's fail-closed rule never strands an existing queue.
update public.posts
set approved_by = created_by,
    approved_at = created_at
where approved_at is null
  and status in ('scheduled', 'published');

-- ---------------------------------------------------------------------------
-- 3. Metrics: unavailable is NULL, never a fake 0
-- ---------------------------------------------------------------------------
alter table public.metrics
  add column if not exists views integer check (views >= 0);
alter table public.metrics
  add column if not exists unavailable_fields text[] not null default '{}';
alter table public.metrics alter column reach drop not null;
alter table public.metrics alter column impressions drop not null;
alter table public.metrics alter column likes drop not null;
alter table public.metrics alter column comments drop not null;
alter table public.metrics alter column shares drop not null;

create index if not exists metrics_target_fetched_idx
  on public.metrics (post_target_id, fetched_at desc);

-- ---------------------------------------------------------------------------
-- 4. Audit log (append-only, workspace-scoped)
-- ---------------------------------------------------------------------------
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- NULL actor = system (scheduler/metrics Worker, service role).
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_display text,
  action text not null check (char_length(action) between 1 and 80),
  entity_type text,
  entity_id text,
  platform text,
  account_name text,
  account_id text,
  -- Sanitized by the writer (core sanitizeAuditMetadata): no
  -- tokens/secrets, no full post bodies.
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_workspace_created_idx
  on public.audit_log (workspace_id, created_at desc);
create index if not exists audit_log_workspace_action_idx
  on public.audit_log (workspace_id, action, created_at desc);

alter table public.audit_log enable row level security;

drop policy if exists "audit_log_select_member" on public.audit_log;
create policy "audit_log_select_member" on public.audit_log
  for select using (public.is_workspace_member(workspace_id));
-- A signed-in member may only append rows naming THEMSELVES as the
-- actor, in a workspace they belong to. System rows (actor NULL)
-- come from the Workers' service role, which bypasses RLS.
drop policy if exists "audit_log_insert_self" on public.audit_log;
create policy "audit_log_insert_self" on public.audit_log
  for insert with check (
    actor_user_id = auth.uid()
    and public.is_workspace_member(workspace_id)
  );
-- No update/delete policies on purpose: the log is append-only.
