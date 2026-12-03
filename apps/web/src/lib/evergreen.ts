// Evergreen / post recycling — web helpers (Phase 11).
//
// Mirrors backend/workers/scheduler/src/evergreen.ts (the Worker's
// copy is authoritative for the actual re-post; this copy only drives
// the UI: the Calendar's next-recycle dates and the Composer's
// interval picker). Keep the interval math in sync.

import type { Post } from "./demo";

/** Default recycle interval when a post is marked evergreen. */
export const DEFAULT_RECYCLE_INTERVAL_DAYS = 30;

/** Interval choices offered in the Composer picker. */
export const EVERGREEN_INTERVAL_OPTIONS = [7, 14, 30, 60, 90] as const;

/** Clamp a user-supplied interval into [1, 365]; non-numbers get 30. */
export function normalizeIntervalDays(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_RECYCLE_INTERVAL_DAYS;
  return Math.min(365, Math.max(1, Math.floor(n)));
}

/**
 * Next recycle time for a post last published at `lastPublishedAt`
 * (ISO string), or null when it never published.
 */
export function nextRecycleAt(
  lastPublishedAt: string | null | undefined,
  intervalDays: number | null | undefined,
): Date | null {
  if (!lastPublishedAt) return null;
  const last = new Date(lastPublishedAt);
  if (Number.isNaN(last.getTime())) return null;
  return new Date(
    last.getTime() + normalizeIntervalDays(intervalDays) * 24 * 60 * 60 * 1000,
  );
}

/** Next recycle date for a post, or null when it never published. */
export function nextRecycleAtForPost(post: Post, now = new Date()): Date | null {
  void now;
  if (!post.isEvergreen) return null;
  return nextRecycleAt(post.lastPublishedAt, post.recycleIntervalDays);
}

/** Is this post marked evergreen (regardless of pause state)? */
export function isEvergreenPost(post: Post): boolean {
  return post.isEvergreen === true;
}

/** All evergreen posts, soonest recycle first. */
export function evergreenPosts(posts: Post[]): Post[] {
  return posts
    .filter(isEvergreenPost)
    .sort((a, b) => {
      const na = nextRecycleAtForPost(a)?.getTime() ?? Number.POSITIVE_INFINITY;
      const nb = nextRecycleAtForPost(b)?.getTime() ?? Number.POSITIVE_INFINITY;
      return na - nb;
    });
}
