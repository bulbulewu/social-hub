// Auto-caption tests (Phase 7): estimated word timing + SRT/ASS output.
import { describe, expect, it } from "vitest";
import {
  estimateCaptions,
  splitScriptWords,
  formatSrtTime,
  formatAssTime,
  buildSrt,
  buildAss,
} from "../captions";

describe("estimateCaptions", () => {
  it("spreads words evenly at 150 wpm (0.4s per word), 6 words per cue", () => {
    const cues = estimateCaptions("এক দুই তিন চার পাঁচ ছয় সাত আট নয় দশ এগারো বারো", {
      durationSeconds: 30,
    });
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ index: 0, startSeconds: 0, endSeconds: 2.4, text: "এক দুই তিন চার পাঁচ ছয়", timing: "estimated" });
    expect(cues[1]?.startSeconds).toBe(2.4);
    expect(cues[1]?.endSeconds).toBe(4.8);
    expect(cues.every((c) => c.timing === "estimated")).toBe(true);
  });

  it("respects a custom rate and drops words past the video end", () => {
    const cues = estimateCaptions("a b c d e f g h i j", { wordsPerMinute: 60, durationSeconds: 3 });
    // 1s per word: cue 1 covers a–f (0–6s) but is clamped to 3s; g starts at 6s — dropped.
    expect(cues).toHaveLength(1);
    expect(cues[0]?.endSeconds).toBe(3);
  });

  it("returns [] for an empty script or invalid options", () => {
    expect(estimateCaptions("   ", { durationSeconds: 30 })).toEqual([]);
    expect(estimateCaptions("hello world", { durationSeconds: 0 })).toEqual([]);
    expect(estimateCaptions("hello world", { durationSeconds: 30, wordsPerMinute: 0 })).toEqual([]);
  });

  it("splitScriptWords handles extra whitespace", () => {
    expect(splitScriptWords("  এক   দুই\nতিন ")).toEqual(["এক", "দুই", "তিন"]);
  });
});

describe("subtitle formats", () => {
  it("formats SRT and ASS times", () => {
    expect(formatSrtTime(65.5)).toBe("00:01:05,500");
    expect(formatSrtTime(0)).toBe("00:00:00,000");
    expect(formatAssTime(65.5)).toBe("0:01:05.50");
    expect(formatAssTime(3661.25)).toBe("1:01:01.25");
  });

  it("buildSrt numbers cues from 1 with --> separators", () => {
    const cues = estimateCaptions("এক দুই তিন", { durationSeconds: 10 });
    const srt = buildSrt(cues);
    expect(srt).toContain("1\n00:00:00,000 --> 00:00:01,200\nএক দুই তিন");
  });

  it("buildAss has a style header, bottom-centre alignment and escaped text", () => {
    const cues = estimateCaptions("হ্যালো {বিশ্ব}", { durationSeconds: 10 });
    const ass = buildAss(cues, 1280);
    expect(ass).toContain("[V4+ Styles]");
    expect(ass).toContain("Alignment, MarginL");
    expect(ass).toContain(",2,20,20,60,1"); // Alignment 2 = bottom-centre
    expect(ass).toContain("হ্যালো \\{বিশ্ব\\}");
    expect(ass).toContain("Dialogue: 0,0:00:00.00,0:00:00.80,Default");
  });
});
