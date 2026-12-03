-- 0018_api_keys.sql — workspace-scoped API keys for the REST API
-- Worker (Phase 11, features 12 + 13).
--
-- SECURITY: only the SHA-256 hash of a key is ever stored here, plus
-- a public prefix (e.g. `shub_…`) so the UI can show which key is
-- which. The full key value is generated in the browser, shown ONCE
-- at creation, and never stored, logged or sent anywhere by the app
-- (same pattern as the MCP token hash in packages/mcp-server/src/
-- auth.ts). The REST API Worker (backend/workers/api) hashes the
-- presented Bearer key and looks the hash up here with the service
-- role key; a revoked key (revoked_at set) never authenticates.
--
-- RLS: same rule as every other workspace table (migration 0001) —
-- a user sees a row only if they are a member of the workspace.
-- Keys are managed by owner/editor only; there is no delete policy
-- on purpose — revocation (revoked_at) is the way a key dies, so a
-- revoked key stays visible in Settings as revoked instead of
-- vanishing silently. The Worker uses the service role key and
-- bypasses RLS on purpose (it must look a key up by hash alone).
--
-- DEPENDENCY: migrations 0001–0017 must be applied first. Like the
-- others, apply via the Supabase dashboard SQL editor — direct
-- Postgres TLS is blocked from this VM. This migration is code only
-- and is NEVER applied by the agent that wrote it.

-- Scopes the REST API Worker enforces per endpoint:
--   read:posts   — list scheduled posts, list accounts
--   write:posts  — create draft, schedule post, reschedule
--   publish      — publish now
--   analytics    — get metrics
create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) > 0 and char_length(name) <= 100),
  key_prefix text not null,
  key_hash text not null,
  scopes text[] not null default array['read:posts']::text[],
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint api_keys_scopes_check check (
    scopes <@ array['read:posts', 'write:posts', 'publish', 'analytics']::text[]
    and cardinality(scopes) > 0
  )
);

-- One hash, one key: the Worker looks a presented key up by hash.
create unique index if not exists api_keys_key_hash_uniq
  on public.api_keys (key_hash);

-- List a workspace's keys (Settings page).
create index if not exists api_keys_workspace_idx
  on public.api_keys (workspace_id, created_at desc);

drop trigger if exists set_updated_at on public.api_keys;
create trigger set_updated_at before update on public.api_keys
  for each row execute function public.set_updated_at();

-- ===========================================================================
-- Row Level Security — members-only, like migration 0001
-- ===========================================================================
alter table public.api_keys enable row level security;

drop policy if exists "api_keys_select_member" on public.api_keys;
create policy "api_keys_select_member" on public.api_keys
  for select using (public.is_workspace_member(workspace_id));

-- Only owner/editor may create a key (the browser inserts the hash,
-- never the key value — the value never leaves the browser).
drop policy if exists "api_keys_insert_editor" on public.api_keys;
create policy "api_keys_insert_editor" on public.api_keys
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- Revocation is an update of revoked_at; only owner/editor may do it.
drop policy if exists "api_keys_update_editor" on public.api_keys;
create policy "api_keys_update_editor" on public.api_keys
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- No delete policy on purpose: keys are revoked, never deleted.
