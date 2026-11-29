// Metrics Worker tests (Phase 9, Prompt 9.1) — mocked, no keys.
// The nightly job pulls getMetrics() for every published target and
// upserts one snapshot per (target, day); a failed pull fails only
// that target. Keyword listening matches YouTube mentions and stores
// each new match once as an Inbox alert.
import { describe, expect, it } from "vitest";
import { MockProvider } from "@social-hub/providers";
import {
  runMetricsJob,
  type MetricsStore,
  type PublishedTarget,
} from "./metrics";
import type { KeywordAlert, KeywordMonitor, Mention, MetricSnapshot } from "@social-hub/core";

class MemoryStore implements MetricsStore {
  targets: PublishedTarget[] = [
    {
      targetId: "t1", postId: "p1", workspaceId: "ws1",
      platform: "facebook", externalId: "fb_post_1", date: "2026-11-27", hour: 20,
    },
    {
      targetId: "t2", postId: "p2", workspaceId: "ws1",
      platform: "instagram", externalId: "ig_post_2", date: "2026-11-27", hour: 9,
    },
  ];
  snapshots: (MetricSnapshot & { workspaceId: string; targetId: string })[] = [];
  monitors: KeywordMonitor[] = [
    { id: "m1", workspaceId: "ws1", keyword: "winter sale", platform: "youtube", enabled: true, createdAt: "2026-11-28" },
    { id: "m2", workspaceId: "ws1", keyword: "winter sale", platform: "facebook", enabled: true, createdAt: "2026-11-28" },
  ];
  seen = new Set<string>();
  alerts: (KeywordAlert & { workspaceId: string })[] = [];

  async listPublishedTargets(): Promise<PublishedTarget[]> {
    return this.targets;
  }
  async upsertMetric(s: MetricSnapshot & { workspaceId: string; targetId: string }): Promise<void> {
    // Same (target, day) twice replaces — never duplicates.
    this.snapshots = this.snapshots.filter(
      (x) => !(x.targetId === s.targetId && x.fetchedAt.slice(0, 10) === s.fetchedAt.slice(0, 10)),
    );
    this.snapshots.push(s);
  }
  async listMonitors(): Promise<KeywordMonitor[]> {
    return this.monitors;
  }
  async listSeenMentionIds(): Promise<Set<string>> {
    return new Set(this.seen);
  }
  async insertAlert(alert: KeywordAlert & { workspaceId: string }): Promise<void> {
    this.alerts.push(alert);
  }
  async markMonitorAlert(_monitorId: string, mentionId: string): Promise<void> {
    this.seen.add(mentionId);
  }
}

const NOW = new Date("2026-11-28T02:00:00Z");

describe("runMetricsJob", () => {
  it("pulls metrics for every published target and upserts one snapshot each", async () => {
    const store = new MemoryStore();
    const fb = new MockProvider("facebook");
    const ig = new MockProvider("instagram");
    await fb.connect();
    await ig.connect();
    const report = await runMetricsJob(
      store,
      { get: (p) => (p === "facebook" ? fb : p === "instagram" ? ig : undefined) },
      { now: () => NOW },
    );
    expect(report.targets).toBe(2);
    expect(report.fetched).toBe(2);
    expect(report.failed).toBe(0);
    expect(store.snapshots).toHaveLength(2);
    expect(store.snapshots[0]?.reach).toBeGreaterThan(0);
    // A second run on the same day replaces, never duplicates.
    const again = await runMetricsJob(
      store,
      { get: (p) => (p === "facebook" ? fb : p === "instagram" ? ig : undefined) },
      { now: () => NOW },
    );
    expect(again.fetched).toBe(2);
    expect(store.snapshots).toHaveLength(2);
  });

  it("a failed pull fails only that target; dry-run changes nothing", async () => {
    const store = new MemoryStore();
    const fb = new MockProvider("facebook", { behavior: { mode: "fail", kind: "transient", message: "boom" } });
    await fb.connect();
    const report = await runMetricsJob(
      store,
      { get: (p) => (p === "facebook" ? fb : undefined) },
      { now: () => NOW },
    );
    // MockProvider getMetrics never fails (metrics are best-effort in
    // the base class) — the failure path here is the missing provider.
    expect(report.failed).toBe(1); // instagram has no provider
    expect(report.fetched).toBe(1);
    expect(store.snapshots).toHaveLength(1);

    const dry = await runMetricsJob(
      store,
      { get: () => undefined },
      { dryRun: true, now: () => NOW },
    );
    expect(dry.details.every((d) => d.outcome === "dry-run" || d.outcome === "failed")).toBe(true);
    expect(store.snapshots).toHaveLength(1);
  });

  it("keyword listening alerts YouTube matches once, never for other platforms", async () => {
    const store = new MemoryStore();
    const mentions: Mention[] = [
      { id: "vid_1", platform: "youtube", keyword: "winter sale", author: "Ch A", text: "Our winter sale haul!", publishedAt: "2026-11-28T01:00:00Z" },
      { id: "vid_2", platform: "youtube", keyword: "winter sale", author: "Ch B", text: "unrelated vlog", publishedAt: "2026-11-28T01:30:00Z" },
    ];
    const report = await runMetricsJob(
      store,
      { get: () => undefined },
      { now: () => NOW, fetchYouTubeMentions: async () => mentions },
    );
    // facebook target fails (no provider) but listening still runs.
    expect(report.alerts).toBe(1);
    expect(store.alerts).toHaveLength(1);
    expect(store.alerts[0]?.mentionId).toBe("vid_1");
    // Second run: already seen, no duplicate alert.
    const again = await runMetricsJob(
      store,
      { get: () => undefined },
      { now: () => NOW, fetchYouTubeMentions: async () => mentions },
    );
    expect(again.alerts).toBe(0);
    expect(store.alerts).toHaveLength(1);
  });

  it("without a mention fetcher, listening fetches nothing", async () => {
    const store = new MemoryStore();
    const report = await runMetricsJob(store, { get: () => undefined }, { now: () => NOW });
    expect(report.alerts).toBe(0);
    expect(store.alerts).toHaveLength(0);
  });
});
