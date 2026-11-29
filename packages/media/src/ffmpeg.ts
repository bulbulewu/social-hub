// FFmpeg.wasm video export (Phase 7).
// The export runs entirely in the browser via FFmpeg.wasm — no
// server, no upload. Two design decisions, both deliberate:
//   1. SINGLE-THREADED core (@ffmpeg/core 0.12.x, the default). It
//      does NOT need SharedArrayBuffer, so it does NOT need the
//      COOP/COEP cross-origin-isolation headers that the
//      multi-threaded (-mt) build requires. That is why the web app
//      (PWA, Tauri, Capacitor) can load it without any server
//      header changes. The trade-off is speed: export is slower
//      than -mt, so exports are capped at 60 s (see video.ts).
//   2. LAZY load: the ~30 MB WASM core is never bundled with the
//      app. `loadVideoEngine()` dynamically imports @ffmpeg/ffmpeg
//      and fetches the core from the jsDelivr CDN the first time
//      the user opens Video Studio and presses Export. Until then
//      the app ships zero video bytes.
// The pure part — `buildSlideshowExportArgs()` — turns a timeline +
// rendered slide images into an ffmpeg argv. It is fully unit-tested
// without loading WASM. `exportSlideshowVideo()` is the thin
// orchestration over a loaded engine.
import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { VIDEO_FPS, MAX_VIDEO_SECONDS, videoDimensions, type VideoTimeline } from "./video.js";
import { buildAss, estimateCaptions, type CaptionCue } from "./captions.js";

export const FFMPEG_CORE_VERSION = "0.12.9";
export const FFMPEG_CORE_BASE_URL = `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm`;
export const FFMPEG_OUTPUT_FILE = "social-hub-export.mp4";

export interface ExportSlide {
  /** File name inside the ffmpeg virtual FS, e.g. "slide-0.png". */
  file: string;
  /** How long the slide stays on screen, in seconds. */
  durationSeconds: number;
}

export interface ExportAudio {
  /** File name inside the ffmpeg virtual FS, e.g. "music.mp3". */
  file: string;
  /** Mix volume 0–1. Default 1 (music defaults are lowered by the caller). */
  volume?: number;
}

export interface ExportArgsInput {
  width: number;
  height: number;
  slides: ExportSlide[];
  /** ASS subtitle file name in the virtual FS (written by the
   *  caller from `buildAss`), or null for no captions. */
  captionsFile?: string | null;
  /** Audio files to mix (music, voiceover). */
  audio?: ExportAudio[];
}

/**
 * Build the ffmpeg argv for a slideshow export: each slide image is
 * looped for its duration, scaled/padded to the export frame, the
 * slides are concatenated, captions (ASS) are burned in, and audio
 * tracks are mixed. Audio is optional — a video without audio is a
 * valid, silent MP4.
 */
export function buildSlideshowExportArgs(input: ExportArgsInput): string[] {
  const { width, height, slides } = input;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error("Export width and height must be positive integers.");
  }
  if (slides.length === 0) throw new Error("At least one slide is required.");
  const total = slides.reduce((sum, s) => sum + s.durationSeconds, 0);
  for (const s of slides) {
    if (!(s.durationSeconds > 0)) throw new Error(`Slide ${s.file} must have a positive duration.`);
  }
  if (total <= 0) throw new Error("Total duration must be greater than 0.");
  if (total > MAX_VIDEO_SECONDS) throw new Error(`Total duration must be at most ${MAX_VIDEO_SECONDS} seconds.`);

  const args: string[] = [];
  const audio = input.audio ?? [];
  slides.forEach((s) => {
    args.push("-loop", "1", "-t", String(s.durationSeconds), "-i", s.file);
  });
  audio.forEach((a) => {
    args.push("-i", a.file);
  });

  const filters: string[] = [];
  slides.forEach((_s, i) => {
    filters.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${VIDEO_FPS},format=yuv420p[v${i}]`,
    );
  });
  const concatInputs = slides.map((_s, i) => `[v${i}]`).join("");
  let videoChain = `${concatInputs}concat=n=${slides.length}:v=1:a=0`;
  if (input.captionsFile) {
    videoChain += `,subtitles=filename='${escapeFilterPath(input.captionsFile)}'`;
  }
  videoChain += "[vout]";
  filters.push(videoChain);
  if (audio.length > 0) {
    // Volume-adjust each track first (its own filter chain), then mix.
    const volumeChains: string[] = [];
    const mixedLabels = audio.map((a, k) => {
      const idx = slides.length + k;
      const vol = a.volume ?? 1;
      if (vol === 1) return `[${idx}:a]`;
      volumeChains.push(`[${idx}:a]volume=${vol}[a${k}]`);
      return `[a${k}]`;
    });
    if (audio.length === 1) {
      filters.push(...volumeChains, `${mixedLabels[0]}anull[aout]`);
    } else {
      filters.push(
        ...volumeChains,
        `${mixedLabels.join("")}amix=inputs=${audio.length}:duration=first:dropout_transition=0[aout]`,
      );
    }
  }

  args.push("-filter_complex", filters.join(";"));
  args.push("-map", "[vout]");
  if (audio.length > 0) args.push("-map", "[aout]");
  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", String(VIDEO_FPS));
  if (audio.length > 0) args.push("-c:a", "aac");
  args.push("-movflags", "+faststart", "-shortest", FFMPEG_OUTPUT_FILE);
  return args;
}

/** Escape a file name for use inside an ffmpeg filter argument. */
function escapeFilterPath(path: string): string {
  return path.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/:/g, "\\:");
}

/** Captions for a timeline, from its script (estimated timing). */
export function captionsForTimeline(timeline: VideoTimeline): CaptionCue[] {
  if (!timeline.captionsEnabled || !timeline.script.trim()) return [];
  const total = timeline.scenes.reduce((sum, s) => sum + s.durationSeconds, 0);
  return estimateCaptions(timeline.script, { durationSeconds: total });
}

/** Lazy-load the FFmpeg.wasm engine (single-threaded core, CDN).
 *  Dynamic import only — this module never bundles the ~30 MB core.
 *  Throws a plain Error with a user-facing message when the CDN
 *  cannot be reached (offline), so the UI can show it. */
export async function loadVideoEngine(onProgress?: (ratio: number) => void): Promise<FFmpeg> {
  let ffmpegMod: typeof import("@ffmpeg/ffmpeg");
  let utilMod: typeof import("@ffmpeg/util");
  try {
    [ffmpegMod, utilMod] = await Promise.all([import("@ffmpeg/ffmpeg"), import("@ffmpeg/util")]);
  } catch (e) {
    throw new Error(`Video engine could not be loaded: ${e instanceof Error ? e.message : String(e)}`);
  }
  const ffmpeg = new ffmpegMod.FFmpeg();
  const coreURL = await utilMod.toBlobURL(
    `${FFMPEG_CORE_BASE_URL}/ffmpeg-core.js`,
    "text/javascript",
    false,
    (ev) => onProgress?.(ev.received / ev.total),
  );
  const wasmURL = await utilMod.toBlobURL(`${FFMPEG_CORE_BASE_URL}/ffmpeg-core.wasm`, "application/wasm");
  try {
    await ffmpeg.load({ coreURL, wasmURL });
  } catch (e) {
    throw new Error(
      `Video engine failed to start (offline? CDN blocked?): ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  return ffmpeg;
}

export interface SlideshowExportInput {
  timeline: VideoTimeline;
  /** Rendered slide images, one per scene, as data URLs (PNG). */
  slideDataUrls: string[];
  /** Optional audio files to mix, as { file, data: Uint8Array, volume }. */
  audioFiles?: { file: string; data: Uint8Array; volume?: number }[];
  onProgress?: (ratio: number) => void;
}

/**
 * Run a full slideshow export on a loaded engine and return the MP4
 * as a Blob. Writes slide PNGs + captions.ass into the engine's
 * virtual FS, runs the built argv, reads the output back. The
 * engine is left loaded for a fast second export.
 */
export async function exportSlideshowVideo(
  ffmpeg: FFmpeg,
  input: SlideshowExportInput,
): Promise<{ blob: Blob; durationSeconds: number; captions: CaptionCue[] }> {
  const { timeline } = input;
  if (input.slideDataUrls.length !== timeline.scenes.length) {
    throw new Error("One rendered slide image is required per scene.");
  }
  const { fetchFile } = await import("@ffmpeg/util");
  const dims = videoDimensions(timeline.aspect);
  const slides: ExportSlide[] = timeline.scenes.map((s, i) => ({
    file: `slide-${i}.png`,
    durationSeconds: s.durationSeconds,
  }));
  const captions = captionsForTimeline(timeline);
  const captionsFile = captions.length > 0 ? "captions.ass" : null;

  for (let i = 0; i < input.slideDataUrls.length; i++) {
    await ffmpeg.writeFile(slides[i]?.file as string, await fetchFile(input.slideDataUrls[i] as string));
  }
  if (captionsFile) {
    await ffmpeg.writeFile(captionsFile, buildAss(captions, dims.height));
  }
  const audio: ExportAudio[] = [];
  for (const a of input.audioFiles ?? []) {
    await ffmpeg.writeFile(a.file, a.data);
    audio.push({ file: a.file, volume: a.volume });
  }
  const args = buildSlideshowExportArgs({
    width: dims.width,
    height: dims.height,
    slides,
    captionsFile,
    audio,
  });
  if (input.onProgress) {
    ffmpeg.on("progress", ({ progress }) => input.onProgress?.(progress));
  }
  await ffmpeg.exec(args);
  const data = await ffmpeg.readFile(FFMPEG_OUTPUT_FILE);
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const total = timeline.scenes.reduce((sum, s) => sum + s.durationSeconds, 0);
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: "video/mp4" }),
    durationSeconds: total,
    captions,
  };
}
