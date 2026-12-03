// Content queues — scheduler drain (Phase 11).
//
// When a queue is due, the Worker takes its next item (lowest
// position, status 'queued') and schedules the post through the
// EXISTING publish path: the post's scheduled_at is set to now, its
// targets are created for the queue's platforms, and the normal
// runScheduler pass publishes it in the same run.
//
// APPROVAL IS NEVER BYPASSED: only a post whose status is already
// 'scheduled' — i.e. approved by the approval flow, or created with
// approval switched off — is scheduled. A draft or pending_approval
// post is marked 'skipped' (with a reason) so the queue moves on
// instead of stalling forever on an unapproved item; the user can
// re-queue it after approving. Nothing here ever changes a post's
// status to 'scheduled' from draft/pending_approval.
//
// Exactly-once: a queue is claimed (locked_at + attempt_id, same
// pattern as post_targets) before its item is touched, so two
// overlapping cron fires drain a queue at most once. The claim is
// released by advanceQueue, which also stores the next run.
//
// The queue's next run is computed with the shared pure function
// from @social-hub/core, so the web UI and the Worker agree.
import { computeNextRun, type QueueCadence } from "@social-hub/core";
import type { MediaInput, PlatformId, YouTubePrivacy } from "@social-hub/providers";
import type { PostStore } from "./scheduler";

export type QueueItemStatus = "queued" | "scheduled" | "published" | "failed" | "skipped";

export interface DueQueueItem {
  queueItemId: string;
  postId: string;
  /** posts.status at drain time: only 'scheduled' may go out. */
  postStatus: "draft" | "pending_approval" | "scheduled" | "published" | "failed";
  body: string;
  media?: MediaInput[];
  youtubePrivacy?: YouTubePrivacy;
  /** Platforms the post already has a pending target for. */
  existingPlatforms: PlatformId[];
}

export interface DueQueue {
  queueId: string;
  workspaceId: string;
  name: string;
  platforms: PlatformId[];
  cadence: QueueCadence;
  timezone: string;
  /** Queue creation date (YYYY-MM-DD in its timezone): day 0 for every_n_days. */
  anchorDate: string;
  /** Stored next_run_at; null means "never computed yet" — due now. */
  nextRunAt: string | null;
  /** Lowest-position queued item, or null when the queue is empty. */
  item: DueQueueItem | null;
}

export interface QueueStore {
  /** Active queues whose next run is due (or never computed), each
   *  with its next queued item. Stale-locked queues are included
   *  (reclaimable, like post targets). */
  listDueQueues(now: string): Promise<DueQueue[]>;
  /** Atomically claim a queue. False = another run already holds it. */
  claimQueue(queueId: string, attemptId: string): Promise<boolean>;
  /**
   * Schedule the item's post for immediate publish: set
   * posts.scheduled_at (the post must already be 'scheduled'),
   * create pending post_targets for the queue platforms that lack
   * one, and mark the item 'scheduled'. Called only for approved
   * posts — see the module header.
   */
  scheduleQueueItem(
    queueItemId: string,
    postId: string,
    platforms: PlatformId[],
    scheduledAt: string,
  ): Promise<void>;
  /** Mark an item skipped (e.g. its post is not approved yet). */
  skipQueueItem(queueItemId: string, reason: string): Promise<void>;
  /**
   * Release the claim and store the next run. A null nextRunAt means
   * the cadence can no longer fire — the store pauses the queue.
   */
  advanceQueue(queueId: string, nextRunAt: string | null, lastRunAt: string): Promise<void>;
  /** Roll an activated item up to its publish outcome. */
  markQueueItemStatus(queueItemId: string, status: "published" | "failed"): Promise<void>;
  /**
   * Every item currently 'scheduled' (any queue). The end-of-run
   * sync rolls these up from their posts — this heals items whose
   * post was published by ANOTHER overlapping run after the
   * activating run already synced (the target was still pending
   * then), and items left 'scheduled' by a crash between publish
   * and sync.
   */
  listScheduledQueueItems(): Promise<ActivatedQueueItem[]>;
}

export interface ActivatedQueueItem {
  queueId: string;
  queueItemId: string;
  postId: string;
}

export interface QueueDrainEntry {
  queueId: string;
  queueName: string;
  outcome: "activated" | "skipped" | "empty" | "dry-run" | "claim-lost";
  postId?: string;
  reason?: string;
}

export interface QueueDrainResult {
  due: number;
  activated: ActivatedQueueItem[];
  entries: QueueDrainEntry[];
}

export interface DrainOptions {
  dryRun?: boolean;
  now?: () => Date;
}

/**
 * Drain every due queue once. Pure orchestration over the QueueStore
 * — the same code runs against Supabase in production and an
 * in-memory store in tests. Returns the items that were scheduled,
 * so the caller can sync their outcome after the publish pass.
 */
export async function activateDueQueues(
  queueStore: QueueStore,
  options: DrainOptions = {},
): Promise<QueueDrainResult> {
  const dryRun = options.dryRun ?? false;
  const now = options.now ? options.now() : new Date();
  const nowIso = now.toISOString();

  const due = await queueStore.listDueQueues(nowIso);
  const result: QueueDrainResult = { due: due.length, activated: [], entries: [] };

  for (const queue of due) {
    const entry: QueueDrainEntry = {
      queueId: queue.queueId,
      queueName: queue.name,
      outcome: "empty",
    };
    result.entries.push(entry);

    if (dryRun) {
      entry.outcome = "dry-run";
      entry.postId = queue.item?.postId;
      if (!queue.item) entry.reason = "queue is empty";
      else if (queue.item.postStatus !== "scheduled") {
        entry.reason = "post is not approved yet — would be skipped, never auto-approved";
      }
      continue;
    }

    const attemptId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `queue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const claimed = await queueStore.claimQueue(queue.queueId, attemptId);
    if (!claimed) {
      entry.outcome = "claim-lost";
      entry.reason = "already claimed by another run";
      continue;
    }

    // Advance first: whatever happens to this item, the queue must
    // not spin every minute on the same run slot.
    const nextRun = computeNextRun(queue.cadence, now, queue.anchorDate, queue.timezone);
    await queueStore.advanceQueue(
      queue.queueId,
      nextRun ? nextRun.toISOString() : null,
      nowIso,
    );

    if (!queue.item) {
      entry.outcome = "empty";
      entry.reason = "queue is empty";
      continue;
    }

    if (queue.item.postStatus !== "scheduled") {
      // Approval gate: never schedule (and never auto-approve) an
      // unapproved post. Skip the item so the queue moves on.
      await queueStore.skipQueueItem(
        queue.item.queueItemId,
        `post is ${queue.item.postStatus} — approval required before a queued post can publish`,
      );
      entry.outcome = "skipped";
      entry.postId = queue.item.postId;
      entry.reason = `post is ${queue.item.postStatus}, not approved`;
      continue;
    }

    await queueStore.scheduleQueueItem(
      queue.item.queueItemId,
      queue.item.postId,
      queue.platforms,
      nowIso,
    );
    result.activated.push({
      queueId: queue.queueId,
      queueItemId: queue.item.queueItemId,
      postId: queue.item.postId,
    });
    entry.outcome = "activated";
    entry.postId = queue.item.postId;
  }

  return result;
}

/**
 * After the publish pass, roll every 'scheduled' queue item up to
 * its post's outcome: all targets published -> 'published'; all
 * targets settled (none pending) but not all published -> 'failed';
 * anything still pending stays 'scheduled' — the post is now an
 * ordinary scheduled post and the next cron run will pick it up
 * again.
 *
 * This syncs ALL scheduled items, not just the ones this run
 * activated: with two overlapping cron runs, the run that published
 * a queue's post is often not the run that activated it, and the
 * activating run may sync while the other run's publish is still in
 * flight (target still pending). Syncing every scheduled item every
 * run makes the roll-up eventually consistent instead of stuck.
 */
export async function syncQueueItems(
  postStore: PostStore,
  queueStore: QueueStore,
): Promise<void> {
  const items = await queueStore.listScheduledQueueItems();
  for (const item of items) {
    const targets = await postStore.listTargetsForPost(item.postId);
    if (targets.length === 0) continue;
    if (targets.every((t) => t.status === "published")) {
      await queueStore.markQueueItemStatus(item.queueItemId, "published");
    } else if (targets.every((t) => t.status !== "pending")) {
      await queueStore.markQueueItemStatus(item.queueItemId, "failed");
    }
  }
}
