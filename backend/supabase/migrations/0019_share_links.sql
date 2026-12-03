-- 0019_share_links.sql — client-facing shareable dashboards
-- (Phase 11: client dashboards).
--
-- WHY: a workspace owner can hand a client a tokenized link
-- (/share/<token>) that shows ONLY that workspace's analytics
-- summary + scheduled posts — no login, no write actions, no
-- navigation into the rest of the app.
--
-- SECURITY:
-- * The token itself is NEVER stored. The web app stores only its
--   SHA-256 hash (see apps/web/src/lib/shareLinks.ts, same pattern
--   as the MCP token in lib/mcpToken.ts). A leaked database row
--   cannot be turned back into a working link.
-- * RLS is ON. Members can read the link rows (so Settings can list
--   them); only workspace owners can insert / update / delete.
--   The anon key gets NOTHING from this table directly — there is
--   no SELECT policy for anon.
-- * The public page resolves a token ONLY through the SECURITY
--   DEFINER function get_shared_dashboard() below. It looks the
--   link up by token hash, refuses disabled / revoked links, and
--   returns a whitelisted JSON payload: workspace name, link name,
--   an analytics summary, and the scheduled-posts list. Nothing
--   else — no member emails, no tokens, no drafts, no inbox, no
--   API keys, no media URLs.
-- * Revocation is a single UPDATE (revoked_at = now()); the
--   function re-checks the row on every call, so revocation takes
--   effect immediately — there is no cached grant to expire.
--
-- DEPENDENCY: migrations 0001 (workspaces, posts, social_accounts,
-- post_targets, is_workspace_member, has_workspace_role,
-- set_updated_at) and 0005 (metrics) must be applied first.
-- Like the others, apply via the Supabase dashboard SQL editor —
-- direct Postgres TLS is blocked from this VM. This migration is
-- code only and is NEVER applied by the agent that wrote it.

create table if not exists public.share_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- SHA-256 hex of the token (64 chars). Unique so one hash maps to
  -- exactly one link; the token itself is never stored anywhere.
  token_hash text not null unique check (char_length(token_hash) = 64),
  name text not null default '' check (char_length(name) <= 100),
  enabled boolean not null default true,
  revoked_at timestamptz,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- List a workspace's links (Settings page).
create index if not exists share_links_workspace_idx
  on public.share_links (workspace_id, created_at desc);

alter table public.share_links enable row level security;

-- Members read the link rows (hashes only — useless without the
-- token, which is never stored).
drop policy if exists "share_links_select_member" on public.share_links;
create policy "share_links_select_member" on public.share_links
  for select using (public.is_workspace_member(workspace_id));

-- Only workspace owners create / change / delete share links.
drop policy if exists "share_links_insert_owner" on public.share_links;
create policy "share_links_insert_owner" on public.share_links
  for insert with check (
    created_by = auth.uid()
    and public.has_workspace_role(workspace_id, array['owner'])
  );
drop policy if exists "share_links_update_owner" on public.share_links;
create policy "share_links_update_owner" on public.share_links
  for update using (public.has_workspace_role(workspace_id, array['owner']))
  with check (public.has_workspace_role(workspace_id, array['owner']));
drop policy if exists "share_links_delete_owner" on public.share_links;
create policy "share_links_delete_owner" on public.share_links
  for delete using (public.has_workspace_role(workspace_id, array['owner']));

drop trigger if exists set_updated_at on public.share_links;
create trigger set_updated_at before update on public.share_links
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- get_shared_dashboard(p_token_hash text) returns jsonb
--
-- The ONLY public entry point for a share token. SECURITY DEFINER so
-- the anon key can call it without any table access of its own; the
-- function itself does the hash lookup and the usability check, then
-- builds the whitelisted payload server-side. The browser never
-- filters data — it only renders what this function returns.
--
-- Returns NULL when the hash matches no link, or the link is
-- disabled (enabled = false) or revoked (revoked_at is not null).
-- Otherwise returns:
--   { workspaceName, linkName, summary, scheduledPosts }
-- where summary is { publishedPosts, reach, engagement,
-- avgEngagementRate, perPlatform: [{ platform, posts, reach,
-- engagement }] } from the LATEST metrics snapshot per post target
-- (one snapshot per target per day in `metrics`, so summing all
-- rows would double-count — distinct on (post_target_id) ordered
-- by fetched_at desc picks the newest), and scheduledPosts is at
-- most 50 rows of { id, body, scheduledAt, platforms } for posts
-- with status = 'scheduled', earliest first. Drafts, pending
-- approval, published and failed posts are never included here.
-- ---------------------------------------------------------------------------
create or replace function public.get_shared_dashboard(p_token_hash text)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_link public.share_links%rowtype;
  v_workspace_name text;
  v_summary jsonb;
  v_posts jsonb;
begin
  select * into v_link
    from public.share_links
    where token_hash = p_token_hash
      and enabled
      and revoked_at is null;
  if not found then
    return null;
  end if;

  select name into v_workspace_name
    from public.workspaces
    where id = v_link.workspace_id;
  if not found then
    return null;
  end if;

  -- Analytics summary from the latest snapshot per post target.
  -- Rows with no post_target_id carry no target to dedupe on, so
  -- they are excluded rather than double-counted.
  with latest as (
    select distinct on (m.post_target_id)
      m.provider, m.reach, m.likes, m.comments, m.shares
    from public.metrics m
    where m.workspace_id = v_link.workspace_id
      and m.post_target_id is not null
    order by m.post_target_id, m.fetched_at desc
  ),
  agg as (
    select
      coalesce(sum(reach), 0)::bigint as reach,
      coalesce(sum(likes + comments + shares), 0)::bigint as engagement
    from latest
  ),
  per_platform as (
    select
      provider,
      count(*)::bigint as posts,
      coalesce(sum(reach), 0)::bigint as reach,
      coalesce(sum(likes + comments + shares), 0)::bigint as engagement
    from latest
    group by provider
  )
  select jsonb_build_object(
    'publishedPosts', (
      select count(*)::bigint from public.posts
      where workspace_id = v_link.workspace_id and status = 'published'
    ),
    'reach', agg.reach,
    'engagement', agg.engagement,
    'avgEngagementRate', case
      when agg.reach > 0 then agg.engagement::double precision / agg.reach
      else 0
    end,
    'perPlatform', coalesce((
      select jsonb_agg(jsonb_build_object(
        'platform', provider,
        'posts', posts,
        'reach', reach,
        'engagement', engagement
      ))
      from per_platform
    ), '[]'::jsonb)
  )
  into v_summary
  from agg;

  -- Scheduled posts only, earliest first, at most 50.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'body', s.body,
    'scheduledAt', s.scheduled_at,
    'platforms', s.platforms
  )), '[]'::jsonb)
  into v_posts
  from (
    select
      p.id,
      p.body,
      p.scheduled_at,
      coalesce((
        select jsonb_agg(distinct sa.provider)
        from public.post_targets pt
        join public.social_accounts sa on sa.id = pt.social_account_id
        where pt.post_id = p.id
      ), '[]'::jsonb) as platforms
    from public.posts p
    where p.workspace_id = v_link.workspace_id
      and p.status = 'scheduled'
    order by p.scheduled_at asc nulls last
    limit 50
  ) s;

  return jsonb_build_object(
    'workspaceName', v_workspace_name,
    'linkName', v_link.name,
    'summary', v_summary,
    'scheduledPosts', v_posts
  );
end;
$$;

-- The public page calls this with the anon key; authenticated users
-- may call it too. No table access is granted to either role.
grant execute on function public.get_shared_dashboard(text) to anon, authenticated;
