// Platform export presets (Phase 6, GUIDE-BN.md §9).
// Sizes are the platform-recommended pixel dimensions; exports render
// at exactly these pixels (no upscaling from a smaller canvas).
export type PresetId = "ig-post" | "story" | "yt-thumb" | "x-post" | "square";

export interface ExportPreset {
  id: PresetId;
  width: number;
  height: number;
  labelBn: string;
  labelEn: string;
}

export const PLATFORM_PRESETS: Record<PresetId, ExportPreset> = {
  "ig-post": { id: "ig-post", width: 1080, height: 1350, labelBn: "ইনস্টাগ্রাম পোস্ট (৪:৫)", labelEn: "Instagram post (4:5)" },
  story: { id: "story", width: 1080, height: 1920, labelBn: "স্টোরি / রিল (৯:১৬)", labelEn: "Story / Reel (9:16)" },
  "yt-thumb": { id: "yt-thumb", width: 1280, height: 720, labelBn: "YouTube থাম্বনেইল (১৬:৯)", labelEn: "YouTube thumbnail (16:9)" },
  "x-post": { id: "x-post", width: 1600, height: 900, labelBn: "X পোস্ট (১৬:৯)", labelEn: "X post (16:9)" },
  square: { id: "square", width: 1080, height: 1080, labelBn: "বর্গাকার (১:১)", labelEn: "Square (1:1)" },
};

export const PRESET_IDS = Object.keys(PLATFORM_PRESETS) as PresetId[];

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === "string" && value in PLATFORM_PRESETS;
}

export function getPreset(id: string): ExportPreset {
  const preset = (PLATFORM_PRESETS as Record<string, ExportPreset | undefined>)[id];
  if (!preset) throw new Error(`Unknown export preset: ${id}`);
  return preset;
}

export type ExportFormat = "png" | "jpg";

/** Exact pixel size + MIME type of an export for a preset + format. */
export function exportDimensions(
  presetId: PresetId,
  format: ExportFormat,
): { width: number; height: number; mimeType: string; extension: string } {
  const preset = getPreset(presetId);
  return {
    width: preset.width,
    height: preset.height,
    mimeType: format === "png" ? "image/png" : "image/jpeg",
    extension: format,
  };
}

/** Scale factor to fit a preset canvas into a box (for the editor). */
export function fitScale(presetId: PresetId, maxWidth: number, maxHeight: number): number {
  const preset = getPreset(presetId);
  return Math.min(1, maxWidth / preset.width, maxHeight / preset.height);
}
