// AI layout suggestions (Phase 11). The preset half of the feature:
// for a chosen platform + content (text / image), rank the existing
// design presets (see presets.ts) into 2–4 suggested layouts. Gemini
// ideas (packages/ai `suggestLayouts`) are merged in by the UI with
// mergeLayoutSuggestions — this module never calls Gemini itself, so
// suggestions always work with no key at all.
//
// Ranking: each platform has a fixed candidate order (its native
// shapes first). Content only reorders, never invents a size:
//  - long text (> 120 chars) moves portrait presets (ig-post, story)
//    to the front — tall canvases fit more text;
//  - an image with no text moves wide presets (yt-thumb, x-post) up —
//    the picture, not the words, carries the post.
// A suggestion carries a rule id; the web UI maps it to the Bangla /
// English reason text (AGENTS.md rule 6: no hardcoded UI text here).
import { isPresetId, type PresetId } from "./presets.js";

/** Platforms the Creative Studio suggests layouts for. */
export type LayoutPlatformId = "instagram" | "facebook" | "youtube" | "x" | "tiktok";

export const LAYOUT_PLATFORM_IDS: LayoutPlatformId[] = ["instagram", "facebook", "youtube", "x", "tiktok"];

export function isLayoutPlatformId(value: string): value is LayoutPlatformId {
  return (LAYOUT_PLATFORM_IDS as string[]).includes(value);
}

/** Where a suggestion came from — shown as a badge in the UI. */
export type LayoutSource = "preset" | "gemini";

/** Reason rule for a preset suggestion (UI maps it to i18n text). */
export type LayoutRuleId =
  | "feed-portrait"
  | "story-vertical"
  | "thumbnail-wide"
  | "square-feed"
  | "wide-post";

export interface LayoutContent {
  /** Post / headline text, if any. */
  text?: string;
  /** True when the design already has an image (layer or upload). */
  hasImage?: boolean;
}

export interface LayoutSuggestion {
  preset: PresetId;
  rule: LayoutRuleId;
  source: LayoutSource;
  /** Gemini's own wording — only for source "gemini". */
  geminiNote?: string;
}

/** One Gemini idea, as returned by @social-hub/ai `suggestLayouts`. */
export interface GeminiLayoutIdea {
  preset: string;
  note: string;
}

/** At most this many suggestions are ever shown. */
export const MAX_LAYOUT_SUGGESTIONS = 4;

/** Long enough that a tall canvas reads better than a wide one. */
export const LONG_TEXT_CHARS = 120;

/** Platform candidates in default (native-shape-first) order. */
const PLATFORM_CANDIDATES: Record<LayoutPlatformId, { preset: PresetId; rule: LayoutRuleId }[]> = {
  instagram: [
    { preset: "ig-post", rule: "feed-portrait" },
    { preset: "story", rule: "story-vertical" },
    { preset: "square", rule: "square-feed" },
  ],
  facebook: [
    { preset: "ig-post", rule: "feed-portrait" },
    { preset: "square", rule: "square-feed" },
    { preset: "story", rule: "story-vertical" },
  ],
  youtube: [
    { preset: "yt-thumb", rule: "thumbnail-wide" },
    { preset: "story", rule: "story-vertical" },
  ],
  x: [
    { preset: "x-post", rule: "wide-post" },
    { preset: "square", rule: "square-feed" },
  ],
  tiktok: [
    { preset: "story", rule: "story-vertical" },
    { preset: "ig-post", rule: "feed-portrait" },
  ],
};

export function layoutCandidatesFor(platform: LayoutPlatformId): PresetId[] {
  return PLATFORM_CANDIDATES[platform].map((c) => c.preset);
}

const PORTRAIT_PRESETS: PresetId[] = ["ig-post", "story"];
const WIDE_PRESETS: PresetId[] = ["yt-thumb", "x-post"];

/**
 * Preset-based suggestions for a platform + content, best first.
 * Always returns 2–4 suggestions; works with no key and no network.
 */
export function presetLayoutSuggestions(
  platform: LayoutPlatformId,
  content: LayoutContent = {},
): LayoutSuggestion[] {
  const candidates = [...PLATFORM_CANDIDATES[platform]];
  const text = (content.text ?? "").trim();
  const longText = text.length > LONG_TEXT_CHARS;
  const imageOnly = Boolean(content.hasImage) && !text;
  // Stable sort: only the content rule moves a candidate up.
  candidates.sort((a, b) => {
    const score = (c: { preset: PresetId }): number => {
      if (longText && PORTRAIT_PRESETS.includes(c.preset)) return -1;
      if (imageOnly && WIDE_PRESETS.includes(c.preset)) return -1;
      return 0;
    };
    return score(a) - score(b);
  });
  return candidates.slice(0, MAX_LAYOUT_SUGGESTIONS).map((c) => ({ ...c, source: "preset" as const }));
}

/**
 * Merge Gemini ideas in front of the preset suggestions: Gemini first
 * (best first), then the preset ones not already covered, capped at 4.
 * Unknown preset ids and empty notes are dropped. With no Gemini ideas
 * this returns the preset suggestions unchanged.
 */
export function mergeLayoutSuggestions(
  presetSuggestions: LayoutSuggestion[],
  geminiIdeas: GeminiLayoutIdea[],
): LayoutSuggestion[] {
  const ruleFor = (preset: PresetId): LayoutRuleId => {
    for (const list of Object.values(PLATFORM_CANDIDATES)) {
      const found = list.find((c) => c.preset === preset);
      if (found) return found.rule;
    }
    return "square-feed";
  };
  const seen = new Set<PresetId>();
  const out: LayoutSuggestion[] = [];
  for (const idea of geminiIdeas) {
    if (out.length >= MAX_LAYOUT_SUGGESTIONS) break;
    if (!isPresetId(idea.preset) || !idea.note.trim() || seen.has(idea.preset)) continue;
    seen.add(idea.preset);
    out.push({ preset: idea.preset, rule: ruleFor(idea.preset), source: "gemini", geminiNote: idea.note.trim() });
  }
  for (const s of presetSuggestions) {
    if (out.length >= MAX_LAYOUT_SUGGESTIONS) break;
    if (seen.has(s.preset)) continue;
    seen.add(s.preset);
    out.push(s);
  }
  return out;
}
