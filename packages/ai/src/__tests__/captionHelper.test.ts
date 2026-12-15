// Bangla caption helper tests (v0.4.0 Phase 3). Mocked Gemini
// only — no real network, no real key. Generation must never
// schedule/publish: the client has no such call to make, and the
// insert text is plain editable text.
import { describe, expect, it, vi } from "vitest";
import { GeminiClient, GeminiError, type AiFetchFn, type AiHttpResponse } from "../client";
import {
  banglaCaptionInsertText,
  buildBanglaCaptionPrompt,
  parseBanglaCaptionResponse,
} from "../captionHelper";

function geminiOk(text: string): AiHttpResponse {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    text: async () => text,
  };
}

const GOOD = JSON.stringify({
  caption: "শীতের সকালে লেপ ছাড়তে মন চায় না, তবুও উঠতেই হয়!",
  hashtags: ["#শীত", "#মজারভিডিও", "#বাংলা", "#FunnyVideo", "#WinterMorning"],
  question: "আপনাদের কার কার লেপ ছাড়তে কষ্ট হয়?",
});

describe("parseBanglaCaptionResponse", () => {
  it("parses a good bundle and preserves Bangla script", () => {
    const bundle = parseBanglaCaptionResponse(GOOD);
    expect(bundle?.caption).toContain("লেপ");
    expect(bundle?.hashtags).toHaveLength(5);
    expect(bundle?.question).toContain("?");
    expect(banglaCaptionInsertText(bundle!)).toContain("#শীত");
  });

  it("rejects malformed output: bad JSON, wrong hashtag count, no question", () => {
    expect(parseBanglaCaptionResponse("not json")).toBeNull();
    expect(
      parseBanglaCaptionResponse(
        JSON.stringify({ caption: "ক্যাপশন", hashtags: ["#a", "#b"], question: "কী?" }),
      ),
    ).toBeNull();
    expect(
      parseBanglaCaptionResponse(
        JSON.stringify({
          caption: "ক্যাপশন",
          hashtags: ["#a", "#b", "#c", "#d", "#e"],
          question: "প্রশ্ন নেই",
        }),
      ),
    ).toBeNull();
    expect(parseBanglaCaptionResponse("")).toBeNull();
  });

  it("dedupes hashtags and strips code fences", () => {
    const fenced = "```json\n" + GOOD + "\n```";
    expect(parseBanglaCaptionResponse(fenced)?.hashtags).toHaveLength(5);
    const dup = JSON.stringify({
      caption: "ক্যাপশন",
      hashtags: ["#a", "#A", "#b", "#c", "#d"],
      question: "কী?",
    });
    expect(parseBanglaCaptionResponse(dup)).toBeNull(); // only 4 distinct
  });
});

describe("buildBanglaCaptionPrompt", () => {
  it("carries title/link/draft and demands exactly 5 hashtags + 1 question", () => {
    const prompt = buildBanglaCaptionPrompt({
      title: "লেপের ভাড়া",
      link: "https://example.com/video",
      existingText: "আজকের মজার গল্প",
      platform: "facebook",
    });
    expect(prompt).toContain("লেপের ভাড়া");
    expect(prompt).toContain("https://example.com/video");
    expect(prompt).toContain("আজকের মজার গল্প");
    expect(prompt).toMatch(/EXACTLY 5 hashtags/);
    expect(prompt).toMatch(/Bengali script/);
  });
});

describe("GeminiClient.generateBanglaCaptionBundle (mocked)", () => {
  it("success: one Gemini call, parsed bundle, no schedule/publish surface", async () => {
    const fetchFn = vi.fn(async () => geminiOk(GOOD)) as unknown as AiFetchFn;
    const client = new GeminiClient({ apiKey: "test-key", fetchFn });
    const bundle = await client.generateBanglaCaptionBundle({ title: "লেপের ভাড়া" });
    expect(bundle.hashtags).toHaveLength(5);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // The helper returns text only — there is no scheduling API on
    // the client for it to trigger.
    expect((client as unknown as Record<string, unknown>).schedule).toBeUndefined();
    expect((client as unknown as Record<string, unknown>).publish).toBeUndefined();
  });

  it("missing key: honest no_key error, zero HTTP calls, no fake text", async () => {
    const fetchFn = vi.fn(async () => geminiOk(GOOD)) as unknown as AiFetchFn;
    const client = new GeminiClient({ fetchFn });
    await expect(
      client.generateBanglaCaptionBundle({ title: "লেপের ভাড়া" }),
    ).rejects.toMatchObject({ kind: "no_key" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("malformed model output: invalid_response, nothing inserted", async () => {
    const fetchFn = (async () => geminiOk("এখানে ক্যাপশন নেই")) as AiFetchFn;
    const client = new GeminiClient({ apiKey: "test-key", fetchFn });
    const err = await client
      .generateBanglaCaptionBundle({ link: "https://example.com" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GeminiError);
    expect((err as GeminiError).kind).toBe("invalid_response");
  });

  it("empty input is rejected before any HTTP call", async () => {
    const fetchFn = vi.fn(async () => geminiOk(GOOD)) as unknown as AiFetchFn;
    const client = new GeminiClient({ apiKey: "test-key", fetchFn });
    await expect(client.generateBanglaCaptionBundle({})).rejects.toMatchObject({
      kind: "invalid_input",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
