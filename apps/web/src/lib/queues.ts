// Content queues — web types + pure helpers (Phase 11).
//
// A queue is an ordered list of post drafts that goes out on a
// repeating cadence. The shape mirrors
// backend/supabase/migrations/0010_queues.sql (queues + queue_items).
// The provider (queues.tsx) persists through Supabase in live mode
// and localStorage in demo mode; everything in this file is pure and
// unit-tested (see queues.test.ts).
import {
  computeNextRun,
  validateQueueCadence,
  zonedDateKey,
  type QueueCadence,
  type QueueItemStatus,
  type QueueStatus,
} from "@social-hub/core";
import { newId, type DemoPlatform } from "./demo";

export type { QueueCadence, QueueItemStatus, QueueStatus };

export interface QueueItem {
  id: string;
  queueId: string;
  postId: string;
  position: number;
  status: QueueItemStatus;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Queue {
  id: string;
  workspaceId: string;
  name: string;
  platforms: DemoPlatform[];
  cadence: QueueCadence;
  timezone: string;
  status: QueueStatus;
  /** Next scheduled drain (UTC ISO), or null until the Worker computes it. */
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  items: QueueItem[];
}

export interface QueueInput {
  name: string;
  platforms: DemoPlatform[];
  cadence: QueueCadence;
  timezone: string;
}

/** Form validation error keys (mapped to strings.queues.errors in the page). */
export type QueueFormError =
  | "nameRequired"
  | "platformRequired"
  | "timeInvalid"
  | "intervalInvalid"
  | "daysInvalid";

export function validateQueueForm(input: QueueInput): QueueFormError[] {
  const errors: QueueFormError[] = [];
  if (!input.name.trim()) errors.push("nameRequired");
  if (input.platforms.length === 0) errors.push("platformRequired");
  for (const e of validateQueueCadence(input.cadence)) {
    if (e.includes("timeOfDay")) errors.push("timeInvalid");
    else if (e.includes("intervalDays")) errors.push("intervalInvalid");
    else if (e.includes("daysOfWeek")) errors.push("daysInvalid");
  }
  return [...new Set(errors)];
}

/** Items in drain order: lowest position first, ties by creation. */
export function sortQueueItems(items: QueueItem[]): QueueItem[] {
  return [...items].sort(
    (a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt),
  );
}

/** The next item the Worker will take, or null when the queue is empty. */
export function nextQueuedItem(queue: Queue): QueueItem | null {
  return sortQueueItems(queue.items).find((i) => i.status === "queued") ?? null;
}

/**
 * Renumber positions 0..n-1 in the GIVEN order (after a reorder or a
 * removal). The caller passes display order — this does NOT re-sort,
 * so a swap done by moveQueueItem survives the renumber.
 */
export function renumberPositions(items: QueueItem[]): QueueItem[] {
  return items.map((item, i) => ({ ...item, position: i }));
}

/** Move one item up (-1) or down (+1) in the queue order. */
export function moveQueueItem(
  items: QueueItem[],
  itemId: string,
  direction: -1 | 1,
): QueueItem[] {
  const sorted = sortQueueItems(items);
  const index = sorted.findIndex((i) => i.id === itemId);
  const swapWith = index + direction;
  if (index < 0 || swapWith < 0 || swapWith >= sorted.length) return sorted;
  const next = [...sorted];
  const tmp = next[index]!;
  next[index] = next[swapWith]!;
  next[swapWith] = tmp;
  return renumberPositions(next);
}

/**
 * Next run for a queue, computed with the same pure function the
 * scheduler Worker uses. The anchor is the queue's creation date in
 * its timezone (day 0 for every_n_days). Null when the cadence can
 * no longer fire.
 */
export function computeQueueNextRun(queue: Queue, from: Date = new Date()): Date | null {
  return computeNextRun(
    queue.cadence,
    from,
    zonedDateKey(new Date(queue.createdAt), queue.timezone),
    queue.timezone,
  );
}

/** A queue that has run out of items still shows its next run slot. */
export function queueIsEmpty(queue: Queue): boolean {
  return nextQueuedItem(queue) === null;
}

// -- Demo-mode persistence (localStorage, same pattern as demo.ts) ------
const QUEUES_KEY = "sh_demo_queues_v1";

export function loadDemoQueues(): Queue[] {
  try {
    const raw = localStorage.getItem(QUEUES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Queue[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Demo queues visible in one workspace — strictly that workspace's rows. */
export function filterDemoQueuesForWorkspace(queues: Queue[], workspaceId: string): Queue[] {
  return queues.filter((q) => q.workspaceId === workspaceId);
}

export function saveDemoQueues(list: Queue[]): void {
  try {
    localStorage.setItem(QUEUES_KEY, JSON.stringify(list));
  } catch {
    // Storage full/blocked — demo state simply won't persist.
  }
}

export function newQueueId(): string {
  return newId("queue");
}

export function newQueueItemId(): string {
  return newId("queue_item");
}

// -- Supabase row shapes (migration 0010) -------------------------------
export interface SupabaseQueueRow {
  id: string;
  workspace_id: string;
  name: string;
  platforms: string[];
  cadence_type: QueueCadence["type"];
  time_of_day: string;
  interval_days: number | null;
  days_of_week: number[] | null;
  timezone: string;
  status: QueueStatus;
  next_run_at: string | null;
  last_run_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SupabaseQueueItemRow {
  id: string;
  queue_id: string;
  post_id: string;
  position: number;
  status: QueueItemStatus;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export function queueFromRow(
  row: SupabaseQueueRow,
  itemRows: SupabaseQueueItemRow[],
): Queue {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    platforms: (row.platforms ?? []) as DemoPlatform[],
    cadence: {
      type: row.cadence_type,
      timeOfDay: row.time_of_day,
      ...(row.interval_days != null ? { intervalDays: row.interval_days } : {}),
      ...(row.days_of_week != null ? { daysOfWeek: row.days_of_week } : {}),
    },
    timezone: row.timezone,
    status: row.status,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    items: sortQueueItems(
      itemRows
        .filter((i) => i.queue_id === row.id)
        .map((i) => ({
          id: i.id,
          queueId: i.queue_id,
          postId: i.post_id,
          position: i.position,
          status: i.status,
          error: i.error,
          createdAt: i.created_at,
          updatedAt: i.updated_at,
        })),
    ),
  };
}

export function queueToRow(queue: Queue): Record<string, unknown> {
  return {
    name: queue.name,
    platforms: queue.platforms,
    cadence_type: queue.cadence.type,
    time_of_day: queue.cadence.timeOfDay,
    interval_days: queue.cadence.intervalDays ?? null,
    days_of_week: queue.cadence.daysOfWeek ?? null,
    timezone: queue.timezone,
    status: queue.status,
  };
}
