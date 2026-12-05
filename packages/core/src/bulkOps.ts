// Bulk operations with 1-hour rollback — Phase 11.
//
// Select several posts and reschedule them all to one new time, or
// delete them all, in one action. Before anything changes, the
// pre-change state of every affected post (status, scheduled time,
// targets — plus body/media so a deleted post can be brought back
// exactly) is captured in a BulkOperation snapshot. Undo restores the
// snapshot exactly, but only within BULK_UNDO_WINDOW_MS (1 hour);
// after that the undo expires and the snapshot may be pruned.
//
// Safety rules (enforced here, so the web UI and any future caller
// share them):
//   - a post that is currently being published by the scheduler
//     (a target with a fresh locked_at claim — see migration 0002,
//     locks go stale after 10 minutes) can neither be rescheduled
//     nor deleted;
//   - an already-published post cannot be bulk-deleted unless the
//     caller explicitly confirms it (allowPublished);
//   - a published post cannot be rescheduled (it already went out);
//   - a reschedule target in the past is refused.
// Refusals never block the rest of the batch: the operation applies
// to every eligible post and reports the refused ones, so partial
// failures are visible instead of silent.
//
// Pure TypeScript, no dependencies: the functions operate on plain
// post-like objects and return new arrays, so tests use mocked
// stores and the web UI adapts its real Post shape to BulkPostLike
// (structural typing — Post already carries every field below).

/** Undo stays available for 1 hour after the bulk operation. */
export const BULK_UNDO_WINDOW_MS = 60 * 60 * 1000;

/**
 * A scheduler claim (post_targets.locked_at, migration 0002) older
 * than this is stale — a crashed run — and no longer counts as
 * "currently publishing".
 */
export const PUBLISH_LOCK_STALE_MS = 10 * 60 * 1000;

export type BulkOperationKind = "reschedule" | "delete";

export type BulkRefusalReason =
  | "publishing"
  | "published"
  | "not_found"
  | "past_time";

export interface BulkRefusal {
  postId: string;
  reason: BulkRefusalReason;
}

export interface BulkTargetLike {
  /** Row id (post_targets.id) — needed to restore targets live. */
  id?: string;
  platform: string;
  socialAccountId?: string | null;
  status: "pending" | "published" | "failed";
  error?: string | null;
  publishedAt?: string | null;
  /**
   * Scheduler-stored platform id, e.g. the YouTube video id
   * (post_targets.external_id). A bulk undo restores it so a published
   * post keeps its live URL.
   */
  externalId?: string | null;
  /** Scheduler claim (post_targets.locked_at); null/absent = not locked. */
  lockedAt?: string | null;
}

/** Minimal post shape the bulk engine needs (Post satisfies it). */
export interface BulkPostLike {
  id: string;
  workspaceId: string;
  body: string;
  /** Media array, kept verbatim (JSON) so deletes restore exactly. */
  media: unknown;
  status: string;
  scheduledAt: string | null;
  youtubePrivacy?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  targets: BulkTargetLike[];
}

/** One post's pre-change state, deep-copied so later edits can't corrupt it. */
export interface BulkPostSnapshot {
  id: string;
  workspaceId: string;
  body: string;
  media: unknown;
  status: string;
  scheduledAt: string | null;
  youtubePrivacy?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  targets: BulkTargetLike[];
}

/**
 * One bulk operation + its snapshot. Stored (demo: localStorage,
 * live: the bulk_operations table, migration 0015) so Undo survives
 * a reload until expiresAt.
 */
export interface BulkOperation {
  id: string;
  workspaceId: string;
  kind: BulkOperationKind;
  /** Ids the operation actually changed (refused posts are excluded). */
  postIds: string[];
  snapshot: BulkPostSnapshot[];
  createdBy: string;
  /** ISO UTC timestamp of the operation. */
  createdAt: string;
  /** ISO UTC timestamp — createdAt + BULK_UNDO_WINDOW_MS. */
  expiresAt: string;
  /** ISO UTC timestamp of the undo, or null while undo is still open. */
  undoneAt: string | null;
  appliedCount: number;
  refusedCount: number;
}

export interface BulkPlan {
  /** Posts the batch would change. */
  willChange: string[];
  /** Posts that would be refused, with the reason each. */
  refused: BulkRefusal[];
  totalSelected: number;
}

export interface BulkApplyResult<T extends BulkPostLike> {
  posts: T[];
  operation: BulkOperation | null;
  /** Ids actually changed. */
  applied: string[];
  refused: BulkRefusal[];
}

export interface BulkUndoResult<T extends BulkPostLike> {
  ok: boolean;
  posts: T[];
  /** Ids restored from the snapshot. */
  restoredIds: string[];
  /** Present when the undo was refused. */
  error?: "expired" | "already_undone" | "no_snapshot";
  /** The operation with undoneAt set (null when refused). */
  operation: BulkOperation | null;
}

/** Deep copy through JSON — snapshots must survive later mutation. */
function deepCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function snapshotPost(post: BulkPostLike): BulkPostSnapshot {
  return {
    id: post.id,
    workspaceId: post.workspaceId,
    body: post.body,
    media: deepCopy(post.media),
    status: post.status,
    scheduledAt: post.scheduledAt,
    youtubePrivacy: post.youtubePrivacy ?? null,
    createdBy: post.createdBy,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    targets: deepCopy(post.targets),
  };
}

export function snapshotPosts(posts: BulkPostLike[]): BulkPostSnapshot[] {
  return posts.map(snapshotPost);
}

/**
 * True when the scheduler is publishing this post right now: any
 * target holds a lock (locked_at) younger than PUBLISH_LOCK_STALE_MS.
 * A stale lock is a crashed run, not an active publish.
 */
export function isPublishingNow(post: BulkPostLike, now: Date = new Date()): boolean {
  const nowMs = now.getTime();
  return post.targets.some((t) => {
    if (!t.lockedAt) return false;
    const lockedMs = new Date(t.lockedAt).getTime();
    if (Number.isNaN(lockedMs)) return false;
    return nowMs - lockedMs < PUBLISH_LOCK_STALE_MS && lockedMs <= nowMs;
  });
}

export function isUndoExpired(operation: BulkOperation, now: Date = new Date()): boolean {
  return now.getTime() > new Date(operation.expiresAt).getTime();
}

/** Milliseconds of undo time left (0 when expired). */
export function undoRemainingMs(operation: BulkOperation, now: Date = new Date()): number {
  return Math.max(0, new Date(operation.expiresAt).getTime() - now.getTime());
}

function buildOperation(
  id: string,
  kind: BulkOperationKind,
  snapshots: BulkPostSnapshot[],
  createdBy: string,
  now: Date,
  refusedCount: number,
): BulkOperation {
  return {
    id,
    workspaceId: snapshots[0]?.workspaceId ?? "",
    kind,
    postIds: snapshots.map((s) => s.id),
    snapshot: snapshots,
    createdBy,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + BULK_UNDO_WINDOW_MS).toISOString(),
    undoneAt: null,
    appliedCount: snapshots.length,
    refusedCount,
  };
}

/** Shared refusal checks for both kinds (missing post, publishing). */
function baseRefusals(
  posts: BulkPostLike[],
  ids: string[],
  now: Date,
): { found: BulkPostLike[]; refused: BulkRefusal[] } {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const found: BulkPostLike[] = [];
  const refused: BulkRefusal[] = [];
  for (const id of new Set(ids)) {
    const post = byId.get(id);
    if (!post) {
      refused.push({ postId: id, reason: "not_found" });
      continue;
    }
    if (isPublishingNow(post, now)) {
      refused.push({ postId: id, reason: "publishing" });
      continue;
    }
    found.push(post);
  }
  return { found, refused };
}

/**
 * What a bulk reschedule would do — shown in the UI before the user
 * confirms, so the summary (N will change, M refused and why) is
 * never a surprise.
 */
export function planBulkReschedule(
  posts: BulkPostLike[],
  ids: string[],
  newScheduledAt: string,
  now: Date = new Date(),
): BulkPlan {
  const { found, refused } = baseRefusals(posts, ids, now);
  const targetMs = new Date(newScheduledAt).getTime();
  const willChange: string[] = [];
  const allRefused = [...refused];
  if (Number.isNaN(targetMs) || targetMs <= now.getTime()) {
    // A past (or unreadable) time refuses the whole batch.
    for (const post of found) {
      allRefused.push({ postId: post.id, reason: "past_time" });
    }
    return { willChange, refused: allRefused, totalSelected: new Set(ids).size };
  }
  for (const post of found) {
    if (post.status === "published") {
      allRefused.push({ postId: post.id, reason: "published" });
    } else {
      willChange.push(post.id);
    }
  }
  return { willChange, refused: allRefused, totalSelected: new Set(ids).size };
}

/** What a bulk delete would do — same confirm-before-you-commit shape. */
export function planBulkDelete(
  posts: BulkPostLike[],
  ids: string[],
  opts: { allowPublished?: boolean } = {},
  now: Date = new Date(),
): BulkPlan {
  const { found, refused } = baseRefusals(posts, ids, now);
  const willChange: string[] = [];
  const allRefused = [...refused];
  for (const post of found) {
    if (post.status === "published" && !opts.allowPublished) {
      allRefused.push({ postId: post.id, reason: "published" });
    } else {
      willChange.push(post.id);
    }
  }
  return { willChange, refused: allRefused, totalSelected: new Set(ids).size };
}

/**
 * Apply a bulk reschedule. Eligible posts move to newScheduledAt
 * (their status is left untouched — a draft stays a draft); refused
 * posts are reported, not applied. Returns the new post list plus
 * the operation record (null when nothing was applied — nothing to
 * undo, so no snapshot is stored).
 */
export function applyBulkReschedule<T extends BulkPostLike>(
  posts: T[],
  ids: string[],
  newScheduledAt: string,
  opts: { operationId: string; createdBy: string },
  now: Date = new Date(),
): BulkApplyResult<T> {
  const plan = planBulkReschedule(posts, ids, newScheduledAt, now);
  const changeSet = new Set(plan.willChange);
  const snapshots = snapshotPosts(posts.filter((p) => changeSet.has(p.id)));
  const updatedAt = now.toISOString();
  const next = posts.map((p) =>
    changeSet.has(p.id)
      ? { ...p, scheduledAt: newScheduledAt, updatedAt }
      : p,
  );
  const operation =
    snapshots.length > 0
      ? buildOperation(opts.operationId, "reschedule", snapshots, opts.createdBy, now, plan.refused.length)
      : null;
  return { posts: next, operation, applied: plan.willChange, refused: plan.refused };
}

/**
 * Apply a bulk delete. Eligible posts are removed from the list;
 * refused posts stay and are reported. The snapshot holds the full
 * deleted posts, so Undo brings them back instead of losing them.
 */
export function applyBulkDelete<T extends BulkPostLike>(
  posts: T[],
  ids: string[],
  opts: { operationId: string; createdBy: string; allowPublished?: boolean },
  now: Date = new Date(),
): BulkApplyResult<T> {
  const plan = planBulkDelete(posts, ids, { allowPublished: opts.allowPublished }, now);
  const changeSet = new Set(plan.willChange);
  const snapshots = snapshotPosts(posts.filter((p) => changeSet.has(p.id)));
  const next = posts.filter((p) => !changeSet.has(p.id));
  const operation =
    snapshots.length > 0
      ? buildOperation(opts.operationId, "delete", snapshots, opts.createdBy, now, plan.refused.length)
      : null;
  return { posts: next, operation, applied: plan.willChange, refused: plan.refused };
}

/**
 * Undo a bulk operation: restore every snapshot post exactly —
 * status, scheduled time, targets, body and media. For a delete the
 * posts are re-inserted; for a reschedule the live rows are replaced
 * by their snapshot. Refused when the 1-hour window has passed, when
 * the operation was already undone, or when it holds no snapshot.
 * Posts created after the operation (ids outside the snapshot) are
 * left untouched.
 */
export function undoBulkOperation<T extends BulkPostLike>(
  operation: BulkOperation,
  posts: T[],
  now: Date = new Date(),
): BulkUndoResult<T> {
  if (operation.undoneAt) {
    return { ok: false, posts, restoredIds: [], error: "already_undone", operation: null };
  }
  if (isUndoExpired(operation, now)) {
    return { ok: false, posts, restoredIds: [], error: "expired", operation: null };
  }
  if (operation.snapshot.length === 0) {
    return { ok: false, posts, restoredIds: [], error: "no_snapshot", operation: null };
  }
  const restored = new Map<string, T>();
  for (const snap of operation.snapshot) {
    // Rebuild the post from its snapshot, verbatim.
    restored.set(snap.id, {
      id: snap.id,
      workspaceId: snap.workspaceId,
      body: snap.body,
      media: deepCopy(snap.media),
      status: snap.status,
      scheduledAt: snap.scheduledAt,
      youtubePrivacy: snap.youtubePrivacy ?? null,
      createdBy: snap.createdBy,
      createdAt: snap.createdAt,
      updatedAt: snap.updatedAt,
      targets: deepCopy(snap.targets),
    } as T);
  }
  const next: T[] = [];
  const restoredIds: string[] = [];
  for (const post of posts) {
    const snap = restored.get(post.id);
    if (snap) {
      next.push(snap);
      restoredIds.push(post.id);
      restored.delete(post.id);
    } else {
      next.push(post);
    }
  }
  // Whatever is left in `restored` was deleted by the operation —
  // re-insert it (newest first, matching the list's usual order).
  const reinserted = [...restored.values()].reverse();
  for (const post of reinserted) restoredIds.push(post.id);
  return {
    ok: true,
    posts: [...reinserted, ...next],
    restoredIds,
    operation: { ...operation, undoneAt: now.toISOString() },
  };
}

/**
 * Drop operations whose undo window has closed (and whose snapshot
 * may be pruned). Kept operations are still undoable.
 */
export function pruneExpiredOperations(
  operations: BulkOperation[],
  now: Date = new Date(),
): BulkOperation[] {
  return operations.filter((op) => !op.undoneAt && !isUndoExpired(op, now));
}
