// Brand Kit validation + local storage tests (Phase 6).
import { describe, expect, it } from "vitest";
import { BrandKitStore, defaultBrandKit, memoryStorage, validateBrandKit, type BrandKit } from "../brandkit";

describe("validateBrandKit", () => {
  it("accepts the default kit", () => {
    expect(validateBrandKit(defaultBrandKit("ws1")).ok).toBe(true);
  });

  it("requires exactly 3 hex colors and 2 non-empty fonts", () => {
    const bad = {
      ...defaultBrandKit("ws1"),
      colors: ["#2563EB", "blue", "#111827"],
      fonts: ["Inter"],
    } as unknown as BrandKit;
    const check = validateBrandKit(bad);
    expect(check.ok).toBe(false);
    expect(check.errors.join(" ")).toMatch(/colors\[1\]/);
    expect(check.errors.join(" ")).toMatch(/exactly 2 fonts/);
  });

  it("rejects a logo that is not a data:image URL", () => {
    const kit = { ...defaultBrandKit("ws1"), logoDataUrl: "https://example.com/logo.png" };
    expect(validateBrandKit(kit).ok).toBe(false);
  });

  it("rejects an empty workspace id", () => {
    expect(validateBrandKit({ ...defaultBrandKit(""), workspaceId: "" }).ok).toBe(false);
  });
});

describe("BrandKitStore (local demo mode)", () => {
  it("round-trips a kit per workspace and isolates workspaces", () => {
    const store = new BrandKitStore(memoryStorage());
    const kit = { ...defaultBrandKit("ws1"), colors: ["#111111", "#222222", "#333333"] as [string, string, string] };
    store.save(kit);
    expect(store.load("ws1")).toEqual(kit);
    expect(store.load("ws2")).toEqual(defaultBrandKit("ws2"));
  });

  it("returns the default kit for corrupt stored data", () => {
    const storage = memoryStorage();
    storage.setItem("sh_brandkit_v1_ws1", "{not json");
    const store = new BrandKitStore(storage);
    expect(store.load("ws1")).toEqual(defaultBrandKit("ws1"));
  });

  it("refuses to save an invalid kit", () => {
    const store = new BrandKitStore(memoryStorage());
    const bad = { ...defaultBrandKit("ws1"), colors: ["red", "red", "red"] as [string, string, string] };
    expect(() => store.save(bad)).toThrow("Invalid brand kit");
  });

  it("clear removes the saved kit", () => {
    const store = new BrandKitStore(memoryStorage());
    store.save(defaultBrandKit("ws1"));
    store.clear("ws1");
    expect(store.load("ws1")).toEqual(defaultBrandKit("ws1"));
  });
});
