// Video Studio timeline model (Phase 7, GUIDE-BN.md §9).
// A VideoTimeline is plain JSON: scenes (clips) + text overlays +
// captions + optional audio. It is what video templates store and
// what the FFmpeg export builder consumes (see ffmpeg.ts). All
// rendering happens in the browser — no server is involved.
import { isValidHexColor } from "./design.js";

export type VideoAspect = "9:16" | "1:1" | "16:9";

export interface VideoDimensions {
  width: number;
  height: number;
}

export const VIDEO_ASPECTS: Record<VideoAspect, VideoDimensions> = {
  "9:16": { width: 720, height: 1280 },
  "1:1": { width: 720, height: 720 },
  "16:9": { width: 1280, height: 720 },
};

export const VIDEO_ASPECT_IDS = Object.keys(VIDEO_ASPECTS) as VideoAspect[];

export function isVideoAspect(value: unknown): value is VideoAspect {
  return typeof value === "string" && value in VIDEO_ASPECTS;
}

export function videoDimensions(aspect: VideoAspect): VideoDimensions {
  return VIDEO_ASPECTS[aspect];
}

/** Frames per second used for every export. */
export const VIDEO_FPS = 30;

/** Maximum total video length (seconds) the in-browser export allows. */
export const MAX_VIDEO_SECONDS = 60;
/** Minimum / maximum length of a single scene (seconds). */
export const MIN_SCENE_SECONDS = 1;
export const MAX_SCENE_SECONDS = 30;

/** One scene of a faceless video: a full-screen slide. */
export interface VideoScene {
  id: string;
  /** Main text shown on the scene (the "hook" on scene 1). */
  text: string;
  /** Optional smaller sub-text under the main text. */
  subtext?: string;
  /** Slide background colour. */
  background: string;
  /** Text colour. */
  textColor: string;
  /** How long this scene stays on screen, in seconds. */
  durationSeconds: number;
  /** Optional image (data: URL or https://) shown behind the text. */
  imageSrc?: string;
}

/** A text overlay that floats over the whole video (e.g. a watermark). */
export interface VideoOverlay {
  id: string;
  text: string;
  /** Position as a fraction of the frame (0–1). */
  x: number;
  y: number;
  fontSize: number;
  color: string;
}

export interface VideoTimeline {
  version: 1;
  id: string;
  name: string;
  aspect: VideoAspect;
  scenes: VideoScene[];
  overlays: VideoOverlay[];
  /** Full voiceover script (also the source of estimated captions). */
  script: string;
  /** Captions on/off. Estimated timing unless marked otherwise. */
  captionsEnabled: boolean;
  /** Optional background-music file name (the file itself is supplied
   *  at export time — a timeline never embeds audio bytes). */
  musicFileName?: string;
  /** Optional voiceover audio file name (recorded/uploaded by the
   *  user, mixed into the export when supplied). */
  voiceoverFileName?: string;
}

export function newVideoId(prefix = "video"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createEmptyTimeline(aspect: VideoAspect = "9:16", name = ""): VideoTimeline {
  return {
    version: 1,
    id: newVideoId("timeline"),
    name,
    aspect,
    scenes: [],
    overlays: [],
    script: "",
    captionsEnabled: true,
  };
}

/** Total length of the timeline in seconds. */
export function timelineDuration(timeline: VideoTimeline): number {
  return timeline.scenes.reduce((sum, s) => sum + s.durationSeconds, 0);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validate a timeline (or a video template). Returns every problem. */
export function validateTimeline(value: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (typeof value !== "object" || value === null) {
    return { ok: false, errors: ["timeline must be an object"] };
  }
  const t = value as Partial<VideoTimeline>;
  if (t.version !== 1) errors.push("version must be 1");
  if (typeof t.id !== "string" || !t.id) errors.push("id must be a non-empty string");
  if (typeof t.name !== "string") errors.push("name must be a string");
  if (!isVideoAspect(t.aspect)) errors.push(`unknown aspect: ${String(t.aspect)}`);
  if (typeof t.script !== "string") errors.push("script must be a string");
  if (typeof t.captionsEnabled !== "boolean") errors.push("captionsEnabled must be a boolean");
  if (!Array.isArray(t.scenes)) {
    errors.push("scenes must be an array");
    return { ok: errors.length === 0, errors };
  }
  if (t.scenes.length === 0) errors.push("at least one scene is required");
  if (t.scenes.length > 20) errors.push("at most 20 scenes are allowed");
  const seen = new Set<string>();
  t.scenes.forEach((scene, i) => {
    const at = `scenes[${i}]`;
    if (typeof scene !== "object" || scene === null) {
      errors.push(`${at} must be an object`);
      return;
    }
    if (typeof scene.id !== "string" || !scene.id) errors.push(`${at}.id must be a non-empty string`);
    else if (seen.has(scene.id)) errors.push(`${at}.id is duplicated: ${scene.id}`);
    else seen.add(scene.id);
    if (typeof scene.text !== "string" || !scene.text.trim()) errors.push(`${at}.text must be non-empty`);
    if (scene.subtext !== undefined && typeof scene.subtext !== "string") errors.push(`${at}.subtext must be a string`);
    if (!isValidHexColor(scene.background)) errors.push(`${at}.background must be a #RRGGBB color`);
    if (!isValidHexColor(scene.textColor)) errors.push(`${at}.textColor must be a #RRGGBB color`);
    if (!isFiniteNumber(scene.durationSeconds)) errors.push(`${at}.durationSeconds must be a finite number`);
    else if (scene.durationSeconds < MIN_SCENE_SECONDS || scene.durationSeconds > MAX_SCENE_SECONDS) {
      errors.push(`${at}.durationSeconds must be between ${MIN_SCENE_SECONDS} and ${MAX_SCENE_SECONDS}`);
    }
    if (scene.imageSrc !== undefined) {
      if (typeof scene.imageSrc !== "string" || !(scene.imageSrc.startsWith("data:") || scene.imageSrc.startsWith("https://"))) {
        errors.push(`${at}.imageSrc must be a data: URL or https:// URL`);
      }
    }
  });
  if (Array.isArray(t.overlays)) {
    t.overlays.forEach((o, i) => {
      const at = `overlays[${i}]`;
      if (typeof o !== "object" || o === null) {
        errors.push(`${at} must be an object`);
        return;
      }
      if (typeof o.text !== "string" || !o.text.trim()) errors.push(`${at}.text must be non-empty`);
      if (!isFiniteNumber(o.x) || o.x < 0 || o.x > 1) errors.push(`${at}.x must be between 0 and 1`);
      if (!isFiniteNumber(o.y) || o.y < 0 || o.y > 1) errors.push(`${at}.y must be between 0 and 1`);
      if (!isFiniteNumber(o.fontSize) || o.fontSize <= 0) errors.push(`${at}.fontSize must be > 0`);
      if (!isValidHexColor(o.color)) errors.push(`${at}.color must be a #RRGGBB color`);
    });
  } else if (t.overlays !== undefined) {
    errors.push("overlays must be an array");
  }
  const total = t.scenes.reduce(
    (sum, s) => sum + (isFiniteNumber((s as VideoScene | null)?.durationSeconds) ? (s as VideoScene).durationSeconds : 0),
    0,
  );
  if (total > MAX_VIDEO_SECONDS) errors.push(`total duration must be at most ${MAX_VIDEO_SECONDS} seconds`);
  return { ok: errors.length === 0, errors };
}

/** Pure timeline operations (the editor applies these, then snapshots). */
export function addScene(timeline: VideoTimeline, scene: VideoScene): VideoTimeline {
  return { ...timeline, scenes: [...timeline.scenes, scene] };
}

export function removeScene(timeline: VideoTimeline, sceneId: string): VideoTimeline {
  return { ...timeline, scenes: timeline.scenes.filter((s) => s.id !== sceneId) };
}

export function updateScene(
  timeline: VideoTimeline,
  sceneId: string,
  patch: Partial<VideoScene>,
): VideoTimeline {
  return {
    ...timeline,
    scenes: timeline.scenes.map((s) => (s.id === sceneId ? { ...s, ...patch } : s)),
  };
}

export function moveScene(timeline: VideoTimeline, sceneId: string, direction: "up" | "down"): VideoTimeline {
  const scenes = [...timeline.scenes];
  const i = scenes.findIndex((s) => s.id === sceneId);
  if (i < 0) return timeline;
  const j = direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= scenes.length) return timeline;
  [scenes[i], scenes[j]] = [scenes[j] as VideoScene, scenes[i] as VideoScene];
  return { ...timeline, scenes };
}

/** Evenly spread the script's words across the timeline (used for
 *  caption timing when no real speech-to-text is available). */
export function sceneTimeRanges(timeline: VideoTimeline): { sceneId: string; start: number; end: number }[] {
  let at = 0;
  return timeline.scenes.map((s) => {
    const range = { sceneId: s.id, start: at, end: at + s.durationSeconds };
    at += s.durationSeconds;
    return range;
  });
}
