// Viral Reels/Shorts templates (Phase 7): 10 JSON templates in
// templates/video/*.json. Each has a hook (scene 1), a middle scene
// and a closing scene with a CTA — 3 scenes totalling 30 seconds —
// plus the full voiceover script. Loading a template produces a
// VideoTimeline ready to edit and export.
import { validateTimeline, type VideoTimeline } from "./video.js";
import flashSale from "../templates/video/flash-sale.json";
import quickTip from "../templates/video/quick-tip.json";
import beforeAfter from "../templates/video/before-after.json";
import newProduct from "../templates/video/new-product.json";
import storytime from "../templates/video/storytime.json";
import mythBusting from "../templates/video/myth-busting.json";
import morningRoutine from "../templates/video/morning-routine.json";
import recipeTeaser from "../templates/video/recipe-teaser.json";
import testimonialReel from "../templates/video/testimonial-reel.json";
import eventCountdown from "../templates/video/event-countdown.json";

export interface VideoTemplateMeta {
  id: string;
  name: string;
  nameEn: string;
  aspect: VideoTimeline["aspect"];
  durationSeconds: number;
  hook: string;
  cta: string;
}

const RAW_TEMPLATES: unknown[] = [
  flashSale,
  quickTip,
  beforeAfter,
  newProduct,
  storytime,
  mythBusting,
  morningRoutine,
  recipeTeaser,
  testimonialReel,
  eventCountdown,
];

/** A video template file: a VideoTimeline plus its English name. */
export type VideoTemplateDoc = VideoTimeline & { nameEn: string };

function asTimeline(raw: unknown): VideoTemplateDoc {
  const check = validateTimeline(raw);
  if (!check.ok) {
    throw new Error(`Invalid video template: ${check.errors.join("; ")}`);
  }
  return raw as VideoTemplateDoc;
}

/** All 10 video templates, validated once at import. */
export const VIDEO_TEMPLATES: VideoTemplateDoc[] = RAW_TEMPLATES.map(asTimeline);

export function listVideoTemplates(): VideoTemplateMeta[] {
  return VIDEO_TEMPLATES.map((t) => ({
    id: t.id,
    name: t.name,
    nameEn: t.nameEn,
    aspect: t.aspect,
    durationSeconds: t.scenes.reduce((sum, s) => sum + s.durationSeconds, 0),
    hook: t.scenes[0]?.text ?? "",
    cta: t.scenes[t.scenes.length - 1]?.subtext ?? "",
  }));
}

/** Deep copy of a template timeline, ready to edit. */
export function loadVideoTemplate(id: string): VideoTimeline {
  const found = VIDEO_TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error(`Unknown video template: ${id}`);
  const copy = JSON.parse(JSON.stringify(found)) as VideoTemplateDoc;
  delete (copy as Partial<VideoTemplateDoc>).nameEn;
  return copy as VideoTimeline;
}

/** Validate an arbitrary video-template-shaped object (used by tests). */
export function validateVideoTemplate(value: unknown): { ok: boolean; errors: string[] } {
  return validateTimeline(value);
}
