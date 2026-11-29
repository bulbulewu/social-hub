// Creative Studio editor (Phase 6) — layer-based canvas on Konva /
// react-konva. Text, shapes and images; drag / resize / rotate via
// a Transformer; alignment guides (snap to canvas centre and other
// layers); undo/redo over design snapshots; export PNG/JPG at the
// exact preset pixels; "Attach to Composer" hands the export to the
// Composer through lib/studio.ts.
//
// Konva was chosen over Fabric.js: Fabric 6 pulls in node-canvas as
// an optional dependency whose native install script has no prebuilt
// binary for this Node version and fails the whole `pnpm install`
// (see pnpm-workspace.yaml allowBuilds note). Konva is pure JS.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Circle, Image as KonvaImage, Layer, Line, Rect, Stage, Text, Transformer } from "react-konva";
import type Konva from "konva";
import {
  addLayer,
  BRAND_FONT_CHOICES,
  duplicateLayer,
  exportDimensions,
  fitScale,
  getPreset,
  HistoryStack,
  moveLayer,
  newLayerId,
  PRESET_IDS,
  removeLayer,
  resizeDesign,
  updateLayer,
  type BrandKit,
  type Design,
  type DesignLayer,
  type ExportFormat,
  type PresetId,
} from "@social-hub/media";
import { useSettings } from "../lib/settings";

function useKonvaImage(src: string): HTMLImageElement | null {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    let alive = true;
    const image = new window.Image();
    if (!src.startsWith("data:")) image.crossOrigin = "anonymous";
    image.onload = () => {
      if (alive) setImg(image);
    };
    image.onerror = () => {
      if (alive) setImg(null);
    };
    image.src = src;
    return () => {
      alive = false;
      image.onload = null;
      image.onerror = null;
    };
  }, [src]);
  return img;
}

function DesignImageLayer({
  layer,
  selected,
  onSelect,
  onDragMove,
  onDragEnd,
  onTransformEnd,
  registerNode,
}: {
  layer: Extract<DesignLayer, { kind: "image" }>;
  selected: boolean;
  onSelect: () => void;
  onDragMove: (e: Konva.KonvaEventObject<DragEvent>) => void;
  onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => void;
  onTransformEnd: (e: Konva.KonvaEventObject<Event>) => void;
  registerNode: (id: string, node: Konva.Node | null) => void;
}) {
  const img = useKonvaImage(layer.src);
  if (!img) return null;
  return (
    <KonvaImage
      image={img}
      x={layer.x}
      y={layer.y}
      width={layer.width}
      height={layer.height}
      rotation={layer.rotation ?? 0}
      draggable
      onClick={onSelect}
      onTap={onSelect}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onTransformEnd={onTransformEnd}
      ref={(node) => {
        registerNode(layer.id, node);
      }}
      stroke={selected ? "#2563EB" : undefined}
      strokeWidth={selected ? 2 : 0}
    />
  );
}

export interface StudioExport {
  name: string;
  dataUrl: string;
  size: number;
}

export function StudioEditor({
  design,
  brandKit,
  onDesignChange,
  onExport,
}: {
  design: Design;
  brandKit: BrandKit | null;
  onDesignChange: (d: Design) => void;
  onExport: (item: StudioExport) => void;
}) {
  const { strings } = useSettings();
  const t = strings.studio;
  const preset = getPreset(design.preset);
  const scale = Math.min(fitScale(design.preset, 560, 620), 1);
  const stageRef = useRef<Konva.Stage | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);
  const nodeRefs = useRef(new Map<string, Konva.Node>());
  const historyRef = useRef<HistoryStack<Design> | null>(null);
  const designIdRef = useRef(design.id);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [format, setFormat] = useState<ExportFormat>("png");
  const [guides, setGuides] = useState<{ v?: number; h?: number }>({});
  const [, setHistoryTick] = useState(0);

  // A new design (template / blank / preset switch from outside) resets history.
  if (historyRef.current === null || designIdRef.current !== design.id) {
    historyRef.current = new HistoryStack<Design>(design);
    designIdRef.current = design.id;
  }
  const history = historyRef.current;

  const commit = useCallback(
    (next: Design) => {
      history.push(next);
      setHistoryTick((n) => n + 1);
      onDesignChange(next);
    },
    [history, onDesignChange],
  );

  const undo = useCallback(() => {
    const prev = history.undo();
    setHistoryTick((n) => n + 1);
    onDesignChange(prev);
  }, [history, onDesignChange]);

  const redo = useCallback(() => {
    const next = history.redo();
    setHistoryTick((n) => n + 1);
    onDesignChange(next);
  }, [history, onDesignChange]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // Attach the Transformer to the selected node.
  useEffect(() => {
    const tr = transformerRef.current;
    if (!tr) return;
    const node = selectedId ? nodeRefs.current.get(selectedId) : undefined;
    tr.nodes(node ? [node] : []);
    tr.getLayer()?.batchDraw();
  }, [selectedId, design]);

  const selected = useMemo(
    () => design.layers.find((l) => l.id === selectedId) ?? null,
    [design, selectedId],
  );

  const registerNode = useCallback((id: string, node: Konva.Node | null) => {
    if (node) nodeRefs.current.set(id, node);
    else nodeRefs.current.delete(id);
  }, []);

  /** Snap the dragged node to the canvas centre / other layers' edges. */
  const onDragMove = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      const node = e.target;
      const box = node.getClientRect();
      const threshold = 8;
      const cx = preset.width / 2;
      const cy = preset.height / 2;
      let dx = 0;
      let dy = 0;
      const next: { v?: number; h?: number } = {};
      const nodeCx = box.x + box.width / 2;
      const nodeCy = box.y + box.height / 2;
      if (Math.abs(nodeCx - cx) < threshold) {
        dx = cx - nodeCx;
        next.v = cx;
      }
      if (Math.abs(nodeCy - cy) < threshold) {
        dy = cy - nodeCy;
        next.h = cy;
      }
      for (const other of design.layers) {
        if (other.id === node.id()) continue;
        const ocx = other.x + other.width / 2;
        const ocy = other.y + other.height / 2;
        if (dx === 0 && Math.abs(nodeCx - ocx) < threshold) {
          dx = ocx - nodeCx;
          next.v = ocx;
        }
        if (dy === 0 && Math.abs(nodeCy - ocy) < threshold) {
          dy = ocy - nodeCy;
          next.h = ocy;
        }
      }
      if (dx !== 0 || dy !== 0) node.position({ x: node.x() + dx, y: node.y() + dy });
      setGuides(next);
    },
    [design.layers, preset],
  );

  const finishDrag = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      setGuides({});
      const node = e.target;
      const id = node.id();
      const layer = design.layers.find((l) => l.id === id);
      // Konva circles are centre-anchored; layers store the top-left.
      const x = layer?.kind === "circle" ? node.x() - node.width() / 2 : node.x();
      const y = layer?.kind === "circle" ? node.y() - node.height() / 2 : node.y();
      commit(updateLayer(design, id, { x: Math.round(x), y: Math.round(y) }));
    },
    [commit, design],
  );

  const finishTransform = useCallback(
    (e: Konva.KonvaEventObject<Event>) => {
      const node = e.target;
      const id = node.id();
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);
      const layer = design.layers.find((l) => l.id === id);
      if (!layer) return;
      const width = Math.max(10, Math.round(layer.width * scaleX));
      const height = Math.max(10, Math.round(layer.height * scaleY));
      const x = layer.kind === "circle" ? node.x() - width / 2 : node.x();
      const y = layer.kind === "circle" ? node.y() - height / 2 : node.y();
      commit(
        updateLayer(design, id, {
          x: Math.round(x),
          y: Math.round(y),
          width,
          height,
          rotation: Math.round(node.rotation()),
        }),
      );
    },
    [commit, design],
  );

  const selectProps = {
    onDragMove,
    onDragEnd: finishDrag,
    onTransformEnd: finishTransform,
  };

  const addText = () => {
    const layer: DesignLayer = {
      id: newLayerId("text"),
      kind: "text",
      x: 80,
      y: Math.round(preset.height / 2 - 60),
      width: preset.width - 160,
      height: 120,
      text: t.defaultText,
      fontSize: 64,
      fontFamily: brandKit?.fonts[0] ?? "Noto Sans Bengali",
      fill: brandKit?.colors[0] ?? "#111827",
      bold: true,
      align: "center",
    };
    commit(addLayer(design, layer));
    setSelectedId(layer.id);
  };

  const addShape = (kind: "rect" | "circle") => {
    const layer: DesignLayer = {
      id: newLayerId(kind),
      kind,
      x: Math.round(preset.width / 2 - 150),
      y: Math.round(preset.height / 2 - 100),
      width: 300,
      height: 200,
      fill: brandKit?.colors[1] ?? "#2563EB",
      ...(kind === "rect" ? { cornerRadius: 16 } : {}),
    };
    commit(addLayer(design, layer));
    setSelectedId(layer.id);
  };

  const onImageFile = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const src = String(reader.result ?? "");
      const w = Math.min(600, preset.width - 160);
      const layer: DesignLayer = {
        id: newLayerId("image"),
        kind: "image",
        x: Math.round((preset.width - w) / 2),
        y: Math.round(preset.height / 2 - 150),
        width: w,
        height: 300,
        src,
      };
      commit(addLayer(design, layer));
      setSelectedId(layer.id);
    };
    reader.readAsDataURL(file);
  };

  const doExport = (attach: boolean) => {
    const stage = stageRef.current;
    if (!stage) return;
    const dims = exportDimensions(design.preset, format);
    const dataUrl = stage.toDataURL({
      mimeType: dims.mimeType,
      pixelRatio: 1 / scale,
      ...(format === "jpg" ? { quality: 0.92 } : {}),
    });
    const size = Math.round((dataUrl.length * 3) / 4);
    const name = `${(design.name || "design").replace(/[^\w\-]+/g, "_")}_${dims.width}x${dims.height}.${dims.extension}`;
    if (!attach) {
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = name;
      a.click();
    }
    onExport({ name, dataUrl, size });
  };

  const updateSelected = (patch: Partial<DesignLayer>) => {
    if (!selected) return;
    commit(updateLayer(design, selected.id, patch));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={design.preset}
          onChange={(e) => commit(resizeDesign(design, e.target.value as PresetId))}
          aria-label={t.preset}
          className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
        >
          {PRESET_IDS.map((id) => (
            <option key={id} value={id}>
              {getPreset(id).labelBn} — {getPreset(id).width}×{getPreset(id).height}
            </option>
          ))}
        </select>
        <button type="button" onClick={addText} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600">
          {t.addText}
        </button>
        <button type="button" onClick={() => addShape("rect")} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600">
          {t.addRect}
        </button>
        <button type="button" onClick={() => addShape("circle")} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600">
          {t.addCircle}
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600">
          {t.addImage}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            onImageFile(e.target.files);
            e.target.value = "";
          }}
        />
        <span className="flex-1" />
        <button type="button" onClick={undo} disabled={!history.canUndo} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium disabled:opacity-40 dark:border-slate-600">
          {t.undo}
        </button>
        <button type="button" onClick={redo} disabled={!history.canRedo} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium disabled:opacity-40 dark:border-slate-600">
          {t.redo}
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_240px]">
        <div className="overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-3 dark:border-slate-700 dark:bg-slate-800">
          <Stage
            ref={stageRef}
            width={preset.width * scale}
            height={preset.height * scale}
            scaleX={scale}
            scaleY={scale}
            className="mx-auto block bg-white shadow"
            onMouseDown={(e) => {
              if (e.target === e.target.getStage()) setSelectedId(null);
            }}
            onTouchStart={(e) => {
              if (e.target === e.target.getStage()) setSelectedId(null);
            }}
          >
            <Layer>
              <Rect x={0} y={0} width={preset.width} height={preset.height} fill={design.background} listening={false} />
              {design.layers.map((layer) => {
                const common = {
                  key: layer.id,
                  id: layer.id,
                  draggable: true,
                  onClick: () => setSelectedId(layer.id),
                  onTap: () => setSelectedId(layer.id),
                  ...selectProps,
                  ref: (node: Konva.Node | null) => {
                    registerNode(layer.id, node);
                  },
                };
                if (layer.kind === "text") {
                  return (
                    <Text
                      {...common}
                      x={layer.x}
                      y={layer.y}
                      width={layer.width}
                      height={layer.height}
                      text={layer.text}
                      fontSize={layer.fontSize}
                      fontFamily={layer.fontFamily}
                      fill={layer.fill}
                      fontStyle={layer.bold ? "bold" : "normal"}
                      align={layer.align ?? "left"}
                      rotation={layer.rotation ?? 0}
                    />
                  );
                }
                if (layer.kind === "rect") {
                  return (
                    <Rect
                      {...common}
                      x={layer.x}
                      y={layer.y}
                      width={layer.width}
                      height={layer.height}
                      fill={layer.fill}
                      cornerRadius={layer.cornerRadius ?? 0}
                      rotation={layer.rotation ?? 0}
                    />
                  );
                }
                if (layer.kind === "circle") {
                  return (
                    <Circle
                      {...common}
                      x={layer.x + layer.width / 2}
                      y={layer.y + layer.height / 2}
                      radius={layer.width / 2}
                      fill={layer.fill}
                      rotation={layer.rotation ?? 0}
                    />
                  );
                }
                if (layer.kind === "image") {
                  return (
                    <DesignImageLayer
                      key={layer.id}
                      layer={layer}
                      selected={selectedId === layer.id}
                      onSelect={() => setSelectedId(layer.id)}
                      onDragMove={onDragMove}
                      onDragEnd={finishDrag}
                      onTransformEnd={finishTransform}
                      registerNode={registerNode}
                    />
                  );
                }
                return null;
              })}
              {guides.v !== undefined && (
                <Line points={[guides.v, 0, guides.v, preset.height]} stroke="#2563EB" strokeWidth={1} dash={[6, 4]} listening={false} />
              )}
              {guides.h !== undefined && (
                <Line points={[0, guides.h, preset.width, guides.h]} stroke="#2563EB" strokeWidth={1} dash={[6, 4]} listening={false} />
              )}
              <Transformer
                ref={transformerRef}
                rotateEnabled
                boundBoxFunc={(oldBox, newBox) => {
                  if (newBox.width < 10 || newBox.height < 10) return oldBox;
                  return newBox;
                }}
              />
            </Layer>
          </Stage>
          <p className="mt-2 text-center text-xs text-slate-500 dark:text-slate-400">{t.guidesHint}</p>
        </div>

        <aside className="space-y-4">
          <section className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <h3 className="mb-2 text-sm font-medium">{t.layers}</h3>
            {design.layers.length === 0 ? (
              <p className="text-xs text-slate-500">{t.noLayers}</p>
            ) : (
              <ul className="space-y-1">
                {[...design.layers].reverse().map((layer) => (
                  <li key={layer.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(layer.id)}
                      className={`w-full truncate rounded-lg border px-2 py-1.5 text-left text-xs ${
                        selectedId === layer.id
                          ? "border-blue-600 bg-blue-50 dark:bg-blue-950"
                          : "border-slate-200 dark:border-slate-700"
                      }`}
                    >
                      {layer.kind === "text"
                        ? `T · ${(layer.text ?? "").slice(0, 24) || t.layerText}`
                        : layer.kind === "image"
                          ? `🖼️ · ${t.layerImage}`
                          : layer.kind === "circle"
                            ? `● · ${t.layerCircle}`
                            : `■ · ${t.layerRect}`}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {selected && (
              <div className="mt-3 flex flex-wrap gap-1">
                <button type="button" onClick={() => commit(moveLayer(design, selected.id, "up"))} className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-600">
                  {t.bringForward}
                </button>
                <button type="button" onClick={() => commit(moveLayer(design, selected.id, "down"))} className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-600">
                  {t.sendBackward}
                </button>
                <button type="button" onClick={() => commit(duplicateLayer(design, selected.id))} className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-600">
                  {t.duplicate}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    commit(removeLayer(design, selected.id));
                    setSelectedId(null);
                  }}
                  className="rounded border border-red-300 px-2 py-1 text-xs text-red-600 dark:border-red-800"
                >
                  {t.deleteLayer}
                </button>
              </div>
            )}
          </section>

          {selected?.kind === "text" && (
            <section className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <h3 className="text-sm font-medium">{t.layerText}</h3>
              <textarea
                value={selected.text}
                onChange={(e) => updateSelected({ text: e.target.value })}
                rows={3}
                className="w-full rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-800"
              />
              <label className="block text-xs">
                {t.fontSize}
                <input
                  type="number"
                  min={12}
                  max={300}
                  value={selected.fontSize}
                  onChange={(e) => updateSelected({ fontSize: Number(e.target.value) || 12 })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-800"
                />
              </label>
              <label className="block text-xs">
                {t.fill}
                <input
                  type="color"
                  value={selected.fill}
                  onChange={(e) => updateSelected({ fill: e.target.value })}
                  className="mt-1 block h-8 w-full cursor-pointer rounded border border-slate-300 dark:border-slate-600"
                />
              </label>
              <label className="block text-xs">
                {t.fontFamily}
                <select
                  value={selected.fontFamily}
                  onChange={(e) => updateSelected({ fontFamily: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-800"
                >
                  {[...new Set([...(brandKit?.fonts ?? []), ...BRAND_FONT_CHOICES])].map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
            </section>
          )}

          {selected && selected.kind !== "text" && (
            <section className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <h3 className="text-sm font-medium">{t.fill}</h3>
              {(selected.kind === "rect" || selected.kind === "circle") && (
                <input
                  type="color"
                  value={selected.fill}
                  onChange={(e) => updateSelected({ fill: e.target.value })}
                  className="block h-8 w-full cursor-pointer rounded border border-slate-300 dark:border-slate-600"
                />
              )}
              {selected.kind === "image" && selected.attribution && (
                <p className="text-xs text-slate-500">📷 {selected.attribution}</p>
              )}
            </section>
          )}

          <section className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <h3 className="text-sm font-medium">{t.exportTitle}</h3>
            <div className="flex gap-2">
              {(["png", "jpg"] as ExportFormat[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFormat(f)}
                  aria-pressed={format === f}
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${
                    format === f ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 dark:border-slate-600"
                  }`}
                >
                  {f.toUpperCase()}
                </button>
              ))}
              <span className="self-center text-xs text-slate-500">
                {preset.width}×{preset.height}
              </span>
            </div>
            <button
              type="button"
              onClick={() => doExport(false)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium dark:border-slate-600"
            >
              {t.download}
            </button>
            <button
              type="button"
              onClick={() => doExport(true)}
              className="w-full rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              {t.attachToComposer}
            </button>
            <p className="text-xs text-slate-500 dark:text-slate-400">{t.attachHint}</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
