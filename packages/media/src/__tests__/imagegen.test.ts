// Image-generation preset mapping tests (Phase 6).
import { describe, expect, it } from "vitest";
import { IMAGE_ASPECT_RATIOS, imagePromptForPreset, imagePromptForRatio, isImageAspectRatio, presetAspectRatio } from "../imagegen";

describe("IMAGE_ASPECT_RATIOS", () => {
  it("lists the five social shapes, all supported by the image model", () => {
    expect(IMAGE_ASPECT_RATIOS).toEqual(["1:1", "9:16", "16:9", "4:3", "3:4"]);
  });

  it("isImageAspectRatio accepts only the listed ratios", () => {
    for (const r of IMAGE_ASPECT_RATIOS) expect(isImageAspectRatio(r)).toBe(true);
    expect(isImageAspectRatio("21:9")).toBe(false);
    expect(isImageAspectRatio("")).toBe(false);
    expect(isImageAspectRatio("16:9 ")).toBe(false);
  });

  it("every preset maps to a ratio in the offered list", () => {
    for (const preset of ["ig-post", "story", "yt-thumb", "x-post", "square"] as const) {
      expect(IMAGE_ASPECT_RATIOS).toContain(presetAspectRatio(preset));
    }
  });
});

describe("presetAspectRatio", () => {
  it("maps each preset to the closest image aspect ratio", () => {
    expect(presetAspectRatio("ig-post")).toBe("3:4");
    expect(presetAspectRatio("story")).toBe("9:16");
    expect(presetAspectRatio("yt-thumb")).toBe("16:9");
    expect(presetAspectRatio("x-post")).toBe("16:9");
    expect(presetAspectRatio("square")).toBe("1:1");
  });

  it("imagePromptForRatio uses the chosen ratio", () => {
    const prompt = imagePromptForRatio("16:9", "a tea stall");
    expect(prompt).toContain("16:9");
    expect(prompt).toContain("no text in the image");
    expect(prompt).toContain("a tea stall");
  });

  it("imagePromptForPreset includes the ratio and asks for no text", () => {
    const prompt = imagePromptForPreset("story", "a tea stall");
    expect(prompt).toContain("9:16");
    expect(prompt).toContain("no text in the image");
    expect(prompt).toContain("a tea stall");
  });
});
