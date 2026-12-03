// Layout-suggestion tests (Phase 11). The Gemini path is fully mocked:
// no network call is made and no real key is used.
import { describe, expect, it } from "vitest";
import { GeminiClient, parseLayoutResponse, type AiHttpResponse } from "../client";
import { buildLayoutPrompt } from "../prompts";

const PRESETS = ["ig-post", "story", "square"];

function mockFetch(body: string): (url: string, init: { body: string }) => Promise<AiHttpResponse> {
  return async (_url, init) => {
    // Layout suggestions must ask for JSON mode.
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    const cfg = parsed.generationConfig as Record<string, unknown>;
    if (cfg.responseMimeType !== "application/json") throw new Error("layouts must use JSON mode");
    return {
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: body }] } }] }),
      text: async () => body,
    };
  };
}

const LAYOUT_JSON = JSON.stringify({
  suggestions: [
    { preset: "ig-post", note: "লম্বা পোস্ট — শিরোনাম ও ছবির জন্য ভালো।" },
    { preset: "story", note: "স্টোরিতে পুরো স্ক্রিন জুড়ে দেখাবে।" },
  ],
});

describe("buildLayoutPrompt", () => {
  it("names the platform, the allowed presets, the text and the image flag", () => {
    const prompt = buildLayoutPrompt({
      platform: "instagram",
      presets: PRESETS,
      text: "বড় ছাড়!",
      hasImage: true,
      language: "bn",
    });
    expect(prompt).toContain("instagram");
    expect(prompt).toContain("ig-post, story, square");
    expect(prompt).toContain("বড় ছাড়!");
    expect(prompt).toContain("includes an image");
    expect(prompt).toContain("Bangla");
    expect(prompt).toContain("JSON only");
  });

  it("says there is no text / no image when the content is empty", () => {
    const prompt = buildLayoutPrompt({ platform: "youtube", presets: ["yt-thumb"], language: "en" });
    expect(prompt).toContain("No post text yet");
    expect(prompt).toContain("no image yet");
    expect(prompt).toContain("English");
  });
});

describe("parseLayoutResponse", () => {
  it("parses a valid reply into ideas in order", () => {
    expect(parseLayoutResponse(LAYOUT_JSON, PRESETS)).toEqual([
      { preset: "ig-post", note: "লম্বা পোস্ট — শিরোনাম ও ছবির জন্য ভালো।" },
      { preset: "story", note: "স্টোরিতে পুরো স্ক্রিন জুড়ে দেখাবে।" },
    ]);
  });

  it("drops unknown presets, empty notes and duplicates, caps at 4", () => {
    const text = JSON.stringify({
      suggestions: [
        { preset: "ig-post", note: "one" },
        { preset: "tiktok", note: "not offered" },
        { preset: "story", note: "  " },
        { preset: "ig-post", note: "duplicate" },
        { preset: "square", note: "two" },
        { preset: "story", note: "three" },
        { preset: "square", note: "over the cap anyway" },
      ],
    });
    expect(parseLayoutResponse(text, PRESETS)).toEqual([
      { preset: "ig-post", note: "one" },
      { preset: "square", note: "two" },
      { preset: "story", note: "three" },
    ]);
  });

  it("returns [] for bad JSON, wrong shape or a missing array — never throws", () => {
    expect(parseLayoutResponse("not json", PRESETS)).toEqual([]);
    expect(parseLayoutResponse(JSON.stringify({ suggestions: "nope" }), PRESETS)).toEqual([]);
    expect(parseLayoutResponse(JSON.stringify({}), PRESETS)).toEqual([]);
    expect(parseLayoutResponse(JSON.stringify({ suggestions: [] }), PRESETS)).toEqual([]);
  });
});

describe("GeminiClient.suggestLayouts", () => {
  it("returns the mocked Gemini ideas for a keyed client", async () => {
    const client = new GeminiClient({ apiKey: "test-key", fetchFn: mockFetch(LAYOUT_JSON) });
    const ideas = await client.suggestLayouts({
      platform: "instagram",
      presets: PRESETS,
      text: "বড় ছাড়!",
      hasImage: true,
      language: "bn",
    });
    expect(ideas).toHaveLength(2);
    expect(ideas[0]?.preset).toBe("ig-post");
    expect(ideas[0]?.note).toContain("লম্বা পোস্ট");
  });

  it("returns [] with no key — never a faked Gemini idea", async () => {
    const client = new GeminiClient({ fetchFn: mockFetch(LAYOUT_JSON) });
    expect(client.hasKey).toBe(false);
    await expect(
      client.suggestLayouts({ platform: "instagram", presets: PRESETS, language: "bn" }),
    ).resolves.toEqual([]);
  });

  it("returns [] when the model replies with unparseable text", async () => {
    const client = new GeminiClient({ apiKey: "test-key", fetchFn: mockFetch("sorry, no JSON here") });
    await expect(
      client.suggestLayouts({ platform: "instagram", presets: PRESETS, language: "bn" }),
    ).resolves.toEqual([]);
  });

  it("returns [] when no presets are offered", async () => {
    const client = new GeminiClient({ apiKey: "test-key", fetchFn: mockFetch(LAYOUT_JSON) });
    await expect(
      client.suggestLayouts({ platform: "instagram", presets: [], language: "bn" }),
    ).resolves.toEqual([]);
  });
});
