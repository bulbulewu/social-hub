-- 0015_bulk_snapshots.sql — bulk operations with 1-hour rollback
-- (Phase 11).
--
-- A bulk reschedule / bulk delete first stores a pre-change snapshot
-- of every affected post — status, scheduled_at, targets, plus
-- body/media so a deleted post can be brought back exactly — in one
-- `bulk_operations` row. The web UI offers Undo while now() is
-- within expires_at (created_at + 1 hour); after that the undo
-- expires and the row may be pruned (see pruneExpiredOperations in
-- packages/core/src/bulkOps.ts).
--
-- One table, snapshot as jsonb: the snapshot shape is the app's Post
-- shape (packages/core/src/bulkOps.ts BulkPostSnapshot), which the
-- app already serialises; a separate snapshots table would only add
-- a join. No secrets live here — post bodies and media URLs only.
--
-- APPLY in the Supabase dashboard SQL editor (same as 0001/0007/
-- 0009). Direct Postgres is blocked from this VM, so this migration
-- is code only — it is NEVER applied by the agent that wrote it.
-- No Worker change is needed: the scheduler never touches this
-- table; the web client reads/writes it through RLS.
create table if not exists public.bulk_operations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('reschedule', 'delete')),
  post_ids uuid[] not null default '{}',
  snapshot jsonb not null default '[]'::jsonb,
  applied_count integer not null default 0,
  refused_count integer not null default 0,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  undone_at timestamptz
);

-- Latest operation per workspace first (undo banner + pruning).
create index if not exists bulk_operations_workspace_expires_idx
  on public.bulk_operations (workspace_id, expires_at desc);

alter table public.bulk_operations enable row level security;

-- RLS follows the posts policies from 0001: members read; writers
-- (owner/editor/approver) create and mark undone; owners/editors
-- delete (pruning). Viewers see the snapshot but cannot undo.
drop policy if exists "bulk_operations_select_member" on public.bulk_operations;
create policy "bulk_operations_select_member" on public.bulk_operations
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "bulk_operations_insert_writer" on public.bulk_operations;
create policy "bulk_operations_insert_writer" on public.bulk_operations
  for insert with check (
    created_by = auth.uid()
    and public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver'])
  );
drop policy if exists "bulk_operations_update_writer" on public.bulk_operations;
create policy "bulk_operations_update_writer" on public.bulk_operations
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor', 'approver']));
drop policy if exists "bulk_operations_delete_writer" on public.bulk_operations;
create policy "bulk_operations_delete_writer" on public.bulk_operations
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));
