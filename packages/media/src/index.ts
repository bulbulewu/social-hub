// @social-hub/media — Phase 6: Creative Studio.
// Layer-based design data, presets, templates, Brand Kit, stock search
// (BYOK Unsplash/Pexels) and Gemini image generation (BYOK).
// No stock or image-model key exists in this repo; without a key the
// stock search returns clearly-labelled demo placeholders and image
// generation reports "no key" instead of faking a result.
export const PACKAGE_NAME = "@social-hub/media";
export default PACKAGE_NAME;

export {
  PLATFORM_PRESETS,
  PRESET_IDS,
  isPresetId,
  getPreset,
  exportDimensions,
  fitScale,
} from "./presets.js";
export type { PresetId, ExportPreset, ExportFormat } from "./presets.js";
export {
  newLayerId,
  createEmptyDesign,
  isValidHexColor,
  validateDesign,
  addLayer,
  removeLayer,
  updateLayer,
  moveLayer,
  duplicateLayer,
  resizeDesign,
  HistoryStack,
} from "./design.js";
export type { LayerKind, TextLayer, ShapeLayer, ImageLayer, DesignLayer, Design } from "./design.js";
export { TEMPLATES, listTemplates, loadTemplate, validateTemplate } from "./templates.js";
export type { TemplateMeta, TemplateDoc } from "./templates.js";
export {
  BRAND_FONT_CHOICES,
  defaultBrandKit,
  validateBrandKit,
  memoryStorage,
  BrandKitStore,
} from "./brandkit.js";
export type { BrandKit, KeyValueStorage } from "./brandkit.js";
// White-label branding (single-instance): instance brand + per-workspace
// client branding. No custom domains, no multi-tenant code.
export {
  BRAND_PRESET_COLORS,
  DEFAULT_APP_NAME,
  DEFAULT_PRIMARY_COLOR,
  InstanceBrandingStore,
  MAX_BRAND_NAME_LENGTH,
  MAX_LOGO_BYTES,
  WorkspaceBrandingStore,
  dataUrlByteSize,
  defaultInstanceBranding,
  defaultWorkspaceBranding,
  effectiveBrand,
  effectiveWorkspaceName,
  validateInstanceBranding,
  validateWorkspaceBranding,
} from "./branding.js";
export type { EffectiveBrand, InstanceBranding, WorkspaceBranding } from "./branding.js";
export { EncryptedKeyStore } from "./keystore.js";
export {
  StockError,
  stockSearchUrl,
  demoStockPhotos,
  searchStockPhotos,
} from "./stock.js";
export type { StockProviderId, StockPhoto, StockErrorKind, StockHttpResponse, StockFetchFn } from "./stock.js";
export { IMAGE_ASPECT_RATIOS, isImageAspectRatio, presetAspectRatio, imagePromptForPreset, imagePromptForRatio } from "./imagegen.js";
// Phase 11: AI layout suggestions — preset-based ranking + merge with
// Gemini ideas (see layouts.ts; no key needed for preset suggestions).
export {
  LAYOUT_PLATFORM_IDS,
  MAX_LAYOUT_SUGGESTIONS,
  LONG_TEXT_CHARS,
  isLayoutPlatformId,
  layoutCandidatesFor,
  presetLayoutSuggestions,
  mergeLayoutSuggestions,
} from "./layouts.js";
export type {
  LayoutPlatformId,
  LayoutSource,
  LayoutRuleId,
  LayoutContent,
  LayoutSuggestion,
  GeminiLayoutIdea,
} from "./layouts.js";
// Phase 7: Video Studio + Avatar (see video.ts / ffmpeg.ts headers
// for the honest limits: single-threaded FFmpeg.wasm, lazy-loaded;
// captions are estimated timing; avatar is a BYOK stub — no
// provider is connected and generate() never fakes a video).
export {
  VIDEO_ASPECTS,
  VIDEO_ASPECT_IDS,
  VIDEO_FPS,
  MAX_VIDEO_SECONDS,
  MIN_SCENE_SECONDS,
  MAX_SCENE_SECONDS,
  isVideoAspect,
  videoDimensions,
  newVideoId,
  createEmptyTimeline,
  timelineDuration,
  validateTimeline,
  addScene,
  removeScene,
  updateScene,
  moveScene,
  sceneTimeRanges,
} from "./video.js";
export type { VideoAspect, VideoDimensions, VideoScene, VideoOverlay, VideoTimeline } from "./video.js";
export {
  DEFAULT_WORDS_PER_MINUTE,
  DEFAULT_MAX_WORDS_PER_CUE,
  splitScriptWords,
  estimateCaptions,
  formatSrtTime,
  formatAssTime,
  buildSrt,
  buildAss,
} from "./captions.js";
export type { CaptionCue, CaptionOptions } from "./captions.js";
export { VIDEO_TEMPLATES, listVideoTemplates, loadVideoTemplate, validateVideoTemplate } from "./video-templates.js";
export type { VideoTemplateMeta, VideoTemplateDoc } from "./video-templates.js";
export { AvatarError, ByokAvatarProvider, memoryAvatarKeyStore } from "./avatar.js";
export type {
  AvatarProviderStatus,
  AvatarErrorKind,
  AvatarGenerateInput,
  AvatarGenerateResult,
  AvatarProvider,
  AvatarKeyStore,
} from "./avatar.js";
export { pickVoice, estimateSpeechDurationSeconds, listBrowserVoices, speakPreview, stopPreview } from "./tts.js";
export type { TtsVoice, SpeechSynthesisLike, VoiceoverOptions } from "./tts.js";
export {
  FFMPEG_CORE_VERSION,
  FFMPEG_CORE_BASE_URL,
  FFMPEG_OUTPUT_FILE,
  buildSlideshowExportArgs,
  captionsForTimeline,
  loadVideoEngine,
  exportSlideshowVideo,
} from "./ffmpeg.js";
export type { ExportSlide, ExportAudio, ExportArgsInput, SlideshowExportInput } from "./ffmpeg.js";
