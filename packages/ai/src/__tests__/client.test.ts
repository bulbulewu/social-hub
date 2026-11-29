// Gemini client tests (Phase 5, Prompt 5.1 — AGENTS.md rule 7).
// Mocked HTTP only: no real network call, no real API key anywhere.
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MODEL,
  FALLBACK_MODEL,
  GeminiClient,
  GeminiError,
  generateContentUrl,
  type AiFetchFn,
  type AiHttpResponse,
} from "../client";

function geminiOk(text: string): AiHttpResponse {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    text: async () => text,
  };
}

function geminiError(status: number, body: unknown): AiHttpResponse {
  return { ok: false, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function quotaBody(retryDelay = "12s", quotaId = "GenerateRequestsPerMinutePerProjectPerModel-FreeTier") {
  return {
    error: {
      code: 429,
      message: `You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 2. Please retry in ${retryDelay}.`,
      status: "RESOURCE_EXHAUSTED",
      details: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay },
        { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId }] },
      ],
    },
  };
}

describe("GeminiClient", () => {
  it("calls the real endpoint shape with x-goog-api-key header", async () => {
    const calls: { url: string; init: unknown }[] = [];
    const fetchFn: AiFetchFn = async (url, init) => {
      calls.push({ url, init });
      return geminiOk("Hello!");
    };
    const client = new GeminiClient({ apiKey: "test-key-123", fetchFn });
    const res = await client.generateText("Hi");
    expect(res.source).toBe("gemini");
    expect(res.text).toBe("Hello!");
    expect(calls[0]?.url).toBe(generateContentUrl(DEFAULT_MODEL));
    const init = calls[0]?.init as { headers: Record<string, string>; body: string };
    expect(init.headers["x-goog-api-key"]).toBe("test-key-123");
    expect(JSON.parse(init.body).contents[0].parts[0].text).toBe("Hi");
  });

  it("uses JSON mode (responseMimeType + responseSchema) for schema calls", async () => {
    let body: Record<string, unknown> = {};
    const fetchFn: AiFetchFn = async (_url, init) => {
      body = JSON.parse(init.body) as Record<string, unknown>;
      return geminiOk('{"days": []}');
    };
    const client = new GeminiClient({ apiKey: "k", fetchFn });
    await client.generateText("plan", {
      jsonSchema: { type: "object", properties: { days: { type: "array" } }, required: ["days"] },
    });
    const cfg = body.generationConfig as Record<string, unknown>;
    expect(cfg.responseMimeType).toBe("application/json");
    expect((cfg.responseSchema as Record<string, unknown>).type).toBe("object");
  });

  it("with no key, returns a clearly-labelled demo result and makes no HTTP call", async () => {
    const fetchFn = vi.fn(async () => geminiOk("never"));
    const client = new GeminiClient({ fetchFn });
    expect(client.demoMode).toBe(true);
    const res = await client.generateCaption({ platform: "facebook", topic: "চা", language: "bn" });
    expect(res.source).toBe("demo");
    expect(res.model).toBe("demo");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("maps a 429 RESOURCE_EXHAUSTED to a quota error with retry delay", async () => {
    const fetchFn: AiFetchFn = async () => geminiError(429, quotaBody("12s"));
    const client = new GeminiClient({ apiKey: "k", fetchFn });
    await expect(client.generateText("Hi")).rejects.toMatchObject({
      kind: "quota",
      retryAfterSeconds: 12,
      dailyQuota: false,
    });
    try {
      await client.generateText("Hi");
    } catch (e) {
      expect(e).toBeInstanceOf(GeminiError);
      expect((e as GeminiError).kind).toBe("quota");
    }
  });

  it("marks a PerDay 429 as daily quota (no retry until midnight Pacific)", async () => {
    const fetchFn: AiFetchFn = async () =>
      geminiError(429, quotaBody("5s", "GenerateRequestsPerDayPerProjectPerModel-FreeTier"));
    const client = new GeminiClient({ apiKey: "k", fetchFn, sleep: async () => {} });
    await expect(client.generateTextWithRetry("Hi")).rejects.toMatchObject({
      kind: "quota",
      dailyQuota: true,
    });
  });

  it("retries a per-minute 429 once after the delay, then succeeds", async () => {
    let n = 0;
    const sleeps: number[] = [];
    const fetchFn: AiFetchFn = async () => {
      n += 1;
      return n === 1 ? geminiError(429, quotaBody("2s")) : geminiOk("recovered");
    };
    const client = new GeminiClient({ apiKey: "k", fetchFn, sleep: async (ms) => { sleeps.push(ms); } });
    const res = await client.generateTextWithRetry("Hi");
    expect(res.text).toBe("recovered");
    expect(n).toBe(2);
    expect(sleeps).toEqual([2000]);
  });

  it("maps 400/401 to an auth error and never retries it", async () => {
    let n = 0;
    const fetchFn: AiFetchFn = async () => {
      n += 1;
      return geminiError(400, { error: { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT" } });
    };
    const client = new GeminiClient({ apiKey: "bad", fetchFn, sleep: async () => {} });
    await expect(client.generateTextWithRetry("Hi")).rejects.toMatchObject({ kind: "auth" });
    expect(n).toBe(1);
  });

  it("falls back to gemini-3.5-flash-lite on a retired-model 404", async () => {
    const urls: string[] = [];
    const fetchFn: AiFetchFn = async (url) => {
      urls.push(url);
      if (url.includes(DEFAULT_MODEL)) {
        return geminiError(404, { error: { code: 404, message: "models/gemini-3.8-flash is not found", status: "NOT_FOUND" } });
      }
      return geminiOk("from lite");
    };
    const client = new GeminiClient({ apiKey: "k", fetchFn, sleep: async () => {} });
    const res = await client.generateTextWithRetry("Hi");
    expect(res.text).toBe("from lite");
    expect(res.model).toBe(FALLBACK_MODEL);
    expect(urls).toEqual([generateContentUrl(DEFAULT_MODEL), generateContentUrl(FALLBACK_MODEL)]);
  });

  it("falls back to gemini-3.5-flash-lite on a 503 overloaded default model", async () => {
    const urls: string[] = [];
    const fetchFn: AiFetchFn = async (url) => {
      urls.push(url);
      if (url.includes(DEFAULT_MODEL)) {
        return geminiError(503, { error: { code: 503, message: "This model is currently experiencing high demand.", status: "UNAVAILABLE" } });
      }
      return geminiOk("from lite");
    };
    const client = new GeminiClient({ apiKey: "k", fetchFn, sleep: async () => {} });
    const res = await client.generateTextWithRetry("Hi");
    expect(res.text).toBe("from lite");
    expect(res.model).toBe(FALLBACK_MODEL);
    expect(urls).toEqual([generateContentUrl(DEFAULT_MODEL), generateContentUrl(FALLBACK_MODEL)]);
  });

  it("testConnection falls back to lite when the default model is overloaded", async () => {
    const fetchFn: AiFetchFn = async (url) => {
      if (url.includes(DEFAULT_MODEL)) {
        return geminiError(503, { error: { code: 503, message: "This model is currently experiencing high demand.", status: "UNAVAILABLE" } });
      }
      return geminiOk("OK");
    };
    const client = new GeminiClient({ apiKey: "k", fetchFn, sleep: async () => {} });
    const r = await client.testConnection();
    expect(r.ok).toBe(true);
    expect(r.model).toBe(FALLBACK_MODEL);
    expect(r.source).toBe("gemini");
  });

  it("falls back to lite when the default model stalls (request timeout)", async () => {
    const fetchFn: AiFetchFn = async (url) => {
      if (url.includes(DEFAULT_MODEL)) {
        return new Promise<never>(() => {}); // hangs forever
      }
      return geminiOk("from lite");
    };
    const client = new GeminiClient({ apiKey: "k", fetchFn, textTimeoutMs: 30 });
    const res = await client.generateTextWithRetry("Hi");
    expect(res.text).toBe("from lite");
    expect(res.model).toBe(FALLBACK_MODEL);
  });

  it("image generation timeout surfaces as a server error, not a hang", async () => {
    const fetchFn: AiFetchFn = async () => new Promise<never>(() => {});
    const client = new GeminiClient({ apiKey: "k", fetchFn, imageTimeoutMs: 30 });
    await expect(client.generateImage("a red kite")).rejects.toMatchObject({ kind: "server" });
  });

  it("testConnection reports no_key without a key and OK with a key", async () => {
    const noKey = new GeminiClient({});
    const r1 = await noKey.testConnection();
    expect(r1.ok).toBe(false);
    expect(r1.error?.kind).toBe("no_key");

    const client = new GeminiClient({
      apiKey: "k",
      fetchFn: async () => geminiOk("OK"),
    });
    const r2 = await client.testConnection();
    expect(r2.ok).toBe(true);
    expect(r2.source).toBe("gemini");
  });

  it("demo caption / hashtags / rewrite / ideas are labelled demo", async () => {
    const client = new GeminiClient({});
    const cap = await client.generateCaption({ platform: "facebook", topic: "চা", language: "bn" });
    expect(cap.source).toBe("demo");
    expect(cap.text).toContain("চা");
    const tags = await client.suggestHashtags("চা", "instagram", "bn");
    expect(tags.source).toBe("demo");
    expect(tags.text).toContain("#");
    const rw = await client.rewrite({ text: "Hello world. Second sentence here.", mode: "shorten" });
    expect(rw.source).toBe("demo");
    const ideas = await client.generateIdeas("চা", 3, "bn");
    expect(ideas.source).toBe("demo");
    expect(ideas.text.split("\n")).toHaveLength(3);
  });
});
