// Pollinations.ai — free anonymous text-to-image (Phase 10 fix-up).
//
// Verified live 2026-12-02 from this VM: GET
//   https://image.pollinations.ai/prompt/{url-encoded-prompt}?width=1024&height=1024&model=flux&seed=42&nologo=true
// returns a real JPEG (256x256 test: HTTP 200, image/jpeg, 9,769 bytes)
// with NO key and NO registration. The current docs' host
// (https://gen.pollinations.ai/image/{prompt}, APIDOCS.md v0.3.0,
// fetched 2026-12-02) answers 401 "A valid API key is required"
// without a key — so this provider uses the legacy image.pollinations.ai
// host on purpose, NOT gen.pollinations.ai.
//
// Docs (APIDOCS.md, fetched 2026-12-02, GET /image/{prompt}):
//  - "Identical requests may be answered from a shared cache, also
//    for callers without an API key. Change the prompt or `seed` to
//    get a new image." A random seed per call forces a fresh image.
//  - Model `flux` = alias for black-forest-labs/flux.1-schnell.
//    width/height 64–8192 px per side, sides divisible by 8, backend
//    cap ~1,048,576 total pixels (oversized requests are scaled down).
//  - seed range -1…2147483647 (default 0); -1 is random.
//  - Response 200 returns the image bytes (jpeg/png/webp/gif/svg).
// Anonymous tier is throttled (~1 request per 15 seconds) and may
// carry a watermark; nologo=true asks for none. No key is ever sent
// — do NOT add one here (registering at auth.pollinations.ai is a
// user choice, not something this code does).
import type { AiImageResult, ImageAspectRatio } from "./client.js";

export const POLLINATIONS_IMAGE_BASE = "https://image.pollinations.ai";
export const POLLINATIONS_IMAGE_MODEL = "flux";

/** Pixel size per social aspect ratio (flux: sides divisible by 8, ≤ ~1 MP). */
export const POLLINATIONS_DIMENSIONS: Record<ImageAspectRatio, { width: number; height: number }> = {
  "1:1": { width: 1024, height: 1024 },
  "9:16": { width: 576, height: 1024 },
  "16:9": { width: 1024, height: 576 },
  "4:3": { width: 1024, height: 768 },
  "3:4": { width: 768, height: 1024 },
};

/** Random seed in the docs' range, so each call gets a fresh image. */
export function randomPollinationsSeed(): number {
  return Math.floor(Math.random() * 2147483647);
}

/** The exact GET URL for one image. Seed defaults to random. */
export function pollinationsImageUrl(
  prompt: string,
  opts: { aspectRatio?: ImageAspectRatio; seed?: number } = {},
): string {
  const { width, height } = POLLINATIONS_DIMENSIONS[opts.aspectRatio ?? "1:1"];
  const seed = opts.seed ?? randomPollinationsSeed();
  return `${POLLINATIONS_IMAGE_BASE}/prompt/${encodeURIComponent(prompt.trim())}?width=${width}&height=${height}&model=${POLLINATIONS_IMAGE_MODEL}&seed=${seed}&nologo=true`;
}

export type PollinationsErrorKind =
  | "rate_limited"
  | "network"
  | "server"
  | "empty_response"
  | "invalid_response";

export class PollinationsError extends Error {
  kind: PollinationsErrorKind;
  /** Seconds to wait before retrying, when known. */
  retryAfterSeconds?: number;

  constructor(
    kind: PollinationsErrorKind,
    message: string,
    opts: { retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = "PollinationsError";
    this.kind = kind;
    this.retryAfterSeconds = opts.retryAfterSeconds;
  }
}

/** Minimal GET transport so tests can inject a mock. */
export interface PollinationsHttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export type PollinationsFetchFn = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<PollinationsHttpResponse>;

export const fetchPollinationsHttp: PollinationsFetchFn = async (url, init) => {
  const res = await fetch(url, { signal: init?.signal });
  return {
    ok: res.ok,
    status: res.status,
    headers: res.headers,
    arrayBuffer: () => res.arrayBuffer(),
    text: () => res.text(),
  };
};

/**
 * Free text-to-image with no key. Returns the same AiImageResult
 * shape as GeminiClient.generateImage (data URL the editor can load),
 * with source "pollinations". A 429 maps to "rate_limited" so the UI
 * can tell the user to wait a few seconds and try again.
 */
export async function generatePollinationsImage(
  prompt: string,
  opts: {
    aspectRatio?: ImageAspectRatio;
    seed?: number;
    fetchFn?: PollinationsFetchFn;
    signal?: AbortSignal;
    /**
     * Phase 11 usage counting: called once on a successful image
     * fetch. Same shared counting contract as GeminiClient.onAiCall —
     * the web app passes its local-storage recorder here.
     */
    onCall?: () => void;
  } = {},
): Promise<AiImageResult> {
  if (!prompt.trim()) {
    throw new PollinationsError("invalid_response", "Image prompt is empty.");
  }
  const fetchFn = opts.fetchFn ?? fetchPollinationsHttp;
  let res: PollinationsHttpResponse;
  try {
    res = await fetchFn(pollinationsImageUrl(prompt, opts), { signal: opts.signal });
  } catch (e) {
    throw new PollinationsError("network", `Could not reach Pollinations: ${String(e)}`);
  }
  if (!res.ok) {
    if (res.status === 429) {
      throw new PollinationsError(
        "rate_limited",
        "Pollinations is throttling anonymous requests — wait a few seconds and try again.",
        { retryAfterSeconds: 15 },
      );
    }
    throw new PollinationsError("server", `Pollinations returned HTTP ${res.status}.`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.startsWith("image/")) {
    throw new PollinationsError(
      "invalid_response",
      "Pollinations returned a response that is not an image.",
    );
  }
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new PollinationsError("empty_response", "Pollinations returned an empty image.");
  }
  // Successful image fetch only — failures above never report.
  opts.onCall?.();
  const mimeType = contentType.split(";")[0].trim();
  return {
    dataUrl: `data:${mimeType};base64,${arrayBufferToBase64(buffer)}`,
    mimeType,
    model: POLLINATIONS_IMAGE_MODEL,
    source: "pollinations",
  };
}

/** Chunked btoa (same pattern as packages/ai keystore.ts). */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
