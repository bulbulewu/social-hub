// Sentiment analysis for inbox messages/comments — Phase 11.
//
// Two paths, both computed on the fly (no new table, no migration):
//  - Gemini (BYOK): classifySentiment() calls the model with a
//    one-word-classification prompt; the caller passes its own
//    generateText function, so this module never touches the network
//    or any key itself.
//  - Keyword fallback (no key needed): classifySentimentKeyword()
//    scores Bangla + English sentiment words locally. Any Gemini
//    failure (no key, bad reply, network error) falls back here, so
//    the feature always works — the UI labels which path produced
//    each result.
//
// Pure TypeScript — no browser APIs, no network, no secrets — so the
// web UI and the tests share exactly the same classifier.

export type SentimentLabel = "positive" | "neutral" | "negative";

export type SentimentSource = "gemini" | "keyword";

export interface SentimentResult {
  label: SentimentLabel;
  source: SentimentSource;
  /** -1 (all negative) … +1 (all positive); 0 when no signal words. */
  score: number;
  /** How many sentiment words matched (keyword path only). */
  matchedWords?: number;
}

export const SENTIMENT_LABELS: SentimentLabel[] = ["positive", "neutral", "negative"];

// Bangla sentiment words. Substring matching is deliberate: Bangla
// words inflect (ভালো / ভালো লাগলো / ভালোবাসি) and comments are
// short, so a stem hit is a real signal. Words are checked
// longest-first so e.g. "ভালো লাগেনি" is caught by the negation list
// before "ভালো" counts as positive.
const POSITIVE_BANGLA = [
  "অসাধারণ",
  "চমৎকার",
  "দারুণ",
  "দারুন",
  "ভালোবাসি",
  "ভালবাসি",
  "ভালো লাগলো",
  "ভালো লেগেছে",
  "ভাল লাগলো",
  "খুব ভালো",
  "খুব সুন্দর",
  "ধন্যবাদ",
  "অনেক ধন্যবাদ",
  "মজার",
  "হাসির",
  "খুশি",
  "আনন্দ",
  "পছন্দ",
  "সুন্দর",
  "ভালো",
  "দারুণ লাগলো",
  "সেরা",
  "অসাধারন",
];

const NEGATIVE_BANGLA = [
  "খুব খারাপ",
  "খারাপ লাগলো",
  "খারাপ লেগেছে",
  "হতাশ",
  "বিরক্ত",
  "রাগ",
  "প্রতারণা",
  "ফালতু",
  "বাজে",
  "নোংরা",
  "খারাপ",
  "দুঃখ",
  "কষ্ট",
  "সমস্যা",
  "ভুল",
  "অসন্তুষ্ট",
  "খারাপ লাগছে",
];

const POSITIVE_ENGLISH = [
  "amazing",
  "awesome",
  "beautiful",
  "best",
  "brilliant",
  "excellent",
  "fantastic",
  "great",
  "happy",
  "love",
  "lovely",
  "nice",
  "perfect",
  "pleased",
  "thanks",
  "thank you",
  "wonderful",
  "good",
];

const NEGATIVE_ENGLISH = [
  "angry",
  "awful",
  "bad",
  "broken",
  "disappointed",
  "disappointing",
  "frustrating",
  "hate",
  "horrible",
  "poor",
  "rude",
  "sad",
  "scam",
  "terrible",
  "useless",
  "waste",
  "worst",
  "wrong",
];

// Phrases that flip a nearby positive word into a negative: "not
// good", "ভালো না", "ভালো লাগেনি". Kept as a short explicit list —
// full negation parsing is out of scope for a keyword fallback.
const NEGATION_PHRASES = [
  "ভালো লাগেনি",
  "ভালো লাগছে না",
  "ভালো না",
  "ভাল লাগেনি",
  "মোটেও ভালো না",
  "not good",
  "not great",
  "not happy",
  "not nice",
  "don't like",
  "do not like",
  "didn't like",
];

function countHits(text: string, words: string[]): number {
  let hits = 0;
  for (const w of words) {
    if (text.includes(w)) hits += 1;
  }
  return hits;
}

/**
 * Local keyword classifier (Bangla + English). Empty / wordless text
 * is neutral — there is no signal either way. Equal positive and
 * negative hits (mixed sentiment) is also neutral.
 */
export function classifySentimentKeyword(text: string): SentimentResult {
  const raw = text.trim();
  if (!raw) return { label: "neutral", source: "keyword", score: 0, matchedWords: 0 };
  const lower = raw.toLowerCase();

  let positive = countHits(lower, POSITIVE_ENGLISH) + countHits(raw, POSITIVE_BANGLA);
  let negative = countHits(lower, NEGATIVE_ENGLISH) + countHits(raw, NEGATIVE_BANGLA);

  // Negation phrases: each one flips one positive hit to negative.
  for (const phrase of NEGATION_PHRASES) {
    if (lower.includes(phrase.toLowerCase())) {
      if (positive > 0) positive -= 1;
      negative += 1;
    }
  }

  const matched = positive + negative;
  const score = matched === 0 ? 0 : (positive - negative) / matched;
  const label: SentimentLabel =
    positive > negative ? "positive" : negative > positive ? "negative" : "neutral";
  return { label, source: "keyword", score, matchedWords: matched };
}

/** Parse a one-word Gemini reply into a label; null when unparseable. */
export function parseGeminiSentiment(reply: string | null | undefined): SentimentLabel | null {
  if (!reply) return null;
  const word = reply.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (word === "positive" || word === "neutral" || word === "negative") return word;
  return null;
}

/** Prompt that asks Gemini for exactly one classification word. */
export function buildSentimentPrompt(text: string): string {
  return (
    `Classify the sentiment of this customer comment/message as exactly one word: ` +
    `positive, neutral, or negative. Reply with only that one word, nothing else.\n\n` +
    `Message: "${text}"`
  );
}

/**
 * Classify with Gemini when a generateText function is supplied,
 * falling back to the keyword classifier on any failure (no key,
 * unparseable reply, network error). With no generateText at all the
 * keyword path is used directly.
 */
export async function classifySentiment(
  text: string,
  geminiClassify?: (prompt: string) => Promise<string | null>,
): Promise<SentimentResult> {
  if (geminiClassify) {
    try {
      const reply = await geminiClassify(buildSentimentPrompt(text));
      const label = parseGeminiSentiment(reply);
      if (label) {
        return {
          label,
          source: "gemini",
          score: label === "positive" ? 1 : label === "negative" ? -1 : 0,
        };
      }
    } catch {
      // Fall through to the keyword classifier below.
    }
  }
  return classifySentimentKeyword(text);
}

export interface SentimentSummary {
  positive: number;
  neutral: number;
  negative: number;
  total: number;
  /** Share of the total per label, 0–1 (0 when there are no messages). */
  share: Record<SentimentLabel, number>;
}

/** Count + share summary over a list of classification results. */
export function summarizeSentiment(results: SentimentResult[]): SentimentSummary {
  const counts: Record<SentimentLabel, number> = { positive: 0, neutral: 0, negative: 0 };
  for (const r of results) counts[r.label] += 1;
  const total = results.length;
  return {
    ...counts,
    total,
    share: {
      positive: total === 0 ? 0 : counts.positive / total,
      neutral: total === 0 ? 0 : counts.neutral / total,
      negative: total === 0 ? 0 : counts.negative / total,
    },
  };
}
