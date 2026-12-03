-- 0013_report_schedules.sql — scheduled report delivery (Phase 11).
--
-- report_schedules: a user configures a scheduled analytics report —
-- format (PDF and/or CSV), frequency (daily / weekly / monthly) and a
-- delivery destination (in-app archive, the default, or email).
-- report_archives: one row per generated file. The metrics Worker
-- (backend/workers/metrics, nightly 02:00 UTC cron + POST
-- /run-reports) runs due schedules, generates the report from the
-- `metrics` table, saves each file to the Supabase Storage bucket
-- `report-archives`, records the row here, and — only when the
-- schedule has an email destination AND the Worker has a RESEND_API_KEY
-- secret — emails the file via Resend. With no key, nothing is sent
-- and the report is archived instead (status
-- "email_not_configured").
--
-- DELIVERY HONESTY: there is NO Google Drive automation in this app
-- (no Drive OAuth), so no Drive upload path exists. The UI tells the
-- user to download the archived report and save it to Drive manually.
-- There is also NO SMTP sending in the Worker (Cloudflare Workers
-- have no SMTP client) — email goes through Resend only, or not at
-- all. The schedule shape deliberately has no SMTP fields.
--
-- SETUP (coordinator / dashboard, not this file): create the private
-- Storage bucket `report-archives` and set the Worker secrets
-- RESEND_API_KEY + REPORT_FROM_EMAIL (see
-- backend/workers/metrics/wrangler.toml).
--
-- RLS: same rule as every other workspace table (migration 0001) — a
-- user sees a row only if they are a member of the workspace.
-- Schedules: members read; owner/editor write. Archives: members
-- read; only the service role (the metrics Worker) writes — the
-- browser never inserts archive rows, so there is no insert/update/
-- delete policy for authenticated users.
--
-- APPLY AFTER 0012, in the Supabase dashboard SQL editor. Direct
-- Postgres is blocked from this VM (TLS fails), so this migration is
-- code only — it is NEVER applied by the agent that wrote it.

create table if not exists public.report_schedules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) > 0 and char_length(name) <= 100),
  formats text not null default 'pdf'
    check (formats in ('pdf', 'csv', 'pdf_csv')),
  frequency text not null default 'weekly'
    check (frequency in ('daily', 'weekly', 'monthly')),
  -- Weekly only: 0 = Sunday … 6 = Saturday (UTC). Monthly only: 1–28.
  day_of_week smallint check (day_of_week is null or (day_of_week >= 0 and day_of_week <= 6)),
  day_of_month smallint check (day_of_month is null or (day_of_month >= 1 and day_of_month <= 28)),
  -- Hour of day the report is due, 0–23 UTC. Default 2 = the metrics cron hour.
  hour_utc smallint not null default 2 check (hour_utc >= 0 and hour_utc <= 23),
  -- 'archive' (in-app archive, the default) or 'email' (+ email address).
  destination_kind text not null default 'archive'
    check (destination_kind in ('archive', 'email')),
  destination_email text check (
    destination_email is null
    or destination_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ),
  enabled boolean not null default true,
  last_run_at timestamptz,
  last_run_status text check (
    last_run_status is null
    or last_run_status in ('ok', 'failed', 'email_not_configured', 'no_data')
  ),
  last_run_error text,
  next_run_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- An email destination must carry an address; an archive destination must not.
  check (
    (destination_kind = 'email' and destination_email is not null)
    or (destination_kind = 'archive' and destination_email is null)
  )
);

-- Due schedules for one run: enabled rows whose next run has arrived.
create index if not exists report_schedules_due_idx
  on public.report_schedules (next_run_at) where enabled = true;
create index if not exists report_schedules_workspace_idx
  on public.report_schedules (workspace_id);

create table if not exists public.report_archives (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references public.report_schedules (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  filename text not null,
  format text not null check (format in ('pdf', 'csv')),
  -- Path inside the `report-archives` Storage bucket.
  storage_path text not null,
  period_label text not null default '',
  delivered_via text not null default 'archive'
    check (delivered_via in ('archive', 'email', 'archive+email')),
  status text not null default 'ok'
    check (status in ('ok', 'failed', 'email_not_configured', 'no_data')),
  generated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists report_archives_schedule_idx
  on public.report_archives (schedule_id, generated_at desc);
create index if not exists report_archives_workspace_idx
  on public.report_archives (workspace_id, generated_at desc);

alter table public.report_schedules enable row level security;
alter table public.report_archives enable row level security;

-- report_schedules: members read; owner/editor write.
drop policy if exists "report_schedules_select_member" on public.report_schedules;
create policy "report_schedules_select_member" on public.report_schedules
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "report_schedules_write_editor" on public.report_schedules;
create policy "report_schedules_write_editor" on public.report_schedules
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "report_schedules_update_editor" on public.report_schedules;
create policy "report_schedules_update_editor" on public.report_schedules
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "report_schedules_delete_editor" on public.report_schedules;
create policy "report_schedules_delete_editor" on public.report_schedules
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- report_archives: members read only. No write policies on purpose:
-- only the service role (the metrics Worker) inserts archive rows.
drop policy if exists "report_archives_select_member" on public.report_archives;
create policy "report_archives_select_member" on public.report_archives
  for select using (public.is_workspace_member(workspace_id));

drop trigger if exists set_updated_at on public.report_schedules;
create trigger set_updated_at before update on public.report_schedules
  for each row execute function public.set_updated_at();
