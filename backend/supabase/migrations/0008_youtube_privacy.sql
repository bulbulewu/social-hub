-- Migration 0008 — per-post YouTube privacy choice (2026-12-01).
--
-- The Composer lets the user pick Private / Unlisted / Public for a
-- YouTube post; the scheduler Worker reads this column and publishes
-- with exactly that privacyStatus. NULL = no choice: the provider
-- falls back to its legacy rule (private only when the post is
-- scheduled for the future, else public). No default is set on
-- purpose — existing posts must keep the old behaviour.
alter table public.posts
  add column if not exists youtube_privacy text
    check (youtube_privacy in ('private', 'unlisted', 'public'));

comment on column public.posts.youtube_privacy is
  'Per-post YouTube privacy choice from the Composer (NULL = no choice: legacy behaviour — private only when scheduled in the future, else public).';
