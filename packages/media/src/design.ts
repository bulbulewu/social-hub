// Layer-based design model (Phase 6). A Design is plain JSON: it is
// what templates store, what undo/redo snapshots, and what the Konva
// editor renders. Coordinates are design pixels (top-left origin) in
// the preset canvas — see presets.ts. The editor clamps drags inside
// the canvas, so a valid design always fits its preset.
import { getPreset, type PresetId } from "./presets.js";

export type LayerKind = "text" | "rect" | "circle" | "image";

interface LayerBase {
  id: string;
  kind: LayerKind;
  /** Top-left x in design pixels. */
  x: number;
  /** Top-left y in design pixels. */
  y: number;
  width: number;
  height: number;
  rotation?: number;
}

export interface TextLayer extends LayerBase {
  kind: "text";
  text: string;
  fontSize: number;
  fontFamily: string;
  fill: string;
  bold?: boolean;
  align?: "left" | "center" | "right";
}

export interface ShapeLayer extends LayerBase {
  kind: "rect" | "circle";
  fill: string;
  cornerRadius?: number;
}

export interface ImageLayer extends LayerBase {
  kind: "image";
  /** Data URL or https URL of the image. */
  src: string;
  /** Attribution to keep on the image (stock photographer / source). */
  attribution?: string;
}

export type DesignLayer = TextLayer | ShapeLayer | ImageLayer;

export interface Design {
  version: 1;
  id: string;
  name: string;
  preset: PresetId;
  background: string;
  layers: DesignLayer[];
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function newLayerId(prefix = "layer"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createEmptyDesign(preset: PresetId, name = ""): Design {
  const p = getPreset(preset);
  return {
    version: 1,
    id: `design_${Date.now().toString(36)}`,
    name,
    preset,
    background: "#ffffff",
    layers: [],
  };
}

export function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
}

/** Validate a design (or a template). Returns every problem found. */
export function validateDesign(value: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (typeof value !== "object" || value === null) return { ok: false, errors: ["design must be an object"] };
  const d = value as Partial<Design>;
  if (d.version !== 1) errors.push("version must be 1");
  if (typeof d.id !== "string" || !d.id) errors.push("id must be a non-empty string");
  if (typeof d.name !== "string") errors.push("name must be a string");
  let preset: ReturnType<typeof getPreset> | null = null;
  try {
    preset = getPreset(String(d.preset));
  } catch {
    errors.push(`unknown preset: ${String(d.preset)}`);
  }
  if (!isValidHexColor(d.background)) errors.push("background must be a #RRGGBB color");
  if (!Array.isArray(d.layers)) {
    errors.push("layers must be an array");
    return { ok: errors.length === 0, errors };
  }
  const seen = new Set<string>();
  d.layers.forEach((layer, i) => {
    const at = `layers[${i}]`;
    if (typeof layer !== "object" || layer === null) {
      errors.push(`${at} must be an object`);
      return;
    }
    if (typeof layer.id !== "string" || !layer.id) errors.push(`${at}.id must be a non-empty string`);
    else if (seen.has(layer.id)) errors.push(`${at}.id is duplicated: ${layer.id}`);
    else seen.add(layer.id);
    for (const field of ["x", "y", "width", "height"] as const) {
      if (!isFiniteNumber(layer[field])) errors.push(`${at}.${field} must be a finite number`);
    }
    if (isFiniteNumber(layer.width) && layer.width <= 0) errors.push(`${at}.width must be > 0`);
    if (isFiniteNumber(layer.height) && layer.height <= 0) errors.push(`${at}.height must be > 0`);
    if (layer.rotation !== undefined && !isFiniteNumber(layer.rotation)) {
      errors.push(`${at}.rotation must be a finite number`);
    }
    if (preset && isFiniteNumber(layer.x) && isFiniteNumber(layer.y) && isFiniteNumber(layer.width) && isFiniteNumber(layer.height)) {
      if (layer.x < 0 || layer.y < 0 || layer.x + layer.width > preset.width || layer.y + layer.height > preset.height) {
        errors.push(`${at} is outside the ${preset.width}x${preset.height} canvas`);
      }
    }
    if (layer.kind === "text") {
      const t = layer as TextLayer;
      if (typeof t.text !== "string" || !t.text.trim()) errors.push(`${at}.text must be non-empty`);
      if (!isFiniteNumber(t.fontSize) || t.fontSize <= 0) errors.push(`${at}.fontSize must be > 0`);
      if (typeof t.fontFamily !== "string" || !t.fontFamily) errors.push(`${at}.fontFamily must be non-empty`);
      if (!isValidHexColor(t.fill)) errors.push(`${at}.fill must be a #RRGGBB color`);
      if (t.align !== undefined && !["left", "center", "right"].includes(t.align)) {
        errors.push(`${at}.align must be left, center or right`);
      }
    } else if (layer.kind === "rect" || layer.kind === "circle") {
      if (!isValidHexColor((layer as ShapeLayer).fill)) errors.push(`${at}.fill must be a #RRGGBB color`);
    } else if (layer.kind === "image") {
      const src = (layer as ImageLayer).src;
      if (typeof src !== "string" || !(src.startsWith("data:") || src.startsWith("https://"))) {
        errors.push(`${at}.src must be a data: URL or https:// URL`);
      }
    } else {
      errors.push(`${at}.kind is unknown: ${String((layer as { kind?: unknown }).kind)}`);
    }
  });
  return { ok: errors.length === 0, errors };
}

/** Pure layer operations (the editor applies these, then snapshots). */
export function addLayer(design: Design, layer: DesignLayer): Design {
  return { ...design, layers: [...design.layers, layer] };
}

export function removeLayer(design: Design, layerId: string): Design {
  return { ...design, layers: design.layers.filter((l) => l.id !== layerId) };
}

export function updateLayer(design: Design, layerId: string, patch: Partial<DesignLayer>): Design {
  return {
    ...design,
    layers: design.layers.map((l) => (l.id === layerId ? ({ ...l, ...patch } as DesignLayer) : l)),
  };
}

export function moveLayer(design: Design, layerId: string, direction: "up" | "down"): Design {
  const layers = [...design.layers];
  const i = layers.findIndex((l) => l.id === layerId);
  if (i < 0) return design;
  const j = direction === "up" ? i + 1 : i - 1;
  if (j < 0 || j >= layers.length) return design;
  [layers[i], layers[j]] = [layers[j] as DesignLayer, layers[i] as DesignLayer];
  return { ...design, layers };
}

export function duplicateLayer(design: Design, layerId: string): Design {
  const layer = design.layers.find((l) => l.id === layerId);
  if (!layer) return design;
  const copy: DesignLayer = { ...layer, id: newLayerId(layer.kind), x: layer.x + 24, y: layer.y + 24 } as DesignLayer;
  return { ...design, layers: [...design.layers, copy] };
}

/**
 * Resize a design to another preset, scaling every layer (and text
 * size) proportionally. Layers are clamped inside the new canvas.
 */
export function resizeDesign(design: Design, preset: PresetId): Design {
  const from = getPreset(design.preset);
  const to = getPreset(preset);
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const s = Math.min(sx, sy);
  const layers = design.layers.map((layer) => {
    const next = {
      ...layer,
      x: Math.max(0, Math.min(to.width - 1, layer.x * sx)),
      y: Math.max(0, Math.min(to.height - 1, layer.y * sy)),
      width: Math.max(1, Math.min(to.width - layer.x * sx, layer.width * sx)),
      height: Math.max(1, Math.min(to.height - layer.y * sy, layer.height * sy)),
    } as DesignLayer;
    if (next.kind === "text") {
      (next as TextLayer).fontSize = Math.max(8, Math.round((next as TextLayer).fontSize * s));
    }
    return next;
  });
  return { ...design, preset, layers };
}

/**
 * Undo/redo stack over immutable snapshots (design JSON). The editor
 * pushes a snapshot after each completed edit (drag end, transform
 * end, add/remove); dragging itself does not push.
 */
export class HistoryStack<T> {
  private past: T[] = [];
  private future: T[] = [];
  private current: T;
  private readonly max: number;

  constructor(initial: T, max = 50) {
    this.current = initial;
    this.max = max;
  }

  get value(): T {
    return this.current;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  push(next: T): void {
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.past.push(this.current);
    if (this.past.length > this.max) this.past.shift();
    this.current = next;
    this.future = [];
  }

  undo(): T {
    const prev = this.past.pop();
    if (prev === undefined) return this.current;
    this.future.push(this.current);
    this.current = prev;
    return this.current;
  }

  redo(): T {
    const next = this.future.pop();
    if (next === undefined) return this.current;
    this.past.push(this.current);
    this.current = next;
    return this.current;
  }
}
