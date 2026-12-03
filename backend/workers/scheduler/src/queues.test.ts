// Content queues — scheduler drain harness (Phase 11).
//
// Runs the real drain (activateDueQueues) + the real publish pass
// (runScheduler) over in-memory stores with MockProvider. No Supabase
// project, Worker account or platform credentials exist.
//
// What is proven here:
//  - a due queue's next item publishes in the same run, in position
//    order, and the queue advances to its next run;
//  - an unapproved post is NEVER auto-approved or published — its
//    item is skipped and the queue moves on;
//  - dry-run changes nothing; an empty queue just advances;
//  - two overlapping runs drain a queue at most once;
//  - a failed publish rolls the item up to 'failed'.
import { describe, expect, it } from "vitest";
import {
  createDefaultRegistry,
  MockProvider,
  type PlatformId,
} from "@social-hub/providers";
import { runScheduler, STALE_LOCK_MS, type DueTarget, type PostStore, type TargetStatus } from "./scheduler";
import {
  activateDueQueues,
  type DueQueue,
  type QueueStore,
} from "./queues";
import type { QueueCadence } from "@social-hub/core";

type PostStatus = "draft" | "pending_approval" | "scheduled" | "published" | "failed";

type PostRow = {
  postId: string;
  status: PostStatus;
  body: string;
  scheduledAt: string | null;
};

type TargetRow = {
  targetId: string;
  postId: string;
  platform: PlatformId;
  accountId: string;
  status: "pending" | "published" | "failed";
  lockedAt: string | null;
  attemptId: string | null;
  externalId: string | null;
};

type QueueRow = {
  queueId: string;
  name: string;
  platforms: PlatformId[];
  cadence: QueueCadence;
  timezone: string;
  anchorDate: string;
  status: "active" | "paused";
  nextRunAt: string | null;
  lastRunAt: string | null;
  lockedAt: string | null;
  attemptId: string | null;
};

type ItemRow = {
  queueItemId: string;
  queueId: string;
  postId: string;
  position: number;
  status: "queued" | "scheduled" | "published" | "failed" | "skipped";
  error: string | null;
};

/** In-memory PostStore + QueueStore with the same claim semantics as SupabaseStore. */
class InMemoryStore implements PostStore, QueueStore {
  readonly posts = new Map<string, PostRow>();
  readonly targets = new Map<string, TargetRow>();
  readonly queues = new Map<string, QueueRow>();
  readonly items = new Map<string, ItemRow>();

  seedPost(postId: string, status: PostStatus): void {
    this.posts.set(postId, {
      postId,
      status,
      body: `Post ${postId}`,
      scheduledAt: null,
    });
  }

  seedQueue(queueId: string, opts: Partial<QueueRow> & { postIds: string[] }): void {
    this.queues.set(queueId, {
      queueId,
      name: opts.name ?? queueId,
      platforms: opts.platforms ?? ["facebook"],
      cadence: opts.cadence ?? { type: "daily", timeOfDay: "09:00" },
      timezone: opts.timezone ?? "Asia/Dhaka",
      anchorDate: opts.anchorDate ?? "2026-12-01",
      status: opts.status ?? "active",
      nextRunAt: opts.nextRunAt ?? null,
      lastRunAt: null,
      lockedAt: null,
      attemptId: null,
    });
    opts.postIds.forEach((postId, i) => {
      this.items.set(`${queueId}_item_${i}`, {
        queueItemId: `${queueId}_item_${i}`,
        queueId,
        postId,
        position: i,
        status: "queued",
        error: null,
      });
    });
  }

  // -- PostStore ---------------------------------------------------------
  async listDue(now: string): Promise<DueTarget[]> {
    const out: DueTarget[] = [];
    for (const t of this.targets.values()) {
      const post = this.posts.get(t.postId);
      if (!post || post.status !== "scheduled") continue;
      if (!post.scheduledAt || post.scheduledAt > now) continue;
      if (t.status !== "pending") continue;
      if (t.lockedAt && Date.now() - new Date(t.lockedAt).getTime() < STALE_LOCK_MS) continue;
      out.push({
        targetId: t.targetId,
        postId: t.postId,
        workspaceId: "ws_1",
        platform: t.platform,
        accountId: t.accountId,
        body: post.body,
        media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
        scheduledAt: post.scheduledAt,
      });
    }
    return out;
  }

  /** Kill switch (Phase 11): nothing paused in this harness. */
  async listPausedWorkspaceIds(): Promise<string[]> {
    return [];
  }

  async claimTarget(targetId: string, attemptId: string): Promise<boolean> {
    const t = this.targets.get(targetId);
    if (!t || t.status !== "pending") return false;
    if (t.lockedAt && Date.now() - new Date(t.lockedAt).getTime() < STALE_LOCK_MS) return false;
    t.lockedAt = new Date().toISOString();
    t.attemptId = attemptId;
    return true;
  }

  async markPublished(targetId: string, externalId: string, _publishedAt: string): Promise<void> {
    const t = this.targets.get(targetId);
    if (!t) return;
    t.status = "published";
    t.lockedAt = null;
    t.attemptId = null;
    t.externalId = externalId;
  }

  async markFailed(targetId: string, error: string): Promise<void> {
    const t = this.targets.get(targetId);
    if (!t) return;
    t.status = "failed";
    t.lockedAt = null;
    t.attemptId = null;
    void error;
  }

  async listTargetsForPost(postId: string): Promise<TargetStatus[]> {
    return [...this.targets.values()]
      .filter((t) => t.postId === postId)
      .map((t) => ({ targetId: t.targetId, platform: t.platform, status: t.status }));
  }

  async markPostPublished(postId: string): Promise<void> {
    this.posts.get(postId)!.status = "published";
  }

  async markPostFailed(postId: string): Promise<void> {
    this.posts.get(postId)!.status = "failed";
  }

  // -- QueueStore --------------------------------------------------------
  async listDueQueues(now: string): Promise<DueQueue[]> {
    const out: DueQueue[] = [];
    for (const q of this.queues.values()) {
      if (q.status !== "active") continue;
      if (q.nextRunAt && q.nextRunAt > now) continue;
      if (q.lockedAt && Date.now() - new Date(q.lockedAt).getTime() < STALE_LOCK_MS) continue;
      const queued = [...this.items.values()]
        .filter((i) => i.queueId === q.queueId && i.status === "queued")
        .sort((a, b) => a.position - b.position);
      const first = queued[0];
      let item: DueQueue["item"] = null;
      if (first) {
        const post = this.posts.get(first.postId)!;
        const existingPlatforms = [...this.targets.values()]
          .filter((t) => t.postId === first.postId && t.status === "pending")
          .map((t) => t.platform);
        item = {
          queueItemId: first.queueItemId,
          postId: first.postId,
          postStatus: post.status,
          body: post.body,
          media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
          existingPlatforms,
        };
      }
      out.push({
        queueId: q.queueId,
        workspaceId: "ws_1",
        name: q.name,
        platforms: q.platforms,
        cadence: q.cadence,
        timezone: q.timezone,
        anchorDate: q.anchorDate,
        nextRunAt: q.nextRunAt,
        item,
      });
    }
    return out;
  }

  async claimQueue(queueId: string, attemptId: string): Promise<boolean> {
    const q = this.queues.get(queueId);
    if (!q || q.status !== "active") return false;
    if (q.lockedAt && Date.now() - new Date(q.lockedAt).getTime() < STALE_LOCK_MS) return false;
    q.lockedAt = new Date().toISOString();
    q.attemptId = attemptId;
    return true;
  }

  async scheduleQueueItem(
    queueItemId: string,
    postId: string,
    platforms: PlatformId[],
    scheduledAt: string,
  ): Promise<void> {
    const post = this.posts.get(postId);
    if (!post || post.status !== "scheduled") {
      throw new Error(`post ${postId} is not scheduled — refusing to publish`);
    }
    post.scheduledAt = scheduledAt;
    const have = new Set(
      [...this.targets.values()]
        .filter((t) => t.postId === postId && t.status === "pending")
        .map((t) => t.platform),
    );
    for (const platform of platforms) {
      if (have.has(platform)) continue;
      const targetId = `target_${postId}_${platform}`;
      this.targets.set(targetId, {
        targetId,
        postId,
        platform,
        accountId: `acc_${platform}`,
        status: "pending",
        lockedAt: null,
        attemptId: null,
        externalId: null,
      });
    }
    this.items.get(queueItemId)!.status = "scheduled";
  }

  async skipQueueItem(queueItemId: string, reason: string): Promise<void> {
    const item = this.items.get(queueItemId)!;
    item.status = "skipped";
    item.error = reason;
  }

  async advanceQueue(queueId: string, nextRunAt: string | null, lastRunAt: string): Promise<void> {
    const q = this.queues.get(queueId)!;
    q.nextRunAt = nextRunAt;
    q.lastRunAt = lastRunAt;
    q.lockedAt = null;
    q.attemptId = null;
    if (nextRunAt === null) q.status = "paused";
  }

  async markQueueItemStatus(
    queueItemId: string,
    status: "published" | "failed",
  ): Promise<void> {
    this.items.get(queueItemId)!.status = status;
  }

  async listScheduledQueueItems(): Promise<
    { queueId: string; queueItemId: string; postId: string }[]
  > {
    return [...this.items.values()]
      .filter((i) => i.status === "scheduled")
      .map((i) => ({ queueId: i.queueId, queueItemId: i.queueItemId, postId: i.postId }));
  }
}

async function connectAll(registry: ReturnType<typeof createDefaultRegistry>): Promise<void> {
  for (const p of registry.list()) await p.connect();
}

const NOW = new Date("2026-12-03T03:00:00Z"); // 09:00 Dhaka

function baseOpts(now: Date) {
  return { sleep: async () => {}, now: () => now };
}

describe("content queue drain", () => {
  it("publishes the next approved item in the same run and advances the queue", async () => {
    const store = new InMemoryStore();
    store.seedPost("post_a", "scheduled");
    store.seedPost("post_b", "scheduled");
    store.seedQueue("q1", { postIds: ["post_a", "post_b"] });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      ...baseOpts(NOW),
      queueStore: store,
    });

    expect(report.queues?.due).toBe(1);
    expect(report.queues?.activated).toHaveLength(1);
    expect(report.queues?.activated[0]?.postId).toBe("post_a");
    expect(report.published).toBe(1);
    expect(store.items.get("q1_item_0")?.status).toBe("published");
    expect(store.items.get("q1_item_1")?.status).toBe("queued");
    expect(store.posts.get("post_a")?.status).toBe("published");
    // Daily 09:00 Dhaka: next run is tomorrow 09:00 Dhaka = 03:00Z.
    expect(store.queues.get("q1")?.nextRunAt).toBe("2026-12-04T03:00:00.000Z");
    const mock = registry.get("facebook") as MockProvider;
    expect(mock.publishedCount).toBe(1);
  });

  it("drains items in position order across runs", async () => {
    const store = new InMemoryStore();
    store.seedPost("post_a", "scheduled");
    store.seedPost("post_b", "scheduled");
    store.seedQueue("q1", { postIds: ["post_a", "post_b"] });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    await runScheduler(store, registry, { ...baseOpts(NOW), queueStore: store });
    const second = await runScheduler(store, registry, {
      ...baseOpts(new Date("2026-12-04T03:00:01Z")),
      queueStore: store,
    });

    expect(second.queues?.activated[0]?.postId).toBe("post_b");
    expect(store.items.get("q1_item_1")?.status).toBe("published");
    expect(store.queues.get("q1")?.nextRunAt).toBe("2026-12-05T03:00:00.000Z");
  });

  it("never auto-approves: an unapproved post is skipped, never published", async () => {
    const store = new InMemoryStore();
    store.seedPost("post_draft", "draft");
    store.seedPost("post_pending", "pending_approval");
    store.seedPost("post_ok", "scheduled");
    store.seedQueue("q1", { postIds: ["post_draft", "post_pending", "post_ok"] });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const first = await runScheduler(store, registry, {
      ...baseOpts(NOW),
      queueStore: store,
    });
    expect(first.queues?.entries[0]?.outcome).toBe("skipped");
    expect(first.published).toBe(0);
    expect(store.items.get("q1_item_0")?.status).toBe("skipped");
    expect(store.posts.get("post_draft")?.status).toBe("draft");
    // The queue moved on: the next run takes the pending post and
    // skips it too, still without publishing anything.
    const second = await runScheduler(store, registry, {
      ...baseOpts(new Date("2026-12-04T03:00:01Z")),
      queueStore: store,
    });
    expect(second.queues?.entries[0]?.outcome).toBe("skipped");
    expect(store.items.get("q1_item_1")?.status).toBe("skipped");
    expect(store.posts.get("post_pending")?.status).toBe("pending_approval");
    // Third run finally reaches the approved post.
    const third = await runScheduler(store, registry, {
      ...baseOpts(new Date("2026-12-05T03:00:01Z")),
      queueStore: store,
    });
    expect(third.queues?.activated[0]?.postId).toBe("post_ok");
    expect(third.published).toBe(1);
  });

  it("dry-run changes nothing", async () => {
    const store = new InMemoryStore();
    store.seedPost("post_a", "scheduled");
    store.seedQueue("q1", { postIds: ["post_a"] });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      ...baseOpts(NOW),
      dryRun: true,
      queueStore: store,
    });

    expect(report.queues?.entries[0]?.outcome).toBe("dry-run");
    expect(report.published).toBe(0);
    expect(store.items.get("q1_item_0")?.status).toBe("queued");
    expect(store.posts.get("post_a")?.scheduledAt).toBeNull();
    expect(store.queues.get("q1")?.nextRunAt).toBeNull();
    expect((registry.get("facebook") as MockProvider).totalPublishCalls).toBe(0);
  });

  it("an empty queue advances its next run without publishing", async () => {
    const store = new InMemoryStore();
    store.seedQueue("q1", { postIds: [] });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      ...baseOpts(NOW),
      queueStore: store,
    });

    expect(report.queues?.entries[0]?.outcome).toBe("empty");
    expect(report.published).toBe(0);
    expect(store.queues.get("q1")?.nextRunAt).toBe("2026-12-04T03:00:00.000Z");
  });

  it("two overlapping runs drain a queue at most once", async () => {
    const store = new InMemoryStore();
    store.seedPost("post_a", "scheduled");
    store.seedQueue("q1", { postIds: ["post_a"] });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const [a, b] = await Promise.all([
      runScheduler(store, registry, { ...baseOpts(NOW), queueStore: store }),
      runScheduler(store, registry, { ...baseOpts(NOW), queueStore: store }),
    ]);
    const published = a.published + b.published;
    expect(published).toBe(1);
    expect((registry.get("facebook") as MockProvider).totalPublishCalls).toBe(1);
    expect(store.items.get("q1_item_0")?.status).toBe("published");
  });

  it("a failed publish rolls the item up to failed", async () => {
    const store = new InMemoryStore();
    store.seedPost("post_a", "scheduled");
    store.seedQueue("q1", { postIds: ["post_a"] });
    const registry = createDefaultRegistry();
    registry.register(
      new MockProvider("facebook", {
        latencyMs: 0,
        behavior: { mode: "fail", kind: "validation", message: "bad post" },
      }),
    );
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      ...baseOpts(NOW),
      queueStore: store,
    });

    expect(report.published).toBe(0);
    expect(report.failed).toBe(1);
    expect(store.items.get("q1_item_0")?.status).toBe("failed");
    expect(store.posts.get("post_a")?.status).toBe("failed");
  });

  it("activateDueQueues alone reports a would-be skip in dry-run", async () => {
    const store = new InMemoryStore();
    store.seedPost("post_draft", "draft");
    store.seedQueue("q1", { postIds: ["post_draft"] });

    const result = await activateDueQueues(store, { dryRun: true, now: () => NOW });
    expect(result.entries[0]?.outcome).toBe("dry-run");
    expect(result.entries[0]?.reason).toContain("not approved");
    expect(result.activated).toHaveLength(0);
    expect(store.items.get("q1_item_0")?.status).toBe("queued");
  });
});
