// White-label branding validation + storage tests (single-instance).
import { describe, expect, it } from "vitest";
import {
  BRAND_PRESET_COLORS,
  DEFAULT_APP_NAME,
  DEFAULT_PRIMARY_COLOR,
  InstanceBrandingStore,
  MAX_BRAND_NAME_LENGTH,
  MAX_LOGO_BYTES,
  WorkspaceBrandingStore,
  dataUrlByteSize,
  defaultInstanceBranding,
  defaultWorkspaceBranding,
  effectiveBrand,
  effectiveWorkspaceName,
  validateInstanceBranding,
  validateWorkspaceBranding,
} from "../branding";
import { memoryStorage } from "../brandkit";

/** A data:image URL whose decoded size is ~`bytes` (base64 of zeros). */
function bigLogo(bytes: number): string {
  const b64Len = Math.ceil(bytes / 3) * 4;
  return `data:image/png;base64,${"A".repeat(b64Len)}`;
}

const smallLogo = "data:image/png;base64,iVBORw0KGgo=";

describe("validateInstanceBranding", () => {
  it("accepts the default branding", () => {
    expect(validateInstanceBranding(defaultInstanceBranding()).ok).toBe(true);
  });

  it("accepts a full custom brand", () => {
    const check = validateInstanceBranding({
      appName: "My Studio",
      logoDataUrl: smallLogo,
      primaryColor: "#059669",
      hideSocialHubBranding: true,
    });
    expect(check.ok).toBe(true);
  });

  it("rejects an app name longer than the limit", () => {
    const check = validateInstanceBranding({
      ...defaultInstanceBranding(),
      appName: "x".repeat(MAX_BRAND_NAME_LENGTH + 1),
    });
    expect(check.ok).toBe(false);
    expect(check.errors.join(" ")).toMatch(/at most 50/);
  });

  it("accepts an app name exactly at the limit and rejects an empty one", () => {
    expect(
      validateInstanceBranding({
        ...defaultInstanceBranding(),
        appName: "x".repeat(MAX_BRAND_NAME_LENGTH),
      }).ok,
    ).toBe(true);
    expect(
      validateInstanceBranding({ ...defaultInstanceBranding(), appName: "   " }).ok,
    ).toBe(false);
  });

  it("rejects a logo that is not a data:image URL", () => {
    const check = validateInstanceBranding({
      ...defaultInstanceBranding(),
      logoDataUrl: "https://example.com/logo.png",
    });
    expect(check.ok).toBe(false);
    expect(check.errors.join(" ")).toMatch(/data:image/);
  });

  it("rejects a logo over the 200 KB size limit", () => {
    expect(dataUrlByteSize(bigLogo(MAX_LOGO_BYTES + 1024))).toBeGreaterThan(MAX_LOGO_BYTES);
    const check = validateInstanceBranding({
      ...defaultInstanceBranding(),
      logoDataUrl: bigLogo(MAX_LOGO_BYTES + 1024),
    });
    expect(check.ok).toBe(false);
    expect(check.errors.join(" ")).toMatch(/200 KB/);
  });

  it("accepts a logo just under the size limit", () => {
    const check = validateInstanceBranding({
      ...defaultInstanceBranding(),
      logoDataUrl: bigLogo(MAX_LOGO_BYTES - 1024),
    });
    expect(check.ok).toBe(true);
  });

  it("rejects a malformed color and a non-boolean toggle", () => {
    const badColor = validateInstanceBranding({
      ...defaultInstanceBranding(),
      primaryColor: "blue",
    });
    expect(badColor.ok).toBe(false);
    expect(badColor.errors.join(" ")).toMatch(/primaryColor/);
    const badToggle = validateInstanceBranding({
      ...defaultInstanceBranding(),
      hideSocialHubBranding: "yes",
    } as unknown as Record<string, unknown>);
    expect(badToggle.ok).toBe(false);
    expect(badToggle.errors.join(" ")).toMatch(/hideSocialHubBranding/);
  });
});

describe("effectiveBrand", () => {
  it("falls back to Social Hub when nothing is set", () => {
    const eff = effectiveBrand(defaultInstanceBranding());
    expect(eff.appName).toBe(DEFAULT_APP_NAME);
    expect(eff.logoDataUrl).toBeNull();
    expect(eff.primaryColor).toBe(DEFAULT_PRIMARY_COLOR);
    expect(eff.isCustom).toBe(false);
  });

  it("uses the custom name, logo and color when the toggle is on", () => {
    const eff = effectiveBrand({
      appName: "My Studio",
      logoDataUrl: smallLogo,
      primaryColor: "#059669",
      hideSocialHubBranding: true,
    });
    expect(eff.appName).toBe("My Studio");
    expect(eff.logoDataUrl).toBe(smallLogo);
    expect(eff.primaryColor).toBe("#059669");
    expect(eff.isCustom).toBe(true);
  });

  it("falls back to the default when the toggle is off, even with custom values saved", () => {
    const eff = effectiveBrand({
      appName: "My Studio",
      logoDataUrl: smallLogo,
      primaryColor: "#059669",
      hideSocialHubBranding: false,
    });
    expect(eff.appName).toBe(DEFAULT_APP_NAME);
    expect(eff.logoDataUrl).toBeNull();
    expect(eff.primaryColor).toBe(DEFAULT_PRIMARY_COLOR);
    expect(eff.isCustom).toBe(false);
  });

  it("uses the default name when the toggle is on but no name is set", () => {
    const eff = effectiveBrand({
      ...defaultInstanceBranding(),
      logoDataUrl: smallLogo,
      hideSocialHubBranding: true,
    });
    expect(eff.appName).toBe(DEFAULT_APP_NAME);
    expect(eff.logoDataUrl).toBe(smallLogo);
    expect(eff.isCustom).toBe(true);
  });

  it("offers preset colors that are all valid hex colors", () => {
    expect(BRAND_PRESET_COLORS.length).toBeGreaterThanOrEqual(3);
    for (const c of BRAND_PRESET_COLORS) {
      expect(
        validateInstanceBranding({ ...defaultInstanceBranding(), primaryColor: c }).ok,
      ).toBe(true);
    }
  });
});

describe("InstanceBrandingStore (local demo mode)", () => {
  it("round-trips a custom brand", () => {
    const store = new InstanceBrandingStore(memoryStorage());
    const brand = {
      appName: "My Studio",
      logoDataUrl: smallLogo,
      primaryColor: "#059669",
      hideSocialHubBranding: true,
    };
    store.save(brand);
    expect(store.load()).toEqual(brand);
  });

  it("returns the default for corrupt stored data", () => {
    const storage = memoryStorage();
    storage.setItem("sh_instance_branding_v1", "{not json");
    const store = new InstanceBrandingStore(storage);
    expect(store.load()).toEqual(defaultInstanceBranding());
  });

  it("refuses to save an invalid brand", () => {
    const store = new InstanceBrandingStore(memoryStorage());
    expect(() =>
      store.save({ ...defaultInstanceBranding(), primaryColor: "red" }),
    ).toThrow("Invalid branding");
  });

  it("clear restores the default", () => {
    const store = new InstanceBrandingStore(memoryStorage());
    store.save({ ...defaultInstanceBranding(), appName: "X", hideSocialHubBranding: true });
    store.clear();
    expect(store.load()).toEqual(defaultInstanceBranding());
  });
});

describe("workspace branding", () => {
  it("validates display name length and logo size", () => {
    expect(
      validateWorkspaceBranding({
        ...defaultWorkspaceBranding("ws1"),
        displayName: "x".repeat(MAX_BRAND_NAME_LENGTH + 1),
      }).ok,
    ).toBe(false);
    expect(
      validateWorkspaceBranding({
        ...defaultWorkspaceBranding("ws1"),
        logoDataUrl: bigLogo(MAX_LOGO_BYTES + 1),
      }).ok,
    ).toBe(false);
    expect(validateWorkspaceBranding(defaultWorkspaceBranding("ws1")).ok).toBe(true);
  });

  it("effectiveWorkspaceName prefers the display name, else the workspace name", () => {
    expect(
      effectiveWorkspaceName(
        { ...defaultWorkspaceBranding("ws1"), displayName: "Client A" },
        "My Workspace",
      ),
    ).toBe("Client A");
    expect(
      effectiveWorkspaceName(defaultWorkspaceBranding("ws1"), "My Workspace"),
    ).toBe("My Workspace");
  });

  it("round-trips per workspace and isolates workspaces", () => {
    const store = new WorkspaceBrandingStore(memoryStorage());
    const brand = {
      ...defaultWorkspaceBranding("ws1"),
      displayName: "Client A",
      logoDataUrl: smallLogo,
    };
    store.save(brand);
    expect(store.load("ws1")).toEqual(brand);
    expect(store.load("ws2")).toEqual(defaultWorkspaceBranding("ws2"));
  });

  it("returns the default for corrupt stored data and refuses invalid saves", () => {
    const storage = memoryStorage();
    storage.setItem("sh_workspace_branding_v1_ws1", "{not json");
    const store = new WorkspaceBrandingStore(storage);
    expect(store.load("ws1")).toEqual(defaultWorkspaceBranding("ws1"));
    expect(() =>
      store.save({ ...defaultWorkspaceBranding("ws1"), displayName: "   " }),
    ).toThrow("Invalid workspace branding");
  });
});
