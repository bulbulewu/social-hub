-- 0009_platform_oauth_tokens.sql — server-only OAuth / credential
-- storage for the 10 Phase 10 platforms (Telegram, Bluesky, Tumblr,
-- Pinterest, Mastodon, VK, Vimeo, Google Business, Threads,
-- WooCommerce). Reddit is deliberately absent: Reddit stopped
-- accepting new public Data API requests on 2026-10-31, so no new app
-- can get a key and no connect flow is built for it.
--
-- WHY one generic table (instead of one table per platform, like the
-- YouTube-only 0006): the 10 platforms share the same shape — an
-- access token (or, for Telegram/WooCommerce, the primary credential:
-- the bot token / the consumer key), an optional refresh token, an
-- optional expiry, the platform-side account id + display name, and
-- per-platform extras in `extra` (blog id, board id, owner id,
-- location name, chat id, instance, store URL, handle …). The
-- `provider` column tells the scheduler Worker which adapter to build.
--
-- SECURITY (same conventions as 0006): RLS is ON with NO policies, so
-- only the service role (the scheduler Worker, via
-- SUPABASE_SERVICE_ROLE_KEY) can read or write this table. The
-- browser client never sees a credential value; social_accounts keeps
-- only the reference `platform_oauth_tokens:<row id>` in
-- encrypted_token_ref. NOTE: `extra` may hold credential material
-- for platforms whose credential is a pair, not a single token —
-- WooCommerce stores its consumer secret there (access_token holds
-- the consumer key) — still service-role-only, never returned to the
-- browser.
--
-- APPLY AFTER 0008, in the Supabase dashboard SQL editor. Direct
-- Postgres is blocked from this VM (TLS fails), so this migration is
-- code only — it is NEVER applied by the agent that wrote it.
create table if not exists public.platform_oauth_tokens (
  id uuid primary key default gen_random_uuid(),
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  provider text not null,
  access_token text,
  refresh_token text,
  expires_at timestamptz,
  account_id text,
  account_name text,
  extra jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One token row per connected account per provider.
create unique index if not exists platform_oauth_tokens_account_provider_uniq
  on public.platform_oauth_tokens (social_account_id, provider);

-- Look up every connected account for one provider (scheduler load).
create index if not exists platform_oauth_tokens_provider_idx
  on public.platform_oauth_tokens (provider);

alter table public.platform_oauth_tokens enable row level security;
-- No policies on purpose: only the service role may touch this table.
-- (Authenticated users get nothing here — RLS with zero policies
-- denies all non-service-role access.)

drop trigger if exists set_updated_at on public.platform_oauth_tokens;
create trigger set_updated_at before update on public.platform_oauth_tokens
  for each row execute function public.set_updated_at();
