// PDF analytics report — data builder (Phase 9 follow-up).
//
// Pure functions only: they turn the already-computed analytics
// numbers into the rows/sections a PDF report is built from. No PDF
// library is imported here — the web app renders these sections with
// jsPDF (lazy-loaded on click), so the core package stays free of
// any PDF dependency and this builder is unit-testable headlessly.
//
// jsPDF's built-in fonts (Helvetica) only cover the Latin-1 range,
// so Bengali text cannot be drawn as-is. Instead of replacing it
// with "?" (the old `latinSafe` behaviour), Bengali is
// transliterated to Latin first (`transliterateBengali`) and the
// result is passed through `toPdfText`, which also normalises
// common punctuation (en/em dashes, curly quotes) that Latin-1
// cannot draw. The PDF is therefore fully English: labels always
// come from the English i18n strings, and Bengali workspace/post
// names render as readable romanisation. The numbers (the actual
// report) are always exact.

import type { MetricsSummary } from "./metrics";

/** One top post as the Analytics page already shows it. */
export interface PdfTopPost {
  title: string;
  platform: string;
  date: string;
  reach: number;
  engagement: number;
}

export interface PdfPlatformRow {
  platform: string;
  posts: number;
  reach: number;
  engagement: number;
  /** Mean engagement rate across the platform's posts (0–1). */
  avgEngagementRate: number;
}

export interface PdfReportData {
  /** Brand name — the instance's effective brand ("Social Hub" by default). */
  brand: string;
  /** Brand primary color, #RRGGBB (defaults to Social Hub blue when unset). */
  primaryColor?: string;
  workspaceName: string;
  /** e.g. "2026-11-20 – 2026-11-28" (already formatted by the caller). */
  periodLabel: string;
  /** ISO timestamp the report was generated. */
  generatedAt: string;
  totals: {
    posts: number;
    reach: number;
    engagement: number;
    avgEngagementRate: number;
  };
  perPlatform: PdfPlatformRow[];
  topPosts: PdfTopPost[];
  /** Best hour of day by mean engagement (0–23), or null with no rows. */
  bestHour: number | null;
}

export interface BuildPdfReportInput {
  summary: MetricsSummary;
  /** Top posts by engagement, most engaging first (max 5). */
  topPosts: PdfTopPost[];
  workspaceName: string;
  periodLabel: string;
  /** Brand name for the report header — the instance's effective
   *  brand from white-label branding. Defaults to "Social Hub". */
  brand?: string;
  /** Brand primary color, #RRGGBB. Defaults to Social Hub blue. */
  primaryColor?: string;
  /** Defaults to now. */
  generatedAt?: string;
}

/**
 * Build the sections of the PDF analytics report from the summary
 * the Analytics page already computes. Pure; never throws on empty
 * data — an empty summary yields zero totals, no rows and a null
 * best hour, and the caller disables the export button in that case.
 */
export function buildPdfReportData(input: BuildPdfReportInput): PdfReportData {
  const { summary } = input;
  return {
    brand: input.brand?.trim() ? input.brand.trim() : "Social Hub",
    primaryColor: input.primaryColor ?? "#2563EB",
    workspaceName: input.workspaceName,
    periodLabel: input.periodLabel,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    totals: {
      posts: summary.posts,
      reach: summary.reach,
      engagement: summary.engagement,
      avgEngagementRate: summary.avgEngagementRate,
    },
    perPlatform: summary.perPlatform.map((p) => ({
      platform: p.platform,
      posts: p.posts,
      reach: p.reach,
      engagement: p.engagement,
      avgEngagementRate: p.avgEngagementRate,
    })),
    topPosts: input.topPosts.slice(0, 5).map((t) => ({
      title: t.title,
      platform: t.platform,
      date: t.date,
      reach: t.reach,
      engagement: t.engagement,
    })),
    bestHour: summary.bestHour,
  };
}

/**
 * Replace every character jsPDF's built-in Latin-1 fonts cannot draw
 * with "?". ASCII + Latin-1 printable characters pass through
 * unchanged, so English text is never altered. Kept for callers
 * that want a strict replacement; PDF rendering now prefers
 * `toPdfText`, which transliterates Bengali instead of blanking it.
 */
export function latinSafe(text: string): string {
  return [...text]
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      // Printable Latin-1 (space..ÿ) plus tab/newline, which the
      // renderer splits on before drawing.
      return (code >= 0x20 && code <= 0xff) || code === 0x09 || code === 0x0a
        ? ch
        : "?";
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Bengali → Latin transliteration (for PDF text + filenames).
// ---------------------------------------------------------------------------
// Simplified romanisation, no dependencies: consonants carry the
// inherent vowel "a" unless a vowel sign or virama (্) follows;
// vowel signs, anusvara/visarga/chandrabindu and Bengali digits are
// mapped too. Latin text passes through unchanged, so this is safe
// to run on any string. It is approximate by design (অ → "a", so
// "মজার" becomes "majar") — good enough for a readable filename or
// report line, never for display in the app UI.

const BENGALI_CONSONANTS: Record<string, string> = {
  "ক": "k", "খ": "kh", "গ": "g", "ঘ": "gh", "ঙ": "ng",
  "চ": "ch", "ছ": "chh", "জ": "j", "ঝ": "jh", "ঞ": "n",
  "ট": "t", "ঠ": "th", "ড": "d", "ঢ": "dh", "ণ": "n",
  "ত": "t", "থ": "th", "দ": "d", "ধ": "dh", "ন": "n",
  "প": "p", "ফ": "ph", "ব": "b", "ভ": "bh", "ম": "m",
  "য": "y", "র": "r", "ল": "l", "শ": "sh", "ষ": "sh",
  "স": "s", "হ": "h", "ড়": "r", "ঢ়": "rh", "য়": "y", "ৎ": "t",
};

const BENGALI_VOWELS: Record<string, string> = {
  "অ": "a", "আ": "a", "ই": "i", "ঈ": "i", "উ": "u", "ঊ": "u",
  "ঋ": "ri", "এ": "e", "ঐ": "oi", "ও": "o", "ঔ": "ou",
};

const BENGALI_VOWEL_SIGNS: Record<string, string> = {
  "া": "a", "ি": "i", "ী": "i", "ু": "u", "ূ": "u",
  "ৃ": "ri", "ে": "e", "ৈ": "oi", "ো": "o", "ৌ": "ou",
};

const BENGALI_MARKS: Record<string, string> = {
  "ং": "ng", // anusvara
  "ঃ": "h", // visarga
  "ঁ": "n", // chandrabindu (nasalisation)
};

const BENGALI_DIGITS: Record<string, string> = {
  "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4",
  "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9",
};

const BENGALI_VIRAMA = "্";

/** Romanise Bengali script to Latin; all other characters pass through unchanged. */
export function transliterateBengali(text: string): string {
  let out = "";
  let pending = ""; // consonant waiting for its vowel decision
  const flush = (withVowel: boolean) => {
    if (pending) out += withVowel ? `${pending}a` : pending;
    pending = "";
  };
  for (const ch of text) {
    if (ch in BENGALI_CONSONANTS) {
      // Mid-word: the pending consonant keeps its inherent vowel.
      flush(true);
      pending = BENGALI_CONSONANTS[ch] as string;
    } else if (ch in BENGALI_VOWEL_SIGNS) {
      if (pending) {
        out += pending + (BENGALI_VOWEL_SIGNS[ch] as string);
        pending = "";
      } else {
        out += BENGALI_VOWEL_SIGNS[ch] as string;
      }
    } else if (ch === BENGALI_VIRAMA) {
      flush(false); // suppress the inherent vowel of the pending consonant
    } else if (ch in BENGALI_VOWELS) {
      flush(true);
      out += BENGALI_VOWELS[ch] as string;
    } else if (ch in BENGALI_MARKS) {
      flush(true);
      out += BENGALI_MARKS[ch] as string;
    } else if (ch in BENGALI_DIGITS) {
      flush(true);
      out += BENGALI_DIGITS[ch] as string;
    } else {
      // Word boundary (space, punctuation, Latin text): Bengali
      // drops the inherent vowel at the end of a word, so the
      // pending consonant is flushed bare ("মজার" → "majar",
      // "টেস্ট" → "test").
      flush(false);
      out += ch;
    }
  }
  // End of string is also a word boundary.
  flush(false);
  return out;
}

/** Punctuation Latin-1 cannot draw, normalised to ASCII equivalents. */
const PDF_PUNCTUATION: [RegExp, string][] = [
  [/[–—]/g, "-"], // en/em dash
  [/[“”]/g, '"'], // curly double quotes
  [/[‘’]/g, "'"], // curly single quotes
  [/…/g, "..."], // ellipsis
  [/•/g, "-"], // bullet
  [/\u00a0/g, " "], // non-breaking space
];

/**
 * Make any string safe to draw with jsPDF's built-in fonts:
 * Bengali is transliterated to Latin, common punctuation is
 * normalised to ASCII, and anything still outside Latin-1 becomes
 * "?". The result is always fully English/Latin — never "?" for a
 * Bengali name. Numbers are untouched.
 */
export function toPdfText(text: string): string {
  let out = transliterateBengali(text);
  for (const [pattern, replacement] of PDF_PUNCTUATION) {
    out = out.replace(pattern, replacement);
  }
  return latinSafe(out);
}

/** File name for the downloaded report, e.g. `social-hub-analytics-test-workspace-20261202.pdf`. */
export function pdfReportFilename(
  workspaceName: string,
  generatedAt = new Date(),
): string {
  // Transliterate first so a Bengali workspace keeps a readable
  // English slug ("মজার ধামাকা" → "mojar-dhamaka"); a name with no
  // usable characters at all falls back to "social-hub".
  const slug =
    transliterateBengali(workspaceName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "social-hub";
  const stamp = generatedAt.toISOString().slice(0, 10).replace(/-/g, "");
  return `social-hub-analytics-${slug}-${stamp}.pdf`;
}
