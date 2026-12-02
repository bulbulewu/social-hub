// Image generation helpers (Phase 6). The actual call lives in
// packages/ai (GeminiClient.generateImage, model
// gemini-2.5-flash-image, user's own key). This module only maps a
// design preset to the closest image aspect ratio, so the generated
// image fits the canvas it will be placed on.
import type { ImageAspectRatio } from "@social-hub/ai";
import type { PresetId } from "./presets.js";

/**
 * The five social shapes the UI offers for image generation.
 * All five are supported by gemini-2.5-flash-image (docs list ten:
 * 1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9 — verified
 * 2026-12-02, https://ai.google.dev/gemini-api/docs/image-generation).
 */
export const IMAGE_ASPECT_RATIOS: ImageAspectRatio[] = ["1:1", "9:16", "16:9", "4:3", "3:4"];

export function isImageAspectRatio(value: string): value is ImageAspectRatio {
  return (IMAGE_ASPECT_RATIOS as string[]).includes(value);
}

export function presetAspectRatio(preset: PresetId): ImageAspectRatio {
  switch (preset) {
    case "ig-post":
      return "3:4";
    case "story":
      return "9:16";
    case "yt-thumb":
    case "x-post":
      return "16:9";
    case "square":
      return "1:1";
  }
}

/** Suggested prompt prefix so generated images match the design size. */
export function imagePromptForPreset(preset: PresetId, topic: string): string {
  return imagePromptForRatio(presetAspectRatio(preset), topic);
}

/** Same prefix, for an explicitly chosen aspect ratio (UI select). */
export function imagePromptForRatio(ratio: ImageAspectRatio, topic: string): string {
  return `${topic.trim()} (aspect ratio ${ratio}, no text in the image)`;
}
