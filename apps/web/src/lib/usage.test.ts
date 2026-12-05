// Usage counting storage — web tests (Phase 11).
// In-memory StorageLike; the web vitest environment is node, so
// there is no localStorage here.
import { describe, expect, it } from "vitest";
import {
  clearUsage,
  geminiUsageRecorder,
  loadUsageEntries,
  loadUsageSummary,
  pollinationsUsageRecorder,
  recordAiUsage,
  type StorageLike,
} from "./usage";

function memoryStorage(): StorageLike {
  const mem = new Map<string, string>();
  return {
    getItem: (key) => mem.get(key) ?? null,
    setItem: (key, value) => {
      mem.set(key, value);
    },
  };
}

describe("usage storage", () => {
  it("records Gemini and Pollinations calls through the shared recorders", () => {
    const store = memoryStorage();
    const gemini = geminiUsageRecorder(store);
    const pollinations = pollinationsUsageRecorder(store);
    gemini({ provider: "gemini", feature: "caption", source: "gemini" });
    gemini({ provider: "gemini", feature: "planner", source: "gemini" });
    pollinations();
    const entries = loadUsageEntries(store);
    expect(entries).toHaveLength(3);
    const summary = loadUsageSummary(store, new Date("2026-12-03T13:00:00Z"));
    expect(summary.thisWeek.total).toBe(3);
    expect(summary.thisWeek.gemini).toBe(2);
    expect(summary.thisWeek.pollinations).toBe(1);
    expect(summary.thisWeek.byFeature).toEqual({ caption: 1, planner: 1, image: 1 });
  });

  it("recordAiUsage increments the stored counter per call", () => {
    const store = memoryStorage();
    recordAiUsage(store, "gemini", "caption", new Date("2026-12-03T10:00:00Z"));
    recordAiUsage(store, "gemini", "caption", new Date("2026-12-03T11:00:00Z"));
    expect(loadUsageSummary(store, new Date("2026-12-03T12:00:00Z")).allTime.byFeature.caption).toBe(2);
  });

  it("clearUsage empties the local counts", () => {
    const store = memoryStorage();
    recordAiUsage(store, "gemini", "caption");
    clearUsage(store);
    expect(loadUsageEntries(store)).toHaveLength(0);
  });

  it("summaries count only the requested workspace's calls", () => {
    const store = memoryStorage();
    const at = new Date("2026-12-03T10:00:00Z");
    recordAiUsage(store, "gemini", "caption", at, "ws-a");
    recordAiUsage(store, "gemini", "caption", at, "ws-a");
    recordAiUsage(store, "pollinations", "image", at, "ws-b");
    expect(loadUsageSummary(store, at, "ws-a").allTime.total).toBe(2);
    expect(loadUsageSummary(store, at, "ws-b").allTime.total).toBe(1);
    expect(loadUsageSummary(store, at, "ws-a").allTime.byFeature).toEqual({ caption: 2 });
  });

  it("clearUsage with a workspace id leaves other workspaces' counts intact", () => {
    const store = memoryStorage();
    const at = new Date("2026-12-03T10:00:00Z");
    recordAiUsage(store, "gemini", "caption", at, "ws-a");
    recordAiUsage(store, "gemini", "caption", at, "ws-b");
    clearUsage(store, "ws-a");
    expect(loadUsageSummary(store, at, "ws-a").allTime.total).toBe(0);
    expect(loadUsageSummary(store, at, "ws-b").allTime.total).toBe(1);
  });
});
