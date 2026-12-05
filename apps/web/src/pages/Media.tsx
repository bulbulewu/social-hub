// Media / Creative Studio page (Phase 6): template gallery, Konva
// layer editor, Brand Kit, stock search (BYOK Unsplash/Pexels) and
// AI image generation — free by default with Pollinations (no key),
// or with the user's own Gemini key (paid image API). With no stock
// key the search shows clearly-labelled demo placeholders and never
// calls a provider; with no Gemini key the Gemini image option shows
// a setup card and never fakes an image.
import { useEffect, useMemo, useState } from "react";
import {
  addLayer,
  BRAND_FONT_CHOICES,
  BrandKitStore,
  createEmptyDesign,
  demoStockPhotos,
  EncryptedKeyStore,
  getPreset,
  IMAGE_ASPECT_RATIOS,
  imagePromptForRatio,
  isImageAspectRatio,
  isLayoutPlatformId,
  LAYOUT_PLATFORM_IDS,
  layoutCandidatesFor,
  listTemplates,
  loadTemplate,
  mergeLayoutSuggestions,
  newLayerId,
  presetLayoutSuggestions,
  resizeDesign,
  searchStockPhotos,
  StockError,
  TEMPLATES,
  validateBrandKit,
  type BrandKit,
  type Design,
  type DesignLayer,
  type KeyValueStorage,
  type LayoutPlatformId,
  type LayoutRuleId,
  type LayoutSuggestion,
  type StockPhoto,
  type StockProviderId,
} from "@social-hub/media";
import {
  fetchPollinationsHttp,
  generatePollinationsImage,
  GeminiError,
  PollinationsError,
  type ImageAspectRatio,
} from "@social-hub/ai";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import { useAi } from "../lib/ai";
import { newId } from "../lib/demo";
import { dataUrlByteSize, loadLibraryImages, removeLibraryImage, saveLibraryImage, type LibraryImage } from "../lib/mediaLibrary";
import { copyTextToClipboard } from "../lib/clipboard";
import { GOOGLE_FLOW_URL } from "../lib/flow";
import { DEFAULT_IMAGE_PROVIDER, imageProviderNeedsKey } from "../lib/imageProvider";
import { pollinationsUsageRecorder, usageStorage } from "../lib/usage";
import { saveStudioExport } from "../lib/studio";
import { StudioEditor, type StudioExport } from "../components/StudioEditor";
import type { PageId } from "../lib/pages";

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
      // Storage unavailable — Brand Kit / keys will not persist.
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

const STOCK_KEY_URLS: Record<StockProviderId, string> = {
  unsplash: "https://unsplash.com/developers",
  pexels: "https://www.pexels.com/api/",
};

export function MediaPage({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const { strings, lang } = useSettings();
  const t = strings.studio;
  const { currentWorkspace } = useAuth();
  const { client, hasKey: hasGeminiKey } = useAi();
  const workspaceId = currentWorkspace?.id ?? "default";

  const brandStore = useMemo(() => new BrandKitStore(browserStorage), []);
  const stockStores = useMemo(
    () => ({
      unsplash: new EncryptedKeyStore(browserStorage, "sh_stock_key_unsplash_v1"),
      pexels: new EncryptedKeyStore(browserStorage, "sh_stock_key_pexels_v1"),
    }),
    [],
  );

  const [design, setDesign] = useState<Design | null>(null);
  const [notice, setNotice] = useState("");
  const [brandKit, setBrandKit] = useState<BrandKit>(() => brandStore.load(workspaceId));
  const [stockProvider, setStockProvider] = useState<StockProviderId>("unsplash");
  const [stockQuery, setStockQuery] = useState("");
  const [stockKeyInput, setStockKeyInput] = useState("");
  const [hasStockKey, setHasStockKey] = useState(false);
  const [stockResults, setStockResults] = useState<StockPhoto[]>([]);
  const [stockSource, setStockSource] = useState<"demo" | StockProviderId | null>(null);
  const [stockBusy, setStockBusy] = useState(false);
  const [imagePrompt, setImagePrompt] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [imageAspect, setImageAspect] = useState<ImageAspectRatio>("3:4");
  // Pollinations is the default: free with no key. Gemini is the
  // paid-API alternative ($0.039/image) for users who prefer it.
  const [imageProvider, setImageProvider] = useState<"pollinations" | "gemini">(DEFAULT_IMAGE_PROVIDER);
  const [generatedImage, setGeneratedImage] = useState<{
    dataUrl: string;
    mimeType: string;
    prompt: string;
    aspectRatio: ImageAspectRatio;
    provider: "pollinations" | "gemini";
  } | null>(null);
  const [library, setLibrary] = useState<LibraryImage[]>(() => loadLibraryImages(browserStorage, workspaceId));

  // Phase 11: layout suggestions — platform + content in, 2–4 ranked
  // layouts out. Preset suggestions work with no key; Gemini ideas are
  // merged in front when the user's key is set.
  const [layoutPlatform, setLayoutPlatform] = useState<LayoutPlatformId>("instagram");
  const [layoutText, setLayoutText] = useState("");
  const [layoutHasImage, setLayoutHasImage] = useState(false);
  const [layoutSuggestions, setLayoutSuggestions] = useState<LayoutSuggestion[] | null>(null);
  const [layoutBusy, setLayoutBusy] = useState(false);

  // Content of the open design, used when the text field is empty.
  const designText = useMemo(
    () =>
      design?.layers.find((l): l is Extract<DesignLayer, { kind: "text" }> => l.kind === "text")?.text ?? "",
    [design],
  );
  const designHasImage = useMemo(() => design?.layers.some((l) => l.kind === "image") ?? false, [design]);

  const runLayoutSuggestions = async () => {
    const content = {
      text: layoutText.trim() || designText,
      hasImage: layoutHasImage || designHasImage,
    };
    const preset = presetLayoutSuggestions(layoutPlatform, content);
    setLayoutSuggestions(preset);
    setNotice("");
    if (!hasGeminiKey) return;
    setLayoutBusy(true);
    try {
      const ideas = await client.suggestLayouts({
        platform: layoutPlatform,
        presets: layoutCandidatesFor(layoutPlatform),
        text: content.text || undefined,
        hasImage: content.hasImage,
        language: lang,
      });
      setLayoutSuggestions(mergeLayoutSuggestions(preset, ideas));
    } catch {
      // Gemini failed (quota/auth/network) — preset suggestions stay.
      setNotice(t.layoutError);
    } finally {
      setLayoutBusy(false);
    }
  };

  const applyLayout = (suggestion: LayoutSuggestion) => {
    if (design) {
      setDesign(resizeDesign(design, suggestion.preset));
    } else {
      setDesign(createEmptyDesign(suggestion.preset, t.newDesign));
    }
    setNotice(t.layoutApplied);
  };

  // Reload the Brand Kit + library when the workspace changes.
  useEffect(() => {
    setBrandKit(brandStore.load(workspaceId));
    setLibrary(loadLibraryImages(browserStorage, workspaceId));
  }, [brandStore, workspaceId]);

  // Check whether a stock key is saved for the chosen provider.
  useEffect(() => {
    let alive = true;
    void stockStores[stockProvider].hasKey().then((has) => {
      if (alive) setHasStockKey(has);
    });
    return () => {
      alive = false;
    };
  }, [stockProvider, stockStores]);

  const addImageToDesign = (src: string, attribution?: string) => {
    const base = design ?? createEmptyDesign("ig-post", lang === "bn" ? "নতুন ডিজাইন" : "New design");
    const preset = getPreset(base.preset);
    const w = Math.min(600, preset.width - 160);
    const layer: DesignLayer = {
      id: newLayerId("image"),
      kind: "image",
      x: Math.round((preset.width - w) / 2),
      y: Math.round(preset.height / 2 - 150),
      width: w,
      height: 300,
      src,
      attribution,
    };
    setDesign(addLayer(base, layer));
    setNotice(t.addedToDesign);
  };

  const onExport = (item: StudioExport) => {
    saveStudioExport({
      id: newId("media"),
      name: item.name,
      kind: "image",
      size: item.size,
      dataUrl: item.dataUrl,
      createdAt: new Date().toISOString(),
    });
    setNotice(t.attached);
    onNavigate?.("composer");
  };

  const saveBrandKit = () => {
    if (!validateBrandKit(brandKit).ok) return;
    brandStore.save(brandKit);
    setNotice(t.saved);
  };

  const onLogoFile = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setBrandKit((prev) => ({ ...prev, logoDataUrl: String(reader.result ?? "") }));
    reader.readAsDataURL(file);
  };

  const saveStockKey = async () => {
    if (!stockKeyInput.trim()) return;
    await stockStores[stockProvider].saveKey(stockKeyInput.trim());
    setStockKeyInput("");
    setHasStockKey(true);
    setNotice(t.keySaved);
  };

  const clearStockKey = () => {
    stockStores[stockProvider].clearKey();
    setHasStockKey(false);
    setStockResults([]);
    setStockSource(null);
  };

  const runStockSearch = async () => {
    if (!stockQuery.trim()) return;
    setStockBusy(true);
    setNotice("");
    try {
      if (!hasStockKey) {
        // No key — demo placeholders only, no provider call at all.
        setStockResults(demoStockPhotos(stockQuery));
        setStockSource("demo");
        return;
      }
      const apiKey = await stockStores[stockProvider].getKey();
      const res = await searchStockPhotos({
        provider: stockProvider,
        query: stockQuery,
        apiKey,
        fetchFn: async (url, init) => {
          const r = await fetch(url, { headers: init.headers });
          return { ok: r.ok, status: r.status, json: () => r.json() as Promise<unknown> };
        },
      });
      setStockResults(res.photos);
      setStockSource(res.source);
    } catch (e) {
      if (e instanceof StockError) {
        setNotice(
          e.kind === "auth"
            ? t.stockAuthError
            : e.kind === "quota"
              ? t.stockQuotaError
              : e.kind === "network"
                ? t.stockNetworkError
                : t.stockServerError,
        );
      } else {
        setNotice(t.stockServerError);
      }
    } finally {
      setStockBusy(false);
    }
  };

  const runImageGen = async () => {
    if (!imagePrompt.trim()) return;
    if (imageProviderNeedsKey(imageProvider, hasGeminiKey)) return;
    setImageBusy(true);
    setNotice("");
    try {
      if (imageProvider === "pollinations") {
        // Free, no key — the anonymous Pollinations endpoint.
        // Phase 11: a successful generation is counted once, locally,
        // against the current workspace (see lib/usage.ts).
        const res = await generatePollinationsImage(imagePromptForRatio(imageAspect, imagePrompt), {
          aspectRatio: imageAspect,
          fetchFn: fetchPollinationsHttp,
          onCall: pollinationsUsageRecorder(usageStorage(), () => currentWorkspace?.id ?? null),
        });
        setGeneratedImage({
          dataUrl: res.dataUrl,
          mimeType: res.mimeType,
          prompt: imagePrompt.trim(),
          aspectRatio: imageAspect,
          provider: "pollinations",
        });
      } else {
        const res = await client.generateImage(imagePromptForRatio(imageAspect, imagePrompt), {
          aspectRatio: imageAspect,
        });
        // Preview first — the user chooses what to do with it (design,
        // library, Composer, download) instead of it silently landing
        // in a design.
        setGeneratedImage({
          dataUrl: res.dataUrl,
          mimeType: res.mimeType,
          prompt: imagePrompt.trim(),
          aspectRatio: imageAspect,
          provider: "gemini",
        });
      }
    } catch (e) {
      if (e instanceof PollinationsError) {
        setNotice(
          e.kind === "rate_limited"
            ? t.imageRateLimited
            : e.kind === "network"
              ? t.imageNetworkError
              : e.kind === "server"
                ? t.imageServerError
                : t.imageGenericError,
        );
      } else if (e instanceof GeminiError) {
        setNotice(
          e.kind === "quota"
            ? e.dailyQuota
              ? t.imageQuotaDaily
              : t.imageQuotaError
            : e.kind === "auth"
              ? t.imageAuthError
              : e.kind === "network"
                ? t.imageNetworkError
                : e.kind === "server"
                  ? t.imageServerError
                  : t.imageGenericError,
        );
      } else {
        setNotice(t.imageGenericError);
      }
    } finally {
      setImageBusy(false);
    }
  };

  /** Copy the current prompt so the user can paste it into Google Flow. */
  const onCopyFlowPrompt = async () => {
    if (!imagePrompt.trim()) return;
    const ok = await copyTextToClipboard(imagePrompt.trim());
    setNotice(ok ? t.flowCopied : t.flowCopyFailed);
  };

  const saveGeneratedToLibrary = () => {
    if (!generatedImage) return;
    const next = saveLibraryImage(browserStorage, workspaceId, {
      name: generatedImage.prompt.slice(0, 60),
      prompt: generatedImage.prompt,
      aspectRatio: generatedImage.aspectRatio,
      mimeType: generatedImage.mimeType,
      dataUrl: generatedImage.dataUrl,
    });
    setLibrary(next);
    setNotice(t.imageSavedToLibrary);
  };

  /** Attach an image to the Composer via the Studio handoff. */
  const attachImageToComposer = (dataUrl: string, name: string) => {
    const size = dataUrlByteSize(dataUrl);
    if (size > 2 * 1024 * 1024) {
      setNotice(t.imageTooBig);
      return;
    }
    saveStudioExport({
      id: newId("media"),
      name,
      kind: "image",
      size,
      dataUrl,
      createdAt: new Date().toISOString(),
    });
    setNotice(t.imageAttachedToComposer);
    onNavigate?.("composer");
  };

  const deleteLibraryImage = (id: string) => {
    setLibrary(removeLibraryImage(browserStorage, workspaceId, id));
    setNotice(t.libraryDeleted);
  };

  const aspectLabels: Record<ImageAspectRatio, string> = {
    "1:1": t.imageAspect11,
    "9:16": t.imageAspect916,
    "16:9": t.imageAspect169,
    "4:3": t.imageAspect43,
    "3:4": t.imageAspect34,
  };
  const layoutReasonText: Record<LayoutRuleId, string> = {
    "feed-portrait": t.layoutReasonFeedPortrait,
    "story-vertical": t.layoutReasonStoryVertical,
    "thumbnail-wide": t.layoutReasonThumbnailWide,
    "square-feed": t.layoutReasonSquareFeed,
    "wide-post": t.layoutReasonWidePost,
  };
  const layoutPlatformLabels: Record<LayoutPlatformId, string> = {
    instagram: t.layoutPlatformInstagram,
    facebook: t.layoutPlatformFacebook,
    youtube: t.layoutPlatformYoutube,
    x: t.layoutPlatformX,
    tiktok: t.layoutPlatformTiktok,
  };
  const imageExamples = [t.imageExample1, t.imageExample2, t.imageExample3];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{t.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.subtitle}</p>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-green-300 bg-green-50 px-4 py-2 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200">
          {notice}
        </p>
      )}

      {design ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{design.name || t.newDesign}</h2>
            <button
              type="button"
              onClick={() => setDesign(null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
            >
              {t.backToTemplates}
            </button>
          </div>
          <StudioEditor design={design} brandKit={brandKit} onDesignChange={setDesign} onExport={onExport} />
        </section>
      ) : (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.templates}</h2>
            <button
              type="button"
              onClick={() => setDesign(createEmptyDesign("ig-post", lang === "bn" ? "নতুন ডিজাইন" : "New design"))}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
            >
              {t.newDesign}
            </button>
          </div>
          <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">{t.templatesHint}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {listTemplates().map((meta) => {
              const full = TEMPLATES.find((d) => d.id === meta.id);
              const headline =
                full?.layers.find((l): l is Extract<DesignLayer, { kind: "text" }> => l.kind === "text")?.text ?? "";
              return (
                <button
                  key={meta.id}
                  type="button"
                  onClick={() => setDesign(loadTemplate(meta.id))}
                  className="overflow-hidden rounded-xl border border-slate-200 text-left hover:border-blue-500 dark:border-slate-700"
                >
                  <span
                    className="flex h-28 items-center justify-center px-3 text-center text-sm font-bold"
                    style={{ background: full?.background ?? "#fff", color: "#111827" }}
                  >
                    {headline.split("\n")[0]?.slice(0, 40)}
                  </span>
                  <span className="block px-3 py-2">
                    <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">
                      {lang === "bn" ? meta.name : meta.nameEn}
                    </span>
                    <span className="block text-xs text-slate-500">
                      {getPreset(meta.preset).labelBn} · {getPreset(meta.preset).width}×{getPreset(meta.preset).height}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Phase 11: layout suggestions — platform + content in, 2–4
          ranked layouts out, one-click Apply (resizeDesign). Gemini
          ideas are labelled; preset suggestions work with no key. */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.layoutTitle}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.layoutSubtitle}</p>
        {!hasGeminiKey && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{t.layoutNoKeyNote}</p>}
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <label className="text-sm font-medium">
            {t.layoutPlatform}
            <select
              value={layoutPlatform}
              onChange={(e) => {
                const v = e.target.value;
                if (isLayoutPlatformId(v)) {
                  setLayoutPlatform(v);
                  setLayoutSuggestions(null);
                }
              }}
              aria-label={t.layoutPlatform}
              className="mt-1 block rounded-lg border border-slate-300 px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
            >
              {LAYOUT_PLATFORM_IDS.map((p) => (
                <option key={p} value={p}>
                  {layoutPlatformLabels[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-48 flex-1 text-sm font-medium">
            {t.layoutText}
            <input
              value={layoutText}
              onChange={(e) => setLayoutText(e.target.value)}
              placeholder={t.layoutTextPlaceholder}
              aria-label={t.layoutText}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal dark:border-slate-600 dark:bg-slate-800"
            />
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={layoutHasImage}
              onChange={(e) => setLayoutHasImage(e.target.checked)}
            />
            {t.layoutHasImage}
          </label>
          <button
            type="button"
            onClick={() => void runLayoutSuggestions()}
            disabled={layoutBusy}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {layoutBusy ? t.layoutGetting : t.layoutGetSuggestions}
          </button>
        </div>
        {layoutSuggestions && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {layoutSuggestions.map((s) => {
              const preset = getPreset(s.preset);
              return (
                <div
                  key={s.preset}
                  className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-800 dark:text-slate-100">
                      {lang === "bn" ? preset.labelBn : preset.labelEn}
                    </span>
                    <span
                      className={
                        s.source === "gemini"
                          ? "rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-800 dark:bg-purple-950 dark:text-purple-200"
                          : "rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      }
                    >
                      {s.source === "gemini" ? t.layoutSourceGemini : t.layoutSourcePreset}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {preset.width}×{preset.height}
                  </p>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                    {s.source === "gemini" && s.geminiNote ? s.geminiNote : layoutReasonText[s.rule]}
                  </p>
                  <button
                    type="button"
                    onClick={() => applyLayout(s)}
                    className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
                  >
                    {t.layoutApply}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.brandKitTitle}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.brandKitSubtitle}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <span className="mb-1 block text-sm font-medium">{t.logo}</span>
            {brandKit.logoDataUrl && (
              <img src={brandKit.logoDataUrl} alt={t.logo} className="mb-2 h-16 w-16 rounded-lg border object-contain" />
            )}
            <div className="flex gap-2">
              <label className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600">
                {t.logoUpload}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => onLogoFile(e.target.files)} />
              </label>
              {brandKit.logoDataUrl && (
                <button
                  type="button"
                  onClick={() => setBrandKit((prev) => ({ ...prev, logoDataUrl: null }))}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-red-600 dark:border-slate-600"
                >
                  {t.logoRemove}
                </button>
              )}
            </div>
          </div>
          <div>
            <span className="mb-1 block text-sm font-medium">{t.colors}</span>
            <div className="flex gap-2">
              {brandKit.colors.map((c, i) => (
                <label key={i} className="flex-1 text-xs text-slate-500">
                  {t.colorLabel} {i + 1}
                  <input
                    type="color"
                    value={c}
                    onChange={(e) =>
                      setBrandKit((prev) => {
                        const colors = [...prev.colors] as BrandKit["colors"];
                        colors[i] = e.target.value;
                        return { ...prev, colors };
                      })
                    }
                    className="mt-1 block h-9 w-full cursor-pointer rounded border border-slate-300 dark:border-slate-600"
                  />
                </label>
              ))}
            </div>
            <span className="mb-1 mt-3 block text-sm font-medium">{t.fonts}</span>
            <div className="flex gap-2">
              {brandKit.fonts.map((f, i) => (
                <label key={i} className="flex-1 text-xs text-slate-500">
                  {t.fontLabel} {i + 1}
                  <select
                    value={f}
                    onChange={(e) =>
                      setBrandKit((prev) => {
                        const fonts = [...prev.fonts] as BrandKit["fonts"];
                        fonts[i] = e.target.value;
                        return { ...prev, fonts };
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
                  >
                    {BRAND_FONT_CHOICES.map((choice) => (
                      <option key={choice} value={choice}>
                        {choice}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2">
          <button type="button" onClick={saveBrandKit} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
            {t.save}
          </button>
          <span className="text-xs text-slate-500 dark:text-slate-400">{t.demoNote}</span>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.stockTitle}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.stockSubtitle}</p>
        {!hasStockKey && (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            <strong>{t.stockNoKeyTitle}</strong>
            <p className="mt-1">{t.stockNoKeyBody}</p>
            <a
              href={STOCK_KEY_URLS[stockProvider]}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block font-medium underline"
            >
              {stockProvider === "unsplash" ? t.getKeyUnsplash : t.getKeyPexels}
            </a>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <select
            value={stockProvider}
            onChange={(e) => {
              setStockProvider(e.target.value as StockProviderId);
              setStockResults([]);
              setStockSource(null);
            }}
            aria-label={t.provider}
            className="rounded-lg border border-slate-300 px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
          >
            <option value="unsplash">Unsplash</option>
            <option value="pexels">Pexels</option>
          </select>
          <input
            value={stockQuery}
            onChange={(e) => setStockQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runStockSearch();
            }}
            placeholder={t.queryPlaceholder}
            aria-label={t.query}
            className="min-w-48 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
          />
          <button
            type="button"
            onClick={() => void runStockSearch()}
            disabled={stockBusy || !stockQuery.trim()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {stockBusy ? t.searching : t.search}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {hasStockKey ? (
            <>
              <span className="text-sm text-green-700 dark:text-green-300">{t.keySet}</span>
              <button type="button" onClick={clearStockKey} className="text-xs text-red-600 underline">
                {t.removeKey}
              </button>
            </>
          ) : (
            <>
              <input
                value={stockKeyInput}
                onChange={(e) => setStockKeyInput(e.target.value)}
                placeholder={t.keyPlaceholder}
                aria-label={t.keyLabel}
                type="password"
                className="min-w-56 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
              />
              <button
                type="button"
                onClick={() => void saveStockKey()}
                disabled={!stockKeyInput.trim()}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-slate-600"
              >
                {t.saveKey}
              </button>
            </>
          )}
        </div>
        {stockSource && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium">
              {stockSource === "demo" ? t.demoPhotos : `${t.results} (${stockSource})`}
            </h3>
            {stockSource === "demo" && <p className="mb-2 text-xs text-slate-500">{t.demoPhotosNote}</p>}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {stockResults.map((photo) => (
                <figure key={photo.id} className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
                  <img src={photo.thumbUrl} alt={photo.alt} className="h-32 w-full object-cover" loading="lazy" />
                  <figcaption className="px-2 py-1.5 text-xs text-slate-500">
                    {photo.demo ? (
                      <span>{t.demoPhotos}</span>
                    ) : (
                      <span>
                        {t.photoBy}{" "}
                        {photo.photographerUrl ? (
                          <a href={photo.photographerUrl} target="_blank" rel="noreferrer" className="underline">
                            {photo.photographer}
                          </a>
                        ) : (
                          photo.photographer
                        )}{" "}
                        ·{" "}
                        <a href={photo.sourceUrl} target="_blank" rel="noreferrer" className="underline">
                          {photo.provider}
                        </a>
                      </span>
                    )}
                  </figcaption>
                  <button
                    type="button"
                    onClick={() =>
                      addImageToDesign(photo.fullUrl, photo.demo ? undefined : `${photo.photographer} / ${photo.provider}`)
                    }
                    className="m-2 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium dark:border-slate-600"
                  >
                    {t.addToDesign}
                  </button>
                </figure>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.imageGenTitle}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.imageGenSubtitle}</p>
        <div className="mt-3 space-y-2">
          <fieldset>
            <legend className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {t.imageProviderLabel}
            </legend>
            <div className="mt-1 flex flex-wrap gap-2" role="radiogroup" aria-label={t.imageProviderLabel}>
              <button
                type="button"
                role="radio"
                aria-checked={imageProvider === "pollinations"}
                onClick={() => setImageProvider("pollinations")}
                className={
                  imageProvider === "pollinations"
                    ? "rounded-full bg-blue-600 px-3 py-1 text-xs font-medium text-white"
                    : "rounded-full border border-slate-300 px-3 py-1 text-xs font-medium hover:border-blue-500 dark:border-slate-600"
                }
              >
                {t.imageProviderPollinations}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={imageProvider === "gemini"}
                onClick={() => setImageProvider("gemini")}
                className={
                  imageProvider === "gemini"
                    ? "rounded-full bg-blue-600 px-3 py-1 text-xs font-medium text-white"
                    : "rounded-full border border-slate-300 px-3 py-1 text-xs font-medium hover:border-blue-500 dark:border-slate-600"
                }
              >
                {t.imageProviderGemini}
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {imageProvider === "pollinations"
                ? t.imageProviderPollinationsNote
                : t.imageProviderGeminiNote}
            </p>
          </fieldset>
        </div>
        {imageProviderNeedsKey(imageProvider, hasGeminiKey) ? (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            <strong>{t.imageNoKeyTitle}</strong>
            <p className="mt-1">{t.imageNoKeyBody}</p>
            <button type="button" onClick={() => onNavigate?.("settings")} className="mt-1 font-medium underline">
              {t.goToSettings}
            </button>
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-slate-500 dark:text-slate-400">{t.imageExamples}</span>
              {imageExamples.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => setImagePrompt(example)}
                  className="rounded-full border border-slate-300 px-3 py-1 text-xs font-medium hover:border-blue-500 dark:border-slate-600"
                >
                  {example}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                value={imagePrompt}
                onChange={(e) => setImagePrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void runImageGen();
                }}
                placeholder={t.promptPlaceholder}
                aria-label={t.prompt}
                className="min-w-48 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
              />
              <select
                value={imageAspect}
                onChange={(e) => {
                  const v = e.target.value;
                  if (isImageAspectRatio(v)) setImageAspect(v);
                }}
                aria-label={t.imageAspect}
                className="rounded-lg border border-slate-300 px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
              >
                {IMAGE_ASPECT_RATIOS.map((r) => (
                  <option key={r} value={r}>
                    {aspectLabels[r]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void runImageGen()}
                disabled={imageBusy || !imagePrompt.trim()}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {imageBusy ? t.generating : t.generate}
              </button>
            </div>
          </div>
        )}
        {generatedImage && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium">{t.imageGenerated}</h3>
            <img
              src={generatedImage.dataUrl}
              alt={generatedImage.prompt}
              className="max-h-96 w-auto max-w-full rounded-xl border border-slate-200 dark:border-slate-700"
            />
            <p className="mt-2 text-xs text-slate-500">
              {generatedImage.prompt} · {generatedImage.aspectRatio} ·{" "}
              {generatedImage.provider === "pollinations" ? "Pollinations" : "Gemini"}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  addImageToDesign(generatedImage.dataUrl);
                  setNotice(t.imageAddedToDesign);
                }}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
              >
                {t.addToDesign}
              </button>
              <button
                type="button"
                onClick={saveGeneratedToLibrary}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
              >
                {t.imageSaveToLibrary}
              </button>
              <button
                type="button"
                onClick={() => attachImageToComposer(generatedImage.dataUrl, generatedImage.prompt.slice(0, 60))}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
              >
                {t.imageAttachToComposer}
              </button>
              <a
                href={generatedImage.dataUrl}
                download={`social-hub-image-${generatedImage.aspectRatio.replace(":", "x")}.${generatedImage.mimeType === "image/jpeg" ? "jpg" : "png"}`}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium dark:border-slate-600"
              >
                {t.imageDownload}
              </a>
            </div>
          </div>
        )}
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{t.flowTitle}</h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.flowBody}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <a
              href={GOOGLE_FLOW_URL}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              {t.flowOpen}
            </a>
            <button
              type="button"
              onClick={() => void onCopyFlowPrompt()}
              disabled={!imagePrompt.trim()}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:opacity-50 dark:border-slate-600"
            >
              {t.flowCopyPrompt}
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{t.flowHint}</p>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.libraryTitle}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.librarySubtitle}</p>
        {library.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{t.libraryEmpty}</p>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {library.map((item) => (
              <figure key={item.id} className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
                <img src={item.dataUrl} alt={item.prompt} className="h-40 w-full object-cover" loading="lazy" />
                <figcaption className="px-2 py-1.5 text-xs text-slate-500">
                  {item.prompt} · {item.aspectRatio}
                </figcaption>
                <div className="flex flex-wrap gap-1 px-2 pb-2">
                  <button
                    type="button"
                    onClick={() => {
                      addImageToDesign(item.dataUrl);
                      setNotice(t.imageAddedToDesign);
                    }}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium dark:border-slate-600"
                  >
                    {t.addToDesign}
                  </button>
                  <button
                    type="button"
                    onClick={() => attachImageToComposer(item.dataUrl, item.name)}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium dark:border-slate-600"
                  >
                    {t.imageAttachToComposer}
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteLibraryImage(item.id)}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-red-600 dark:border-slate-600"
                  >
                    {t.libraryDelete}
                  </button>
                </div>
              </figure>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
