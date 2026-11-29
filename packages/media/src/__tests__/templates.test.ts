// Template gallery tests (Phase 6): all 12 JSON templates load,
// validate, have unique ids, and fit their preset canvas.
import { describe, expect, it } from "vitest";
import { listTemplates, loadTemplate, TEMPLATES, validateTemplate } from "../templates";
import { validateDesign } from "../design";

describe("templates", () => {
  it("loads exactly 12 templates", () => {
    expect(TEMPLATES).toHaveLength(12);
    expect(listTemplates()).toHaveLength(12);
  });

  it("every template validates and fits its preset canvas", () => {
    for (const t of TEMPLATES) {
      const check = validateDesign(t);
      expect(check.errors, `template ${t.id}`).toEqual([]);
      expect(check.ok, `template ${t.id}`).toBe(true);
      expect(t.layers.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("ids are unique and every template has a Bangla + English name", () => {
    const ids = TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(12);
    for (const t of TEMPLATES) {
      expect(t.name.trim().length).toBeGreaterThan(0);
      expect((t as unknown as { nameEn: string }).nameEn.trim().length).toBeGreaterThan(0);
    }
  });

  it("covers all four required presets", () => {
    const presets = new Set(TEMPLATES.map((t) => t.preset));
    expect(presets.has("ig-post")).toBe(true);
    expect(presets.has("story")).toBe(true);
    expect(presets.has("yt-thumb")).toBe(true);
    expect(presets.has("x-post")).toBe(true);
  });

  it("loadTemplate returns a deep copy with a fresh id", () => {
    const a = loadTemplate("sale-announcement");
    const b = loadTemplate("sale-announcement");
    expect(a.id).not.toBe(b.id);
    expect(a.preset).toBe("ig-post");
    a.layers[0] = { ...a.layers[0], x: 9999 } as never;
    expect(b.layers[0]?.x).not.toBe(9999);
    expect(validateTemplate(a)).toEqual({ ok: false, errors: expect.any(Array) });
  });

  it("loadTemplate throws for an unknown id", () => {
    expect(() => loadTemplate("nope")).toThrow("Unknown template");
  });
});
