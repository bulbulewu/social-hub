// Prompt templates, version v1 — the canonical text also lives in
// packages/ai/prompts/v1/*.md (same version, same wording). Bump the
// version in both places when a template changes.
// These strings are sent to Gemini only; they never contain a key.
import type { AiLanguage, CaptionOptions, RewriteOptions } from "./client.js";
import { translationLanguageName, type TranslationLanguage } from "./translate.js";

export const PROMPT_VERSION = "v1";

const LANG_NAME: Record<AiLanguage, string> = { bn: "Bangla", en: "English" };

const LENGTH_GUIDE = {
  short: "1–2 short sentences",
  medium: "3–5 sentences",
  long: "a longer post, 6–10 sentences with a clear structure",
} as const;

export function buildCaptionPrompt(o: CaptionOptions): string {
  const tone = o.tone ?? "friendly";
  const length = o.length ?? "medium";
  const language = o.language ?? "bn";
  return [
    `Write a social media caption for ${o.platform}.`,
    `Topic: ${o.topic}`,
    o.context ? `Context / draft: ${o.context}` : "",
    `Tone: ${tone}. Length: ${LENGTH_GUIDE[length]}.`,
    `Language: ${LANG_NAME[language]}.`,
    "Write only the caption, no explanation. Add 2–3 relevant emojis at most.",
    "Do not invent facts, prices, dates or links that were not given.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildHashtagPrompt(topic: string, platform: string, language: AiLanguage): string {
  return [
    `Suggest 10 hashtags for a ${platform} post about: ${topic}`,
    `Language: ${LANG_NAME[language]} (mix Bangla and English hashtags when the language is Bangla).`,
    "Reply with only the hashtags, one per line, each starting with #.",
    "Do not invent a brand or location that was not given.",
  ].join("\n");
}

export function buildRewritePrompt(o: RewriteOptions): string {
  const instruction =
    o.mode === "shorten"
      ? "Rewrite the text shorter, keeping the main point and the call to action."
      : o.mode === "expand"
        ? "Expand the text with one concrete example and a call to action, keeping the same meaning."
        : "Rewrite the text in fresh words, keeping the same meaning and tone.";
  return [
    instruction,
    `Language: ${LANG_NAME[o.language ?? "bn"]}.`,
    "Write only the rewritten text, no explanation.",
    `Text:\n${o.text}`,
  ].join("\n");
}

export function buildTranslatePrompt(text: string, targetLanguage: TranslationLanguage): string {
  return [
    `Translate the following social media caption into ${translationLanguageName(targetLanguage)}.`,
    "Keep the meaning and the tone of the original.",
    "Keep every hashtag exactly as written — do not translate hashtag words.",
    "Keep person, brand and place names unchanged.",
    "Keep emojis as they are.",
    "Reply with only the translated caption, no explanation.",
    `Text:\n${text}`,
  ].join("\n");
}

export function buildIdeasPrompt(topic: string, count: number, language: AiLanguage): string {
  return [
    `Give ${count} distinct social media post ideas about: ${topic}`,
    `Language: ${LANG_NAME[language]}.`,
    "Reply with a numbered list, one idea per line, each with a short hook.",
    "Do not repeat the same idea in different words.",
  ].join("\n");
}

export function buildPlannerPrompt(input: {
  niche: string;
  audience: string;
  goals: string;
  platforms: string[];
  frequencyPerWeek: number;
  language: AiLanguage;
  startDate: string;
}): string {
  return [
    "Create a 30-day social media content plan.",
    `Niche: ${input.niche}`,
    `Audience: ${input.audience}`,
    `Goals: ${input.goals}`,
    `Platforms: ${input.platforms.join(", ")}`,
    `Posting frequency: ${input.frequencyPerWeek} posts per week (spread across the 30 days, one post per day).`,
    `Start date: ${input.startDate}. Language: ${LANG_NAME[input.language]}.`,
    "Reply with JSON only, matching the response schema: an object with a \"days\" array of exactly 30 items, each { day (1-30), date (YYYY-MM-DD), title, caption, platforms (subset of the given platforms), bestTime (HH:MM, 24h) }.",
    "Vary the post types across the month (tips, story, behind the scenes, offer, question, testimonial, tutorial). Do not invent prices, dates or links.",
  ].join("\n");
}

export function buildAskDataPrompt(question: string, summary: string): string {
  return [
    "You are an analytics assistant. Answer the user's question using ONLY the summary below. If the summary does not contain the answer, say so clearly — never invent numbers.",
    `Summary:\n${summary}`,
    `Question: ${question}`,
    "Answer in the user's language (Bangla if the question is in Bangla, otherwise English). Keep it short: one direct answer plus one sentence of context.",
  ].join("\n");
}

// Phase 11: layout suggestions — prompt for ranking design presets for
// a platform + content. The model must reply with JSON matching
// LAYOUT_JSON_SCHEMA (see client.ts) and only use the given preset ids.
export function buildLayoutPrompt(input: {
  platform: string;
  presets: string[];
  text?: string;
  hasImage?: boolean;
  language?: AiLanguage;
}): string {
  const language = input.language ?? "bn";
  return [
    `Suggest the best design layouts for a ${input.platform} post.`,
    `Available layouts (use only these preset ids): ${input.presets.join(", ")}.`,
    input.text?.trim() ? `Post text: ${input.text.trim()}` : "No post text yet.",
    input.hasImage ? "The design includes an image." : "The design has no image yet.",
    `Language: ${LANG_NAME[language]}.`,
    'Reply with JSON only, matching the response schema: an object with a "suggestions" array of 2–4 items, each { preset, note } where note is one short sentence in the reply language explaining why this layout fits the content.',
    "Rank the best layout first. Only suggest layouts from the available list.",
  ].join("\n");
}
