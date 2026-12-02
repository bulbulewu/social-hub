// Gemini image-generation tests (Phase 6). Mocked HTTP only: no real
// network call, no real API key anywhere.
import { describe, expect, it, vi } from "vitest";
import {
  GeminiClient,
  GeminiError,
  IMAGE_FALLBACK_MODEL,
  IMAGE_MODEL,
  generateContentUrl,
  type AiFetchFn,
  type AiHttpResponse,
} from "../client";

const IMAGE_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function imageOk(): AiHttpResponse {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          content: {
            parts: [
              { text: "Here is your image." },
              { inlineData: { mimeType: "image/png", data: IMAGE_B64 } },
            ],
          },
        },
      ],
    }),
    text: async () => "",
  };
}

function errorRes(status: number, body: unknown): AiHttpResponse {
  return { ok: false, status, json: async () => body, text: async () => JSON.stringify(body) };
}

describe("GeminiClient.generateImage", () => {
  it("calls the image model with TEXT+IMAGE modalities and returns a data URL", async () => {
    const calls: { url: string; init: unknown }[] = [];
    const fetchFn: AiFetchFn = async (url, init) => {
      calls.push({ url, init });
      return imageOk();
    };
    const client = new GeminiClient({ apiKey: "test-key-123", fetchFn });
    const res = await client.generateImage("a sunny tea stall in Dhaka", { aspectRatio: "4:3" });
    expect(res.source).toBe("gemini");
    expect(res.model).toBe(IMAGE_MODEL);
    expect(res.mimeType).toBe("image/png");
    expect(res.dataUrl).toBe(`data:image/png;base64,${IMAGE_B64}`);
    expect(calls[0]?.url).toBe(generateContentUrl(IMAGE_MODEL));
    const body = JSON.parse((calls[0]?.init as { body: string }).body) as Record<string, unknown>;
    const cfg = body.generationConfig as Record<string, unknown>;
    expect(cfg.responseModalities).toEqual(["TEXT", "IMAGE"]);
    expect((cfg.imageConfig as Record<string, unknown>).aspectRatio).toBe("4:3");
    expect((calls[0]?.init as { headers: Record<string, string> }).headers["x-goog-api-key"]).toBe("test-key-123");
  });

  it("with no key throws no_key and makes no HTTP call (never fakes an image)", async () => {
    const fetchFn = vi.fn(async () => imageOk());
    const client = new GeminiClient({ fetchFn });
    await expect(client.generateImage("a cat")).rejects.toMatchObject({
      kind: "no_key",
    } satisfies Partial<GeminiError>);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("throws empty_response when the model returns text but no image part", async () => {
    const fetchFn: AiFetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "no image" }] } }] }),
      text: async () => "",
    });
    const client = new GeminiClient({ apiKey: "k", fetchFn });
    await expect(client.generateImage("a cat")).rejects.toMatchObject({ kind: "empty_response" });
  });

  it("falls back to the docs' migration model once when the primary model 404s", async () => {
    const calls: string[] = [];
    const fetchFn: AiFetchFn = async (url) => {
      calls.push(url);
      if (url === generateContentUrl(IMAGE_MODEL)) {
        return errorRes(404, { error: { code: 404, message: "Model not found", status: "NOT_FOUND" } });
      }
      return imageOk();
    };
    const client = new GeminiClient({ apiKey: "test-key-123", fetchFn });
    const res = await client.generateImage("a cat", { aspectRatio: "9:16" });
    expect(res.model).toBe(IMAGE_FALLBACK_MODEL);
    expect(res.dataUrl).toBe(`data:image/png;base64,${IMAGE_B64}`);
    expect(calls).toEqual([generateContentUrl(IMAGE_MODEL), generateContentUrl(IMAGE_FALLBACK_MODEL)]);
  });

  it("surfaces not_found when the fallback model 404s too (no endless retry)", async () => {
    const calls: string[] = [];
    const fetchFn: AiFetchFn = async (url) => {
      calls.push(url);
      return errorRes(404, { error: { code: 404, message: "Model not found", status: "NOT_FOUND" } });
    };
    const client = new GeminiClient({ apiKey: "test-key-123", fetchFn });
    await expect(client.generateImage("a cat")).rejects.toMatchObject({ kind: "not_found" });
    expect(calls).toHaveLength(2);
  });

  it("maps a 429 to quota (daily when PerDay) and a 401 to auth", async () => {
    const daily: AiFetchFn = async () =>
      errorRes(429, {
        error: {
          code: 429,
          message: "Quota exceeded for metric GenerateRequestsPerDayPerProjectPerModel-FreeTier",
          status: "RESOURCE_EXHAUSTED",
          details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }],
        },
      });
    const client = new GeminiClient({ apiKey: "k", fetchFn: daily });
    await expect(client.generateImage("a cat")).rejects.toMatchObject({ kind: "quota", dailyQuota: true });

    const auth: AiFetchFn = async () =>
      errorRes(401, { error: { code: 401, message: "API key not valid", status: "UNAUTHENTICATED" } });
    const client2 = new GeminiClient({ apiKey: "bad", fetchFn: auth });
    await expect(client2.generateImage("a cat")).rejects.toMatchObject({ kind: "auth" });
  });
});
