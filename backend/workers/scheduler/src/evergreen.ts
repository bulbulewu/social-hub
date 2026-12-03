// Evergreen / post recycling — pure logic (Phase 11).
//
// A post marked evergreen is re-posted every `recycle_interval_days`
// days after it last published, through the normal scheduler publish
// path (see scheduler.ts: runScheduler re-queues due evergreen posts
// before collecting the due list, so the claim / provider-dedupe /
// exactly-once guarantees apply to re-posts exactly as to first posts).
//
// A re-post needs NO re-approval: the post was approved once when it
// first published. Paused posts (per post, or the whole workspace via
// the master toggle) are never re-queued.
//
// The web app mirrors the two pure helpers in
// apps/web/src/lib/evergreen.ts so the Calendar can show the next
// recycle date without a server round-trip. Keep the two files in sync.

/** Default recycle interval when a post is marked evergreen. */
export const DEFAULT_RECYCLE_INTERVAL_DAYS = 30;

/** Hard bounds for the interval picker (migration 0011 CHECK). */
export const MIN_RECYCLE_INTERVAL_DAYS = 1;
export const MAX_RECYCLE_INTERVAL_DAYS = 365;

/** Clamp a user-supplied interval into [1, 365]; non-numbers get 30. */
export function normalizeIntervalDays(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_RECYCLE_INTERVAL_DAYS;
  return Math.min(
    MAX_RECYCLE_INTERVAL_DAYS,
    Math.max(MIN_RECYCLE_INTERVAL_DAYS, Math.floor(n)),
  );
}

/**
 * Next recycle time for a post last published at `lastPublishedAt`
 * (ISO string), or null when it never published (nothing to recycle
 * yet — the first publish happens on its normal schedule).
 */
export function nextRecycleAt(
  lastPublishedAt: string | null | undefined,
  intervalDays: number,
): Date | null {
  if (!lastPublishedAt) return null;
  const last = new Date(lastPublishedAt);
  if (Number.isNaN(last.getTime())) return null;
  return new Date(
    last.getTime() + normalizeIntervalDays(intervalDays) * 24 * 60 * 60 * 1000,
  );
}

/**
 * Is this evergreen post due for a re-post right now? False when it
 * never published, when it (or its workspace) is paused, or when the
 * interval has not elapsed since the last publish.
 */
export function isEvergreenDue(
  lastPublishedAt: string | null | undefined,
  intervalDays: number,
  now: Date,
  opts: { postPaused?: boolean; workspacePaused?: boolean } = {},
): boolean {
  if (opts.postPaused || opts.workspacePaused) return false;
  const next = nextRecycleAt(lastPublishedAt, intervalDays);
  if (!next) return false;
  return now.getTime() >= next.getTime();
}

/** One post the scheduler found ready to recycle (store-level shape). */
export interface EvergreenCandidate {
  postId: string;
  workspaceId: string;
  intervalDays: number;
  lastPublishedAt: string;
  nextRecycleAt: string;
}
