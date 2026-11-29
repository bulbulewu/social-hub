// Stock photos (Phase 6): Unsplash + Pexels free APIs, BYOK only.
// The user's own key is sent straight to the provider — never to a
// Social Hub server. With NO key, no provider endpoint is ever called:
// the UI gets clearly-labelled demo placeholders (local SVG gradients,
// "ডেমো") instead. Attribution (photographer + source link) is kept
// on every real photo, as both providers' terms require.
//
// Endpoints (free tiers, no account needed beyond the key):
//  - Unsplash: GET https://api.unsplash.com/search/photos?query=…&per_page=12
//    with `client_id=<key>` (free tier: 50 requests/hour).
//  - Pexels:   GET https://api.pexels.com/v1/search?query=…&per_page=12
//    with header `Authorization: <key>` (free tier: 200 requests/hour).
export type StockProviderId = "unsplash" | "pexels";

export interface StockPhoto {
  id: string;
  provider: StockProviderId | "demo";
  thumbUrl: string;
  fullUrl: string;
  alt: string;
  photographer: string;
  photographerUrl: string;
  sourceUrl: string;
  /** True for the local demo placeholders (no key). */
  demo: boolean;
}

export type StockErrorKind = "no_key" | "auth" | "quota" | "server" | "network";

export class StockError extends Error {
  kind: StockErrorKind;

  constructor(kind: StockErrorKind, message: string) {
    super(message);
    this.name = "StockError";
    this.kind = kind;
  }
}

export interface StockHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type StockFetchFn = (url: string, init: { headers: Record<string, string> }) => Promise<StockHttpResponse>;

export function stockSearchUrl(provider: StockProviderId, query: string, apiKey: string): string {
  const q = encodeURIComponent(query.trim());
  if (provider === "unsplash") {
    return `https://api.unsplash.com/search/photos?query=${q}&per_page=12&client_id=${encodeURIComponent(apiKey)}`;
  }
  return `https://api.pexels.com/v1/search?query=${q}&per_page=12`;
}

const DEMO_GRADIENTS: [string, string][] = [
  ["#2563EB", "#7C3AED"],
  ["#EA580C", "#DB2777"],
  ["#059669", "#0EA5E9"],
  ["#DC2626", "#F59E0B"],
  ["#4F46E5", "#06B6D4"],
  ["#65A30D", "#14B8A6"],
];

function demoSvg(hueA: string, hueB: string, label: string, index: number): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${hueA}"/><stop offset="1" stop-color="${hueB}"/>` +
    `</linearGradient></defs><rect width="600" height="400" fill="url(#g)"/>` +
    `<circle cx="480" cy="90" r="70" fill="#ffffff" opacity="0.25"/>` +
    `<circle cx="120" cy="320" r="90" fill="#ffffff" opacity="0.15"/>` +
    `<text x="300" y="190" font-family="sans-serif" font-size="42" font-weight="bold" fill="#ffffff" text-anchor="middle">ডেমো</text>` +
    `<text x="300" y="240" font-family="sans-serif" font-size="24" fill="#ffffff" text-anchor="middle">${label} ${index + 1}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Demo placeholders shown when the user has no stock key. Local SVG
 * gradients only — no network, no fake "real photo" claim. The label
 * is part of the image itself so it cannot be mistaken for stock.
 */
export function demoStockPhotos(query: string, count = 6): StockPhoto[] {
  const label = query.trim() ? query.trim().slice(0, 24) : "স্টক";
  return Array.from({ length: count }, (_, i) => {
    const [a, b] = DEMO_GRADIENTS[i % DEMO_GRADIENTS.length] as [string, string];
    const url = demoSvg(a, b, label, i);
    return {
      id: `demo_${i}`,
      provider: "demo" as const,
      thumbUrl: url,
      fullUrl: url,
      alt: `ডেমো ছবি ${i + 1} — ${label}`,
      photographer: "ডেমো",
      photographerUrl: "",
      sourceUrl: "",
      demo: true,
    };
  });
}

interface UnsplashResult {
  id: string;
  alt_description?: string | null;
  urls?: { small?: string; regular?: string };
  user?: { name?: string; links?: { html?: string } };
  links?: { html?: string };
}

interface PexelsPhoto {
  id: number;
  alt?: string;
  src?: { medium?: string; large?: string };
  photographer?: string;
  photographer_url?: string;
  url?: string;
}

function parseUnsplash(body: unknown): StockPhoto[] {
  const results = (body as { results?: UnsplashResult[] }).results ?? [];
  return results
    .filter((r) => r.urls?.small && r.urls?.regular)
    .map((r) => ({
      id: `unsplash_${r.id}`,
      provider: "unsplash" as const,
      thumbUrl: r.urls?.small as string,
      fullUrl: r.urls?.regular as string,
      alt: r.alt_description ?? "",
      photographer: r.user?.name ?? "Unsplash",
      photographerUrl: r.user?.links?.html ?? "https://unsplash.com",
      sourceUrl: r.links?.html ?? "https://unsplash.com",
      demo: false,
    }));
}

function parsePexels(body: unknown): StockPhoto[] {
  const photos = (body as { photos?: PexelsPhoto[] }).photos ?? [];
  return photos
    .filter((p) => p.src?.medium && p.src?.large)
    .map((p) => ({
      id: `pexels_${p.id}`,
      provider: "pexels" as const,
      thumbUrl: p.src?.medium as string,
      fullUrl: p.src?.large as string,
      alt: p.alt ?? "",
      photographer: p.photographer ?? "Pexels",
      photographerUrl: p.photographer_url ?? "https://www.pexels.com",
      sourceUrl: p.url ?? "https://www.pexels.com",
      demo: false,
    }));
}

/**
 * Search a stock provider. Requires the user's own key — with no key
 * this throws StockError("no_key") and makes NO network call. Callers
 * show demo placeholders instead (see demoStockPhotos).
 */
export async function searchStockPhotos(opts: {
  provider: StockProviderId;
  query: string;
  apiKey: string | null;
  fetchFn: StockFetchFn;
}): Promise<{ source: StockProviderId; photos: StockPhoto[] }> {
  const { provider, query, apiKey, fetchFn } = opts;
  if (!query.trim()) throw new StockError("no_key", "Search query is empty.");
  if (!apiKey?.trim()) throw new StockError("no_key", `No ${provider} API key is set.`);
  const url = stockSearchUrl(provider, query, apiKey.trim());
  const headers: Record<string, string> =
    provider === "pexels" ? { Authorization: apiKey.trim() } : {};
  let res: StockHttpResponse;
  try {
    res = await fetchFn(url, { headers });
  } catch (e) {
    throw new StockError("network", `Could not reach ${provider}: ${String(e)}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new StockError("server", `${provider} returned a response that is not JSON.`);
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new StockError("auth", `The ${provider} key was rejected (HTTP ${res.status}).`);
    }
    if (res.status === 429) {
      throw new StockError("quota", `The ${provider} free-tier rate limit was hit (HTTP 429).`);
    }
    throw new StockError("server", `${provider} error (HTTP ${res.status}).`);
  }
  const photos = provider === "unsplash" ? parseUnsplash(body) : parsePexels(body);
  return { source: provider, photos };
}
