// ProviderRegistry unit tests (Phase 2, Prompt 2.1).
import { describe, expect, it } from "vitest";
import { ProviderRegistry, createDefaultRegistry } from "../registry";
import { MockProvider } from "../mock";
import { PLATFORM_IDS } from "../types";

describe("ProviderRegistry", () => {
  it("createDefaultRegistry registers a mock for all six platforms", () => {
    const r = createDefaultRegistry();
    expect(r.ids).toEqual([...PLATFORM_IDS]);
    for (const id of PLATFORM_IDS) {
      expect(r.get(id)).toBeInstanceOf(MockProvider);
    }
  });

  it("register/get/has/unregister round-trip", () => {
    const r = new ProviderRegistry();
    expect(r.has("x")).toBe(false);
    const p = new MockProvider("x", { latencyMs: 0 });
    r.register(p);
    expect(r.has("x")).toBe(true);
    expect(r.get("x")).toBe(p);
    expect(r.list()).toHaveLength(1);
    expect(r.unregister("x")).toBe(true);
    expect(r.get("x")).toBeUndefined();
  });

  it("registering the same id twice replaces the provider", () => {
    const r = new ProviderRegistry();
    const a = new MockProvider("x", { latencyMs: 0, behavior: { mode: "success" } });
    const b = new MockProvider("x", {
      latencyMs: 0,
      behavior: { mode: "fail", kind: "validation" },
    });
    r.register(a);
    r.register(b);
    expect(r.get("x")).toBe(b);
    expect(r.list()).toHaveLength(1);
  });

  it("capabilities differ per platform (TikTok has no native scheduling)", () => {
    const r = createDefaultRegistry();
    expect(r.get("tiktok")?.capabilities.schedulingNative).toBe(false);
    expect(r.get("facebook")?.capabilities.schedulingNative).toBe(true);
    expect(r.get("youtube")?.capabilities.text).toBe(false);
    expect(r.get("youtube")?.capabilities.video).toBe(true);
  });
});
