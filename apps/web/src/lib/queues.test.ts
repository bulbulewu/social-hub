// Content queues — web helper tests (Phase 11). Pure functions only;
// the provider's Supabase/demo persistence is exercised by the app.
import { describe, expect, it } from "vitest";
import {
  computeQueueNextRun,
  moveQueueItem,
  nextQueuedItem,
  queueFromRow,
  queueToRow,
  renumberPositions,
  sortQueueItems,
  validateQueueForm,
  type Queue,
  type QueueItem,
  type SupabaseQueueRow,
} from "./queues";

function item(id: string, position: number, status: QueueItem["status"] = "queued"): QueueItem {
  return {
    id,
    queueId: "q1",
    postId: `post_${id}`,
    position,
    status,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function queue(partial: Partial<Queue> = {}): Queue {
  return {
    id: "q1",
    workspaceId: "ws1",
    name: "Morning",
    platforms: ["facebook", "youtube"],
    cadence: { type: "daily", timeOfDay: "09:00" },
    timezone: "Asia/Dhaka",
    status: "active",
    nextRunAt: null,
    lastRunAt: null,
    createdBy: "u1",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    items: [],
    ...partial,
  };
}

describe("validateQueueForm", () => {
  it("accepts a complete queue", () => {
    expect(
      validateQueueForm({
        name: "Morning",
        platforms: ["facebook"],
        cadence: { type: "daily", timeOfDay: "09:00" },
        timezone: "Asia/Dhaka",
      }),
    ).toEqual([]);
  });

  it("reports each missing piece once", () => {
    expect(
      validateQueueForm({
        name: "  ",
        platforms: [],
        cadence: { type: "every_n_days", timeOfDay: "25:00", intervalDays: 0 },
        timezone: "Asia/Dhaka",
      }),
    ).toEqual(["nameRequired", "platformRequired", "timeInvalid", "intervalInvalid"]);
    expect(
      validateQueueForm({
        name: "Q",
        platforms: ["x"],
        cadence: { type: "times_per_week", timeOfDay: "09:00", daysOfWeek: [] },
        timezone: "Asia/Dhaka",
      }),
    ).toEqual(["daysInvalid"]);
  });
});

describe("queue item ordering", () => {
  it("sorts by position and takes the first queued item", () => {
    const items = [item("c", 2), item("a", 0), item("b", 1)];
    expect(sortQueueItems(items).map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(nextQueuedItem(queue({ items }))?.id).toBe("a");
    expect(
      nextQueuedItem(
        queue({ items: [item("a", 0, "published"), item("b", 1, "queued")] }),
      )?.id,
    ).toBe("b");
    expect(nextQueuedItem(queue({ items: [item("a", 0, "published")] }))).toBeNull();
  });

  it("renumbers positions 0..n-1 after a removal", () => {
    const items = [item("a", 0), item("b", 1), item("c", 2)];
    const survivors = renumberPositions(items.filter((i) => i.id !== "b"));
    expect(survivors.map((i) => [i.id, i.position])).toEqual([
      ["a", 0],
      ["c", 1],
    ]);
  });

  it("moves an item up and down, and refuses to move past the ends", () => {
    const items = [item("a", 0), item("b", 1), item("c", 2)];
    expect(moveQueueItem(items, "b", -1).map((i) => i.id)).toEqual(["b", "a", "c"]);
    expect(moveQueueItem(items, "b", 1).map((i) => i.id)).toEqual(["a", "c", "b"]);
    expect(moveQueueItem(items, "a", -1).map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(moveQueueItem(items, "c", 1).map((i) => i.id)).toEqual(["a", "b", "c"]);
    // Positions are renumbered after the move.
    expect(moveQueueItem(items, "b", -1).map((i) => i.position)).toEqual([0, 1, 2]);
  });
});

describe("computeQueueNextRun", () => {
  it("matches the Worker's cadence math for a daily queue", () => {
    const q = queue({ createdAt: "2026-12-01T00:00:00.000Z" });
    const next = computeQueueNextRun(q, new Date("2026-12-03T03:00:00Z"));
    expect(next?.toISOString()).toBe("2026-12-04T03:00:00.000Z");
  });

  it("returns null for a queue whose cadence can never fire", () => {
    const q = queue({
      cadence: { type: "times_per_week", timeOfDay: "09:00", daysOfWeek: [] },
    });
    expect(computeQueueNextRun(q, new Date("2026-12-03T03:00:00Z"))).toBeNull();
  });
});

describe("Supabase row mapping", () => {
  it("round-trips a queue row and sorts its items", () => {
    const row: SupabaseQueueRow = {
      id: "q1",
      workspace_id: "ws1",
      name: "Morning",
      platforms: ["facebook"],
      cadence_type: "every_n_days",
      time_of_day: "18:00",
      interval_days: 2,
      days_of_week: null,
      timezone: "Asia/Dhaka",
      status: "active",
      next_run_at: "2026-12-04T12:00:00.000Z",
      last_run_at: null,
      created_by: "u1",
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
    };
    const q = queueFromRow(row, [
      {
        id: "i2",
        queue_id: "q1",
        post_id: "p2",
        position: 1,
        status: "queued",
        error: null,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "i1",
        queue_id: "q1",
        post_id: "p1",
        position: 0,
        status: "published",
        error: null,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
    ]);
    expect(q.cadence).toEqual({ type: "every_n_days", timeOfDay: "18:00", intervalDays: 2 });
    expect(q.items.map((i) => i.id)).toEqual(["i1", "i2"]);
    expect(queueToRow(q)).toMatchObject({
      name: "Morning",
      cadence_type: "every_n_days",
      time_of_day: "18:00",
      interval_days: 2,
      days_of_week: null,
    });
  });
});
