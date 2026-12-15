-- 0023_per_workspace_meta_connections.sql — v0.4.0 Phase 1:
-- per-workspace Meta (Facebook Page + Instagram) connections.
--
-- WHY: until now the Meta Page id / Page token / IG user id / IG
-- token lived ONLY as scheduler Worker secrets (one global set for
-- the whole deployment). Settings -> Connect verified those global
-- secrets and linked the SAME Page into whichever workspace asked —
-- connecting Facebook in the "Voice of Deen Dastaan" workspace
-- silently linked the মজার ধামাকা Page there. That is the critical
-- bug this migration fixes.
--
-- WHAT: one row per (workspace, platform) holding that workspace's
-- OWN Meta identity (external_account_id + display_name, fetched
-- from the Graph API and confirmed by the user before saving) and
-- its OWN token, encrypted at rest with AES-256-GCM under the
-- server-only Worker secret META_TOKEN_ENCRYPTION_KEY (see
-- backend/workers/scheduler/src/metaCrypto.ts). Only ciphertext +
-- nonce + key version are stored — never a plaintext token. The
-- ciphertext is additionally bound to (workspace, platform,
-- external account) as GCM additional authenticated data, so a row
-- copied into another workspace will not decrypt.
--
-- SECURITY: RLS is ON with NO policies, exactly like
-- platform_oauth_tokens (0009) — only the service role (the
-- scheduler Worker) can read or write this table. The browser can
-- never read even the ciphertext; it only ever receives the
-- account name + id from the Worker's /meta/status response.
-- social_accounts keeps the member-visible display row
-- (display_name + external_account_id, no token material).
--
-- linked_page_id: for Instagram rows, the Facebook Page the IG
-- professional account was verified to be linked to at connect
-- time (the Page-link check). The scheduler passes it to the
-- Instagram provider; the Page token for that check comes from the
-- SAME workspace's Facebook row when one exists.
--
-- expected_display_name: optional user-confirmed expected Page /
-- account name. When the connected display_name does not match it,
-- Settings shows a warning and offers Disconnect (never an
-- automatic removal).
--
-- MIGRATION / CLAIM PATH for the existing live connection: the
-- workspace that already test-post-verified the global Page/IG
-- (platform_live_status.live_verified = true, with an active
-- social_accounts row whose external_account_id matches the global
-- Worker secret) is seeded automatically, server-side, the first
-- time the Worker needs it after this migration is applied: the
-- Worker reads its own secrets, fetches the identity from Graph,
-- encrypts the token into a row for THAT workspace only, and from
-- then on never uses the global Page/IG secrets for publishing.
-- A workspace without a verified test post is never seeded, so the
-- wrongly-linked Page in another workspace gains nothing — it can
-- be disconnected there without touching the real workspace.
-- Token values never pass through chat, logs, commits, or the UI.
--
-- DEPLOY ORDER: apply this migration, then deploy the scheduler
-- Worker (with META_TOKEN_ENCRYPTION_KEY set — the deploy script
-- generates it once and records it in .env), then open Settings in
-- the already-live workspace once (or wait for the next scheduled
-- post) so the claim seed runs. Before this migration is applied
-- the new Worker keeps publishing ONLY for the already
-- test-post-verified workspace through the legacy secrets and
-- fails closed for every other workspace; after it is applied the
-- global Page/IG secrets are used solely for the one-time claim
-- seed and can be removed from the Worker afterwards.
--
-- APPLY in the Supabase dashboard SQL editor, after 0022. Direct
-- Postgres is blocked from this VM (TLS fails), so this migration
-- is code only — it is NEVER applied by the agent that wrote it.

create table if not exists public.meta_workspace_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram')),
  external_account_id text not null,
  display_name text not null,
  token_ciphertext text not null,
  token_nonce text not null,
  token_key_version integer not null default 1,
  linked_page_id text,
  expected_display_name text,
  verified_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, platform)
);

create index if not exists meta_workspace_connections_workspace_idx
  on public.meta_workspace_connections (workspace_id);

alter table public.meta_workspace_connections enable row level security;
-- No policies on purpose: only the service role may touch this
-- table (authenticated users get nothing — RLS with zero policies
-- denies all non-service-role access, ciphertext included).

drop trigger if exists set_updated_at on public.meta_workspace_connections;
create trigger set_updated_at before update on public.meta_workspace_connections
  for each row execute function public.set_updated_at();
