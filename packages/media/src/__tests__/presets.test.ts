// Preset + export-dimension tests (Phase 6).
import { describe, expect, it } from "vitest";
import { exportDimensions, fitScale, getPreset, isPresetId, PLATFORM_PRESETS, PRESET_IDS } from "../presets";

describe("platform presets", () => {
  it("has the four required presets at the exact platform sizes", () => {
    expect(PLATFORM_PRESETS["ig-post"]).toMatchObject({ width: 1080, height: 1350 });
    expect(PLATFORM_PRESETS["story"]).toMatchObject({ width: 1080, height: 1920 });
    expect(PLATFORM_PRESETS["yt-thumb"]).toMatchObject({ width: 1280, height: 720 });
    expect(PLATFORM_PRESETS["x-post"]).toMatchObject({ width: 1600, height: 900 });
    expect(PRESET_IDS).toContain("square");
  });

  it("getPreset throws for an unknown preset, isPresetId guards", () => {
    expect(() => getPreset("tiktok")).toThrow("Unknown export preset");
    expect(isPresetId("story")).toBe(true);
    expect(isPresetId("nope")).toBe(false);
  });

  it("exportDimensions returns full preset pixels and the right MIME type", () => {
    expect(exportDimensions("ig-post", "png")).toEqual({
      width: 1080, height: 1350, mimeType: "image/png", extension: "png",
    });
    expect(exportDimensions("story", "jpg")).toEqual({
      width: 1080, height: 1920, mimeType: "image/jpeg", extension: "jpg",
    });
    expect(exportDimensions("yt-thumb", "png")).toMatchObject({ width: 1280, height: 720 });
    expect(exportDimensions("x-post", "jpg")).toMatchObject({ width: 1600, height: 900 });
  });

  it("fitScale never upscales and fits both dimensions", () => {
    expect(fitScale("ig-post", 2000, 2000)).toBe(1);
    const s = fitScale("story", 540, 960);
    expect(s).toBeCloseTo(0.5);
    expect(1080 * s).toBeLessThanOrEqual(540);
    expect(1920 * s).toBeLessThanOrEqual(960);
  });
});
