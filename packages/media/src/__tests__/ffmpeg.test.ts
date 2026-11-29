// FFmpeg export command tests (Phase 7): the argv builder is pure
// and fully tested without loading the ~30 MB WASM core.
import { describe, expect, it } from "vitest";
import { buildSlideshowExportArgs, captionsForTimeline, FFMPEG_OUTPUT_FILE } from "../ffmpeg";
import { createEmptyTimeline, type VideoTimeline } from "../video";

function timeline(): VideoTimeline {
  return {
    ...createEmptyTimeline("9:16", "পরীক্ষা"),
    scenes: [
      { id: "s1", text: "হুক", background: "#111827", textColor: "#FFFFFF", durationSeconds: 8 },
      { id: "s2", text: "মাঝখান", background: "#1E3A8A", textColor: "#FFFFFF", durationSeconds: 10 },
      { id: "s3", text: "শেষ", background: "#431407", textColor: "#FFFFFF", durationSeconds: 12 },
    ],
    script: "এক দুই তিন চার পাঁচ ছয় সাত আট",
  };
}

describe("buildSlideshowExportArgs", () => {
  it("loops each slide, scales/pads to 720x1280, concats, burns captions, outputs mp4", () => {
    const args = buildSlideshowExportArgs({
      width: 720,
      height: 1280,
      slides: [
        { file: "slide-0.png", durationSeconds: 8 },
        { file: "slide-1.png", durationSeconds: 10 },
        { file: "slide-2.png", durationSeconds: 12 },
      ],
      captionsFile: "captions.ass",
    });
    // Inputs
    expect(args.slice(0, 12)).toEqual([
      "-loop", "1", "-t", "8", "-i", "slide-0.png",
      "-loop", "1", "-t", "10", "-i", "slide-1.png",
    ]);
    const fc = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(fc).toContain("[0:v]scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v0]");
    expect(fc).toContain("[v0][v1][v2]concat=n=3:v=1:a=0,subtitles=filename='captions.ass'[vout]");
    expect(args).toContain("-map");
    expect(args).toContain("[vout]");
    expect(args).toContain("libx264");
    expect(args).toContain("yuv420p");
    expect(args[args.length - 1]).toBe(FFMPEG_OUTPUT_FILE);
    // No audio: no aac mapping.
    expect(args).not.toContain("aac");
  });

  it("mixes music + voiceover audio when supplied, with music lowered", () => {
    const args = buildSlideshowExportArgs({
      width: 720,
      height: 720,
      slides: [{ file: "slide-0.png", durationSeconds: 5 }],
      audio: [
        { file: "music.mp3", volume: 0.3 },
        { file: "voiceover.mp3", volume: 1 },
      ],
    });
    const fc = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(fc).toContain("[1:a]volume=0.3[a0]");
    expect(fc).toContain("amix=inputs=2:duration=first");
    expect(args).toContain("aac");
    expect(args).toContain("[aout]");
  });

  it("works with a single slide and no captions or audio", () => {
    const args = buildSlideshowExportArgs({
      width: 1280,
      height: 720,
      slides: [{ file: "slide-0.png", durationSeconds: 3 }],
    });
    const fc = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(fc).toContain("concat=n=1:v=1:a=0[vout]");
  });

  it("rejects empty slides, zero duration and >60s total", () => {
    expect(() => buildSlideshowExportArgs({ width: 720, height: 1280, slides: [] })).toThrow("At least one slide");
    expect(() =>
      buildSlideshowExportArgs({ width: 720, height: 1280, slides: [{ file: "s.png", durationSeconds: 0 }] }),
    ).toThrow("positive duration");
    expect(() =>
      buildSlideshowExportArgs({
        width: 720,
        height: 1280,
        slides: [
          { file: "a.png", durationSeconds: 30 },
          { file: "b.png", durationSeconds: 30 },
          { file: "c.png", durationSeconds: 5 },
        ],
      }),
    ).toThrow("at most 60");
    expect(() => buildSlideshowExportArgs({ width: 0, height: 1280, slides: [{ file: "s.png", durationSeconds: 3 }] })).toThrow(
      "positive integers",
    );
  });
});

describe("captionsForTimeline", () => {
  it("returns estimated cues from the script, [] when captions are off", () => {
    const cues = captionsForTimeline(timeline());
    expect(cues.length).toBeGreaterThan(0);
    expect(cues[0]?.text).toBe("এক দুই তিন চার পাঁচ ছয়");
    expect(cues.every((c) => c.timing === "estimated")).toBe(true);
    expect(captionsForTimeline({ ...timeline(), captionsEnabled: false })).toEqual([]);
    expect(captionsForTimeline({ ...timeline(), script: "  " })).toEqual([]);
  });
});
