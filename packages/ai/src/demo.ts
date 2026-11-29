// Demo / mock generator — used ONLY when no Gemini key is set.
// Every string it produces is a template filled from the user's own
// input; it is NOT Gemini output and must always be shown with the
// "demo mode" label in the UI (source: "demo"). Never present this
// text as AI-generated.
import type { AiLanguage, CaptionOptions, GeminiJsonSchema, RewriteOptions } from "./client.js";

export const DEMO_LABEL_BN = "ডেমো মোড — আপনার ফ্রি Gemini কী দিলে আসল AI চলবে";
export const DEMO_LABEL_EN = "Demo mode — add your free Gemini key for real AI";

function words(topic: string): string[] {
  return topic.split(/[\s,;]+/).filter(Boolean).slice(0, 4);
}

export function demoCaption(o: CaptionOptions): string {
  const lang = o.language ?? "bn";
  const topic = o.topic.trim();
  if (lang === "bn") {
    const base =
      o.length === "short"
        ? `${topic} — আপনার জন্য একটু ভাবনা। ✨`
        : o.length === "long"
          ? `${topic} নিয়ে আজকের পোস্ট।\n\nআমরা যা শিখলাম, যা ভালো লাগলো — সবটুকু আপনাদের সাথে ভাগ করে নিচ্ছি। আপনার অভিজ্ঞতাটাও কমেন্টে জানান।\n\n👉 ফলো করুন, আরো আসছে!`
          : `${topic} নিয়ে আজকের কথা। আপনার মতামত কমেন্টে জানান! ✨`;
    return o.tone === "professional"
      ? `${topic} — পেশাদার দৃষ্টিকোণ থেকে।\n\nবিস্তারিত জানতে কমেন্ট করুন।`
      : base;
  }
  if (o.length === "short") return `${topic} — a thought for today. ✨`;
  if (o.length === "long")
    return `Today on ${topic}.\n\nHere is what we learned and what we loved — sharing it all with you. Tell us your experience in the comments.\n\nFollow for more!`;
  return `Today on ${topic}. Share your thoughts in the comments! ✨`;
}

export function demoHashtags(topic: string, platform: string, language: AiLanguage): string {
  const tags = words(topic).map((w) => `#${w.replace(/[^\p{L}\p{N}]/gu, "")}`);
  const generic = language === "bn" ? ["#বাংলা", "#সোশ্যালমিডিয়া"] : ["#socialmedia", "#content"];
  const all = [...tags, `#${platform.toLowerCase()}`, ...generic].filter((t) => t.length > 1);
  return all.slice(0, 10).join("\n");
}

export function demoRewrite(o: RewriteOptions): string {
  const text = o.text.trim();
  if (o.mode === "shorten") {
    const first = text.split(/(?<=[।.!?])\s/)[0] ?? text;
    return first.length > 120 ? `${first.slice(0, 117)}…` : first;
  }
  if (o.mode === "expand") {
    return `${text}\n\n${o.language === "bn" ? "উদাহরণ: আপনার অভিজ্ঞতা কমেন্টে জানান — আমরা উত্তর দেব।" : "Example: share your experience in the comments — we will reply."}`;
  }
  // "rewrite": same meaning, lightly reworded — clearly a template.
  return o.language === "bn" ? `${text} (ডেমোভাবে নতুন করে লেখা)` : `${text} (rewritten in demo mode)`;
}

const IDEA_ANGLES_BN = ["টিপস", "গল্প", "প্রশ্ন", "ভুল ধারণা", "ধাপে ধাপে গাইড"];
const IDEA_ANGLES_EN = ["tips", "a story", "a question", "a common myth", "a step-by-step guide"];

export function demoIdeas(topic: string, count: number, language: AiLanguage): string {
  const angles = language === "bn" ? IDEA_ANGLES_BN : IDEA_ANGLES_EN;
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const angle = angles[i % angles.length];
    lines.push(
      language === "bn"
        ? `${i + 1}. ${topic} নিয়ে ${angle} — পাঠককে আকর্ষণ করার হুক সহ`
        : `${i + 1}. ${angle} about ${topic} — with a hook for readers`,
    );
  }
  return lines.join("\n");
}

/** Fallback text for a raw generateText call with no key. */
export function demoText(prompt: string, _schema?: GeminiJsonSchema): string {
  const firstLine = prompt.split("\n")[0] ?? "";
  return `[${DEMO_LABEL_EN}] ${firstLine.slice(0, 120)}`;
}

export interface DemoPlanDay {
  day: number;
  date: string;
  title: string;
  caption: string;
  platforms: string[];
  bestTime: string;
}

const PLAN_THEMES_BN = ["টিপস", "গল্প", "প্রশ্ন", "অফার", "পর্দার আড়ালে", "টিউটোরিয়াল", "মতামত"];
const PLAN_THEMES_EN = ["tips", "story", "question", "offer", "behind the scenes", "tutorial", "testimonial"];

/** Deterministic 30-day demo plan — labelled demo, never Gemini output. */
export function demoPlan(input: {
  niche: string;
  platforms: string[];
  language: AiLanguage;
  startDate: string; // YYYY-MM-DD
}): DemoPlanDay[] {
  const themes = input.language === "bn" ? PLAN_THEMES_BN : PLAN_THEMES_EN;
  const start = new Date(`${input.startDate}T00:00:00Z`);
  const days: DemoPlanDay[] = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(start);
    d.setUTCDate(d.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    const theme = themes[i % themes.length];
    days.push({
      day: i + 1,
      date,
      title: input.language === "bn" ? `${input.niche} — ${theme} (দিন ${i + 1})` : `${input.niche} — ${theme} (day ${i + 1})`,
      caption:
        input.language === "bn"
          ? `${input.niche} নিয়ে ${theme}: আজকের পোস্ট। আপনার মতামত কমেন্টে জানান!`
          : `${theme} on ${input.niche}: today's post. Share your thoughts in the comments!`,
      platforms: input.platforms,
      bestTime: ["09:00", "13:00", "18:00", "20:00"][i % 4],
    });
  }
  return days;
}
