// Sentiment tests (Phase 11 — DONE WHEN).
// Mocked only: the Gemini path is a stub generateText function, never
// a real API call; the keyword path is pure and local.
import { describe, expect, it } from "vitest";
import {
  buildSentimentPrompt,
  classifySentiment,
  classifySentimentKeyword,
  parseGeminiSentiment,
  summarizeSentiment,
} from "../sentiment";

describe("classifySentimentKeyword", () => {
  it("classifies English positive text", () => {
    const r = classifySentimentKeyword("I love this product, amazing quality! Thank you!");
    expect(r.label).toBe("positive");
    expect(r.source).toBe("keyword");
    expect(r.score).toBeGreaterThan(0);
  });

  it("classifies English negative text", () => {
    const r = classifySentimentKeyword("Terrible service, I hate it. Worst experience ever.");
    expect(r.label).toBe("negative");
    expect(r.score).toBeLessThan(0);
  });

  it("classifies Bangla positive text", () => {
    const r = classifySentimentKeyword("দারুণ ভিডিও! খুব ভালো লাগলো, ধন্যবাদ।");
    expect(r.label).toBe("positive");
    expect(r.source).toBe("keyword");
  });

  it("classifies Bangla negative text", () => {
    const r = classifySentimentKeyword("খুব খারাপ, হতাশ হলাম। বাজে ভিডিও।");
    expect(r.label).toBe("negative");
  });

  it("classifies Bangla praise with mixed script", () => {
    const r = classifySentimentKeyword("অসাধারণ! I love it, খুব সুন্দর।");
    expect(r.label).toBe("positive");
  });

  it("treats empty and wordless text as neutral", () => {
    expect(classifySentimentKeyword("").label).toBe("neutral");
    expect(classifySentimentKeyword("   ").label).toBe("neutral");
    expect(classifySentimentKeyword("LINK please!").label).toBe("neutral");
    expect(classifySentimentKeyword("price?").label).toBe("neutral");
    expect(classifySentimentKeyword("").score).toBe(0);
  });

  it("treats mixed sentiment (equal hits) as neutral", () => {
    const r = classifySentimentKeyword("Great video but terrible sound.");
    expect(r.label).toBe("neutral");
    expect(r.score).toBe(0);
  });

  it("flips negated praise to negative", () => {
    expect(classifySentimentKeyword("ভালো লাগেনি, একদমই না।").label).toBe("negative");
    expect(classifySentimentKeyword("Not good at all.").label).toBe("negative");
  });
});

describe("parseGeminiSentiment", () => {
  it("accepts the three words, case- and whitespace-tolerant", () => {
    expect(parseGeminiSentiment("positive")).toBe("positive");
    expect(parseGeminiSentiment("  NEGATIVE\n")).toBe("negative");
    expect(parseGeminiSentiment("Neutral.")).toBe("neutral");
  });

  it("rejects anything else", () => {
    expect(parseGeminiSentiment("")).toBeNull();
    expect(parseGeminiSentiment(null)).toBeNull();
    expect(parseGeminiSentiment("I think it is positive overall")).toBeNull();
    expect(parseGeminiSentiment("happy")).toBeNull();
  });
});

describe("buildSentimentPrompt", () => {
  it("includes the message and asks for one word", () => {
    const prompt = buildSentimentPrompt("দারুণ ভিডিও!");
    expect(prompt).toContain("দারুণ ভিডিও!");
    expect(prompt).toContain("positive");
    expect(prompt).toContain("negative");
    expect(prompt).toContain("only that one word");
  });
});

describe("classifySentiment (Gemini path, mocked)", () => {
  const mockGemini = (reply: string) => async (_prompt: string) => reply;

  it("returns the Gemini label for all three classes", async () => {
    await expect(classifySentiment("x", mockGemini("positive"))).resolves.toMatchObject({
      label: "positive",
      source: "gemini",
    });
    await expect(classifySentiment("x", mockGemini("neutral"))).resolves.toMatchObject({
      label: "neutral",
      source: "gemini",
    });
    await expect(classifySentiment("x", mockGemini("negative"))).resolves.toMatchObject({
      label: "negative",
      source: "gemini",
    });
  });

  it("falls back to the keyword classifier on an unparseable Gemini reply", async () => {
    const r = await classifySentiment(
      "দারুণ ভিডিও! খুব ভালো লাগলো।",
      mockGemini("It seems quite nice overall, I would say"),
    );
    expect(r.label).toBe("positive");
    expect(r.source).toBe("keyword");
  });

  it("falls back to the keyword classifier when Gemini throws", async () => {
    const throwing = async (_prompt: string): Promise<string> => {
      throw new Error("network down");
    };
    const r = await classifySentiment("Terrible, I hate it.", throwing);
    expect(r.label).toBe("negative");
    expect(r.source).toBe("keyword");
  });

  it("uses the keyword classifier directly with no Gemini function", async () => {
    const r = await classifySentiment("I love this, amazing!");
    expect(r.label).toBe("positive");
    expect(r.source).toBe("keyword");
  });

  it("passes the built prompt to Gemini", async () => {
    let seen = "";
    await classifySentiment("hello world", async (prompt) => {
      seen = prompt;
      return "neutral";
    });
    expect(seen).toContain("hello world");
    expect(seen).toBe(buildSentimentPrompt("hello world"));
  });
});

describe("summarizeSentiment", () => {
  it("counts labels and shares", () => {
    const s = summarizeSentiment([
      classifySentimentKeyword("I love it!"),
      classifySentimentKeyword("amazing, wonderful"),
      classifySentimentKeyword("price?"),
      classifySentimentKeyword("Terrible, hate it"),
    ]);
    expect(s.positive).toBe(2);
    expect(s.neutral).toBe(1);
    expect(s.negative).toBe(1);
    expect(s.total).toBe(4);
    expect(s.share.positive).toBeCloseTo(0.5);
    expect(s.share.neutral).toBeCloseTo(0.25);
    expect(s.share.negative).toBeCloseTo(0.25);
  });

  it("handles an empty list", () => {
    const s = summarizeSentiment([]);
    expect(s.total).toBe(0);
    expect(s.share).toEqual({ positive: 0, neutral: 0, negative: 0 });
  });
});
