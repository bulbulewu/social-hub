-- 0012_kpi_goals.sql — custom KPI goals & targets (Phase 11).
--
-- WHY: per-workspace KPI targets the user sets — followers, reach,
-- posts per week, engagement rate — with progress shown on the
-- Analytics page. The web app stores goals in localStorage today
-- (apps/web/src/lib/kpiGoals.ts) in exactly this shape; this table is
-- the live home for the same rows once the migration is applied, so
-- the UI can move to Supabase without changing shape.
--
-- TARGET UNITS: followers / reach / posts_per_week are plain counts.
-- engagement_rate is stored as a PERCENT (5 = 5%) — the app converts
-- the analytics fraction (0.05) to percent before comparing.
-- current_value is a HAND-ENTERED current number, used for
-- `followers` only: no analytics row carries a follower count, so the
-- app never invents one — the user types their current followers on
-- the goal, and the UI says the number is hand-entered. For the other
-- metrics current_value stays NULL and progress comes from analytics.
--
-- SECURITY (same conventions as 0001): RLS is ON. Members of the
-- workspace can read its goals; only owner/editor roles can write
-- them (viewers and approvers are read-only, as with posts). One goal
-- per metric per workspace (unique constraint) — the UI enforces the
-- same rule before insert.
--
-- APPLY in the Supabase dashboard SQL editor. This migration is code
-- only — it is NEVER applied by the agent that wrote it.
create table if not exists public.kpi_goals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  metric text not null check (metric in ('followers', 'reach', 'posts_per_week', 'engagement_rate')),
  target numeric not null check (target > 0),
  period_start date not null default CURRENT_DATE,
  period_end date check (period_end is null or period_end >= period_start),
  current_value numeric check (current_value is null or current_value >= 0),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, metric)
);

-- List one workspace's goals (Analytics page load).
create index if not exists kpi_goals_workspace_idx
  on public.kpi_goals (workspace_id);

alter table public.kpi_goals enable row level security;

drop policy if exists "kpi_goals_select_member" on public.kpi_goals;
create policy "kpi_goals_select_member" on public.kpi_goals
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "kpi_goals_insert_editor" on public.kpi_goals;
create policy "kpi_goals_insert_editor" on public.kpi_goals
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "kpi_goals_update_editor" on public.kpi_goals;
create policy "kpi_goals_update_editor" on public.kpi_goals
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "kpi_goals_delete_editor" on public.kpi_goals;
create policy "kpi_goals_delete_editor" on public.kpi_goals
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

drop trigger if exists set_updated_at on public.kpi_goals;
create trigger set_updated_at before update on public.kpi_goals
  for each row execute function public.set_updated_at();
