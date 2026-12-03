-- 0017_webhooks.sql — outbound webhooks (Phase 11).
--
-- Per-workspace webhook subscriptions: a user adds a URL + the events
-- it should receive (post.published, post.failed,
-- inbox.message_received). The scheduler Worker POSTs a signed JSON
-- payload to each enabled subscription when a post publishes/fails;
-- the inbox Worker does the same when a message is received. Every
-- delivery attempt is logged in webhook_deliveries.
--
-- SIGNING SECRET: generated per subscription (random `whsec_…` value,
-- see packages/core/src/webhooks.ts generateWebhookSecret), stored in
-- webhook_subscriptions.signing_secret, shown ONCE at creation like
-- an API key. The browser client generates it, inserts it, and shows
-- it from local state — it MUST never select the signing_secret
-- column again afterwards (list queries select explicit columns
-- without it), and only the service role (the Workers) reads it to
-- sign payloads (HMAC-SHA256, header X-Social-Hub-Signature).
-- RLS follows 0001 conventions: workspace members read; only
-- owner/editor write. (A workspace member who queries the table
-- directly could still read signing_secret — that is the same trust
-- level as the workspace's other secrets, and a future hardening is
-- a separate server-only secrets table like 0009's
-- platform_oauth_tokens.)
--
-- APPLY in the Supabase dashboard SQL editor. Direct Postgres is
-- blocked from this VM, so this migration is code only — it is NEVER
-- applied by the agent that wrote it. The scheduler + inbox Workers
-- must be redeployed after applying (they read these tables).
create table if not exists public.webhook_subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  url text not null,
  events text[] not null default '{}'::text[],
  signing_secret text not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint webhook_subscriptions_url_http
    check (url like 'http://%' or url like 'https://%'),
  constraint webhook_subscriptions_events_known
    check (events <@ array['post.published', 'post.failed', 'inbox.message_received'])
);

-- One URL per workspace (the same URL twice would double-deliver).
create unique index if not exists webhook_subscriptions_workspace_url_uniq
  on public.webhook_subscriptions (workspace_id, url);

-- Worker lookup: enabled subscriptions of one workspace.
create index if not exists webhook_subscriptions_workspace_idx
  on public.webhook_subscriptions (workspace_id)
  where enabled;

create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.webhook_subscriptions (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  event text not null,
  -- Payload summary (the event's data object), not the signed body.
  payload jsonb not null default '{}'::jsonb,
  http_status integer,
  attempts integer not null default 1,
  error text,
  delivered_at timestamptz,
  created_at timestamptz not null default now()
);

-- Delivery log view: newest first per subscription.
create index if not exists webhook_deliveries_subscription_idx
  on public.webhook_deliveries (subscription_id, created_at desc);

alter table public.webhook_subscriptions enable row level security;
alter table public.webhook_deliveries enable row level security;

-- Subscriptions: members read; owner/editor write (0001 conventions).
drop policy if exists "webhook_subscriptions_select_member" on public.webhook_subscriptions;
create policy "webhook_subscriptions_select_member" on public.webhook_subscriptions
  for select using (public.is_workspace_member(workspace_id));
drop policy if exists "webhook_subscriptions_insert_editor" on public.webhook_subscriptions;
create policy "webhook_subscriptions_insert_editor" on public.webhook_subscriptions
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "webhook_subscriptions_update_editor" on public.webhook_subscriptions;
create policy "webhook_subscriptions_update_editor" on public.webhook_subscriptions
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
drop policy if exists "webhook_subscriptions_delete_editor" on public.webhook_subscriptions;
create policy "webhook_subscriptions_delete_editor" on public.webhook_subscriptions
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- Deliveries: members read. Only the service role (Workers) writes —
-- no insert/update/delete policies, so browser writes are denied.
drop policy if exists "webhook_deliveries_select_member" on public.webhook_deliveries;
create policy "webhook_deliveries_select_member" on public.webhook_deliveries
  for select using (public.is_workspace_member(workspace_id));

drop trigger if exists set_updated_at on public.webhook_subscriptions;
create trigger set_updated_at before update on public.webhook_subscriptions
  for each row execute function public.set_updated_at();
