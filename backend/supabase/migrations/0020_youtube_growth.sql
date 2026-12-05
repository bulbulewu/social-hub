-- 0020_youtube_growth.sql — YouTube Growth section: tracked channels
-- + daily growth snapshots + seen-video dedupe (v0.2.7, Workstream A).
--
-- tracked_youtube_channels: the generic list the user manages in the
-- YouTube Growth section — ANY channel, not hardcoded to two. A row
-- is either 'connected' (the channel's owner Google account went
-- through YouTube OAuth, so social_account_id points at its
-- social_accounts row and its youtube_oauth_tokens row holds the
-- refresh token) or 'tracked' (public stats only, via the YouTube
-- Data API key — no OAuth for that channel yet).
--
-- youtube_growth_snapshots: one row per (channel, day). Public stats
-- (subscribers / total views / video count) come from the YouTube
-- Data API key; watch_hours_12m + subs_gained_28d need the owner's
-- OAuth token with the yt-analytics.readonly scope (see
-- packages/providers/src/youtubeAnalytics.ts) and stay NULL for
-- 'tracked' channels. `videos` holds the channel's recent videos
-- (see the JSON shape comment below); `stuck_video_ids` lists videos
-- whose 28-day views are low enough to deserve a promo push;
-- `promo_drafts` records the promo posts already created for them.
--
-- youtube_growth_seen_videos: dedupe — a video already considered
-- for a promo draft is never drafted twice.
--
-- RLS: tracked_youtube_channels follows the migration 0003 rss_feeds
-- pattern (members read, owner/editor write). Snapshots + seen
-- videos are member-SELECT ONLY — no client write policies; the
-- metrics Worker writes them with the service role key, like the
-- metrics table in migration 0005.
--
-- SEEDS (the ONLY place channel literals may appear in this repo):
-- the first two channels the user asked to track. Both inserts use
-- ON CONFLICT DO NOTHING, so re-running this migration is safe.
--
-- APPLY in the Supabase dashboard SQL editor, after 0019. Direct
-- Postgres is blocked from this VM (TLS fails), so this migration is
-- code only — it is NEVER applied by the agent that wrote it.

-- ===========================================================================
-- Video / promo-draft JSON shapes (contract — the web UI and the
-- metrics Worker depend on these exact field names; do not rename)
-- ===========================================================================
-- videos[] item:
--   { videoId, title, publishedAt, thumbnailUrl, url,
--     views, views28d|null, subsGained28d|null, promoDraftPostId|null }
--   views = lifetime views (Data API statistics.viewCount);
--   views28d / subsGained28d come from the Analytics API and are null
--   for 'tracked' channels (no owner OAuth) or when the Analytics
--   call fails for that video; promoDraftPostId is the posts.id of the
--   promo draft created for this video, or null.
-- promo_drafts[] item:
--   { videoId, postId, createdAt, targets:[provider strings] }
--   targets are provider ids (e.g. ["facebook", "instagram"]) the
--   promo draft was created for.

create table if not exists public.tracked_youtube_channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  channel_id text not null,
  handle text,
  title text,
  thumbnail_url text,
  owner_account_email text,
  social_account_id uuid references public.social_accounts (id) on delete set null,
  source text not null default 'tracked' check (source in ('connected', 'tracked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, channel_id)
);

create table if not exists public.youtube_growth_snapshots (
  id uuid primary key default gen_random_uuid(),
  tracked_channel_id uuid not null references public.tracked_youtube_channels (id) on delete cascade,
  snapshot_date date not null,
  subscribers integer,
  total_views bigint,
  video_count integer,
  watch_hours_12m numeric,
  subs_gained_28d integer,
  videos jsonb not null default '[]'::jsonb,
  top_video_id text,
  stuck_video_ids jsonb not null default '[]'::jsonb,
  promo_drafts jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (tracked_channel_id, snapshot_date)
);
create index if not exists youtube_growth_snapshots_channel_date_idx
  on public.youtube_growth_snapshots (tracked_channel_id, snapshot_date desc);

create table if not exists public.youtube_growth_seen_videos (
  tracked_channel_id uuid not null references public.tracked_youtube_channels (id) on delete cascade,
  video_id text not null,
  seen_at timestamptz not null default now(),
  primary key (tracked_channel_id, video_id)
);

drop trigger if exists set_updated_at on public.tracked_youtube_channels;
create trigger set_updated_at before update on public.tracked_youtube_channels
  for each row execute function public.set_updated_at();

-- ===========================================================================
-- Row Level Security
-- ===========================================================================
alter table public.tracked_youtube_channels enable row level security;
alter table public.youtube_growth_snapshots enable row level security;
alter table public.youtube_growth_seen_videos enable row level security;

-- tracked_youtube_channels: members read; owner/editor manage
-- (same role checks as rss_feeds in migration 0003).
create policy "tracked_youtube_channels_select_member" on public.tracked_youtube_channels
  for select using (public.is_workspace_member(workspace_id));
create policy "tracked_youtube_channels_insert_editor" on public.tracked_youtube_channels
  for insert with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
create policy "tracked_youtube_channels_update_editor" on public.tracked_youtube_channels
  for update using (public.has_workspace_role(workspace_id, array['owner', 'editor']))
  with check (public.has_workspace_role(workspace_id, array['owner', 'editor']));
create policy "tracked_youtube_channels_delete_editor" on public.tracked_youtube_channels
  for delete using (public.has_workspace_role(workspace_id, array['owner', 'editor']));

-- youtube_growth_snapshots: member-select ONLY — no client write
-- policies (the metrics Worker writes with the service role key).
create policy "youtube_growth_snapshots_select_member" on public.youtube_growth_snapshots
  for select using (
    exists (
      select 1 from public.tracked_youtube_channels c
      where c.id = youtube_growth_snapshots.tracked_channel_id
        and public.is_workspace_member(c.workspace_id)
    )
  );

-- youtube_growth_seen_videos: member-select ONLY — no client write
-- policies (the metrics Worker writes with the service role key).
create policy "youtube_growth_seen_videos_select_member" on public.youtube_growth_seen_videos
  for select using (
    exists (
      select 1 from public.tracked_youtube_channels c
      where c.id = youtube_growth_seen_videos.tracked_channel_id
        and public.is_workspace_member(c.workspace_id)
    )
  );

-- ===========================================================================
-- Seeds — the first two channels (see header). Re-runnable: every
-- insert is ON CONFLICT (workspace_id, channel_id) DO NOTHING.
-- ===========================================================================

-- (a) মজার ধামাকা — already connected via YouTube OAuth: take the
-- channel id + title from the live youtube_oauth_tokens row, link
-- the social_accounts row, source 'connected'.
insert into public.tracked_youtube_channels
  (workspace_id, channel_id, title, owner_account_email, social_account_id, source)
select
  sa.workspace_id,
  t.channel_id,
  t.channel_title,
  'vo3bulbul03@gmail.com',
  sa.id,
  'connected'
from public.social_accounts sa
join public.youtube_oauth_tokens t on t.social_account_id = sa.id
where sa.provider = 'youtube'
  and sa.status = 'active'
on conflict (workspace_id, channel_id) do nothing;

-- (b) VoiceofDeenDastaan — NOT connected yet (owner Google account
-- rafiytauto@gmail.com has no YouTube OAuth in Social Hub): public
-- stats only, source 'tracked'. One row per workspace that already
-- has an active YouTube social_account (i.e. a workspace using the
-- YouTube Growth section).
insert into public.tracked_youtube_channels
  (workspace_id, channel_id, handle, title, owner_account_email, source)
select distinct
  sa.workspace_id,
  'UC0yNmCu6sbwCTj2LHKD_WMA',
  '@VoiceofDeenDastaan',
  'Voice of Deen Dastaan',
  'rafiytauto@gmail.com',
  'tracked'
from public.social_accounts sa
where sa.provider = 'youtube'
  and sa.status = 'active'
on conflict (workspace_id, channel_id) do nothing;
