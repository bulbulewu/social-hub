-- 0006_youtube_tokens.sql — server-only YouTube OAuth tokens
-- (YouTube publishing, 2026-11-30).
--
-- WHY a separate table: social_accounts.encrypted_token_ref holds only a
-- *reference* (see 0001) — and workspace members can SELECT
-- social_accounts (policy social_accounts_select_member), so a raw
-- refresh token must never live there. Refresh tokens live here instead:
-- RLS is ON with NO policies, so only the service role (the scheduler
-- Worker, via SUPABASE_SERVICE_ROLE_KEY) can read or write them. The
-- browser client never sees a token value; social_accounts keeps only
-- the reference `youtube_oauth_tokens:<row id>`.
-- Apply after 0005, in the Supabase dashboard SQL editor.
create table if not exists public.youtube_oauth_tokens (
  id uuid primary key default gen_random_uuid(),
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  refresh_token text not null,
  channel_id text not null,
  channel_title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One token per connected account.
create unique index if not exists youtube_oauth_tokens_account_uniq
  on public.youtube_oauth_tokens (social_account_id);

alter table public.youtube_oauth_tokens enable row level security;
-- No policies on purpose: only the service role may touch this table.
-- (Authenticated users get nothing here — RLS with zero policies
-- denies all non-service-role access.)

drop trigger if exists set_updated_at on public.youtube_oauth_tokens;
create trigger set_updated_at before update on public.youtube_oauth_tokens
  for each row execute function public.set_updated_at();
