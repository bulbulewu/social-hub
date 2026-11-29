// Image generation helpers (Phase 6). The actual call lives in
// packages/ai (GeminiClient.generateImage, model
// gemini-2.5-flash-image, user's own key). This module only maps a
// design preset to the closest image aspect ratio, so the generated
// image fits the canvas it will be placed on.
import type { ImageAspectRatio } from "@social-hub/ai";
import type { PresetId } from "./presets.js";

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
  const ratio = presetAspectRatio(preset);
  return `${topic.trim()} (aspect ratio ${ratio}, no text in the image)`;
}
