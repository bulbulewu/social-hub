// Bangla AI caption helper (v0.4.0 Phase 3, spec item 8).
//
// One Gemini call (the user's own free-tier BYOK key — see
// client.ts) turns a title/link (+ any existing composer text)
// into: a Bangla caption, EXACTLY 5 hashtags, and one
// comment-driving question. The result is only ever shown as an
// editable suggestion in the Composer; generating or inserting it
// never schedules or publishes anything.
//
// No key = honest "add your key" error. Unlike the AI Studio
// caption feature there is NO demo fallback here: a faked caption
// must never look like a real generation.
import type { GeminiJsonSchema } from "./client.js";

export interface BanglaCaptionInput {
  /** Post title / topic typed by the user (may be empty if link/text given). */
  title?: string;
  /** Link the post shares (preserved exactly; never invented). */
  link?: string;
  /** Existing composer text, when present. */
  existingText?: string;
  platform?: string;
}

export interface BanglaCaptionBundle {
  caption: string;
  /** Exactly 5 hashtags, each starting with #. */
  hashtags: string[];
  /** One question that invites comments. */
  question: string;
}

export const BANGLA_CAPTION_JSON_SCHEMA: GeminiJsonSchema = {
  type: "object",
  properties: {
    caption: { type: "string" },
    hashtags: { type: "array", items: { type: "string" } },
    question: { type: "string" },
  },
  required: ["caption", "hashtags", "question"],
};

export function buildBanglaCaptionPrompt(input: BanglaCaptionInput): string {
  const lines = [
    "Write a social media caption bundle in Bangla (Bengali script, not Bangla written in English letters).",
    input.platform ? `Platform: ${input.platform}.` : "",
    input.title?.trim() ? `Title / topic: ${input.title.trim()}` : "",
    input.link?.trim() ? `Link being shared: ${input.link.trim()}` : "",
    input.existingText?.trim()
      ? `Existing draft text (keep its meaning, improve it):\n${input.existingText.trim()}`
      : "",
    "Reply with JSON only, matching the response schema:",
    '- "caption": one warm, natural Bangla caption (2-4 short sentences). Do not put hashtags or the question inside the caption.',
    '- "hashtags": an array of EXACTLY 5 hashtags, each starting with # (mix Bangla and English hashtags).',
    '- "question": exactly one short Bangla question that invites people to comment.',
    "Do not invent facts, prices, dates, names or links that were not given. Keep any given link out of the caption text itself.",
  ];
  return lines.filter(Boolean).join("\n");
}

const HASHTAG_RE = /#[\p{L}\p{M}\p{N}_]+/gu;

function cleanHashtag(raw: string): string | null {
  const match = raw.trim().match(HASHTAG_RE);
  if (!match || match.length === 0) {
    // A bare word without #: accept it if it is a single token.
    const word = raw.trim().replace(/^#+/, "");
    if (/^[\p{L}\p{M}\p{N}_]+$/u.test(word)) return `#${word}`;
    return null;
  }
  return match[0];
}

/**
 * Parse + validate a Gemini reply into a caption bundle.
 * Returns null for malformed output (bad JSON, missing caption /
 * question, not exactly 5 usable distinct hashtags) so the UI can
 * show an honest error instead of half a suggestion. Bangla
 * script is preserved as-is; only surrounding whitespace and
 * stray code fences are stripped.
 */
export function parseBanglaCaptionResponse(text: string): BanglaCaptionBundle | null {
  if (!text?.trim()) return null;
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  const caption = typeof obj.caption === "string" ? obj.caption.trim() : "";
  const question = typeof obj.question === "string" ? obj.question.trim() : "";
  if (!caption || !question) return null;
  // Caption must not smuggle its own hashtags/question block.
  const cleanCaption = caption.replace(HASHTAG_RE, "").replace(/\s+/g, " ").trim();
  if (!cleanCaption) return null;
  if (!/[?？]\s*$/.test(question)) return null;
  const rawTags = Array.isArray(obj.hashtags) ? obj.hashtags : [];
  const hashtags: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawTags) {
    if (typeof raw !== "string") continue;
    const tag = cleanHashtag(raw);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    hashtags.push(tag);
  }
  if (hashtags.length !== 5) return null;
  return { caption: cleanCaption, hashtags, question };
}

/** The editable text the Composer inserts (only on explicit click). */
export function banglaCaptionInsertText(bundle: BanglaCaptionBundle): string {
  return `${bundle.caption}\n\n${bundle.question}\n\n${bundle.hashtags.join(" ")}`;
}
