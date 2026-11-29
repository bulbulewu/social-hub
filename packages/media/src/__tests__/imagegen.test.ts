// Image-generation preset mapping tests (Phase 6).
import { describe, expect, it } from "vitest";
import { imagePromptForPreset, presetAspectRatio } from "../imagegen";

describe("presetAspectRatio", () => {
  it("maps each preset to the closest image aspect ratio", () => {
    expect(presetAspectRatio("ig-post")).toBe("3:4");
    expect(presetAspectRatio("story")).toBe("9:16");
    expect(presetAspectRatio("yt-thumb")).toBe("16:9");
    expect(presetAspectRatio("x-post")).toBe("16:9");
    expect(presetAspectRatio("square")).toBe("1:1");
  });

  it("imagePromptForPreset includes the ratio and asks for no text", () => {
    const prompt = imagePromptForPreset("story", "a tea stall");
    expect(prompt).toContain("9:16");
    expect(prompt).toContain("no text in the image");
    expect(prompt).toContain("a tea stall");
  });
});
