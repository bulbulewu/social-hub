// Usage counting hooks — Phase 11 tests (mocked HTTP only: no real
// network call, no real API key anywhere).
import { describe, expect, it, vi } from "vitest";
import {
  GeminiClient,
  generatePollinationsImage,
  type AiCallRecord,
  type AiFetchFn,
  type AiHttpResponse,
  type PollinationsFetchFn,
  type PollinationsHttpResponse,
} from "../index";

function geminiOk(text: string): AiHttpResponse {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    text: async () => text,
  };
}

function geminiError(status: number): AiHttpResponse {
  return {
    ok: false,
    status,
    json: async () => ({ error: { code: status, message: "boom", status: "UNAVAILABLE" } }),
    text: async () => "boom",
  };
}

describe("GeminiClient usage counting (onAiCall)", () => {
  it("reports one successful text call with its feature", async () => {
    const calls: AiCallRecord[] = [];
    const fetchFn: AiFetchFn = async () => geminiOk("Hi!");
    const client = new GeminiClient({
      apiKey: "test-key",
      fetchFn,
      onAiCall: (c) => calls.push(c),
    });
    const res = await client.generateCaption({ platform: "facebook", topic: "tea", language: "bn" });
    expect(res.source).toBe("gemini");
    expect(calls).toEqual([{ provider: "gemini", feature: "caption", source: "gemini" }]);
  });

  it("reports the planner feature for a plan call", async () => {
    const calls: AiCallRecord[] = [];
    const fetchFn: AiFetchFn = async () => geminiOk('{"days": []}');
    const client = new GeminiClient({ apiKey: "k", fetchFn, onAiCall: (c) => calls.push(c) });
    await client.generateText("plan", { jsonSchema: { type: "object" }, usageFeature: "planner" });
    expect(calls).toEqual([{ provider: "gemini", feature: "planner", source: "gemini" }]);
  });

  it("never reports demo answers (no key, no network call)", async () => {
    const onAiCall = vi.fn();
    const client = new GeminiClient({ onAiCall });
    const res = await client.generateCaption({ platform: "facebook", topic: "tea", language: "bn" });
    expect(res.source).toBe("demo");
    expect(onAiCall).not.toHaveBeenCalled();
  });

  it("never reports a failed call", async () => {
    const onAiCall = vi.fn();
    const fetchFn: AiFetchFn = async () => geminiError(500);
    const client = new GeminiClient({ apiKey: "k", fetchFn, sleep: async () => {}, onAiCall });
    await expect(client.generateText("Hi")).rejects.toThrow();
    expect(onAiCall).not.toHaveBeenCalled();
  });

  it("reports a successful image call once", async () => {
    const calls: AiCallRecord[] = [];
    const fetchFn: AiFetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/png", data: "aGVsbG8=" } }] } },
        ],
      }),
      text: async () => "",
    });
    const client = new GeminiClient({ apiKey: "k", fetchFn, onAiCall: (c) => calls.push(c) });
    const res = await client.generateImage("a cat");
    expect(res.source).toBe("gemini");
    expect(calls).toEqual([{ provider: "gemini", feature: "image", source: "gemini" }]);
  });
});

describe("generatePollinationsImage usage counting (onCall)", () => {
  const okImage: PollinationsHttpResponse = {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === "content-type" ? "image/jpeg" : null) },
    arrayBuffer: async () => new Uint8Array([0xff, 0xd8]).buffer,
    text: async () => "",
  };

  it("calls onCall once on a successful image fetch", async () => {
    const onCall = vi.fn();
    const fetchFn: PollinationsFetchFn = async () => okImage;
    const res = await generatePollinationsImage("a cat", { fetchFn, onCall });
    expect(res.source).toBe("pollinations");
    expect(onCall).toHaveBeenCalledTimes(1);
  });

  it("never calls onCall when the fetch fails", async () => {
    const onCall = vi.fn();
    const fetchFn: PollinationsFetchFn = async () => ({ ...okImage, ok: false, status: 429 });
    await expect(generatePollinationsImage("a cat", { fetchFn, onCall })).rejects.toThrow();
    expect(onCall).not.toHaveBeenCalled();
  });
});
