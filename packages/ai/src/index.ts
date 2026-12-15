// @social-hub/ai — Phase 5: BYOK Gemini client, prompt templates,
// 30-day planner and Ask-Your-Data. See docs/GUIDE-BN.md §8 (5.1, 5.2).
export const PACKAGE_NAME = "@social-hub/ai";
export default PACKAGE_NAME;

export {
  GEMINI_API_BASE,
  GEMINI_API_VERSION,
  GEMINI_KEY_URL,
  DEFAULT_MODEL,
  FALLBACK_MODEL,
  IMAGE_MODEL,
  LAYOUT_JSON_SCHEMA,
  parseLayoutResponse,
  generateContentUrl,
  GeminiClient,
  GeminiError,
  fetchAiHttp,
} from "./client.js";
export type {
  AiTone,
  AiLength,
  AiLanguage,
  AiSource,
  AiResult,
  AiImageResult,
  AiUsageFeature,
  AiCallRecord,
  ImageAspectRatio,
  AiFetchFn,
  AiHttpResponse,
  CaptionOptions,
  RewriteOptions,
  GeminiErrorKind,
  GeminiJsonSchema,
  GenerateTextOptions,
  LayoutIdea,
  SuggestLayoutsInput,
} from "./client.js";
export { GeminiKeyStore, browserKeyStore, GEMINI_KEY_STORAGE_KEY } from "./keystore.js";
export type { KeyStorage } from "./keystore.js";
export {
  PROMPT_VERSION,
  buildCaptionPrompt,
  buildHashtagPrompt,
  buildRewritePrompt,
  buildTranslatePrompt,
  buildIdeasPrompt,
  buildLayoutPrompt,
  buildPlannerPrompt,
  buildAskDataPrompt,
} from "./prompts.js";
export {
  SUPPORTED_TRANSLATION_LANGUAGES,
  isSupportedTranslationLanguage,
  translationLanguage,
  translationLanguageLabel,
  translationLanguageName,
} from "./translate.js";
export type { TranslationLanguage, TranslationLanguageEntry } from "./translate.js";
export {
  DEMO_LABEL_BN,
  DEMO_LABEL_EN,
  demoCaption,
  demoHashtags,
  demoRewrite,
  demoIdeas,
  demoText,
  demoPlan,
} from "./demo.js";
export type { DemoPlanDay } from "./demo.js";
export {
  PLAN_JSON_SCHEMA,
  validatePlannerInput,
  parsePlanResponse,
  generatePlan,
  planToDrafts,
} from "./planner.js";
export type { PlannerInput, PlanDay, ContentPlan, DraftInput } from "./planner.js";
export {
  ASK_QUERIES,
  detectQuery,
  runQuery,
  answerQuestion,
  engagementOf,
  demoAnalyticsRows,
} from "./askdata.js";
export type { AnalyticsRow, AskQueryId, QueryResult, AskAnswer } from "./askdata.js";
export {
  POLLINATIONS_IMAGE_BASE,
  POLLINATIONS_IMAGE_MODEL,
  POLLINATIONS_DIMENSIONS,
  randomPollinationsSeed,
  pollinationsImageUrl,
  PollinationsError,
  fetchPollinationsHttp,
  generatePollinationsImage,
} from "./pollinations.js";
export type {
  PollinationsErrorKind,
  PollinationsHttpResponse,
  PollinationsFetchFn,
} from "./pollinations.js";

export {
  BANGLA_CAPTION_JSON_SCHEMA,
  banglaCaptionInsertText,
  buildBanglaCaptionPrompt,
  parseBanglaCaptionResponse,
} from "./captionHelper.js";
export type { BanglaCaptionBundle, BanglaCaptionInput } from "./captionHelper.js";
