// First comment in the scheduler (Phase C, v0.5.0): posted right
// after publish on supported platforms, recorded unsupported on the
// rest, failure never fails the publish, manual-retry pass claims
// exactly once. In-memory store + fake providers; no live calls.
import { describe, expect, it } from "vitest";
import type {
  FirstCommentInput,
  FirstCommentResult,
  PlatformId,
  PostInput,
  PublishResult,
  SocialProvider,
} from "@social-hub/providers";
import {
  runScheduler,
  type DueFirstComment,
  type DueTarget,
  type FirstCommentStatus,
  type PostStore,
  type TargetStatus,
} from "./scheduler";

class FakeProvider implements SocialProvider {
  readonly capabilities = {
    text: true,
    image: true,
    video: true,
    carousel: false,
    schedulingNative: false,
  };
  comments: FirstCommentInput[] = [];
  commentResult: FirstCommentResult = { ok: true, externalId: "comment_1" };
  constructor(
    readonly id: PlatformId,
    private readonly withComment: boolean,
  ) {}
  async connect() {
    return { ok: true, accountId: "acc", displayName: "Acc" };
  }
  async refreshToken() {
    return { ok: true };
  }
  async publish(post: PostInput): Promise<PublishResult> {
    return { ok: true, externalId: `ext_${post.id}`, publishedAt: new Date().toISOString() };
  }
  async getMetrics(externalId: string) {
    return {
      externalId,
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
  postFirstComment = async (input: FirstCommentInput): Promise<FirstCommentResult> => {
    if (!this.withComment) throw new Error("should not be called");
    this.comments.push(input);
    return this.commentResult;
  };
}

class Store implements PostStore {
  due: DueTarget[] = [];
  dueComments: DueFirstComment[] = [];
  fcStatus = new Map<string, FirstCommentStatus>();
  fcError = new Map<string, string | null>();
  verified: string[] = [];
  publishedTargets = new Set<string>();
  async listPausedWorkspaceIds() {
    return [];
  }
  async listDue() {
    return this.due;
  }
  async claimTarget() {
    return true;
  }
  async markPublished(targetId: string) {
    this.publishedTargets.add(targetId);
  }
  async markFailed() {}
  async listTargetsForPost(postId: string): Promise<TargetStatus[]> {
    return this.due
      .filter((t) => t.postId === postId)
      .map((t) => ({
        targetId: t.targetId,
        platform: t.platform,
        status: this.publishedTargets.has(t.targetId) ? "published" : "pending",
      }));
  }
  async markPostPublished() {}
  async markPostFailed() {}
  async claimFirstComment(targetId: string) {
    const cur = this.fcStatus.get(targetId);
    if (cur === "publishing" || cur === "published") return false;
    this.fcStatus.set(targetId, "publishing");
    return true;
  }
  async markFirstComment(
    targetId: string,
    status: FirstCommentStatus,
    opts?: { commentId?: string | null; error?: string | null },
  ) {
    this.fcStatus.set(targetId, status);
    this.fcError.set(targetId, opts?.error ?? null);
  }
  async listDueFirstComments() {
    return this.dueComments;
  }
  async markAccountVerified(accountId: string) {
    this.verified.push(accountId);
  }
}

function dueTarget(over: Partial<DueTarget> = {}): DueTarget {
  return {
    targetId: "t1",
    postId: "p1",
    workspaceId: "ws1",
    platform: "facebook",
    accountId: "acc1",
    body: "hello",
    scheduledAt: new Date(Date.now() - 1000).toISOString(),
    firstComment: "#first",
    ...over,
  };
}

const lookup = (provider: SocialProvider) => ({
  get: () => provider,
});

describe("scheduler first comment", () => {
  it("posts the first comment right after publish and stamps health", async () => {
    const store = new Store();
    store.due = [dueTarget()];
    const provider = new FakeProvider("facebook", true);
    const report = await runScheduler(store, lookup(provider), {
      sleep: async () => {},
    });
    expect(report.published).toBe(1);
    expect(provider.comments).toHaveLength(1);
    expect(provider.comments[0]).toMatchObject({
      id: "t1",
      externalId: "ext_t1",
      text: "#first",
    });
    expect(store.fcStatus.get("t1")).toBe("published");
    expect(report.targets[0].firstComment).toBe("published");
    expect(store.verified).toEqual(["acc1"]);
  });

  it("records unsupported (honestly) when the provider has no comment API", async () => {
    const store = new Store();
    store.due = [dueTarget({ platform: "telegram" })];
    const provider = new FakeProvider("telegram", true);
    // Simulate an adapter without postFirstComment.
    delete (provider as Partial<SocialProvider>).postFirstComment;
    const report = await runScheduler(store, lookup(provider), {
      sleep: async () => {},
    });
    expect(report.published).toBe(1);
    expect(store.fcStatus.get("t1")).toBe("unsupported");
    expect(report.targets[0].firstComment).toBe("unsupported");
  });

  it("a failed first comment never fails the publish", async () => {
    const store = new Store();
    store.due = [dueTarget()];
    const provider = new FakeProvider("facebook", true);
    provider.commentResult = {
      ok: false,
      error: { kind: "auth", message: "permission missing", permanent: true },
    };
    const report = await runScheduler(store, lookup(provider), {
      sleep: async () => {},
    });
    expect(report.published).toBe(1);
    expect(report.failed).toBe(0);
    expect(store.fcStatus.get("t1")).toBe("failed");
    expect(store.fcError.get("t1")).toContain("permission missing");
    expect(report.targets[0].firstComment).toBe("failed");
  });

  it("no first-comment text = no comment attempt", async () => {
    const store = new Store();
    store.due = [dueTarget({ firstComment: null })];
    const provider = new FakeProvider("facebook", true);
    await runScheduler(store, lookup(provider), { sleep: async () => {} });
    expect(provider.comments).toHaveLength(0);
    expect(store.fcStatus.size).toBe(0);
  });

  it("retry pass posts a pending first comment exactly once", async () => {
    const store = new Store();
    store.dueComments = [
      {
        targetId: "t9",
        postId: "p9",
        workspaceId: "ws1",
        platform: "instagram",
        accountId: "acc9",
        externalId: "media_9",
        firstComment: "again",
      },
    ];
    store.fcStatus.set("t9", "pending");
    const provider = new FakeProvider("instagram", true);
    const report = await runScheduler(store, lookup(provider), {
      sleep: async () => {},
    });
    expect(provider.comments).toHaveLength(1);
    expect(store.fcStatus.get("t9")).toBe("published");
    expect(report.targets.at(-1)?.firstComment).toBe("published");
    // Second run: claim refuses (already published) — no duplicate.
    await runScheduler(store, lookup(provider), { sleep: async () => {} });
    expect(provider.comments).toHaveLength(1);
  });
});
