-- 0011_evergreen.sql — Phase 11: evergreen / post recycling.
--
-- A post can be marked evergreen: after it is published, the scheduler
-- Worker re-queues it every `recycle_interval_days` days through the
-- normal publish path (see backend/workers/scheduler/src/evergreen.ts).
-- A re-post of an already-approved post needs NO re-approval — the post
-- was approved once when it first published. A paused post (per post,
-- or the whole workspace via workspaces.evergreen_paused) is skipped.
--
-- APPLY in the Supabase dashboard SQL editor. Direct Postgres is
-- blocked from this VM, so this migration is code only — it is NEVER
-- applied by the agent that wrote it, and the scheduler Worker must be
-- redeployed before recycling runs live.
--
-- NOTE: there is no 0010 on origin/main at the time this file was
-- written (migrations jump 0009 -> 0011). The coordinator should
-- confirm no other Phase 11 branch claimed 0010 before applying.

alter table public.posts
  add column if not exists is_evergreen boolean not null default false;

alter table public.posts
  add column if not exists recycle_interval_days integer not null default 30
  check (recycle_interval_days between 1 and 365);

alter table public.posts
  add column if not exists evergreen_paused boolean not null default false;

-- Last time this post actually published (set by the scheduler Worker
-- when it rolls a post up to `published`). The Worker falls back to
-- max(post_targets.published_at) for posts published before this
-- migration, so old published evergreen posts recycle correctly too.
alter table public.posts
  add column if not exists last_published_at timestamptz;

-- Per-workspace master toggle: when true, no evergreen post in the
-- workspace is recycled, whatever the per-post setting says.
alter table public.workspaces
  add column if not exists evergreen_paused boolean not null default false;

-- The recycle scan only looks at published evergreen posts.
create index if not exists posts_evergreen_recycle_idx
  on public.posts (last_published_at)
  where is_evergreen = true and status = 'published' and evergreen_paused = false;
