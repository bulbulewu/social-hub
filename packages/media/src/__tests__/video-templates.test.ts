// Video template tests (Phase 7): all 10 JSON templates load,
// validate, have exactly 3 scenes (hook / middle / CTA), total 30s.
import { describe, expect, it } from "vitest";
import {
  VIDEO_TEMPLATES,
  listVideoTemplates,
  loadVideoTemplate,
  validateVideoTemplate,
} from "../video-templates";
import { validateTimeline, timelineDuration } from "../video";

describe("video templates", () => {
  it("loads exactly 10 templates", () => {
    expect(VIDEO_TEMPLATES).toHaveLength(10);
    expect(listVideoTemplates()).toHaveLength(10);
  });

  it("every template validates, has 3 scenes and totals 30 seconds", () => {
    for (const t of VIDEO_TEMPLATES) {
      expect(validateTimeline(t).errors, `template ${t.id}`).toEqual([]);
      expect(t.scenes).toHaveLength(3);
      expect(timelineDuration(t)).toBe(30);
      expect(t.script.trim().length).toBeGreaterThan(0);
      expect(t.captionsEnabled).toBe(true);
    }
  });

  it("ids are unique, names are Bangla + English, hook and CTA are non-empty", () => {
    const ids = VIDEO_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(10);
    for (const meta of listVideoTemplates()) {
      expect(meta.name.trim().length).toBeGreaterThan(0);
      expect(meta.nameEn.trim().length).toBeGreaterThan(0);
      expect(meta.hook.trim().length).toBeGreaterThan(0);
      expect(meta.cta.trim().length).toBeGreaterThan(0);
      expect(meta.durationSeconds).toBe(30);
    }
  });

  it("covers all three aspects (9:16, 1:1, 16:9)", () => {
    const aspects = new Set(VIDEO_TEMPLATES.map((t) => t.aspect));
    expect(aspects.has("9:16")).toBe(true);
    expect(aspects.has("1:1")).toBe(true);
    expect(aspects.has("16:9")).toBe(true);
  });

  it("loadVideoTemplate returns a deep copy", () => {
    const a = loadVideoTemplate("flash-sale");
    const b = loadVideoTemplate("flash-sale");
    expect(a.id).toBe(b.id);
    a.scenes[0]!.text = "CHANGED";
    expect(b.scenes[0]?.text).not.toBe("CHANGED");
    expect(validateVideoTemplate(a)).toEqual({ ok: true, errors: [] });
  });

  it("loadVideoTemplate throws for an unknown id", () => {
    expect(() => loadVideoTemplate("nope")).toThrow("Unknown video template");
  });
});
