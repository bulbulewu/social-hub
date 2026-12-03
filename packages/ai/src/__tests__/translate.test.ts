// AI caption translation tests (Phase 11 — AGENTS.md rule 7).
// Mocked HTTP only: no real network call, no real API key anywhere.
import { describe, expect, it, vi } from "vitest";
import { GeminiClient, GeminiError } from "../client";
import { buildTranslatePrompt } from "../prompts";
import {
  SUPPORTED_TRANSLATION_LANGUAGES,
  isSupportedTranslationLanguage,
  translationLanguageLabel,
  translationLanguageName,
  type TranslationLanguage,
} from "../translate";
import type { AiFetchFn, AiHttpResponse } from "../client";

function geminiOk(text: string): AiHttpResponse {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    text: async () => text,
  };
}

describe("translation language list", () => {
  it("lists at least 20 target languages, each with a native name", () => {
    expect(SUPPORTED_TRANSLATION_LANGUAGES.length).toBeGreaterThanOrEqual(20);
    const codes = SUPPORTED_TRANSLATION_LANGUAGES.map((l) => l.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const l of SUPPORTED_TRANSLATION_LANGUAGES) {
      expect(l.name.trim()).not.toBe("");
      expect(l.nativeName.trim()).not.toBe("");
    }
    // The languages the task names must all be present.
    for (const code of [
      "en", "hi", "ur", "ar", "es", "fr", "pt", "id", "ms", "tr",
      "ja", "ko", "zh", "de", "it", "ru", "th", "vi", "ta", "te",
      "mr", "bn", "pa", "ne", "si", "nl", "pl", "uk", "fa", "sw",
    ] as const) {
      expect(isSupportedTranslationLanguage(code)).toBe(true);
    }
    expect(isSupportedTranslationLanguage("xx")).toBe(false);
    expect(isSupportedTranslationLanguage("")).toBe(false);
  });

  it("names and labels resolve, and fall back to the code when unknown", () => {
    expect(translationLanguageName("bn")).toBe("Bengali");
    expect(translationLanguageName("ja")).toBe("Japanese");
    expect(translationLanguageLabel("bn")).toBe("বাংলা (Bengali)");
    expect(translationLanguageLabel("en")).toBe("English");
    expect(translationLanguageLabel("xx" as TranslationLanguage)).toBe("xx");
  });
});

describe("buildTranslatePrompt", () => {
  it("names the target language and instructs hashtag/name/tone preservation", () => {
    const prompt = buildTranslatePrompt("চা খেতে ভালো লাগে #চা @Rafiq 😊", "en");
    expect(prompt).toContain("English");
    expect(prompt).toContain("চা খেতে ভালো লাগে #চা @Rafiq 😊");
    expect(prompt).toMatch(/hashtag/i);
    expect(prompt).toMatch(/do not translate hashtag/i);
    expect(prompt).toMatch(/names unchanged/i);
    expect(prompt).toMatch(/tone/i);
    expect(prompt).toMatch(/only the translated caption/i);
  });

  it("uses the target language name, not its code", () => {
    expect(buildTranslatePrompt("Hello", "hi")).toContain("Hindi");
    expect(buildTranslatePrompt("Hello", "hi")).not.toContain("into hi");
  });
});

describe("GeminiClient.translateCaption", () => {
  it("sends the translation prompt to Gemini and returns the translated text", async () => {
    let sentBody = "";
    const fetchFn: AiFetchFn = async (_url, init) => {
      sentBody = init.body;
      return geminiOk("I love drinking tea #চা");
    };
    const client = new GeminiClient({ apiKey: "test-key-123", fetchFn });
    const res = await client.translateCaption("চা খেতে ভালো লাগে #চা", "en");
    expect(res.source).toBe("gemini");
    expect(res.text).toBe("I love drinking tea #চা");
    const prompt = JSON.parse(sentBody).contents[0].parts[0].text as string;
    expect(prompt).toContain("English");
    expect(prompt).toContain("চা খেতে ভালো লাগে #চা");
    // The prompt — not the model — is what guarantees preservation:
    // the hashtag survives verbatim in the prompt the model is given.
    expect(prompt).toMatch(/do not translate hashtag/i);
  });

  it("passes the model's translation through unchanged (no silent edits)", async () => {
    const fetchFn: AiFetchFn = async () => geminiOk("¡Hola! #চা @Rafiq 😊");
    const client = new GeminiClient({ apiKey: "k", fetchFn });
    const res = await client.translateCaption("হ্যালো! #চা @Rafiq 😊", "es");
    expect(res.text).toBe("¡Hola! #চা @Rafiq 😊");
  });

  it("throws no_key with no API key and makes no HTTP call (never fakes a translation)", async () => {
    const fetchFn = vi.fn(async () => geminiOk("never"));
    const client = new GeminiClient({ fetchFn });
    expect(client.demoMode).toBe(true);
    await expect(client.translateCaption("চা খেতে ভালো লাগে", "en")).rejects.toMatchObject({
      kind: "no_key",
    });
    try {
      await client.translateCaption("চা খেতে ভালো লাগে", "en");
    } catch (e) {
      expect(e).toBeInstanceOf(GeminiError);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("throws invalid_input for empty or blank text without calling Gemini", async () => {
    const fetchFn = vi.fn(async () => geminiOk("never"));
    const client = new GeminiClient({ apiKey: "k", fetchFn });
    await expect(client.translateCaption("", "en")).rejects.toMatchObject({ kind: "invalid_input" });
    await expect(client.translateCaption("   \n ", "en")).rejects.toMatchObject({
      kind: "invalid_input",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("throws invalid_input for an unsupported language without calling Gemini", async () => {
    const fetchFn = vi.fn(async () => geminiOk("never"));
    const client = new GeminiClient({ apiKey: "k", fetchFn });
    await expect(
      client.translateCaption("Hello", "xx" as TranslationLanguage),
    ).rejects.toMatchObject({ kind: "invalid_input" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("surfaces a Gemini API error (e.g. quota) as a GeminiError", async () => {
    const fetchFn: AiFetchFn = async () => ({
      ok: false,
      status: 429,
      json: async () => ({
        error: { code: 429, message: "Quota exceeded.", status: "RESOURCE_EXHAUSTED" },
      }),
      text: async () => "Quota exceeded.",
    });
    const client = new GeminiClient({ apiKey: "k", fetchFn, sleep: async () => {} });
    await expect(client.translateCaption("Hello", "en")).rejects.toMatchObject({ kind: "quota" });
  });
});
