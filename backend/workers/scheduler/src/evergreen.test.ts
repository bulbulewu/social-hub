// Evergreen / post recycling tests (Phase 11).
//
// Pure logic (interval math, pause behaviour, due boundary) plus the
// full scheduler loop: a due evergreen post is re-queued and
// re-published in the same run through the normal publish path, with
// no re-approval step. All network is mocked — no Supabase project,
// Worker account or platform credentials.
import { describe, expect, it } from "vitest";
import {
  createDefaultRegistry,
  MockProvider,
  type PlatformId,
} from "@social-hub/providers";
import {
  runScheduler,
  type DueTarget,
  type PostStore,
  type TargetStatus,
} from "./scheduler";
import {
  DEFAULT_RECYCLE_INTERVAL_DAYS,
  isEvergreenDue,
  nextRecycleAt,
  normalizeIntervalDays,
  type EvergreenCandidate,
} from "./evergreen";

describe("normalizeIntervalDays", () => {
  it("clamps into [1, 365] and defaults non-numbers to 30", () => {
    expect(normalizeIntervalDays(30)).toBe(30);
    expect(normalizeIntervalDays(7)).toBe(7);
    expect(normalizeIntervalDays(0)).toBe(1);
    expect(normalizeIntervalDays(-5)).toBe(1);
    expect(normalizeIntervalDays(500)).toBe(365);
    expect(normalizeIntervalDays(30.9)).toBe(30);
    expect(normalizeIntervalDays(NaN)).toBe(DEFAULT_RECYCLE_INTERVAL_DAYS);
    expect(normalizeIntervalDays(undefined)).toBe(DEFAULT_RECYCLE_INTERVAL_DAYS);
    expect(normalizeIntervalDays("14")).toBe(14);
  });
});

describe("nextRecycleAt / isEvergreenDue", () => {
  it("adds the interval to the last publish; never-published has no next date", () => {
    expect(nextRecycleAt("2026-11-03T10:00:00.000Z", 30)?.toISOString()).toBe(
      "2026-12-03T10:00:00.000Z",
    );
    expect(nextRecycleAt(null, 30)).toBeNull();
    expect(nextRecycleAt("not-a-date", 30)).toBeNull();
  });

  it("is due exactly at the interval, not one second before", () => {
    const last = "2026-11-03T10:00:00.000Z";
    expect(isEvergreenDue(last, 30, new Date("2026-12-03T09:59:59.000Z"))).toBe(false);
    expect(isEvergreenDue(last, 30, new Date("2026-12-03T10:00:00.000Z"))).toBe(true);
    expect(isEvergreenDue(last, 30, new Date("2026-12-04T10:00:00.000Z"))).toBe(true);
  });

  it("never due when never published, or when paused (post or workspace)", () => {
    const now = new Date("2027-01-01T00:00:00.000Z");
    expect(isEvergreenDue(null, 30, now)).toBe(false);
    expect(
      isEvergreenDue("2026-11-03T10:00:00.000Z", 30, now, { postPaused: true }),
    ).toBe(false);
    expect(
      isEvergreenDue("2026-11-03T10:00:00.000Z", 30, now, { workspacePaused: true }),
    ).toBe(false);
  });
});

// -- In-memory store with evergreen support -------------------------------

type EvergreenPostRow = {
  postId: string;
  workspaceId: string;
  status: "draft" | "pending_approval" | "scheduled" | "published" | "failed";
  isEvergreen: boolean;
  intervalDays: number;
  postPaused: boolean;
  workspacePaused: boolean;
  lastPublishedAt: string | null;
};

type EvergreenTargetRow = {
  targetId: string;
  postId: string;
  platform: PlatformId;
  accountId: string;
  body: string;
  media: { url: string; kind: "image" | "video" }[];
  scheduledAt: string;
  status: "pending" | "published" | "failed";
  lockedAt: string | null;
  attemptId: string | null;
  publishedAt: string | null;
};

class EvergreenStore implements PostStore {
  readonly posts = new Map<string, EvergreenPostRow>();
  readonly targets = new Map<string, EvergreenTargetRow>();

  seedPublishedEvergreen(opts: {
    postId: string;
    platform?: PlatformId;
    intervalDays?: number;
    lastPublishedAt: string;
    postPaused?: boolean;
    workspacePaused?: boolean;
    targetStatus?: "published" | "failed";
  }): void {
    const platform = opts.platform ?? "facebook";
    this.posts.set(opts.postId, {
      postId: opts.postId,
      workspaceId: "ws_1",
      status: "published",
      isEvergreen: true,
      intervalDays: opts.intervalDays ?? 30,
      postPaused: opts.postPaused ?? false,
      workspacePaused: opts.workspacePaused ?? false,
      lastPublishedAt: opts.lastPublishedAt,
    });
    this.targets.set(`target_${opts.postId}`, {
      targetId: `target_${opts.postId}`,
      postId: opts.postId,
      platform,
      accountId: `acc_${platform}`,
      body: `Evergreen post ${opts.postId}`,
      media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
      scheduledAt: opts.lastPublishedAt,
      status: opts.targetStatus ?? "published",
      lockedAt: null,
      attemptId: null,
      publishedAt: opts.lastPublishedAt,
    });
  }

  async listDue(now: string): Promise<DueTarget[]> {
    const out: DueTarget[] = [];
    for (const t of this.targets.values()) {
      const post = this.posts.get(t.postId);
      if (!post || post.status !== "scheduled") continue;
      if (t.scheduledAt > now) continue;
      if (t.status !== "pending") continue;
      out.push({
        targetId: t.targetId,
        postId: t.postId,
        workspaceId: post.workspaceId,
        platform: t.platform,
        accountId: t.accountId,
        body: t.body,
        media: t.media,
        scheduledAt: t.scheduledAt,
      });
    }
    return out;
  }

  /** Kill switch (Phase 11): nothing paused in this harness. */
  async listPausedWorkspaceIds(): Promise<string[]> {
    return [];
  }

  async listDueEvergreen(now: string): Promise<EvergreenCandidate[]> {
    const nowDate = new Date(now);
    const out: EvergreenCandidate[] = [];
    for (const post of this.posts.values()) {
      if (!post.isEvergreen || post.status !== "published") continue;
      const postTargets = [...this.targets.values()].filter(
        (t) => t.postId === post.postId,
      );
      if (postTargets.length === 0) continue;
      if (!postTargets.every((t) => t.status === "published")) continue;
      if (
        !isEvergreenDue(post.lastPublishedAt, post.intervalDays, nowDate, {
          postPaused: post.postPaused,
          workspacePaused: post.workspacePaused,
        })
      ) {
        continue;
      }
      const next = nextRecycleAt(post.lastPublishedAt, post.intervalDays) as Date;
      out.push({
        postId: post.postId,
        workspaceId: post.workspaceId,
        intervalDays: post.intervalDays,
        lastPublishedAt: post.lastPublishedAt as string,
        nextRecycleAt: next.toISOString(),
      });
    }
    return out;
  }

  async requeueEvergreen(postId: string, now: string): Promise<void> {
    const post = this.posts.get(postId);
    if (!post) return;
    for (const t of this.targets.values()) {
      if (t.postId === postId && t.status === "published") {
        t.status = "pending";
        t.lockedAt = null;
        t.attemptId = null;
        t.publishedAt = null;
      }
    }
    post.status = "scheduled";
    for (const t of this.targets.values()) {
      if (t.postId === postId) t.scheduledAt = now;
    }
  }

  async claimTarget(targetId: string, attemptId: string): Promise<boolean> {
    const t = this.targets.get(targetId);
    if (!t || t.status !== "pending") return false;
    t.lockedAt = new Date().toISOString();
    t.attemptId = attemptId;
    return true;
  }

  async markPublished(targetId: string, _externalId: string, publishedAt: string): Promise<void> {
    const t = this.targets.get(targetId);
    if (!t) return;
    t.status = "published";
    t.lockedAt = null;
    t.attemptId = null;
    t.publishedAt = publishedAt;
  }

  async markFailed(targetId: string, _error: string): Promise<void> {
    const t = this.targets.get(targetId);
    if (!t) return;
    t.status = "failed";
    t.lockedAt = null;
    t.attemptId = null;
  }

  async listTargetsForPost(postId: string): Promise<TargetStatus[]> {
    return [...this.targets.values()]
      .filter((t) => t.postId === postId)
      .map((t) => ({ targetId: t.targetId, platform: t.platform, status: t.status }));
  }

  async markPostPublished(postId: string, publishedAt?: string): Promise<void> {
    const post = this.posts.get(postId);
    if (!post) return;
    post.status = "published";
    if (publishedAt) post.lastPublishedAt = publishedAt;
  }

  async markPostFailed(postId: string): Promise<void> {
    const post = this.posts.get(postId);
    if (post) post.status = "failed";
  }
}

const NOW = new Date("2026-12-03T10:00:00.000Z");
const FORTY_DAYS_AGO = new Date(NOW.getTime() - 40 * 24 * 60 * 60 * 1000).toISOString();
const TEN_DAYS_AGO = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString();

async function connectAll(registry: ReturnType<typeof createDefaultRegistry>): Promise<void> {
  for (const p of registry.list()) await p.connect();
}

describe("evergreen recycling through runScheduler", () => {
  it("re-queues a due evergreen post and re-publishes it in the same run, then not again", async () => {
    const store = new EvergreenStore();
    store.seedPublishedEvergreen({ postId: "post_due", lastPublishedAt: FORTY_DAYS_AGO });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const first = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => NOW,
    });
    expect(first.recycled).toBe(1);
    expect(first.recycledPostIds).toEqual(["post_due"]);
    expect(first.published).toBe(1);
    // No re-approval step: the already-approved post went straight
    // back through the publish path and its clock restarted.
    expect(store.posts.get("post_due")?.status).toBe("published");
    expect(store.posts.get("post_due")?.lastPublishedAt).toBe(NOW.toISOString());
    expect((registry.get("facebook") as MockProvider).publishedCount).toBe(1);

    const second = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => NOW,
    });
    expect(second.recycled).toBe(0);
    expect(second.published).toBe(0);
    expect((registry.get("facebook") as MockProvider).totalPublishCalls).toBe(1);
  });

  it("skips a post whose interval has not elapsed yet", async () => {
    const store = new EvergreenStore();
    store.seedPublishedEvergreen({ postId: "post_fresh", lastPublishedAt: TEN_DAYS_AGO });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => NOW,
    });
    expect(report.recycled).toBe(0);
    expect(report.published).toBe(0);
    expect(store.posts.get("post_fresh")?.status).toBe("published");
  });

  it("skips paused posts and workspace-paused posts", async () => {
    const store = new EvergreenStore();
    store.seedPublishedEvergreen({
      postId: "post_paused",
      lastPublishedAt: FORTY_DAYS_AGO,
      postPaused: true,
    });
    store.seedPublishedEvergreen({
      postId: "post_ws_paused",
      lastPublishedAt: FORTY_DAYS_AGO,
      workspacePaused: true,
    });
    store.seedPublishedEvergreen({ postId: "post_due", lastPublishedAt: FORTY_DAYS_AGO });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => NOW,
    });
    expect(report.recycled).toBe(1);
    expect(report.recycledPostIds).toEqual(["post_due"]);
    expect(report.published).toBe(1);
    expect(store.posts.get("post_paused")?.status).toBe("published");
    expect(store.posts.get("post_ws_paused")?.status).toBe("published");
  });

  it("does not recycle a post with a failed target", async () => {
    const store = new EvergreenStore();
    store.seedPublishedEvergreen({
      postId: "post_failed_target",
      lastPublishedAt: FORTY_DAYS_AGO,
      targetStatus: "failed",
    });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => NOW,
    });
    expect(report.recycled).toBe(0);
    expect(report.published).toBe(0);
  });

  it("dry-run reports what would recycle but re-queues and publishes nothing", async () => {
    const store = new EvergreenStore();
    store.seedPublishedEvergreen({ postId: "post_due", lastPublishedAt: FORTY_DAYS_AGO });
    const registry = createDefaultRegistry();
    await connectAll(registry);

    const report = await runScheduler(store, registry, {
      dryRun: true,
      sleep: async () => {},
      now: () => NOW,
    });
    expect(report.recycled).toBe(1);
    expect(report.recycledPostIds).toEqual(["post_due"]);
    expect(report.published).toBe(0);
    expect(store.posts.get("post_due")?.status).toBe("published");
    expect(store.targets.get("target_post_due")?.status).toBe("published");
    expect((registry.get("facebook") as MockProvider).totalPublishCalls).toBe(0);
  });

  it("a store without evergreen support runs exactly as before", async () => {
    // The existing scheduler.test.ts InMemoryStore has no evergreen
    // methods; here a minimal PostStore proves runScheduler tolerates
    // their absence (recycled stays 0, nothing throws).
    const store: PostStore = {
      listDue: async () => [],
      listPausedWorkspaceIds: async () => [],
      claimTarget: async () => false,
      markPublished: async () => {},
      markFailed: async () => {},
      listTargetsForPost: async () => [],
      markPostPublished: async () => {},
      markPostFailed: async () => {},
    };
    const registry = createDefaultRegistry();
    await connectAll(registry);
    const report = await runScheduler(store, registry, {
      sleep: async () => {},
      now: () => NOW,
    });
    expect(report.recycled).toBe(0);
    expect(report.due).toBe(0);
  });
});
