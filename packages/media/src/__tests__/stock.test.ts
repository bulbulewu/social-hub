// Stock search tests (Phase 6). Mocked HTTP only — no real provider
// call, no real API key anywhere. The key rule under test: without a
// key, fetch is NEVER called; the UI gets demo placeholders instead.
import { describe, expect, it, vi } from "vitest";
import {
  demoStockPhotos,
  searchStockPhotos,
  StockError,
  stockSearchUrl,
  type StockFetchFn,
  type StockHttpResponse,
} from "../stock";

function okRes(body: unknown): StockHttpResponse {
  return { ok: true, status: 200, json: async () => body };
}

function errRes(status: number): StockHttpResponse {
  return { ok: false, status, json: async () => ({}) };
}

describe("stockSearchUrl", () => {
  it("builds the Unsplash URL with the key as client_id", () => {
    expect(stockSearchUrl("unsplash", "tea stall", "KEY123")).toBe(
      "https://api.unsplash.com/search/photos?query=tea%20stall&per_page=12&client_id=KEY123",
    );
  });

  it("builds the Pexels URL (key goes in the Authorization header)", () => {
    expect(stockSearchUrl("pexels", "tea stall", "KEY123")).toBe(
      "https://api.pexels.com/v1/search?query=tea%20stall&per_page=12",
    );
  });
});

describe("demoStockPhotos", () => {
  it("returns local placeholders labelled ডেমো, with no network", () => {
    const photos = demoStockPhotos("চা");
    expect(photos).toHaveLength(6);
    for (const p of photos) {
      expect(p.demo).toBe(true);
      expect(p.provider).toBe("demo");
      expect(p.thumbUrl.startsWith("data:image/svg+xml")).toBe(true);
      expect(p.alt).toMatch(/ডেমো/);
      expect(p.photographer).toBe("ডেমো");
    }
  });
});

describe("searchStockPhotos", () => {
  it("with no key throws no_key and never calls fetch", async () => {
    const fetchFn = vi.fn(async () => okRes({ results: [] }));
    await expect(
      searchStockPhotos({ provider: "unsplash", query: "tea", apiKey: null, fetchFn }),
    ).rejects.toMatchObject({ kind: "no_key" } satisfies Partial<StockError>);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("parses Unsplash results and keeps attribution", async () => {
    const calls: { url: string; init: unknown }[] = [];
    const fetchFn: StockFetchFn = async (url, init) => {
      calls.push({ url, init });
      return okRes({
        results: [
          {
            id: "abc",
            alt_description: "a tea stall",
            urls: { small: "https://img/small.jpg", regular: "https://img/reg.jpg" },
            user: { name: "Asha", links: { html: "https://unsplash.com/@asha" } },
            links: { html: "https://unsplash.com/photos/abc" },
          },
        ],
      });
    };
    const res = await searchStockPhotos({ provider: "unsplash", query: "tea", apiKey: "K", fetchFn });
    expect(res.source).toBe("unsplash");
    expect(res.photos[0]).toMatchObject({
      photographer: "Asha",
      photographerUrl: "https://unsplash.com/@asha",
      sourceUrl: "https://unsplash.com/photos/abc",
      demo: false,
    });
    expect(calls[0]?.url).toContain("api.unsplash.com/search/photos");
  });

  it("parses Pexels results and sends the key as Authorization", async () => {
    let auth = "";
    const fetchFn: StockFetchFn = async (_url, init) => {
      auth = init.headers.Authorization ?? "";
      return okRes({
        photos: [
          {
            id: 42,
            alt: "tea",
            src: { medium: "https://img/m.jpg", large: "https://img/l.jpg" },
            photographer: "Rahim",
            photographer_url: "https://www.pexels.com/@rahim",
            url: "https://www.pexels.com/photo/42",
          },
        ],
      });
    };
    const res = await searchStockPhotos({ provider: "pexels", query: "tea", apiKey: "PX", fetchFn });
    expect(auth).toBe("PX");
    expect(res.photos[0]).toMatchObject({ photographer: "Rahim", demo: false });
  });

  it("maps 401 to auth, 429 to quota, 500 to server", async () => {
    for (const [status, kind] of [[401, "auth"], [429, "quota"], [500, "server"]] as const) {
      const fetchFn: StockFetchFn = async () => errRes(status);
      await expect(
        searchStockPhotos({ provider: "pexels", query: "tea", apiKey: "K", fetchFn }),
      ).rejects.toMatchObject({ kind });
    }
  });

  it("maps a thrown fetch to network", async () => {
    const fetchFn: StockFetchFn = async () => {
      throw new Error("offline");
    };
    await expect(
      searchStockPhotos({ provider: "unsplash", query: "tea", apiKey: "K", fetchFn }),
    ).rejects.toMatchObject({ kind: "network" });
  });
});
