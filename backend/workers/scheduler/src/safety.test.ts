// v0.4.0 Phase 3 — scheduler approval/duplicate/rate/audit
// enforcement (mocked providers + in-memory store, no live calls).
import { describe, expect, it } from "vitest";
import { MockProvider } from "@social-hub/providers";
import type { SafetyPostLike } from "@social-hub/core";
import {
  AccountProviderLookup,
  runScheduler,
  type AuditLogEntry,
  type DueTarget,
  type PostStore,
} from "./scheduler";

const NOW = new Date("2026-12-16T04:00:00.000Z");

class SafetyStore implements PostStore {
  due: DueTarget[] = [];
  safety = new Map<string, { approvalRequired: boolean; timezone: string }>();
  recent: SafetyPostLike[] = [];
  audit: AuditLogEntry[] = [];
  published: string[] = [];

  async listPausedWorkspaceIds(): Promise<string[]> {
    return [];
  }
  async listDue(): Promise<DueTarget[]> {
    return this.due;
  }
  async claimTarget(): Promise<boolean> {
    return true;
  }
  async markPublished(targetId: string): Promise<void> {
    this.published.push(targetId);
  }
  async markFailed(): Promise<void> {}
  async listTargetsForPost(postId: string) {
    return this.due
      .filter((t) => t.postId === postId)
      .map((t) => ({
        targetId: t.targetId,
        platform: t.platform,
        status: (this.published.includes(t.targetId)
          ? "published"
          : "pending") as "pending" | "published" | "failed",
      }));
  }
  async markPostPublished(): Promise<void> {}
  async markPostFailed(): Promise<void> {}
  async listWorkspaceSafety() {
    return this.safety;
  }
  async listRecentSafetyPosts(): Promise<SafetyPostLike[]> {
    return this.recent;
  }
  async insertAuditLog(entry: AuditLogEntry): Promise<void> {
    this.audit.push(entry);
  }
}

function dueTarget(over: Partial<DueTarget> = {}): DueTarget {
  return {
    targetId: "t1",
    postId: "p1",
    workspaceId: "ws1",
    platform: "facebook",
    accountId: "acc1",
    body: "শীতের সকালে লেপ ছাড়তে কষ্ট হয় https://example.com/a",
    media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
    scheduledAt: "2026-12-16T03:59:00.000Z",
    postStatus: "scheduled",
    approvedAt: null,
    ...over,
  };
}

async function registry(): Promise<AccountProviderLookup> {
  const lookup = new AccountProviderLookup();
  const fb = new MockProvider("facebook");
  await fb.connect();
  lookup.registerAccount("acc1", fb);
  return lookup;
}

describe("scheduler approval guard", () => {
  it("unapproved scheduled post in approval-required workspace never publishes", async () => {
    const store = new SafetyStore();
    store.due = [dueTarget()];
    store.safety.set("ws1", { approvalRequired: true, timezone: "Asia/Dhaka" });
    const report = await runScheduler(store, await registry(), { now: () => NOW });
    expect(report.published).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.targets[0].error).toMatch(/unapproved/);
    expect(store.published).toEqual([]);
  });

  it("approved post publishes and writes a sanitized audit row", async () => {
    const store = new SafetyStore();
    store.due = [dueTarget({ approvedAt: "2026-12-15T10:00:00.000Z" })];
    store.safety.set("ws1", { approvalRequired: true, timezone: "Asia/Dhaka" });
    const report = await runScheduler(store, await registry(), { now: () => NOW });
    expect(report.published).toBe(1);
    expect(store.audit).toHaveLength(1);
    expect(store.audit[0]).toMatchObject({
      workspaceId: "ws1",
      actorUserId: null,
      actorDisplay: "Scheduler",
      action: "post.published",
      entityId: "p1",
      platform: "facebook",
      accountId: "acc1",
    });
    expect(JSON.stringify(store.audit)).not.toMatch(/token|secret/i);
  });

  it("approval off / unknown setting preserves legacy publishing", async () => {
    const off = new SafetyStore();
    off.due = [dueTarget()];
    off.safety.set("ws1", { approvalRequired: false, timezone: "Asia/Dhaka" });
    expect(
      (await runScheduler(off, await registry(), { now: () => NOW })).published,
    ).toBe(1);
    const unknown = new SafetyStore();
    unknown.due = [dueTarget()];
    expect(
      (await runScheduler(unknown, await registry(), { now: () => NOW })).published,
    ).toBe(1);
  });
});

describe("scheduler duplicate + rate guards", () => {
  const existing: SafetyPostLike = {
    id: "p0",
    workspaceId: "ws1",
    body: "শীতের সকালে লেপ ছাড়তে কষ্ট হয় https://example.com/a",
    status: "published",
    scheduledAt: "2026-12-15T20:00:00.000Z",
    targets: [
      {
        platform: "facebook",
        socialAccountId: "acc1",
        status: "published",
        publishedAt: "2026-12-15T20:00:00.000Z",
      },
    ],
  };

  it("identical post within 24h is skipped; explicit override publishes", async () => {
    const store = new SafetyStore();
    store.due = [dueTarget({ approvedAt: NOW.toISOString() })];
    store.recent = [existing];
    const report = await runScheduler(store, await registry(), { now: () => NOW });
    expect(report.published).toBe(0);
    expect(report.targets[0].error).toMatch(/duplicate_blocked/);

    const overridden = new SafetyStore();
    overridden.due = [
      dueTarget({ approvedAt: NOW.toISOString(), duplicateOverride: true }),
    ];
    overridden.recent = [existing];
    expect(
      (await runScheduler(overridden, await registry(), { now: () => NOW })).published,
    ).toBe(1);
  });

  it("rate guard warns in the report but never blocks publishing", async () => {
    const store = new SafetyStore();
    store.due = [dueTarget({ approvedAt: NOW.toISOString(), body: "আলাদা পোস্ট" })];
    store.safety.set("ws1", { approvalRequired: true, timezone: "Asia/Dhaka" });
    store.recent = Array.from({ length: 5 }, (_, i) => ({
      id: `old-${i}`,
      workspaceId: "ws1",
      body: `আগের পোস্ট ${i}`,
      status: "scheduled",
      scheduledAt: `2026-12-16T0${i}:00:00.000Z`,
      targets: [{ platform: "facebook", socialAccountId: "acc1", status: "pending" }],
    }));
    const report = await runScheduler(store, await registry(), { now: () => NOW });
    expect(report.published).toBe(1);
    expect(report.rateWarnings).toHaveLength(1);
    expect(report.rateWarnings?.[0]).toMatchObject({
      workspaceId: "ws1",
      platform: "facebook",
      day: "2026-12-16",
      totalCount: 6,
    });
  });
});
