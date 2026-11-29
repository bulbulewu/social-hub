// Video timeline tests (Phase 7).
import { describe, expect, it } from "vitest";
import {
  VIDEO_ASPECTS,
  createEmptyTimeline,
  validateTimeline,
  addScene,
  removeScene,
  updateScene,
  moveScene,
  timelineDuration,
  sceneTimeRanges,
  newVideoId,
  type VideoScene,
  type VideoTimeline,
} from "../video";

const scene = (id: string, durationSeconds = 10): VideoScene => ({
  id,
  text: "হুক টেক্সট",
  background: "#111827",
  textColor: "#FFFFFF",
  durationSeconds,
});

function timeline(): VideoTimeline {
  return {
    ...createEmptyTimeline("9:16", "পরীক্ষা"),
    scenes: [scene("s1", 8), scene("s2", 10), scene("s3", 12)],
    script: "এক দুই তিন চার পাঁচ ছয়",
  };
}

describe("video aspects", () => {
  it("9:16 is 720x1280, 1:1 is square, 16:9 is 1280x720", () => {
    expect(VIDEO_ASPECTS["9:16"]).toEqual({ width: 720, height: 1280 });
    expect(VIDEO_ASPECTS["1:1"]).toEqual({ width: 720, height: 720 });
    expect(VIDEO_ASPECTS["16:9"]).toEqual({ width: 1280, height: 720 });
  });
});

describe("validateTimeline", () => {
  it("accepts a valid 3-scene timeline", () => {
    expect(validateTimeline(timeline())).toEqual({ ok: true, errors: [] });
  });

  it("rejects empty scenes, bad colours, bad durations and >60s total", () => {
    const empty = { ...timeline(), scenes: [] };
    expect(validateTimeline(empty).ok).toBe(false);
    expect(validateTimeline({ ...timeline(), scenes: [scene("s1"), { ...scene("s2"), background: "red" }] }).errors.join()).toContain("background");
    expect(validateTimeline({ ...timeline(), scenes: [{ ...scene("s1"), durationSeconds: 0 }] }).ok).toBe(false);
    expect(validateTimeline({ ...timeline(), scenes: [scene("s1", 30), scene("s2", 30), scene("s3", 30)] }).ok).toBe(false);
    expect(validateTimeline({ ...timeline(), aspect: "4:3" }).ok).toBe(false);
    expect(validateTimeline(null).ok).toBe(false);
  });
});

describe("timeline operations", () => {
  it("duration sums scenes (30s for the standard template shape)", () => {
    expect(timelineDuration(timeline())).toBe(30);
  });

  it("add/remove/update/move are pure and keep order", () => {
    const t = timeline();
    const added = addScene(t, scene("s4", 5));
    expect(added.scenes).toHaveLength(4);
    expect(t.scenes).toHaveLength(3); // original untouched
    const removed = removeScene(added, "s2");
    expect(removed.scenes.map((s) => s.id)).toEqual(["s1", "s3", "s4"]);
    const updated = updateScene(t, "s1", { text: "নতুন হুক" });
    expect(updated.scenes[0]?.text).toBe("নতুন হুক");
    expect(t.scenes[0]?.text).toBe("হুক টেক্সট");
    const moved = moveScene(t, "s3", "up");
    expect(moved.scenes.map((s) => s.id)).toEqual(["s1", "s3", "s2"]);
    expect(moveScene(t, "s1", "up").scenes.map((s) => s.id)).toEqual(["s1", "s2", "s3"]); // no-op at edge
  });

  it("sceneTimeRanges are contiguous from 0", () => {
    expect(sceneTimeRanges(timeline())).toEqual([
      { sceneId: "s1", start: 0, end: 8 },
      { sceneId: "s2", start: 8, end: 18 },
      { sceneId: "s3", start: 18, end: 30 },
    ]);
  });

  it("newVideoId is unique", () => {
    expect(newVideoId()).not.toBe(newVideoId());
  });
});
