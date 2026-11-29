// Video Studio page (Phase 7): Reels/Shorts templates, timeline
// editor, estimated captions, browser-voice voiceover preview,
// FFmpeg.wasm MP4 export (lazy-loaded, in-browser only) and the
// BYOK avatar stub. Nothing is faked: captions are labelled
// "estimated", and avatar generation is unavailable until a real
// provider adapter is wired (see packages/media/src/avatar.ts).
import { useEffect, useMemo, useRef, useState } from "react";
import {
  addScene,
  AvatarError,
  ByokAvatarProvider,
  createEmptyTimeline,
  EncryptedKeyStore,
  estimateCaptions,
  estimateSpeechDurationSeconds,
  exportSlideshowVideo,
  listVideoTemplates,
  loadVideoEngine,
  loadVideoTemplate,
  moveScene,
  newVideoId,
  removeScene,
  speakPreview,
  stopPreview,
  timelineDuration,
  updateScene,
  validateTimeline,
  videoDimensions,
  type KeyValueStorage,
  type SpeechSynthesisLike,
  type TtsVoice,
  type VideoAspect,
  type VideoScene,
  type VideoTimeline,
} from "@social-hub/media";
import { newId } from "../lib/demo";
import { useSettings } from "../lib/settings";
import { saveStudioExport } from "../lib/studio";
import type { PageId } from "../lib/pages";

const DEMO_VIDEO_BUDGET_BYTES = 2 * 1024 * 1024;

const browserStorage: KeyValueStorage = {
  getItem: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      // Storage unavailable — the avatar key will not persist.
    }
  },
  removeItem: (k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      // Ignore.
    }
  },
};

/** Adapt the browser speechSynthesis API to the media package's
 *  narrow SpeechSynthesisLike shape (so it stays unit-testable). */
function browserSynth(): SpeechSynthesisLike | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const synth = window.speechSynthesis;
  return {
    getVoices: () =>
      synth.getVoices().map((v) => ({ name: v.name, lang: v.lang, isDefault: v.default })),
    speak: ({ text, lang, rate, voice }) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang;
      u.rate = rate;
      if (voice) {
        const match = synth.getVoices().find((v) => v.name === voice.name);
        if (match) u.voice = match;
      }
      synth.speak(u);
    },
    cancel: () => synth.cancel(),
    get speaking() {
      return synth.speaking;
    },
  };
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [text];
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load scene image."));
    img.src = src;
  });
}

/** Render one scene slide to a PNG data URL on a 2D canvas. */
async function renderSceneToPng(scene: VideoScene, width: number, height: number): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser.");
  ctx.fillStyle = scene.background;
  ctx.fillRect(0, 0, width, height);
  if (scene.imageSrc) {
    try {
      const img = await loadImage(scene.imageSrc);
      // Cover-fit the image, then darken it so the text stays readable.
      const scale = Math.max(width / img.width, height / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (width - dw) / 2, (height - dh) / 2, dw, dh);
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      ctx.fillRect(0, 0, width, height);
    } catch {
      // Image failed — the solid background still renders.
    }
  }
  const baseFont = Math.max(28, Math.round(height * 0.055));
  ctx.fillStyle = scene.textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${baseFont}px "Noto Sans Bengali", sans-serif`;
  const lines = wrapText(ctx, scene.text, width * 0.86);
  const lineHeight = baseFont * 1.3;
  let y = height * 0.42 - ((lines.length - 1) * lineHeight) / 2;
  for (const line of lines) {
    ctx.fillText(line, width / 2, y);
    y += lineHeight;
  }
  if (scene.subtext?.trim()) {
    ctx.font = `400 ${Math.round(baseFont * 0.55)}px "Noto Sans Bengali", sans-serif`;
    ctx.fillText(scene.subtext, width / 2, y + baseFont * 0.4);
  }
  return canvas.toDataURL("image/png");
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read the exported video."));
    reader.readAsDataURL(blob);
  });
}

type EngineStatus = "idle" | "loading" | "ready" | "error";
type ExportStatus = "idle" | "rendering" | "exporting" | "done" | "error";

export function VideoPage({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const { strings, lang } = useSettings();
  const t = strings.video;
  const [timeline, setTimeline] = useState<VideoTimeline | null>(null);
  const [notice, setNotice] = useState("");
  const [engineStatus, setEngineStatus] = useState<EngineStatus>("idle");
  const [engineProgress, setEngineProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState<ExportStatus>("idle");
  const [exportProgress, setExportProgress] = useState(0);
  const [exported, setExported] = useState<{ url: string; size: number; name: string } | null>(null);
  const engineRef = useRef<Awaited<ReturnType<typeof loadVideoEngine>> | null>(null);

  // Voiceover (browser voices).
  const [voices, setVoices] = useState<TtsVoice[]>([]);
  const [voiceName, setVoiceName] = useState("");
  const [voiceRate, setVoiceRate] = useState(1);
  const [voicePlaying, setVoicePlaying] = useState(false);

  // Optional audio files for the export mix.
  const [musicFile, setMusicFile] = useState<File | null>(null);
  const [voiceoverFile, setVoiceoverFile] = useState<File | null>(null);

  // Avatar (BYOK stub).
  const avatarProvider = useMemo(
    () => new ByokAvatarProvider(new EncryptedKeyStore(browserStorage, "sh_avatar_key_v1")),
    [],
  );
  const [avatarKeyInput, setAvatarKeyInput] = useState("");
  const [hasAvatarKey, setHasAvatarKey] = useState(false);
  const [avatarStatus, setAvatarStatus] = useState("");

  useEffect(() => {
    const synth = browserSynth();
    if (!synth) return;
    const refresh = () => setVoices(synth.getVoices());
    refresh();
    window.speechSynthesis?.addEventListener("voiceschanged", refresh);
    return () => window.speechSynthesis?.removeEventListener("voiceschanged", refresh);
  }, []);

  useEffect(() => {
    let alive = true;
    void avatarProvider.status().then((s) => {
      if (!alive) return;
      setHasAvatarKey(s !== "not_configured");
      setAvatarStatus(s);
    });
    return () => {
      alive = false;
    };
  }, [avatarProvider]);

  const totalSeconds = timeline ? timelineDuration(timeline) : 0;
  const captionPreview = timeline
    ? estimateCaptions(timeline.script, { durationSeconds: Math.max(1, totalSeconds) })
    : [];

  const startNew = () => {
    setTimeline(createEmptyTimeline("9:16", lang === "bn" ? "নতুন ভিডিও" : "New video"));
    setExported(null);
    setNotice("");
  };

  const addNewScene = () => {
    if (!timeline) return;
    const scene: VideoScene = {
      id: newVideoId("scene"),
      text: lang === "bn" ? "নতুন সিন" : "New scene",
      background: "#1E3A8A",
      textColor: "#FFFFFF",
      durationSeconds: 10,
    };
    setTimeline(addScene(timeline, scene));
  };

  const playVoiceover = () => {
    if (!timeline?.script.trim()) return;
    const synth = browserSynth();
    const used = speakPreview(timeline.script, synth, {
      lang: lang === "bn" ? "bn-BD" : "en-US",
      voiceName: voiceName || undefined,
      rate: voiceRate,
    });
    setVoicePlaying(used !== null);
    if (!used) setNotice(t.noVoices);
  };

  const stopVoiceover = () => {
    stopPreview(browserSynth());
    setVoicePlaying(false);
  };

  const runExport = async () => {
    if (!timeline || timeline.scenes.length === 0) return;
    const check = validateTimeline(timeline);
    if (!check.ok) {
      setNotice(check.errors[0] ?? t.exportError);
      return;
    }
    setExportStatus("rendering");
    setExportProgress(0);
    setNotice("");
    setExported(null);
    try {
      if (!engineRef.current) {
        setEngineStatus("loading");
        try {
          engineRef.current = await loadVideoEngine((r) => setEngineProgress(r));
        } catch {
          setEngineStatus("error");
          setExportStatus("error");
          setNotice(t.engineError);
          return;
        }
        setEngineStatus("ready");
      }
      const dims = videoDimensions(timeline.aspect);
      const slides: string[] = [];
      for (const scene of timeline.scenes) {
        slides.push(await renderSceneToPng(scene, dims.width, dims.height));
      }
      setExportStatus("exporting");
      const audioFiles: { file: string; data: Uint8Array; volume?: number }[] = [];
      if (musicFile) {
        audioFiles.push({
          file: musicFile.name.replace(/\s+/g, "_"),
          data: new Uint8Array(await musicFile.arrayBuffer()),
          volume: 0.3,
        });
      }
      if (voiceoverFile) {
        audioFiles.push({
          file: voiceoverFile.name.replace(/\s+/g, "_"),
          data: new Uint8Array(await voiceoverFile.arrayBuffer()),
          volume: 1,
        });
      }
      const res = await exportSlideshowVideo(engineRef.current, {
        timeline,
        slideDataUrls: slides,
        audioFiles,
        onProgress: (r) => setExportProgress(r),
      });
      const name = `${timeline.name.trim() || "social-hub-video"}.mp4`;
      setExported({ url: URL.createObjectURL(res.blob), size: res.blob.size, name });
      setExportStatus("done");
      setNotice(t.exportDone);
    } catch {
      setExportStatus("error");
      setNotice(t.exportError);
    }
  };

  const attachExported = async () => {
    if (!exported || !timeline) return;
    if (exported.size > DEMO_VIDEO_BUDGET_BYTES) {
      setNotice(t.attachTooBig);
      return;
    }
    try {
      const res = await fetch(exported.url);
      const blob = await res.blob();
      const dataUrl = await blobToDataUrl(blob);
      saveStudioExport({
        id: newId("video"),
        name: exported.name,
        kind: "video",
        size: exported.size,
        dataUrl,
        createdAt: new Date().toISOString(),
      });
      setNotice(t.attached);
      onNavigate?.("composer");
    } catch {
      setNotice(t.attachTooBig);
    }
  };

  const saveAvatarKey = async () => {
    if (!avatarKeyInput.trim()) return;
    try {
      await avatarProvider.configure(avatarKeyInput.trim());
      setAvatarKeyInput("");
      setHasAvatarKey(true);
      setAvatarStatus("not_connected");
      setNotice(t.avatarKeySaved);
    } catch (e) {
      if (e instanceof AvatarError) setNotice(t.avatarNoKeyBody);
    }
  };

  const clearAvatarKey = async () => {
    await avatarProvider.clearKey();
    setHasAvatarKey(false);
    setAvatarStatus("not_configured");
  };

  const tryAvatarGenerate = async () => {
    try {
      await avatarProvider.generate({ script: timeline?.script ?? "", language: lang === "bn" ? "bn-BD" : "en-US" });
    } catch (e) {
      // The stub always refuses — honestly, never a fake video.
      if (e instanceof AvatarError) setNotice(t.avatarUnavailable);
      else setNotice(t.avatarUnavailable);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{t.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.subtitle}</p>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t.engineNote}</p>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-green-300 bg-green-50 px-4 py-2 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200">
          {notice}
        </p>
      )}

      {!timeline ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.templates}</h2>
            <button
              type="button"
              onClick={startNew}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
            >
              {t.newVideo}
            </button>
          </div>
          <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">{t.templatesHint}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {listVideoTemplates().map((meta) => (
              <button
                key={meta.id}
                type="button"
                onClick={() => {
                  setTimeline(loadVideoTemplate(meta.id));
                  setExported(null);
                  setNotice("");
                }}
                className="overflow-hidden rounded-xl border border-slate-200 text-left hover:border-blue-500 dark:border-slate-700"
              >
                <span className="block bg-slate-800 px-3 py-6 text-center text-sm font-bold text-white">
                  {meta.hook}
                </span>
                <span className="block px-3 py-2">
                  <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">
                    {lang === "bn" ? meta.name : meta.nameEn}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {meta.aspect} · {meta.durationSeconds} {t.seconds}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <>
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {timeline.name || t.newVideo} · {totalSeconds} {t.seconds}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setTimeline(null);
                  setExported(null);
                }}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
              >
                {t.backToTemplates}
              </button>
            </div>

            <label className="mb-1 block text-sm font-medium">
              {t.aspect}
              <select
                value={timeline.aspect}
                onChange={(e) =>
                  setTimeline({ ...timeline, aspect: e.target.value as VideoAspect })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 sm:w-64"
              >
                <option value="9:16">{t.aspect916}</option>
                <option value="1:1">{t.aspect11}</option>
                <option value="16:9">{t.aspect169}</option>
              </select>
            </label>

            <h3 className="mt-4 text-sm font-medium">{t.scenes}</h3>
            <div className="mt-2 space-y-3">
              {timeline.scenes.map((scene, i) => (
                <div key={scene.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-medium">
                      {t.scene} {i + 1}
                    </span>
                    <span className="flex gap-1">
                      <button
                        type="button"
                        disabled={i === 0}
                        onClick={() => setTimeline(moveScene(timeline, scene.id, "up"))}
                        className="rounded border border-slate-300 px-2 py-0.5 text-xs disabled:opacity-40 dark:border-slate-600"
                      >
                        {t.moveUp}
                      </button>
                      <button
                        type="button"
                        disabled={i === timeline.scenes.length - 1}
                        onClick={() => setTimeline(moveScene(timeline, scene.id, "down"))}
                        className="rounded border border-slate-300 px-2 py-0.5 text-xs disabled:opacity-40 dark:border-slate-600"
                      >
                        {t.moveDown}
                      </button>
                      <button
                        type="button"
                        disabled={timeline.scenes.length <= 1}
                        onClick={() => setTimeline(removeScene(timeline, scene.id))}
                        className="rounded border border-slate-300 px-2 py-0.5 text-xs text-red-600 disabled:opacity-40 dark:border-slate-600"
                      >
                        {t.removeScene}
                      </button>
                    </span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                    <label className="text-xs text-slate-500">
                      {t.sceneText}
                      <input
                        value={scene.text}
                        onChange={(e) => setTimeline(updateScene(timeline, scene.id, { text: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
                      />
                    </label>
                    <label className="text-xs text-slate-500">
                      {t.sceneSubtext}
                      <input
                        value={scene.subtext ?? ""}
                        onChange={(e) => setTimeline(updateScene(timeline, scene.id, { subtext: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
                      />
                    </label>
                    <label className="text-xs text-slate-500">
                      {t.sceneDuration}
                      <input
                        type="number"
                        min={1}
                        max={30}
                        value={scene.durationSeconds}
                        onChange={(e) =>
                          setTimeline(
                            updateScene(timeline, scene.id, {
                              durationSeconds: Math.min(30, Math.max(1, Number(e.target.value) || 1)),
                            }),
                          )
                        }
                        className="mt-1 w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
                      />
                    </label>
                  </div>
                  <label className="mt-2 flex items-center gap-2 text-xs text-slate-500">
                    <input
                      type="color"
                      value={scene.background}
                      onChange={(e) => setTimeline(updateScene(timeline, scene.id, { background: e.target.value }))}
                      className="h-8 w-12 cursor-pointer rounded border border-slate-300 dark:border-slate-600"
                    />
                    {scene.background}
                  </label>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={addNewScene}
              className="mt-3 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
            >
              {t.addScene}
            </button>
            <p className="mt-2 text-sm text-slate-500">
              {t.totalDuration}: {totalSeconds} {t.seconds}
            </p>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.script}</h2>
            <textarea
              value={timeline.script}
              onChange={(e) => setTimeline({ ...timeline, script: e.target.value })}
              placeholder={t.scriptPlaceholder}
              rows={3}
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
            />
            <p className="mt-1 text-xs text-slate-500">
              ≈ {estimateSpeechDurationSeconds(timeline.script)} {t.seconds}
            </p>

            <div className="mt-4">
              <h3 className="text-sm font-medium">{t.captions}</h3>
              <label className="mt-1 flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={timeline.captionsEnabled}
                  onChange={(e) => setTimeline({ ...timeline, captionsEnabled: e.target.checked })}
                />
                {t.captionsOn}
              </label>
              {timeline.captionsEnabled && (
                <>
                  <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t.captionsEstimated}</p>
                  {captionPreview.length > 0 && (
                    <div className="mt-2 rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-800">
                      <p className="mb-1 font-medium">{t.captionsPreview}</p>
                      {captionPreview.slice(0, 6).map((c) => (
                        <p key={c.index}>
                          {c.startSeconds.toFixed(1)}s – {c.endSeconds.toFixed(1)}s: {c.text}
                        </p>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="mt-4">
              <h3 className="text-sm font-medium">{t.voiceover}</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.voiceoverNote}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                  aria-label={t.voice}
                  className="rounded-lg border border-slate-300 px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
                >
                  <option value="">{t.voiceDefault}</option>
                  {voices.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name} ({v.lang})
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-2 text-sm">
                  {t.voiceoverRate}
                  <input
                    type="range"
                    min={0.5}
                    max={2}
                    step={0.1}
                    value={voiceRate}
                    onChange={(e) => setVoiceRate(Number(e.target.value))}
                  />
                  {voiceRate.toFixed(1)}×
                </label>
                {voicePlaying ? (
                  <button
                    type="button"
                    onClick={stopVoiceover}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium dark:border-slate-600"
                  >
                    {t.stopVoiceover}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={playVoiceover}
                    disabled={!timeline.script.trim() || voices.length === 0}
                    className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {t.playVoiceover}
                  </button>
                )}
              </div>
              {voices.length === 0 && <p className="mt-1 text-xs text-slate-500">{t.noVoices}</p>}
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <h3 className="text-sm font-medium">{t.music}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{t.musicNote}</p>
                <div className="mt-2 flex items-center gap-2">
                  <label className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600">
                    {t.musicUpload}
                    <input
                      type="file"
                      accept="audio/*"
                      className="hidden"
                      onChange={(e) => setMusicFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  {musicFile && (
                    <>
                      <span className="text-xs text-slate-500">{musicFile.name}</span>
                      <button type="button" onClick={() => setMusicFile(null)} className="text-xs text-red-600 underline">
                        {t.musicRemove}
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div>
                <h3 className="text-sm font-medium">{t.voiceoverAudio}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{t.voiceoverAudioNote}</p>
                <div className="mt-2 flex items-center gap-2">
                  <label className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600">
                    {t.voiceoverAudioUpload}
                    <input
                      type="file"
                      accept="audio/*"
                      className="hidden"
                      onChange={(e) => setVoiceoverFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  {voiceoverFile && (
                    <>
                      <span className="text-xs text-slate-500">{voiceoverFile.name}</span>
                      <button
                        type="button"
                        onClick={() => setVoiceoverFile(null)}
                        className="text-xs text-red-600 underline"
                      >
                        {t.voiceoverAudioRemove}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.exportTitle}</h2>
            {engineStatus === "loading" && (
              <p className="mt-1 text-sm text-slate-500">
                {t.engineLoading} {Math.round(engineProgress * 100)}%
              </p>
            )}
            {engineStatus === "error" && <p className="mt-1 text-sm text-red-600">{t.engineError}</p>}
            {(exportStatus === "rendering" || exportStatus === "exporting") && (
              <p className="mt-1 text-sm text-slate-500">
                {t.exporting} {exportStatus === "exporting" ? `${Math.round(exportProgress * 100)}%` : ""}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void runExport()}
                disabled={exportStatus === "rendering" || exportStatus === "exporting"}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {exportStatus === "rendering" || exportStatus === "exporting" ? t.exporting : t.exportMp4}
              </button>
              {exported && (
                <>
                  <a
                    href={exported.url}
                    download={exported.name}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600"
                  >
                    {t.download} ({(exported.size / 1024 / 1024).toFixed(1)} MB)
                  </a>
                  <button
                    type="button"
                    onClick={() => void attachExported()}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600"
                  >
                    {t.attachToComposer}
                  </button>
                </>
              )}
            </div>
            {exported && (
              <video src={exported.url} controls className="mt-3 max-h-96 w-full rounded-xl bg-black" />
            )}
          </section>
        </>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.avatarTitle}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.avatarSubtitle}</p>
        {!hasAvatarKey ? (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            <strong>{t.avatarNoKeyTitle}</strong>
            <p className="mt-1">{t.avatarNoKeyBody}</p>
          </div>
        ) : (
          <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            {avatarStatus === "not_connected" ? t.avatarNotConnected : t.avatarKeySaved}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {hasAvatarKey ? (
            <>
              <span className="text-sm text-green-700 dark:text-green-300">{t.keySet}</span>
              <button type="button" onClick={() => void clearAvatarKey()} className="text-xs text-red-600 underline">
                {t.removeKey}
              </button>
            </>
          ) : (
            <>
              <input
                value={avatarKeyInput}
                onChange={(e) => setAvatarKeyInput(e.target.value)}
                placeholder={t.keyPlaceholder}
                aria-label={t.keyLabel}
                type="password"
                className="min-w-56 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
              />
              <button
                type="button"
                onClick={() => void saveAvatarKey()}
                disabled={!avatarKeyInput.trim()}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-slate-600"
              >
                {t.saveKey}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void tryAvatarGenerate()}
            className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {t.generateAvatar}
          </button>
        </div>
      </section>
    </div>
  );
}
