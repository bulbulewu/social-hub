// Planner tests (Phase 5, Prompt 5.2 — DONE WHEN).
// A mocked Gemini JSON response must validate into exactly 30 days,
// and planToDrafts must produce exactly 30 draft inputs.
import { describe, expect, it } from "vitest";
import { GeminiClient, type AiHttpResponse } from "../client";
import {
  generatePlan,
  parsePlanResponse,
  planToDrafts,
  validatePlannerInput,
  type PlannerInput,
} from "../planner";

const INPUT: PlannerInput = {
  niche: "হোমমেড খাবার",
  audience: "ঢাকার ব্যস্ত পরিবার",
  goals: "অর্ডার বাড়ানো",
  platforms: ["facebook", "instagram"],
  frequencyPerWeek: 5,
  language: "bn",
  startDate: "2027-01-01",
};

function mockPlanJson(days = 30): string {
  const list = [];
  for (let i = 1; i <= days; i++) {
    const d = new Date(Date.UTC(2027, 0, i));
    list.push({
      day: i,
      date: d.toISOString().slice(0, 10),
      title: `দিন ${i} — টিপস`,
      caption: `দিন ${i}-এর ক্যাপশন।`,
      platforms: i % 2 === 0 ? ["facebook"] : ["facebook", "instagram"],
      bestTime: "18:00",
    });
  }
  return JSON.stringify({ days: list });
}

function mockFetch(body: string): (url: string, init: { body: string }) => Promise<AiHttpResponse> {
  return async (_url, init) => {
    // Assert the request asked for JSON mode.
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    const cfg = parsed.generationConfig as Record<string, unknown>;
    if (cfg.responseMimeType !== "application/json") throw new Error("planner must use JSON mode");
    return {
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: body }] } }] }),
      text: async () => body,
    };
  };
}

describe("30-day planner", () => {
  it("validates the 5 wizard answers", () => {
    expect(validatePlannerInput(INPUT)).toBeNull();
    expect(validatePlannerInput({ ...INPUT, niche: " " })).toBe("niche");
    expect(validatePlannerInput({ ...INPUT, platforms: [] })).toBe("platforms");
    expect(validatePlannerInput({ ...INPUT, frequencyPerWeek: 0 })).toBe("frequency");
    expect(validatePlannerInput({ ...INPUT, startDate: "not-a-date" })).toBe("startDate");
  });

  it("parses a valid 30-day JSON plan", () => {
    const days = parsePlanResponse(mockPlanJson(30), INPUT);
    expect(days).toHaveLength(30);
    expect(days[0]?.day).toBe(1);
    expect(days[29]?.day).toBe(30);
    expect(days[29]?.date).toBe("2027-01-30");
  });

  it("rejects a 29-day plan", () => {
    expect(() => parsePlanResponse(mockPlanJson(29), INPUT)).toThrow("plan_day_count:29");
  });

  it("rejects a plan with a wrong day number, an unknown platform, or bad JSON", () => {
    const wrongDay = JSON.parse(mockPlanJson(30)) as { days: Record<string, unknown>[] };
    wrongDay.days[5]!.day = 99;
    expect(() => parsePlanResponse(JSON.stringify(wrongDay), INPUT)).toThrow("plan_day_number");

    const badPlatform = JSON.parse(mockPlanJson(30)) as { days: Record<string, unknown>[] };
    badPlatform.days[0]!.platforms = ["myspace"];
    expect(() => parsePlanResponse(JSON.stringify(badPlatform), INPUT)).toThrow("plan_day_platform_unknown");

    expect(() => parsePlanResponse("not json at all", INPUT)).toThrow("plan_not_json");
  });

  it("end-to-end: mocked Gemini plan creates exactly 30 draft inputs", async () => {
    const client = new GeminiClient({ apiKey: "test-key", fetchFn: mockFetch(mockPlanJson(30)) as never });
    const plan = await generatePlan(client, INPUT);
    expect(plan.source).toBe("gemini");
    expect(plan.days).toHaveLength(30);
    const drafts = planToDrafts(plan.days, "Asia/Dhaka");
    expect(drafts).toHaveLength(30);
    expect(drafts.every((d) => d.scheduledAt === null)).toBe(true); // drafts, not scheduled
    expect(drafts[0]?.body).toContain("2027-01-01");
    expect(drafts[0]?.body).toContain("18:00");
    expect(drafts[0]?.platforms).toEqual(["facebook", "instagram"]);
  });

  it("with no key, the plan is a labelled demo plan of 30 days", async () => {
    const client = new GeminiClient({});
    const plan = await generatePlan(client, INPUT);
    expect(plan.source).toBe("demo");
    expect(plan.model).toBe("demo");
    expect(plan.days).toHaveLength(30);
    expect(planToDrafts(plan.days, "Asia/Dhaka")).toHaveLength(30);
  });
});
