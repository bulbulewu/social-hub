-- 0010_queues.sql — content queues / recurring queues (Phase 11).
--
-- A queue is an ordered list of post drafts that goes out on a
-- repeating cadence: daily at HH:MM, every N days, or N times per
-- week. The scheduler Worker (backend/workers/scheduler) drains due
-- queues in order — when a queue is due it takes its next item and
-- schedules the post through the existing publish path
-- (posts.status='scheduled' + post_targets). Queued items must
-- ALREADY be approved: a post only becomes 'scheduled' after the
-- approval flow, and the Worker never auto-approves — an unapproved
-- item is marked 'skipped' at drain time, never published.
--
-- No credentials live in these tables. The scheduler Worker reads
-- them with the service role key (it must see every workspace's due
-- queues, like due posts); the browser client uses the RLS policies
-- below (workspace members only).
--
-- APPLY AFTER 0009, in the Supabase dashboard SQL editor. Direct
-- Postgres is blocked from this VM (TLS fails), so this migration is
-- code only — it is NEVER applied by the agent that wrote it.

-- ---------------------------------------------------------------------------
-- queues — one row per recurring queue
-- ---------------------------------------------------------------------------
create table if not exists public.queues (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  -- Target platforms (platform ids, e.g. 'facebook', 'youtube').
  -- The drain schedules the post's targets for these platforms;
  -- platforms with no connected social account are skipped by the
  -- Worker (the post still goes out on the connected ones).
  platforms text[] not null default '{}'::text[],
  -- Cadence: 'daily' | 'every_n_days' | 'times_per_week'.
  cadence_type text not null default 'daily'
    check (cadence_type in ('daily', 'every_n_days', 'times_per_week')),
  -- "HH:MM" wall-clock time in `timezone` (validated by the app;
  -- the Worker treats an invalid value as a never-due queue).
  time_of_day text not null default '09:00',
  -- every_n_days: gap between runs (>= 1). Day 0 is the queue's
  -- creation date in its timezone.
  interval_days int,
  -- times_per_week: weekdays, 0 = Sunday .. 6 = Saturday.
  days_of_week int[],
  -- IANA timezone for the wall-clock time (e.g. 'Asia/Dhaka').
  timezone text not null default 'Asia/Dhaka',
  status text not null default 'active'
    check (status in ('active', 'paused')),
  -- Next scheduled drain (UTC). Null until the Worker computes the
  -- first run, or when the cadence can no longer fire (then the
  -- Worker pauses the queue).
  next_run_at timestamptz,
  last_run_at timestamptz,
  -- Exactly-once claim, same pattern as post_targets (migration
  -- 0002): a second cron fire loses the claim and skips the queue.
  locked_at timestamptz,
  attempt_id text,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists queues_workspace_idx
  on public.queues (workspace_id);
create index if not exists queues_due_idx
  on public.queues (next_run_at) where status = 'active';

-- ---------------------------------------------------------------------------
-- queue_items — ordered references to post drafts
-- ---------------------------------------------------------------------------
create table if not exists public.queue_items (
  id uuid primary key default gen_random_uuid(),
  queue_id uuid not null references public.queues (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  -- Order inside the queue (0 = next to go out). The app renumbers
  -- on reorder; the Worker always takes the lowest-position 'queued'
  -- item.
  position int not null default 0,
  status text not null default 'queued'
    check (status in ('queued', 'scheduled', 'published', 'failed', 'skipped')),
  -- Why a 'skipped'/'failed' item ended that way (e.g. "post not
  -- approved yet" or the publish error from post_targets).
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (queue_id, post_id)
);
create index if not exists queue_items_queue_position_idx
  on public.queue_items (queue_id, position) where status = 'queued';

-- updated_at triggers
drop trigger if exists set_updated_at on public.queues;
create trigger set_updated_at before update on public.queues
  for each row execute function public.set_updated_at();
drop trigger if exists set_updated_at on public.queue_items;
create trigger set_updated_at before update on public.queue_items
  for each row execute function public.set_updated_at();

-- ===========================================================================
-- Row Level Security — same conventions as 0001: workspace members read;
-- owner/editor/approver write (viewer is read-only).
-- ===========================================================================
alter table public.queues enable row level security;
alter table public.queue_items enable row level security;

-- queues: members read; owner/editor/approver write.
drop policy if exists "queues_select_member" on public.queues;
create policy "queues_select_member" on public.queues
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "queues_insert_writer" on public.queues;
create policy "queues_insert_writer" on public.queues
  for insert with check (
    created_by = auth.uid()
    and public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver'])
  );
drop policy if exists "queues_update_writer" on public.queues;
create policy "queues_update_writer" on public.queues
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
drop policy if exists "queues_delete_writer" on public.queues;
create policy "queues_delete_writer" on public.queues
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- queue_items: readable by workspace members (via the parent queue);
-- writable by owner/editor/approver.
drop policy if exists "queue_items_select_member" on public.queue_items;
create policy "queue_items_select_member" on public.queue_items
  for select using (
    exists (
      select 1 from public.queues q
      where q.id = queue_items.queue_id
        and public.is_workspace_member(q.workspace_id)
    )
  );
drop policy if exists "queue_items_insert_writer" on public.queue_items;
create policy "queue_items_insert_writer" on public.queue_items
  for insert with check (
    exists (
      select 1 from public.queues q
      where q.id = queue_items.queue_id
        and public.has_workspace_role(q.workspace_id, array['owner', 'editor', 'approver'])
    )
  );
drop policy if exists "queue_items_update_writer" on public.queue_items;
create policy "queue_items_update_writer" on public.queue_items
  for update using (
    exists (
      select 1 from public.queues q
      where q.id = queue_items.queue_id
        and public.has_workspace_role(q.workspace_id, array['owner', 'editor', 'approver'])
    )
  )
  with check (
    exists (
      select 1 from public.queues q
      where q.id = queue_items.queue_id
        and public.has_workspace_role(q.workspace_id, array['owner', 'editor', 'approver'])
    )
  );
drop policy if exists "queue_items_delete_writer" on public.queue_items;
create policy "queue_items_delete_writer" on public.queue_items
  for delete using (
    exists (
      select 1 from public.queues q
      where q.id = queue_items.queue_id
        and public.has_workspace_role(q.workspace_id, array['owner', 'editor'])
    )
  );
