// Bulk operations with 1-hour rollback — Phase 11.
// Mocked stores only: plain post-like objects, no Supabase, nothing
// is ever really deleted (the snapshot brings it back).
import { describe, expect, it } from "vitest";
import {
  BULK_UNDO_WINDOW_MS,
  applyBulkDelete,
  applyBulkReschedule,
  isPublishingNow,
  isUndoExpired,
  planBulkDelete,
  planBulkReschedule,
  pruneExpiredOperations,
  snapshotPosts,
  undoBulkOperation,
  undoRemainingMs,
  type BulkOperation,
  type BulkPostLike,
} from "../bulkOps";

const NOW = new Date("2026-12-03T09:00:00.000Z");
const MIN = 60 * 1000;

function post(over: Partial<BulkPostLike> & { id: string }): BulkPostLike {
  return {
    workspaceId: "ws_1",
    body: `Post ${over.id}`,
    media: [{ id: "m1", name: "pic.jpg", kind: "image", size: 10 }],
    status: "scheduled",
    scheduledAt: "2026-12-05T10:00:00.000Z",
    youtubePrivacy: null,
    createdBy: "user_1",
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z",
    targets: [{ platform: "facebook", status: "pending" }],
    ...over,
  };
}

describe("snapshotPosts", () => {
  it("round-trips a post exactly, including targets and media", () => {
    const posts = [post({ id: "p1", body: "hello", status: "draft", scheduledAt: null })];
    const snap = snapshotPosts(posts);
    expect(snap).toHaveLength(1);
    expect(snap[0]).toEqual({
      id: "p1",
      workspaceId: "ws_1",
      body: "hello",
      media: [{ id: "m1", name: "pic.jpg", kind: "image", size: 10 }],
      status: "draft",
      scheduledAt: null,
      youtubePrivacy: null,
      createdBy: "user_1",
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-01T08:00:00.000Z",
      targets: [{ platform: "facebook", status: "pending" }],
    });
    // Later mutation of the live post must not corrupt the snapshot.
    posts[0]!.body = "changed";
    posts[0]!.targets[0]!.status = "published";
    expect(snap[0]!.body).toBe("hello");
    expect(snap[0]!.targets[0]!.status).toBe("pending");
  });
});

describe("isPublishingNow", () => {
  it("is true only for a fresh scheduler lock", () => {
    const fresh = post({
      id: "p1",
      targets: [{ platform: "facebook", status: "pending", lockedAt: new Date(NOW.getTime() - 2 * MIN).toISOString() }],
    });
    expect(isPublishingNow(fresh, NOW)).toBe(true);
    const stale = post({
      id: "p2",
      targets: [{ platform: "facebook", status: "pending", lockedAt: new Date(NOW.getTime() - 30 * MIN).toISOString() }],
    });
    expect(isPublishingNow(stale, NOW)).toBe(false);
    const unlocked = post({ id: "p3" });
    expect(isPublishingNow(unlocked, NOW)).toBe(false);
  });
});

describe("bulk reschedule", () => {
  it("reschedules every eligible post and snapshots the old times", () => {
    const posts = [post({ id: "p1" }), post({ id: "p2", status: "draft", scheduledAt: null })];
    const res = applyBulkReschedule(posts, ["p1", "p2"], "2026-12-10T09:00:00.000Z", {
      operationId: "op_1",
      createdBy: "user_1",
    }, NOW);
    expect(res.applied).toEqual(["p1", "p2"]);
    expect(res.refused).toEqual([]);
    expect(res.posts.map((p) => p.scheduledAt)).toEqual([
      "2026-12-10T09:00:00.000Z",
      "2026-12-10T09:00:00.000Z",
    ]);
    // Draft stays a draft — only the time moves.
    expect(res.posts[1]!.status).toBe("draft");
    expect(res.operation).not.toBeNull();
    expect(res.operation!.kind).toBe("reschedule");
    expect(res.operation!.snapshot.map((s) => s.scheduledAt)).toEqual([
      "2026-12-05T10:00:00.000Z",
      null,
    ]);
    expect(res.operation!.expiresAt).toBe(
      new Date(NOW.getTime() + BULK_UNDO_WINDOW_MS).toISOString(),
    );
  });

  it("refuses a post the scheduler is publishing right now, but applies the rest", () => {
    const posts = [
      post({
        id: "p1",
        targets: [{ platform: "facebook", status: "pending", lockedAt: new Date(NOW.getTime() - MIN).toISOString() }],
      }),
      post({ id: "p2" }),
    ];
    const res = applyBulkReschedule(posts, ["p1", "p2"], "2026-12-10T09:00:00.000Z", {
      operationId: "op_1",
      createdBy: "user_1",
    }, NOW);
    expect(res.applied).toEqual(["p2"]);
    expect(res.refused).toEqual([{ postId: "p1", reason: "publishing" }]);
    expect(res.posts[0]!.scheduledAt).toBe("2026-12-05T10:00:00.000Z");
    expect(res.posts[1]!.scheduledAt).toBe("2026-12-10T09:00:00.000Z");
    expect(res.operation!.postIds).toEqual(["p2"]);
    expect(res.operation!.refusedCount).toBe(1);
  });

  it("refuses a published post and a past target time", () => {
    const posts = [post({ id: "p1", status: "published" }), post({ id: "p2" })];
    const published = applyBulkReschedule(posts, ["p1", "p2"], "2026-12-10T09:00:00.000Z", {
      operationId: "op_1",
      createdBy: "user_1",
    }, NOW);
    expect(published.applied).toEqual(["p2"]);
    expect(published.refused).toEqual([{ postId: "p1", reason: "published" }]);

    const past = planBulkReschedule(posts, ["p2"], "2026-12-01T09:00:00.000Z", NOW);
    expect(past.willChange).toEqual([]);
    expect(past.refused).toEqual([{ postId: "p2", reason: "past_time" }]);
  });

  it("reports a missing post id instead of crashing", () => {
    const posts = [post({ id: "p1" })];
    const res = applyBulkReschedule(posts, ["p1", "ghost"], "2026-12-10T09:00:00.000Z", {
      operationId: "op_1",
      createdBy: "user_1",
    }, NOW);
    expect(res.applied).toEqual(["p1"]);
    expect(res.refused).toEqual([{ postId: "ghost", reason: "not_found" }]);
  });

  it("returns no operation when nothing was applied", () => {
    const posts = [post({ id: "p1", status: "published" })];
    const res = applyBulkReschedule(posts, ["p1"], "2026-12-10T09:00:00.000Z", {
      operationId: "op_1",
      createdBy: "user_1",
    }, NOW);
    expect(res.operation).toBeNull();
    expect(res.posts).toEqual(posts);
  });
});

describe("bulk delete", () => {
  it("deletes eligible posts and the snapshot restores them on undo", () => {
    const posts = [post({ id: "p1" }), post({ id: "p2" }), post({ id: "p3" })];
    const res = applyBulkDelete(posts, ["p1", "p2"], {
      operationId: "op_del",
      createdBy: "user_1",
    }, NOW);
    expect(res.applied).toEqual(["p1", "p2"]);
    expect(res.posts.map((p) => p.id)).toEqual(["p3"]);
    expect(res.operation!.kind).toBe("delete");
    expect(res.operation!.snapshot.map((s) => s.id)).toEqual(["p1", "p2"]);

    const undone = undoBulkOperation(res.operation!, res.posts, new Date(NOW.getTime() + 30 * MIN));
    expect(undone.ok).toBe(true);
    expect(undone.restoredIds.sort()).toEqual(["p1", "p2"]);
    expect(undone.posts.map((p) => p.id).sort()).toEqual(["p1", "p2", "p3"]);
    // Restored exactly: body, status, scheduled time, targets.
    const p1 = undone.posts.find((p) => p.id === "p1")!;
    expect(p1.body).toBe("Post p1");
    expect(p1.status).toBe("scheduled");
    expect(p1.scheduledAt).toBe("2026-12-05T10:00:00.000Z");
    expect(p1.targets).toEqual([{ platform: "facebook", status: "pending" }]);
    expect(undone.operation!.undoneAt).not.toBeNull();
  });

  it("refuses to delete an already-published post unless explicitly confirmed", () => {
    const posts = [post({ id: "p1", status: "published" }), post({ id: "p2" })];
    const refused = applyBulkDelete(posts, ["p1", "p2"], {
      operationId: "op_1",
      createdBy: "user_1",
    }, NOW);
    expect(refused.applied).toEqual(["p2"]);
    expect(refused.refused).toEqual([{ postId: "p1", reason: "published" }]);
    expect(refused.posts.map((p) => p.id)).toEqual(["p1"]);

    const confirmed = applyBulkDelete(posts, ["p1", "p2"], {
      operationId: "op_2",
      createdBy: "user_1",
      allowPublished: true,
    }, NOW);
    expect(confirmed.applied).toEqual(["p1", "p2"]);
    expect(confirmed.posts).toEqual([]);
  });

  it("refuses to delete a post that is publishing right now", () => {
    const posts = [
      post({
        id: "p1",
        targets: [{ platform: "facebook", status: "pending", lockedAt: new Date(NOW.getTime() - MIN).toISOString() }],
      }),
    ];
    const plan = planBulkDelete(posts, ["p1"], {}, NOW);
    expect(plan.willChange).toEqual([]);
    expect(plan.refused).toEqual([{ postId: "p1", reason: "publishing" }]);
  });
});

describe("undo window", () => {
  function rescheduledOp(): { posts: BulkPostLike[]; operation: BulkOperation } {
    const posts = [post({ id: "p1" }), post({ id: "p2" })];
    const res = applyBulkReschedule(posts, ["p1", "p2"], "2026-12-10T09:00:00.000Z", {
      operationId: "op_1",
      createdBy: "user_1",
    }, NOW);
    return { posts: res.posts, operation: res.operation! };
  }

  it("undo within 1 hour restores the old scheduled times exactly", () => {
    const { posts, operation } = rescheduledOp();
    const undone = undoBulkOperation(operation, posts, new Date(NOW.getTime() + 59 * MIN));
    expect(undone.ok).toBe(true);
    expect(undone.posts.map((p) => p.scheduledAt)).toEqual([
      "2026-12-05T10:00:00.000Z",
      "2026-12-05T10:00:00.000Z",
    ]);
    expect(undone.restoredIds.sort()).toEqual(["p1", "p2"]);
  });

  it("undo after 1 hour is refused and nothing changes", () => {
    const { posts, operation } = rescheduledOp();
    const at = new Date(NOW.getTime() + 61 * MIN);
    expect(isUndoExpired(operation, at)).toBe(true);
    expect(undoRemainingMs(operation, at)).toBe(0);
    const undone = undoBulkOperation(operation, posts, at);
    expect(undone.ok).toBe(false);
    expect(undone.error).toBe("expired");
    expect(undone.posts).toEqual(posts);
    expect(undone.operation).toBeNull();
  });

  it("undo exactly at the boundary still works; one second later it does not", () => {
    const { posts, operation } = rescheduledOp();
    const boundary = new Date(NOW.getTime() + BULK_UNDO_WINDOW_MS);
    expect(undoBulkOperation(operation, posts, boundary).ok).toBe(true);
    expect(undoBulkOperation(operation, posts, new Date(boundary.getTime() + 1000)).ok).toBe(false);
  });

  it("a second undo of the same operation is refused", () => {
    const { posts, operation } = rescheduledOp();
    const first = undoBulkOperation(operation, posts, new Date(NOW.getTime() + 5 * MIN));
    expect(first.ok).toBe(true);
    const second = undoBulkOperation(first.operation!, first.posts, new Date(NOW.getTime() + 6 * MIN));
    expect(second.ok).toBe(false);
    expect(second.error).toBe("already_undone");
    expect(second.posts).toEqual(first.posts);
  });

  it("undo leaves posts created after the operation untouched", () => {
    const { posts, operation } = rescheduledOp();
    const withNew = [...posts, post({ id: "p3", body: "new later post" })];
    const undone = undoBulkOperation(operation, withNew, new Date(NOW.getTime() + 10 * MIN));
    expect(undone.ok).toBe(true);
    expect(undone.posts.find((p) => p.id === "p3")!.body).toBe("new later post");
  });

  it("pruneExpiredOperations drops expired and undone operations", () => {
    const { operation } = rescheduledOp();
    const expired: BulkOperation = { ...operation, id: "op_old" };
    const undone: BulkOperation = { ...operation, id: "op_undone", undoneAt: NOW.toISOString() };
    const kept = pruneExpiredOperations(
      [operation, expired, undone],
      new Date(NOW.getTime() + 61 * MIN),
    );
    expect(kept).toEqual([]);
    const stillOpen = pruneExpiredOperations([operation], new Date(NOW.getTime() + 10 * MIN));
    expect(stillOpen).toEqual([operation]);
  });
});
