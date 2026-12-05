// Scheduler exactly-once harness (Phase 2, Prompt 2.3 — DONE WHEN).
//
// Runs the real scheduler logic (runScheduler) twice over 20 due posts
// with MockProvider and asserts each publishes EXACTLY ONCE — including
// when the cron fires twice, and when two cron runs overlap.
//
// No Supabase project, Worker account or platform credentials exist, so
// the store here is in-memory and the providers are mocks. The Supabase
// store (supabaseStore.ts) is the same PostStore interface the Worker
// uses in production; it is not exercised here because there is no
// project to point it at.
import { describe, expect, it } from "vitest";
import {
  createDefaultRegistry,
  MockProvider,
  type PlatformId,
} from "@social-hub/providers";
import {
  STALE_LOCK_MS,
  runScheduler,
  type DueTarget,
  type PostStore,
  type TargetStatus,
} from "./scheduler";

type TargetRow = {
  targetId: string;
  postId: string;
  workspaceId: string;
  platform: PlatformId;
  accountId: string;
  body: string;
  media: { url: string; kind: "image" | "video" }[];
  scheduledAt: string;
  status: "pending" | "published" | "failed";
  lockedAt: string | null;
  attemptId: string | null;
  error: string | null;
  externalId: string | null;
  externalUrl: string | null;
};

type PostRow = {
  postId: string;
  workspaceId: string;
  status: "draft" | "pending_approval" | "scheduled" | "published" | "failed";
};

/** In-memory PostStore with the same claim semantics as SupabaseStore. */
class InMemoryStore implements PostStore {
  readonly targets = new Map<string, TargetRow>();
  readonly posts = new Map<string, PostRow>();
  /** Kill switch (Phase 11): workspaces with publishing paused. */
  readonly pausedWorkspaces = new Set<string>();
  private clock: Date;

  constructor(now: Date) {
    this.clock = now;
  }

  pauseWorkspace(workspaceId: string): void {
    this.pausedWorkspaces.add(workspaceId);
  }

  resumeWorkspace(workspaceId: string): void {
    this.pausedWorkspaces.delete(workspaceId);
  }

  async listPausedWorkspaceIds(): Promise<string[]> {
    return [...this.pausedWorkspaces];
  }

  seedDue(count: number, platforms: PlatformId[], workspaceId = "ws_active"): void {
    for (let i = 0; i < count; i++) {
      const postId = `post_${workspaceId}_${i}`;
      const targetId = `target_${workspaceId}_${i}`;
      const platform = platforms[i % platforms.length] as PlatformId;
      this.posts.set(postId, { postId, workspaceId, status: "scheduled" });
      this.targets.set(targetId, {
        targetId,
        postId,
        workspaceId,
        platform,
        accountId: `acc_${platform}`,
        body: `Scheduled post ${i}`,
        // A video passes capability validation on all six platforms
        // (YouTube/TikTok/Instagram take no text-only posts).
        media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
        scheduledAt: new Date(this.clock.getTime() - 60_000).toISOString(),
        status: "pending",
        lockedAt: null,
        attemptId: null,
        error: null,
        externalId: null,
        externalUrl: null,
      });
    }
  }

  async listDue(now: string): Promise<DueTarget[]> {
    const out: DueTarget[] = [];
    for (const t of this.targets.values()) {
      const post = this.posts.get(t.postId);
      if (!post || post.status !== "scheduled") continue;
      if (t.scheduledAt > now) continue;
      if (t.status !== "pending") continue;
      if (t.lockedAt && Date.now() - new Date(t.lockedAt).getTime() < STALE_LOCK_MS) continue;
      out.push({
        targetId: t.targetId,
        postId: t.postId,
        workspaceId: t.workspaceId,
        platform: t.platform,
        accountId: t.accountId,
        body: t.body,
        media: t.media,
        scheduledAt: t.scheduledAt,
      });
    }
    return out;
  }

  async claimTarget(targetId: string, attemptId: string): Promise<boolean> {
    const t = this.targets.get(targetId);
    if (!t || t.status !== "pending") return false;
    if (t.lockedAt && Date.now() - new Date(t.lockedAt).getTime() < STALE_LOCK_MS) return false;
    t.lockedAt = new Date().toISOString();
    t.attemptId = attemptId;
    return true;
  }

  async markPublished(targetId: string, externalId: string, publishedAt: string, url?: string): Promise<void> {
    const t = this.targets.get(targetId);
    if (!t) return;
    t.status = "published";
    t.lockedAt = null;
    t.attemptId = null;
    t.externalId = externalId;
    t.externalUrl = url ?? null;
    void publishedAt;
  }

  async markFailed(targetId: string, error: string): Promise<void> {
    const t = this.targets.get(targetId);
    if (!t) return;
    t.status = "failed";
    t.lockedAt = null;
    t.attemptId = null;
    t.error = error;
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
}

const PLATFORMS: PlatformId[] = ["facebook", "instagram", "x", "linkedin", "youtube", "tiktok"];

async function connectAll(registry: ReturnType<typeof createDefaultRegistry>): Promise<void> {
  for (const p of registry.list()) await p.connect();
}

describe("scheduler exactly-once harness", () => {
  it("publishes 20 due posts exactly once each across two cron fires", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(20, PLATFORMS);
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const first = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    const second = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });

    expect(first.due).toBe(20);
    expect(first.published).toBe(20);
    expect(first.failed).toBe(0);
    expect(first.skipped).toBe(0);
    expect(second.due).toBe(0);
    expect(second.published).toBe(0);

    // Every target published exactly once at the provider, and every
    // post rolled up to published.
    for (const p of registry.list()) {
      const mock = p as MockProvider;
      for (const attempt of mock.log) {
        expect(attempt.duplicate).toBe(false);
      }
    }
    const totalCalls = registry
      .list()
      .reduce((sum, p) => sum + (p as MockProvider).totalPublishCalls, 0);
    expect(totalCalls).toBe(20);
    for (const t of store.targets.values()) {
      expect(t.status).toBe("published");
      expect(t.externalId).toContain(t.platform);
    }
    for (const post of store.posts.values()) {
      expect(post.status).toBe("published");
    }
  });

  it("publishes exactly once when two cron runs overlap (concurrent)", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(20, PLATFORMS);
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const [a, b] = await Promise.all([
      runScheduler(store, registry, { sleep: async () => {}, now: () => now }),
      runScheduler(store, registry, { sleep: async () => {}, now: () => now }),
    ]);
    expect(a.published + b.published).toBe(20);
    const totalCalls = registry
      .list()
      .reduce((sum, p) => sum + (p as MockProvider).totalPublishCalls, 0);
    expect(totalCalls).toBe(20);
    for (const t of store.targets.values()) {
      expect(t.status).toBe("published");
    }
  });

  it("retries a flaky provider and still publishes exactly once", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["x"]);
    const registry = createDefaultRegistry();
    registry.register(
      new MockProvider("x", {
        latencyMs: 0,
        behavior: { mode: "flaky", failTimes: 2, kind: "transient" },
      }),
    );
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(report.published).toBe(1);
    expect(report.targets[0]?.attempts).toBe(3);
    const mock = registry.get("x") as MockProvider;
    expect(mock.publishedCount).toBe(1);
    expect(mock.attemptsFor("target_ws_active_0")).toBe(3);
  });

  // Non-Meta platforms keep the old retry behaviour. (A Meta target
  // no longer retries a rate limit in-run — see the Meta-only
  // rate-limit test below; it skips after one attempt instead.)
  it("retries a rate limit, honouring retryAfterMs, then publishes once", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["x"]);
    const registry = createDefaultRegistry();
    registry.register(
      new MockProvider("x", {
        latencyMs: 0,
        behavior: { mode: "rate-limited", failTimes: 1, retryAfterMs: 250 },
      }),
    );
    await connectAll(registry);
    const slept: number[] = [];
    const report = await runScheduler(store, registry, {
      sleep: async (ms) => {
        slept.push(ms);
      },
      now: () => now,
    });
    expect(report.published).toBe(1);
    expect(slept).toContain(250);
    expect((registry.get("x") as MockProvider).publishedCount).toBe(1);
  });

  // Meta-only rate-limit rule (Workstream B): a rate-limited
  // Facebook/Instagram target is NOT retried in this run and is NOT
  // failed — it stays pending and is reported skipped after ONE
  // attempt, so a later run retries it. A non-Meta target with the
  // same error keeps the existing retry behaviour (3 attempts, then
  // failed).
  it("a rate-limited Meta target stays pending and is reported skipped after one attempt", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["facebook"], "ws_meta");
    store.seedDue(1, ["x"], "ws_x");
    const registry = createDefaultRegistry();
    registry.register(
      new MockProvider("facebook", {
        latencyMs: 0,
        behavior: { mode: "rate-limited", failTimes: 99, retryAfterMs: 250 },
      }),
    );
    registry.register(
      new MockProvider("x", {
        latencyMs: 0,
        behavior: { mode: "rate-limited", failTimes: 99, retryAfterMs: 250 },
      }),
    );
    await connectAll(registry);
    const slept: number[] = [];
    const report = await runScheduler(store, registry, {
      sleep: async (ms) => {
        slept.push(ms);
      },
      now: () => now,
    });
    const fb = report.targets.find((t) => t.platform === "facebook")!;
    expect(fb.outcome).toBe("skipped");
    expect(fb.attempts).toBe(1);
    expect(fb.error).toContain("rate_limited");
    expect(store.targets.get("target_ws_meta_0")?.status).toBe("pending");
    expect((registry.get("facebook") as MockProvider).attemptsFor("target_ws_meta_0")).toBe(1);
    const x = report.targets.find((t) => t.platform === "x")!;
    expect(x.outcome).toBe("failed");
    expect(x.attempts).toBe(3);
    expect(store.targets.get("target_ws_x_0")?.status).toBe("failed");
    expect(report.skipped).toBe(1);
    expect(report.failed).toBe(1);
    expect(report.published).toBe(0);
    // Only the X retries slept (250ms after attempts 1 and 2); the
    // Meta target broke out before any sleep.
    expect(slept).toEqual([250, 250]);
  });

  it("dry-run publishes nothing and changes nothing", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(5, PLATFORMS);
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      dryRun: true,
      sleep: async () => {},
      now: () => now,
    });
    expect(report.dryRun).toBe(true);
    expect(report.due).toBe(5);
    expect(report.targets.every((t) => t.outcome === "dry-run")).toBe(true);
    const totalCalls = registry
      .list()
      .reduce((sum, p) => sum + (p as MockProvider).totalPublishCalls, 0);
    expect(totalCalls).toBe(0);
    for (const t of store.targets.values()) {
      expect(t.status).toBe("pending");
      expect(t.lockedAt).toBeNull();
    }
  });

  it("a permanent validation failure is marked failed without retry", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["youtube"]);
    const registry = createDefaultRegistry();
    registry.register(
      new MockProvider("youtube", {
        latencyMs: 0,
        behavior: { mode: "fail", kind: "validation", message: "Title is required" },
      }),
    );
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(report.published).toBe(0);
    expect(report.failed).toBe(1);
    expect(report.targets[0]?.attempts).toBe(1);
    expect(report.targets[0]?.error).toContain("validation");
    expect(store.targets.get("target_ws_active_0")?.status).toBe("failed");
    expect(store.posts.get("post_ws_active_0")?.status).toBe("failed");
  });

  it("skips a target with no registered provider and leaves it pending", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["tiktok"]);
    const registry = createDefaultRegistry();
    registry.unregister("tiktok");
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(report.skipped).toBe(1);
    expect(store.targets.get("target_ws_active_0")?.status).toBe("pending");
  });

  it("a target already claimed by another run is skipped, not published", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["facebook"]);
    // Simulate an overlapping run that already holds the claim.
    await store.claimTarget("target_ws_active_0", "other-run");
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(report.due).toBe(0);
    expect(report.published).toBe(0);
    expect((registry.get("facebook") as MockProvider).totalPublishCalls).toBe(0);
  });

  it("a stale lock is reclaimable by the next run", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["facebook"]);
    const row = store.targets.get("target_ws_active_0");
    if (row) row.lockedAt = new Date(Date.now() - STALE_LOCK_MS - 1000).toISOString();
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(report.published).toBe(1);
    expect(store.targets.get("target_ws_active_0")?.status).toBe("published");
  });
});

describe("kill switch — per-workspace publishing pause (Phase 11)", () => {
  it("skips a paused workspace entirely: no claims, no publishes, due posts stay scheduled", async () => {
    const now = new Date("2026-12-03T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(2, ["facebook", "x"], "ws_paused");
    store.seedDue(2, ["facebook", "x"], "ws_active");
    store.pauseWorkspace("ws_paused");
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });

    expect(report.pausedWorkspaces).toEqual(["ws_paused"]);
    expect(report.due).toBe(4);
    expect(report.published).toBe(2);
    expect(report.skipped).toBe(2);
    expect(report.failed).toBe(0);
    // The paused targets were never claimed or published: still
    // pending, unlocked, posts still scheduled — nothing dropped.
    for (const t of store.targets.values()) {
      if (t.workspaceId === "ws_paused") {
        expect(t.status).toBe("pending");
        expect(t.lockedAt).toBeNull();
        expect(store.posts.get(t.postId)?.status).toBe("scheduled");
      } else {
        expect(t.status).toBe("published");
      }
    }
    const pausedEntries = report.targets.filter(
      (t) => t.error === "workspace publishing paused",
    );
    expect(pausedEntries).toHaveLength(2);
    expect(pausedEntries.every((t) => t.outcome === "skipped")).toBe(true);
    // Only the active workspace's targets reached a provider.
    const totalCalls = registry
      .list()
      .reduce((sum, p) => sum + (p as MockProvider).totalPublishCalls, 0);
    expect(totalCalls).toBe(2);
  });

  it("resumes after unpause without dropping due posts", async () => {
    const now = new Date("2026-12-03T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["facebook"], "ws_paused");
    store.pauseWorkspace("ws_paused");
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const pausedRun = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(pausedRun.published).toBe(0);
    expect(pausedRun.skipped).toBe(1);
    expect(store.targets.get("target_ws_paused_0")?.status).toBe("pending");
    expect(store.posts.get("post_ws_paused_0")?.status).toBe("scheduled");

    store.resumeWorkspace("ws_paused");
    const resumedRun = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(resumedRun.pausedWorkspaces).toEqual([]);
    expect(resumedRun.published).toBe(1);
    expect(store.targets.get("target_ws_paused_0")?.status).toBe("published");
    expect(store.posts.get("post_ws_paused_0")?.status).toBe("published");
  });

  it("pauses everything when all workspaces are paused — nothing claimed or published", async () => {
    const now = new Date("2026-12-03T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(3, PLATFORMS, "ws_a");
    store.seedDue(3, PLATFORMS, "ws_b");
    store.pauseWorkspace("ws_a");
    store.pauseWorkspace("ws_b");
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
    });
    expect(report.published).toBe(0);
    expect(report.skipped).toBe(6);
    expect(report.pausedWorkspaces).toEqual(["ws_a", "ws_b"]);
    const totalCalls = registry
      .list()
      .reduce((sum, p) => sum + (p as MockProvider).totalPublishCalls, 0);
    expect(totalCalls).toBe(0);
    for (const t of store.targets.values()) {
      expect(t.status).toBe("pending");
      expect(t.lockedAt).toBeNull();
    }
    for (const post of store.posts.values()) {
      expect(post.status).toBe("scheduled");
    }
  });

  it("queues and evergreen recycles flow through the same gate: a paused workspace's due targets never publish", async () => {
    // Queues / evergreen recycles create ordinary scheduled posts whose
    // targets go through listDue + runScheduler — the kill switch sits
    // at that single choke point, so no separate drain can bypass it.
    // This test proves the gate with due targets from two workspaces
    // while the run is a dry run: paused targets are skipped even
    // before the dry-run branch, so a dry run also shows the pause.
    const now = new Date("2026-12-03T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["x"], "ws_paused");
    store.seedDue(1, ["x"], "ws_active");
    store.pauseWorkspace("ws_paused");
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      dryRun: true,
      sleep: async () => {},
      now: () => now,
    });
    expect(report.targets.find((t) => t.postId === "post_ws_paused_0")?.outcome).toBe(
      "skipped",
    );
    expect(report.targets.find((t) => t.postId === "post_ws_active_0")?.outcome).toBe(
      "dry-run",
    );
  });
});

describe("scheduler outbound webhooks (Phase 11)", () => {
  type Notified = { event: string; workspaceId: string; data: Record<string, unknown> };
  function recordingNotifier() {
    const notified: Notified[] = [];
    return {
      notified,
      notifier: {
        notify: async (event: string, workspaceId: string, data: Record<string, unknown>) => {
          notified.push({ event, workspaceId, data });
        },
      },
    };
  }

  it("notifies post.published once per post, with platforms", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(2, ["facebook", "instagram"]);
    const registry = createDefaultRegistry();
    await connectAll(registry);
    const { notified, notifier } = recordingNotifier();

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
      webhooks: notifier as never,
    });
    expect(report.published).toBe(2);
    expect(notified).toHaveLength(2);
    expect(notified[0].event).toBe("post.published");
    expect(notified[0].workspaceId).toBe("ws_active");
    expect(notified[0].data.postId).toBe("post_ws_active_0");
    expect(notified[0].data.platforms).toEqual(["facebook"]);
    expect(notified[0].data.publishedAt).toBe(now.toISOString());
  });

  it("notifies post.failed with the error when a post fails", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["youtube"]);
    const registry = createDefaultRegistry();
    registry.register(
      new MockProvider("youtube", {
        latencyMs: 0,
        behavior: { mode: "fail", kind: "validation", message: "Title is required" },
      }),
    );
    await connectAll(registry);
    const { notified, notifier } = recordingNotifier();

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
      webhooks: notifier as never,
    });
    expect(report.failed).toBe(1);
    expect(notified).toHaveLength(1);
    expect(notified[0].event).toBe("post.failed");
    expect(String(notified[0].data.error)).toContain("validation");
    expect(notified[0].data.platforms).toEqual(["youtube"]);
  });

  it("a throwing notifier never fails or blocks the publish", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["facebook"]);
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
      webhooks: {
        notify: async () => {
          throw new Error("webhook endpoint down");
        },
      },
    });
    expect(report.published).toBe(1);
    expect(store.posts.get("post_ws_active_0")?.status).toBe("published");
    expect(store.targets.get("target_ws_active_0")?.status).toBe("published");
  });

  it("a multi-target post notifies exactly once", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    // Two targets for the SAME post: seedDue makes one target per
    // post, so add a second target to post_ws_active_0 by hand.
    store.seedDue(1, ["facebook"]);
    store.targets.set("target_1", {
      targetId: "target_1",
      postId: "post_ws_active_0",
      workspaceId: "ws_active",
      platform: "instagram",
      accountId: "acc_instagram",
      body: "Scheduled post 0",
      media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
      scheduledAt: new Date(now.getTime() - 60_000).toISOString(),
      status: "pending",
      lockedAt: null,
      attemptId: null,
      error: null,
      externalId: null,
      externalUrl: null,
    });
    const registry = createDefaultRegistry();
    await connectAll(registry);
    const { notified, notifier } = recordingNotifier();

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => now,
      webhooks: notifier as never,
    });
    expect(report.published).toBe(2);
    expect(notified).toHaveLength(1);
    expect(notified[0].event).toBe("post.published");
    expect(notified[0].data.platforms).toEqual(["facebook", "instagram"]);
  });

  it("a dry run notifies nothing", async () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const store = new InMemoryStore(now);
    store.seedDue(1, ["facebook"]);
    const registry = createDefaultRegistry();
    await connectAll(registry);
    const { notified, notifier } = recordingNotifier();

    await runScheduler(store, registry, {
      dryRun: true,
      sleep: async () => {},
      now: () => now,
      webhooks: notifier as never,
    });
    expect(notified).toHaveLength(0);
  });
});
