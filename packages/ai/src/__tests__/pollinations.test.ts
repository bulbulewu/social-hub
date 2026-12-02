// Pollinations free image-generation tests (Phase 10 fix-up).
// Mocked HTTP only: no real network call. The live endpoint was
// verified once from this VM (2026-12-02): image.pollinations.ai
// returns a real JPEG with no key, while gen.pollinations.ai 401s
// without a key — that is why the provider uses the legacy host.
import { describe, expect, it } from "vitest";
import {
  POLLINATIONS_DIMENSIONS,
  POLLINATIONS_IMAGE_MODEL,
  generatePollinationsImage,
  pollinationsImageUrl,
  PollinationsError,
  type PollinationsFetchFn,
  type PollinationsHttpResponse,
} from "../pollinations";

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

function res(
  opts: {
    ok?: boolean;
    status?: number;
    contentType?: string | null;
    bytes?: Uint8Array;
  } = {},
): PollinationsHttpResponse {
  const bytes = opts.bytes ?? JPEG_BYTES;
  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    headers: { get: (name: string) => (name === "content-type" ? (opts.contentType ?? "image/jpeg") : null) },
    arrayBuffer: async () => {
      const copy = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(copy).set(bytes);
      return copy;
    },
    text: async () => "",
  };
}

describe("pollinationsImageUrl", () => {
  it("builds the legacy anonymous URL with size, flux model, seed and nologo", () => {
    const url = pollinationsImageUrl("a red apple on a table", { aspectRatio: "1:1", seed: 42 });
    expect(url).toBe(
      "https://image.pollinations.ai/prompt/a%20red%20apple%20on%20a%20table?width=1024&height=1024&model=flux&seed=42&nologo=true",
    );
  });

  it("maps every social aspect ratio to flux-legal dimensions (sides divisible by 8)", () => {
    const expected: Record<string, { width: number; height: number }> = {
      "1:1": { width: 1024, height: 1024 },
      "9:16": { width: 576, height: 1024 },
      "16:9": { width: 1024, height: 576 },
      "4:3": { width: 1024, height: 768 },
      "3:4": { width: 768, height: 1024 },
    };
    for (const [ratio, size] of Object.entries(expected)) {
      expect(POLLINATIONS_DIMENSIONS[ratio as keyof typeof POLLINATIONS_DIMENSIONS]).toEqual(size);
      const url = pollinationsImageUrl("x", {
        aspectRatio: ratio as keyof typeof POLLINATIONS_DIMENSIONS,
        seed: 1,
      });
      expect(url).toContain(`width=${size.width}&height=${size.height}`);
    }
  });

  it("URL-encodes the prompt and uses a random seed when none is given", () => {
    const url = pollinationsImageUrl("ঢাকার চায়ের দোকান");
    expect(url).toContain("/prompt/%E0%A6%A2%E0%A6%BE%E0%A6%95%E0%A6%BE%E0%A6%B0");
    const seed = Number(new URL(url).searchParams.get("seed"));
    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThanOrEqual(0);
    expect(seed).toBeLessThan(2147483647);
  });
});

describe("generatePollinationsImage", () => {
  it("GETs the image URL and returns a JPEG data URL with source pollinations", async () => {
    const calls: string[] = [];
    const fetchFn: PollinationsFetchFn = async (url) => {
      calls.push(url);
      return res();
    };
    const out = await generatePollinationsImage("a red apple", { aspectRatio: "3:4", seed: 7, fetchFn });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(
      "https://image.pollinations.ai/prompt/a%20red%20apple?width=768&height=1024&model=flux&seed=7&nologo=true",
    );
    expect(out.source).toBe("pollinations");
    expect(out.model).toBe(POLLINATIONS_IMAGE_MODEL);
    expect(out.mimeType).toBe("image/jpeg");
    // 0xff 0xd8 0xff 0xe0 0x00 0x10 0x4a 0x46 base64
    expect(out.dataUrl).toBe("data:image/jpeg;base64,/9j/4AAQSkY=");
  });

  it("maps a 429 to rate_limited with a 15s retry hint", async () => {
    const fetchFn: PollinationsFetchFn = async () => res({ ok: false, status: 429 });
    await expect(generatePollinationsImage("a cat", { fetchFn })).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: 15,
    } satisfies Partial<PollinationsError>);
  });

  it("maps a 500 to server and a thrown fetch to network", async () => {
    const server: PollinationsFetchFn = async () => res({ ok: false, status: 500 });
    await expect(generatePollinationsImage("a cat", { fetchFn: server })).rejects.toMatchObject({
      kind: "server",
    });
    const down: PollinationsFetchFn = async () => {
      throw new Error("ECONNREFUSED");
    };
    await expect(generatePollinationsImage("a cat", { fetchFn: down })).rejects.toMatchObject({
      kind: "network",
    });
  });

  it("rejects a 200 non-image body as invalid_response and an empty body as empty_response", async () => {
    const json: PollinationsFetchFn = async () => res({ contentType: "application/json" });
    await expect(generatePollinationsImage("a cat", { fetchFn: json })).rejects.toMatchObject({
      kind: "invalid_response",
    });
    const empty: PollinationsFetchFn = async () => res({ bytes: new Uint8Array(0) });
    await expect(generatePollinationsImage("a cat", { fetchFn: empty })).rejects.toMatchObject({
      kind: "empty_response",
    });
  });

  it("rejects an empty prompt without making any call", async () => {
    let called = false;
    const fetchFn: PollinationsFetchFn = async () => {
      called = true;
      return res();
    };
    await expect(generatePollinationsImage("   ", { fetchFn })).rejects.toMatchObject({
      kind: "invalid_response",
    });
    expect(called).toBe(false);
  });
});
