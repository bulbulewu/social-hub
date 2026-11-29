// Design validation, layer ops and undo/redo tests (Phase 6).
import { describe, expect, it } from "vitest";
import {
  addLayer,
  createEmptyDesign,
  duplicateLayer,
  HistoryStack,
  moveLayer,
  removeLayer,
  resizeDesign,
  updateLayer,
  validateDesign,
  type Design,
} from "../design";

function goodDesign(): Design {
  return {
    version: 1,
    id: "d1",
    name: "Test",
    preset: "square",
    background: "#ffffff",
    layers: [
      { id: "t1", kind: "text", x: 100, y: 100, width: 880, height: 120, text: "Hello", fontSize: 64, fontFamily: "Inter", fill: "#111827" },
      { id: "r1", kind: "rect", x: 100, y: 300, width: 200, height: 100, fill: "#2563EB" },
    ],
  };
}

describe("validateDesign", () => {
  it("accepts a valid design", () => {
    expect(validateDesign(goodDesign()).ok).toBe(true);
  });

  it("rejects an unknown preset, bad colors and out-of-bounds layers", () => {
    const d = goodDesign();
    const bad = { ...d, background: "red", layers: [{ ...d.layers[0], x: 2000 }] };
    const check = validateDesign(bad);
    expect(check.ok).toBe(false);
    expect(check.errors.join(" ")).toMatch(/background/);
    expect(check.errors.join(" ")).toMatch(/outside/);
    expect(validateDesign({ ...d, preset: "nope" }).errors.join(" ")).toMatch(/unknown preset/);
  });

  it("rejects duplicate layer ids, empty text and non-https image src", () => {
    const d = goodDesign();
    const bad: Design = {
      ...d,
      layers: [
        { id: "x", kind: "text", x: 0, y: 0, width: 100, height: 50, text: " ", fontSize: 20, fontFamily: "Inter", fill: "#000000" },
        { id: "x", kind: "image", x: 0, y: 100, width: 100, height: 100, src: "http://example.com/a.png" },
      ],
    };
    const check = validateDesign(bad);
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => e.includes("duplicated"))).toBe(true);
    expect(check.errors.some((e) => e.includes("non-empty"))).toBe(true);
    expect(check.errors.some((e) => e.includes("data:") && e.includes("https"))).toBe(true);
  });

  it("createEmptyDesign has the right preset and no layers", () => {
    const d = createEmptyDesign("story", "Blank");
    expect(d.preset).toBe("story");
    expect(d.layers).toEqual([]);
    expect(validateDesign(d).ok).toBe(true);
  });
  it("resizeDesign scales layers proportionally to the new preset", () => {
    const d = goodDesign(); // square 1080x1080, text at x=100 w=880
    const resized = resizeDesign(d, "story");
    expect(resized.preset).toBe("story");
    expect(resized.layers[0]?.x).toBe(100);
    expect(resized.layers[0]?.width).toBe(880);
    expect(validateDesign(resized).ok).toBe(true);
    const wide = resizeDesign(d, "yt-thumb"); // 1280x720
    expect(wide.layers[0]?.width).toBeCloseTo(880 * (1280 / 1080));
    expect(validateDesign(wide).ok).toBe(true);
  });
});

describe("layer operations", () => {
  it("add / remove / update / move / duplicate are pure and correct", () => {
    const d = goodDesign();
    const added = addLayer(d, { id: "c1", kind: "circle", x: 10, y: 10, width: 50, height: 50, fill: "#EA580C" });
    expect(d.layers).toHaveLength(2);
    expect(added.layers).toHaveLength(3);

    const updated = updateLayer(added, "t1", { text: "Changed" });
    expect((updated.layers[0] as { text: string }).text).toBe("Changed");

    const moved = moveLayer(updated, "t1", "up");
    expect(moved.layers[1]?.id).toBe("t1");
    expect(moved.layers[0]?.id).toBe("r1");

    const dup = duplicateLayer(moved, "r1");
    expect(dup.layers).toHaveLength(4);
    const copy = dup.layers[3] as { id: string; x: number };
    expect(copy.id).not.toBe("r1");
    expect(copy.x).toBe(124);

    const removed = removeLayer(dup, "t1");
    expect(removed.layers.some((l) => l.id === "t1")).toBe(false);
  });
});

describe("HistoryStack (undo/redo)", () => {
  it("undoes and redoes in order, and clears redo on a new push", () => {
    const h = new HistoryStack<number>(0);
    h.push(1);
    h.push(2);
    expect(h.value).toBe(2);
    expect(h.canUndo).toBe(true);
    expect(h.undo()).toBe(1);
    expect(h.canRedo).toBe(true);
    expect(h.redo()).toBe(2);
    h.undo();
    h.push(3);
    expect(h.value).toBe(3);
    expect(h.canRedo).toBe(false);
    expect(h.undo()).toBe(1);
    expect(h.undo()).toBe(0);
    expect(h.canUndo).toBe(false);
    expect(h.undo()).toBe(0);
  });

  it("ignores a push identical to the current snapshot", () => {
    const h = new HistoryStack({ a: 1 });
    h.push({ a: 1 });
    expect(h.canUndo).toBe(false);
  });

  it("caps history at the max size", () => {
    const h = new HistoryStack<number>(0, 3);
    h.push(1);
    h.push(2);
    h.push(3);
    h.push(4);
    expect(h.undo()).toBe(3);
    expect(h.undo()).toBe(2);
    expect(h.undo()).toBe(1);
    expect(h.canUndo).toBe(false);
  });
});
