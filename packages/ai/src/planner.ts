// 30-day Content Planner (Prompt 5.2).
// The wizard asks 5 questions (niche, audience, goals, platforms,
// posting frequency), Gemini replies with JSON matching a fixed schema
// (responseMimeType application/json + responseSchema), the user edits
// the 30-day preview, then "Create all as drafts" creates 30 drafts.
// Validation is strict: exactly 30 days, day numbers 1..30 in order,
// dates YYYY-MM-DD, non-empty title/caption, platforms from the
// requested set. Anything else is rejected — never silently fixed up
// into a plan the model did not produce.
import { buildPlannerPrompt } from "./prompts.js";
import { demoPlan, type DemoPlanDay } from "./demo.js";
import {
  DEFAULT_MODEL,
  GeminiClient,
  type AiLanguage,
  type AiResult,
  type GeminiJsonSchema,
} from "./client.js";

export interface PlannerInput {
  niche: string;
  audience: string;
  goals: string;
  platforms: string[];
  frequencyPerWeek: number;
  language: AiLanguage;
  /** First day of the plan, YYYY-MM-DD. */
  startDate: string;
}

export interface PlanDay {
  day: number;
  date: string;
  title: string;
  caption: string;
  platforms: string[];
  bestTime: string;
}

export interface ContentPlan {
  days: PlanDay[];
  source: "gemini" | "demo";
  model: string;
}

export const PLAN_JSON_SCHEMA: GeminiJsonSchema = {
  type: "object",
  properties: {
    days: {
      type: "array",
      items: {
        type: "object",
        properties: {
          day: { type: "integer" },
          date: { type: "string" },
          title: { type: "string" },
          caption: { type: "string" },
          platforms: { type: "array", items: { type: "string" } },
          bestTime: { type: "string" },
        },
        required: ["day", "date", "title", "caption", "platforms", "bestTime"],
      },
    },
  },
  required: ["days"],
};

export function validatePlannerInput(input: PlannerInput): string | null {
  if (!input.niche.trim()) return "niche";
  if (!input.audience.trim()) return "audience";
  if (!input.goals.trim()) return "goals";
  if (input.platforms.length === 0) return "platforms";
  if (!Number.isFinite(input.frequencyPerWeek) || input.frequencyPerWeek < 1 || input.frequencyPerWeek > 7)
    return "frequency";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate) || Number.isNaN(Date.parse(input.startDate)))
    return "startDate";
  return null;
}

/** Parse + strictly validate a planner JSON reply. Throws on any defect. */
export function parsePlanResponse(text: string, input: PlannerInput): PlanDay[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("plan_not_json");
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { days?: unknown }).days)) {
    throw new Error("plan_bad_shape");
  }
  const days = (parsed as { days: unknown[] }).days;
  if (days.length !== 30) throw new Error(`plan_day_count:${days.length}`);
  const allowed = new Set(input.platforms);
  const out: PlanDay[] = [];
  for (let i = 0; i < days.length; i++) {
    const d = days[i] as Record<string, unknown>;
    if (typeof d !== "object" || d === null) throw new Error(`plan_day_bad:${i + 1}`);
    if (d.day !== i + 1) throw new Error(`plan_day_number:${i + 1}`);
    if (typeof d.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) throw new Error(`plan_day_date:${i + 1}`);
    if (typeof d.title !== "string" || !d.title.trim()) throw new Error(`plan_day_title:${i + 1}`);
    if (typeof d.caption !== "string" || !d.caption.trim()) throw new Error(`plan_day_caption:${i + 1}`);
    if (!Array.isArray(d.platforms) || d.platforms.length === 0) throw new Error(`plan_day_platforms:${i + 1}`);
    for (const p of d.platforms as unknown[]) {
      if (typeof p !== "string" || !allowed.has(p)) throw new Error(`plan_day_platform_unknown:${i + 1}`);
    }
    if (typeof d.bestTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.bestTime))
      throw new Error(`plan_day_time:${i + 1}`);
    out.push({
      day: d.day as number,
      date: d.date as string,
      title: (d.title as string).trim(),
      caption: (d.caption as string).trim(),
      platforms: [...(d.platforms as string[])],
      bestTime: d.bestTime as string,
    });
  }
  return out;
}

export async function generatePlan(client: GeminiClient, input: PlannerInput): Promise<ContentPlan> {
  const err = validatePlannerInput(input);
  if (err) throw new Error(`planner_input:${err}`);
  if (!client.hasKey) {
    const days: PlanDay[] = demoPlan(input).map((d: DemoPlanDay) => ({ ...d }));
    return { days, source: "demo", model: "demo" };
  }
  const prompt = buildPlannerPrompt(input);
  const res: AiResult = await client.generateTextWithRetry(prompt, {
    jsonSchema: PLAN_JSON_SCHEMA,
    usageFeature: "planner",
  });
  const days = parsePlanResponse(res.text, input);
  return { days, source: "gemini", model: res.model || DEFAULT_MODEL };
}

export interface DraftInput {
  body: string;
  platforms: string[];
  /**
   * Always null: "Create all as drafts" creates DRAFT posts (the
   * posts store turns a dated post into `scheduled`). The planned
   * date/time is kept in the body text so nothing is lost, and the
   * user schedules each draft from the Composer / Calendar.
   */
  scheduledAt: string | null;
}

/**
 * Turn an edited plan into 30 draft inputs. The planned date and
 * best time are written into the body so the draft keeps them.
 */
export function planToDrafts(
  days: PlanDay[],
  timezone: string,
): DraftInput[] {
  return days.map((d) => ({
    body: `📅 ${d.date} ${d.bestTime} (${timezone})\n\n${d.title}\n\n${d.caption}`,
    platforms: d.platforms,
    scheduledAt: null,
  }));
}
