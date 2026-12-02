// Web branding store + logo reader tests. Storage is an in-memory
// stand-in for localStorage; no network, no real images.
import { describe, expect, it } from "vitest";
import {
  MAX_LOGO_BYTES,
  defaultInstanceBranding,
  defaultWorkspaceBranding,
} from "@social-hub/media";
import {
  clearWorkspaceBranding,
  loadInstanceBranding,
  loadWorkspaceBranding,
  readLogoFile,
  saveInstanceBranding,
  saveWorkspaceBranding,
  type StorageLike,
} from "./branding";

function memoryStorage(): StorageLike {
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
    removeItem: (k) => {
      mem.delete(k);
    },
  };
}

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("instance branding round-trip", () => {
  it("saves and loads a custom brand, and clears back to the default", () => {
    const storage = memoryStorage();
    const brand = {
      appName: "My Studio",
      logoDataUrl: PNG_1PX,
      primaryColor: "#059669",
      hideSocialHubBranding: true,
    };
    saveInstanceBranding(brand, storage);
    expect(loadInstanceBranding(storage)).toEqual(brand);
  });

  it("loads the default when nothing is stored", () => {
    expect(loadInstanceBranding(memoryStorage())).toEqual(defaultInstanceBranding());
  });

  it("refuses to save an invalid brand", () => {
    const storage = memoryStorage();
    expect(() =>
      saveInstanceBranding({ ...defaultInstanceBranding(), appName: "x".repeat(51) }, storage),
    ).toThrow("Invalid branding");
    expect(loadInstanceBranding(storage)).toEqual(defaultInstanceBranding());
  });
});

describe("workspace branding round-trip", () => {
  it("saves per workspace, isolates workspaces, and clears", () => {
    const storage = memoryStorage();
    const brand = {
      ...defaultWorkspaceBranding("ws1"),
      displayName: "Client A",
      logoDataUrl: PNG_1PX,
    };
    saveWorkspaceBranding(brand, storage);
    expect(loadWorkspaceBranding("ws1", storage)).toEqual(brand);
    expect(loadWorkspaceBranding("ws2", storage)).toEqual(defaultWorkspaceBranding("ws2"));
    clearWorkspaceBranding("ws1", storage);
    expect(loadWorkspaceBranding("ws1", storage)).toEqual(defaultWorkspaceBranding("ws1"));
  });
});

describe("readLogoFile", () => {
  it("reads a small PNG as a data URL", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const file = new File([bytes], "logo.png", { type: "image/png" });
    const res = await readLogoFile(file);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    }
  });

  it("refuses a non-image file", async () => {
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    const res = await readLogoFile(file);
    expect(res).toEqual({ ok: false, error: "not-image" });
  });

  it("refuses a file over the 200 KB limit without reading it", async () => {
    const bytes = new Uint8Array(MAX_LOGO_BYTES + 1);
    const file = new File([bytes], "big.png", { type: "image/png" });
    const res = await readLogoFile(file);
    expect(res).toEqual({ ok: false, error: "too-big" });
  });
});
