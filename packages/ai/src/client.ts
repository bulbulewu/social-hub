// Gemini API shape — verified 2026-11-28 against the official docs:
//  - Models: https://ai.google.dev/gemini-api/docs/models
//    (crawled 2026-11-28 10:52 UTC). gemini-2.5-flash is DEPRECATED and
//    routes to gemini-3.5-flash-lite from 2026-12-01; current stable
//    models are gemini-3.8-flash and gemini-3.5-flash-lite (fastest,
//    most cost-effective 3.5 model). Default below is gemini-3.8-flash,
//    with gemini-3.5-flash-lite as the fallback when the primary model
//    is retired / unavailable (404).
//  - Endpoint + auth: POST
//    https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
//    with header `x-goog-api-key: <key>` and body
//    { contents: [{ parts: [{ text }] }], generationConfig? }.
//    Response text lives at candidates[0].content.parts[].text.
//  - JSON mode: generationConfig.responseMimeType = "application/json"
//    plus generationConfig.responseSchema (object/array/…).
//  - Quota: HTTP 429, status RESOURCE_EXHAUSTED, message names the
//    metric (RPM / TPM / RPD); error.details may carry
//    google.rpc.RetryInfo { retryDelay: "12.3s" } and a QuotaFailure
//    quotaId containing PerMinute / PerDay. PerDay clears at midnight
//    Pacific time; `limit: 0` means no quota for that model at all.
//    Key page: https://aistudio.google.com/app/apikey
export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com";
export const GEMINI_API_VERSION = "v1beta";
export const DEFAULT_MODEL = "gemini-3.8-flash";
export const FALLBACK_MODEL = "gemini-3.5-flash-lite";
// Image generation (Nano Banana) — re-verified 2026-12-02 against the
// official docs (https://ai.google.dev/gemini-api/docs/image-generation
// and https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash-image,
// both crawled 2026-12-02 01:21 UTC):
//  - Model `gemini-2.5-flash-image` is still the STABLE model code
//    (only `gemini-2.5-flash-image-preview` is deprecated). It is now
//    the "legacy" model of the Nano Banana family; Google's recommended
//    migration path is Nano Banana 2 Lite (`gemini-3.1-flash-lite-image`)
//    — kept here as IMAGE_FALLBACK_MODEL, used once when the primary
//    model answers 404 (retired), mirroring the text fallback.
//  - The docs' current examples use the new Interactions API
//    (POST /v1beta/interactions, `model` + `input` +
//    `response_format: { type: "image", aspect_ratio, image_size }`)
//    for the NEW models (gemini-nano-banana-2.1, gemini-3.1-flash-image,
//    gemini-3.1-flash-lite-image, gemini-3-pro-image). The legacy model
//    keeps the generateContent shape below — responseModalities
//    ["TEXT", "IMAGE"], imageConfig.aspectRatio, image returned as
//    candidates[0].content.parts[].inlineData { mimeType, data }
//    (base64). Migrating to the Interactions API is a follow-up: it
//    needs a live test with a real key (never done from here) and the
//    new model names are unproven on the free tier.
//  - Aspect ratios (same ten for the legacy model since its Oct 2025
//    GA, and for the new models): 1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4,
//    9:16, 16:9, 21:9. This app offers the five social shapes
//    (1:1, 9:16, 16:9, 4:3, 3:4) — see packages/media imagegen.ts.
//  - All generated images carry a SynthID watermark. Free tier: no
//    free image generation for this model (paid $0.039/image) — the
//    UI must never promise "free" images; the key is still BYOK.
export const IMAGE_MODEL = "gemini-2.5-flash-image";
export const IMAGE_FALLBACK_MODEL = "gemini-3.1-flash-lite-image";
export type ImageAspectRatio = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";

/** Result of a text-to-image call: a data URL the editor can load. */
export interface AiImageResult {
  dataUrl: string;
  mimeType: string;
  model: string;
  source: "gemini" | "pollinations";
}
import { demoCaption, demoHashtags, demoIdeas, demoRewrite, demoText } from "./demo.js";
import {
  buildCaptionPrompt,
  buildHashtagPrompt,
  buildIdeasPrompt,
  buildLayoutPrompt,
  buildRewritePrompt,
  buildTranslatePrompt,
} from "./prompts.js";
import { isSupportedTranslationLanguage, type TranslationLanguage } from "./translate.js";
import {
  BANGLA_CAPTION_JSON_SCHEMA,
  buildBanglaCaptionPrompt,
  parseBanglaCaptionResponse,
  type BanglaCaptionBundle,
  type BanglaCaptionInput,
} from "./captionHelper.js";

export const GEMINI_KEY_URL = "https://aistudio.google.com/app/apikey";

export function generateContentUrl(model: string): string {
  return `${GEMINI_API_BASE}/${GEMINI_API_VERSION}/models/${model}:generateContent`;
}

export type AiTone = "friendly" | "professional" | "funny" | "inspirational";
export type AiLength = "short" | "medium" | "long";
export type AiLanguage = "bn" | "en";

export interface CaptionOptions {
  platform: string;
  topic: string;
  tone?: AiTone;
  length?: AiLength;
  language?: AiLanguage;
  /** Optional extra context (e.g. the user's draft text). */
  context?: string;
}

export interface RewriteOptions {
  text: string;
  mode: "rewrite" | "shorten" | "expand";
  language?: AiLanguage;
}

export type AiSource = "gemini" | "demo";

export interface AiResult {
  text: string;
  model: string;
  source: AiSource;
}

export type GeminiErrorKind =
  | "no_key"
  | "invalid_input"
  | "quota"
  | "auth"
  | "not_found"
  | "server"
  | "network"
  | "invalid_response"
  | "empty_response";

export class GeminiError extends Error {
  kind: GeminiErrorKind;
  /** Seconds to wait before retrying (from RetryInfo), when known. */
  retryAfterSeconds?: number;
  /** True when the quota hit is the daily limit (clears at midnight PT). */
  dailyQuota?: boolean;

  constructor(
    kind: GeminiErrorKind,
    message: string,
    opts: { retryAfterSeconds?: number; dailyQuota?: boolean } = {},
  ) {
    super(message);
    this.name = "GeminiError";
    this.kind = kind;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.dailyQuota = opts.dailyQuota;
  }
}

/** Minimal fetch-shaped transport so tests can inject a mock. */
export interface AiHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type AiFetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<AiHttpResponse>;

export const fetchAiHttp: AiFetchFn = async (url, init) => {
  const res = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });
  return {
    ok: res.ok,
    status: res.status,
    json: () => res.json() as Promise<unknown>,
    text: () => res.text(),
  };
};

export interface GeminiJsonSchema {
  type: string;
  properties?: Record<string, GeminiJsonSchema>;
  items?: GeminiJsonSchema;
  required?: string[];
  enum?: string[];
  description?: string;
}

export interface GenerateTextOptions {
  systemInstruction?: string;
  /** When set, the model must reply with JSON matching this schema. */
  jsonSchema?: GeminiJsonSchema;
  maxOutputTokens?: number;
  /**
   * Phase 11 usage counting: which feature this call belongs to, so
   * the Usage display can split Gemini calls (caption / planner / …).
   * Defaults to "other".
   */
  usageFeature?: AiUsageFeature;
}

/** Phase 11 usage counting — one completed, successful AI call. */
export type AiUsageFeature =
  | "caption"
  | "hashtags"
  | "rewrite"
  | "ideas"
  | "planner"
  | "ask_data"
  | "image"
  | "translation"
  | "other";

export interface AiCallRecord {
  provider: "gemini" | "pollinations";
  feature: AiUsageFeature;
  /** "gemini" for a real provider call; demo answers are never reported. */
  source: "gemini";
}

// Phase 11: layout suggestions — one Gemini idea for a design preset.
// `preset` must be one of the preset ids the caller offered; `note` is
// one short sentence in the user's language explaining the fit.
export interface LayoutIdea {
  preset: string;
  note: string;
}

export interface SuggestLayoutsInput {
  platform: string;
  /** Preset ids Gemini may choose from (the platform's candidates). */
  presets: string[];
  text?: string;
  hasImage?: boolean;
  language?: AiLanguage;
}

/** JSON mode schema for layout suggestions (2–4 items). */
export const LAYOUT_JSON_SCHEMA: GeminiJsonSchema = {
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          preset: { type: "string" },
          note: { type: "string" },
        },
        required: ["preset", "note"],
      },
    },
  },
  required: ["suggestions"],
};

/**
 * Parse a layout-suggestion reply into validated ideas. Unlike the
 * planner parser this never throws: a bad reply means "no Gemini
 * ideas", and the caller falls back to preset-based suggestions.
 * Unknown presets and empty notes are dropped; at most 4 kept.
 */
export function parseLayoutResponse(text: string, allowedPresets: string[]): LayoutIdea[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const raw = (parsed as { suggestions?: unknown }).suggestions;
  if (!Array.isArray(raw)) return [];
  const allowed = new Set(allowedPresets);
  const out: LayoutIdea[] = [];
  for (const item of raw) {
    if (out.length >= 4) break;
    if (typeof item !== "object" || item === null) continue;
    const preset = (item as { preset?: unknown }).preset;
    const note = (item as { note?: unknown }).note;
    if (typeof preset !== "string" || !allowed.has(preset)) continue;
    if (typeof note !== "string" || !note.trim()) continue;
    if (out.some((o) => o.preset === preset)) continue;
    out.push({ preset, note: note.trim() });
  }
  return out;
}

interface GeminiPart {
  text?: string;
}

interface GeminiCandidate {
  content?: { parts?: GeminiPart[] };
  finishReason?: string;
}

interface GeminiResponseBody {
  candidates?: GeminiCandidate[];
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: { "@type"?: string; retryDelay?: string; violations?: { quotaId?: string }[] }[];
  };
}

interface GeminiImagePart {
  text?: string;
  inlineData?: { mimeType?: string; data?: string };
}

interface GeminiImageResponseBody {
  candidates?: { content?: { parts?: GeminiImagePart[] } }[];
  error?: GeminiResponseBody["error"];
}

function parseRetryDelay(body: GeminiResponseBody): number | undefined {
  const details = body.error?.details ?? [];
  for (const d of details) {
    if (typeof d.retryDelay === "string") {
      const m = d.retryDelay.match(/^([\d.]+)s$/);
      if (m) return Math.ceil(Number(m[1]));
    }
    const text = d.retryDelay ?? "";
    const m2 = text.match(/retry in ([\d.]+)s/i);
    if (m2) return Math.ceil(Number(m2[1]));
  }
  const msg = body.error?.message ?? "";
  const m = msg.match(/retry in ([\d.]+)s/i);
  return m ? Math.ceil(Number(m[1])) : undefined;
}

function isDailyQuota(body: GeminiResponseBody): boolean {
  const msg = body.error?.message ?? "";
  if (/PerDay/i.test(msg)) return true;
  for (const d of body.error?.details ?? []) {
    for (const v of d.violations ?? []) {
      if (v.quotaId && /PerDay/i.test(v.quotaId)) return true;
    }
  }
  return false;
}

function extractText(body: GeminiResponseBody): string {
  const parts = body.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((p) => p.text ?? "")
    .join("")
    .trim();
}

/**
 * Gemini client (BYOK). Calls go directly from this client to
 * generativelanguage.googleapis.com — never to a Social Hub server.
 * With no API key, every method returns a clearly-labelled demo
 * result (source: "demo") instead of failing silently; the rest of
 * the app keeps working.
 */
export class GeminiClient {
  readonly model: string;
  private apiKey: string | null;
  private fetchFn: AiFetchFn;
  private sleep: (ms: number) => Promise<void>;
  /** Per-request timeouts. Text calls fail fast so a stalled model falls
   *  back to lite; image calls get longer because generation is slow. */
  private textTimeoutMs: number;
  private imageTimeoutMs: number;
  /**
   * Phase 11 usage counting: called once per SUCCESSFUL live Gemini
   * call (text or image), with the feature that made it. Demo answers
   * (no key) and failed calls never report — the Usage display counts
   * real provider calls only. Optional; the client works without it.
   */
  private onAiCall?: (call: AiCallRecord) => void;

  constructor(opts: {
    apiKey?: string | null;
    model?: string;
    fetchFn?: AiFetchFn;
    sleep?: (ms: number) => Promise<void>;
    textTimeoutMs?: number;
    imageTimeoutMs?: number;
    onAiCall?: (call: AiCallRecord) => void;
  } = {}) {
    this.apiKey = opts.apiKey?.trim() ? opts.apiKey.trim() : null;
    this.model = opts.model ?? DEFAULT_MODEL;
    this.fetchFn = opts.fetchFn ?? fetchAiHttp;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.textTimeoutMs = opts.textTimeoutMs ?? 30_000;
    this.imageTimeoutMs = opts.imageTimeoutMs ?? 120_000;
    this.onAiCall = opts.onAiCall;
  }

  /**
   * One HTTP call that fails fast: if the model stalls (a real case —
   * gemini-3.8-flash hung with no response at all on 2026-11-28 while
   * gemini-3.5-flash-lite answered in <1 s), abort after timeoutMs and
   * surface it as a transient "server" error so the retry/fallback
   * logic can act on it instead of hanging forever.
   */
  private async fetchWithTimeout(
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
    timeoutMs: number,
  ): Promise<AiHttpResponse> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Race, not just abort: a stalled request must reject even if the
    // transport ignores the abort signal.
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new GeminiError(
            "server",
            `Gemini did not answer within ${timeoutMs / 1000} s (the model may be overloaded).`,
          ),
        );
      }, timeoutMs);
    });
    try {
      return await Promise.race([this.fetchFn(url, { ...init, signal: controller.signal }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  get hasKey(): boolean {
    return this.apiKey !== null;
  }

  get demoMode(): boolean {
    return !this.hasKey;
  }

  /** A key is present but we have never verified it against Google. */
  async testConnection(): Promise<{ ok: boolean; model: string; source: AiSource; error?: GeminiError }> {
    if (!this.apiKey) {
      return { ok: false, model: this.model, source: "demo", error: new GeminiError("no_key", "No Gemini API key is set.") };
    }
    try {
      const res = await this.generateTextWithRetry("Reply with exactly: OK", { maxOutputTokens: 16 });
      return { ok: res.text.toUpperCase().includes("OK"), model: res.model, source: "gemini" };
    } catch (e) {
      return {
        ok: false,
        model: this.model,
        source: "gemini",
        error: e instanceof GeminiError ? e : new GeminiError("network", String(e)),
      };
    }
  }

  async generateText(prompt: string, opts: GenerateTextOptions = {}): Promise<AiResult> {
    if (!this.apiKey) {
      // No key — demo generator, clearly labelled (see demo.ts).
      return { text: demoText(prompt, opts.jsonSchema), model: "demo", source: "demo" };
    }
    const body: Record<string, unknown> = {
      contents: [{ parts: [{ text: prompt }] }],
    };
    if (opts.systemInstruction) {
      body.systemInstruction = { parts: [{ text: opts.systemInstruction }] };
    }
    const generationConfig: Record<string, unknown> = {};
    if (opts.jsonSchema) {
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseSchema = opts.jsonSchema;
    }
    if (opts.maxOutputTokens) generationConfig.maxOutputTokens = opts.maxOutputTokens;
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;

    const text = await this.callModel(this.model, body);
    // Successful live call only — demo answers return above, failures throw.
    this.onAiCall?.({ provider: "gemini", feature: opts.usageFeature ?? "other", source: "gemini" });
    return { text, model: this.model, source: "gemini" };
  }

  /** One generateContent call against a single model; throws GeminiError. */
  private async callModel(model: string, body: Record<string, unknown>): Promise<string> {
    let res: AiHttpResponse;
    try {
      res = await this.fetchWithTimeout(
        generateContentUrl(model),
        {
          method: "POST",
          headers: { "x-goog-api-key": this.apiKey as string, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        this.textTimeoutMs,
      );
    } catch (e) {
      if (e instanceof GeminiError) throw e;
      throw new GeminiError("network", `Could not reach the Gemini API: ${String(e)}`);
    }
    let parsed: GeminiResponseBody;
    try {
      parsed = (await res.json()) as GeminiResponseBody;
    } catch {
      throw new GeminiError("invalid_response", "Gemini returned a response that is not JSON.");
    }
    if (!res.ok) {
      throw this.errorFromStatus(res.status, parsed);
    }
    const text = extractText(parsed);
    if (!text) throw new GeminiError("empty_response", "Gemini returned an empty reply.");
    return text;
  }

  private errorFromStatus(status: number, body: GeminiResponseBody): GeminiError {
    const msg = body.error?.message ?? `Gemini API error (HTTP ${status}).`;
    if (status === 429) {
      return new GeminiError("quota", msg, {
        retryAfterSeconds: parseRetryDelay(body),
        dailyQuota: isDailyQuota(body),
      });
    }
    if (status === 400 || status === 401 || status === 403) {
      return new GeminiError("auth", msg);
    }
    if (status === 404) return new GeminiError("not_found", msg);
    if (status >= 500) return new GeminiError("server", msg);
    return new GeminiError("invalid_response", msg);
  }

  /**
   * generateText with automatic recovery: a retired-model 404 OR an
   * overloaded-model 5xx (incl. 503 "high demand") falls back to
   * gemini-3.5-flash-lite once; if the lite model also hits a transient
   * error it is retried once after a short wait (capped at 5 s). A
   * per-minute 429 is retried once on the same model after the server's
   * RetryInfo delay (capped at 10 s). Auth errors and daily-quota 429s
   * are never retried. Total worst-case wait is bounded (~15 s) so a
   * call can never hang for a minute-plus on retries.
   */
  async generateTextWithRetry(prompt: string, opts: GenerateTextOptions = {}): Promise<AiResult> {
    if (!this.apiKey) return this.generateText(prompt, opts);
    try {
      return await this.generateText(prompt, opts);
    } catch (e) {
      if (!(e instanceof GeminiError)) throw e;
      if ((e.kind === "not_found" || e.kind === "server") && this.model !== FALLBACK_MODEL) {
        // Retired model (404) or overloaded model (5xx): the lite model
        // is a different model, so try it once instead of hammering the
        // overloaded one.
        const fallback = new GeminiClient({
          apiKey: this.apiKey,
          model: FALLBACK_MODEL,
          fetchFn: this.fetchFn,
          sleep: this.sleep,
          onAiCall: this.onAiCall,
        });
        try {
          const res = await fallback.generateText(prompt, opts);
          return { ...res, model: FALLBACK_MODEL };
        } catch (fallbackErr) {
          if (
            fallbackErr instanceof GeminiError &&
            (fallbackErr.kind === "server" || (fallbackErr.kind === "quota" && !fallbackErr.dailyQuota))
          ) {
            const waitMs = Math.min((fallbackErr.retryAfterSeconds ?? 2) * 1000, 5_000);
            await this.sleep(waitMs);
            const res = await fallback.generateText(prompt, opts);
            return { ...res, model: FALLBACK_MODEL };
          }
          throw fallbackErr;
        }
      }
      if (e.kind === "quota" && !e.dailyQuota) {
        const waitMs = Math.min((e.retryAfterSeconds ?? 2) * 1000, 10_000);
        await this.sleep(waitMs);
        return this.generateText(prompt, opts);
      }
      throw e;
    }
  }

  // -- High-level AI Studio features (Prompt 5.1) -------------------------

  async generateCaption(options: CaptionOptions): Promise<AiResult> {
    if (!this.apiKey) {
      return { text: demoCaption(options), model: "demo", source: "demo" };
    }
    const prompt = buildCaptionPrompt(options);
    return this.generateTextWithRetry(prompt, { usageFeature: "caption" });
  }

  async suggestHashtags(topic: string, platform: string, language: AiLanguage = "bn"): Promise<AiResult> {
    if (!this.apiKey) {
      return { text: demoHashtags(topic, platform, language), model: "demo", source: "demo" };
    }
    return this.generateTextWithRetry(buildHashtagPrompt(topic, platform, language), {
      usageFeature: "hashtags",
    });
  }

  async rewrite(options: RewriteOptions): Promise<AiResult> {
    if (!this.apiKey) {
      return { text: demoRewrite(options), model: "demo", source: "demo" };
    }
    return this.generateTextWithRetry(buildRewritePrompt(options), { usageFeature: "rewrite" });
  }

  async generateIdeas(topic: string, count = 5, language: AiLanguage = "bn"): Promise<AiResult> {
    if (!this.apiKey) {
      return { text: demoIdeas(topic, count, language), model: "demo", source: "demo" };
    }
    return this.generateTextWithRetry(buildIdeasPrompt(topic, count, language), {
      usageFeature: "ideas",
    });
  }

  /**
   * Phase 11: layout suggestions from Gemini (BYOK). With no key this
   * returns [] — never a faked idea — so the caller shows the
   * preset-based suggestions only. A bad or empty reply also returns
   * [] (parseLayoutResponse never throws). Real API failures
   * (quota/auth/server) still throw GeminiError so the UI can say why.
   */
  async suggestLayouts(input: SuggestLayoutsInput): Promise<LayoutIdea[]> {
    if (!this.apiKey) return [];
    if (input.presets.length === 0) return [];
    const res = await this.generateTextWithRetry(buildLayoutPrompt(input), {
      jsonSchema: LAYOUT_JSON_SCHEMA,
      maxOutputTokens: 512,
    });
    return parseLayoutResponse(res.text, input.presets);
  }

  /**
   * Translate a caption into another language (Phase 11). Unlike the
   * caption/idea features this has NO demo fallback: a translation
   * must never be faked, so with no key it THROWS GeminiError
   * ("no_key") and the UI shows "add your key" instead — there is no
   * local translation engine in the app. Empty text or an unsupported
   * target language throws "invalid_input" before any HTTP call.
   * Hashtags, names and tone are preserved via the prompt (see
   * buildTranslatePrompt); the translated text is returned as-is and
   * the UI shows it as an editable alternative, never overwriting
   * the original caption silently.
   */
  async translateCaption(text: string, targetLanguage: TranslationLanguage): Promise<AiResult> {
    if (!text.trim()) {
      throw new GeminiError("invalid_input", "Caption text is empty — nothing to translate.");
    }
    if (!isSupportedTranslationLanguage(targetLanguage)) {
      throw new GeminiError(
        "invalid_input",
        `Unsupported translation language: ${String(targetLanguage)}.`,
      );
    }
    if (!this.apiKey) {
      throw new GeminiError(
        "no_key",
        "No Gemini API key is set. Translation needs a Gemini key — there is no local translation engine.",
      );
    }
    return this.generateTextWithRetry(buildTranslatePrompt(text, targetLanguage));
  }

  /**
   * Bangla caption helper (v0.4.0 Phase 3): caption + exactly 5
   * hashtags + one comment question from a title/link/draft. No
   * key THROWS GeminiError("no_key") — never a faked/demo caption.
   * Malformed model output throws "invalid_response". This only
   * generates text; it never schedules or publishes anything.
   */
  async generateBanglaCaptionBundle(
    input: BanglaCaptionInput,
  ): Promise<BanglaCaptionBundle> {
    if (!input.title?.trim() && !input.link?.trim() && !input.existingText?.trim()) {
      throw new GeminiError(
        "invalid_input",
        "Give a title, a link, or some draft text first.",
      );
    }
    if (!this.apiKey) {
      throw new GeminiError(
        "no_key",
        "No Gemini API key is set. Add your free Gemini key in Settings to use the Bangla caption helper.",
      );
    }
    const res = await this.generateTextWithRetry(buildBanglaCaptionPrompt(input), {
      jsonSchema: BANGLA_CAPTION_JSON_SCHEMA,
      maxOutputTokens: 1024,
      usageFeature: "caption",
    });
    const bundle = parseBanglaCaptionResponse(res.text);
    if (!bundle) {
      throw new GeminiError(
        "invalid_response",
        "Gemini returned a caption that could not be read (needs a caption, exactly 5 hashtags and one question). Try again.",
      );
    }
    return bundle;
  }

  /**
   * Text-to-image with the user's own Gemini key (model
   * gemini-2.5-flash-image). With no key this THROWS GeminiError
   * ("no_key") — an image must never be faked with a demo picture,
   * so the UI shows "add your key" instead. Quota/auth/server errors
   * surface as GeminiError with the same kinds as text calls, so the
   * UI can show the matching Bangla message (incl. daily-quota).
   * If the primary model is retired (404), it is tried once more
   * with the docs' recommended migration model
   * (gemini-3.1-flash-lite-image) — same request shape.
   */
  async generateImage(
    prompt: string,
    opts: { aspectRatio?: ImageAspectRatio } = {},
  ): Promise<AiImageResult> {
    if (!this.apiKey) {
      throw new GeminiError("no_key", "No Gemini API key is set.");
    }
    if (!prompt.trim()) {
      throw new GeminiError("invalid_response", "Image prompt is empty.");
    }
    try {
      const result = await this.callImageModel(IMAGE_MODEL, prompt.trim(), opts.aspectRatio);
      this.onAiCall?.({ provider: "gemini", feature: "image", source: "gemini" });
      return result;
    } catch (e) {
      if (e instanceof GeminiError && e.kind === "not_found") {
        const result = await this.callImageModel(IMAGE_FALLBACK_MODEL, prompt.trim(), opts.aspectRatio);
        this.onAiCall?.({ provider: "gemini", feature: "image", source: "gemini" });
        return result;
      }
      throw e;
    }
  }

  /** One generateContent image call against a single model. */
  private async callImageModel(
    model: string,
    prompt: string,
    aspectRatio?: ImageAspectRatio,
  ): Promise<AiImageResult> {
    const generationConfig: Record<string, unknown> = {
      responseModalities: ["TEXT", "IMAGE"],
    };
    if (aspectRatio) {
      generationConfig.imageConfig = { aspectRatio };
    }
    const body: Record<string, unknown> = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig,
    };
    let res: AiHttpResponse;
    try {
      res = await this.fetchWithTimeout(
        generateContentUrl(model),
        {
          method: "POST",
          headers: { "x-goog-api-key": this.apiKey as string, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        this.imageTimeoutMs,
      );
    } catch (e) {
      if (e instanceof GeminiError) throw e;
      throw new GeminiError("network", `Could not reach the Gemini API: ${String(e)}`);
    }
    let parsed: GeminiImageResponseBody;
    try {
      parsed = (await res.json()) as GeminiImageResponseBody;
    } catch {
      throw new GeminiError("invalid_response", "Gemini returned a response that is not JSON.");
    }
    if (!res.ok) {
      throw this.errorFromStatus(res.status, parsed as GeminiResponseBody);
    }
    const parts = parsed.candidates?.[0]?.content?.parts ?? [];
    const imagePart = parts.find((p) => p.inlineData?.data);
    if (!imagePart?.inlineData?.data) {
      throw new GeminiError("empty_response", "Gemini returned no image.");
    }
    const mimeType = imagePart.inlineData.mimeType ?? "image/png";
    return {
      dataUrl: `data:${mimeType};base64,${imagePart.inlineData.data}`,
      mimeType,
      model,
      source: "gemini",
    };
  }
}
