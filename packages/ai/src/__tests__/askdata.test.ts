// Ask-Your-Data tests (Phase 5, Prompt 5.2 — DONE WHEN).
// "What was my best post last month?" must answer from real rows
// (demo rows when in demo mode). The model never gets raw SQL: routing
// is local keyword matching over a FIXED read-only query set.
import { describe, expect, it } from "vitest";
import { GeminiClient } from "../client";
import {
  answerQuestion,
  demoAnalyticsRows,
  detectQuery,
  runQuery,
  ASK_QUERIES,
} from "../askdata";

describe("Ask-Your-Data", () => {
  it("exposes only the fixed read-only query set", () => {
    expect([...ASK_QUERIES].sort()).toEqual(["best_time", "growth", "overview", "top_posts"]);
  });

  it("routes 'what was my best post last month?' to top_posts", () => {
    expect(detectQuery("what was my best post last month?")).toBe("top_posts");
    expect(detectQuery("গত মাসে আমার সেরা পোস্ট কোনটি?")).toBe("top_posts");
    expect(detectQuery("when should I post?")).toBe("best_time");
    expect(detectQuery("কখন পোস্ট করলে ভালো?")).toBe("best_time");
    expect(detectQuery("how much did I grow?")).toBe("growth");
    expect(detectQuery("show me everything")).toBe("overview");
  });

  it("top_posts answers from the demo rows: Winter sale is best", () => {
    const rows = demoAnalyticsRows();
    const res = runQuery("top_posts", rows);
    expect(res.query).toBe("top_posts");
    expect(res.summary).toContain("Winter sale is live");
    const top = res.data.top as { title: string; engagement: number }[];
    expect(top[0]?.title).toBe("Winter sale is live");
    expect(top[0]?.engagement).toBe(420 + 86 + 54);
    expect(res.summary).not.toContain("SELECT");
  });

  it("best_time answers 20:00 from the demo rows", () => {
    const res = runQuery("best_time", demoAnalyticsRows());
    expect(res.data.bestHour).toBe(20);
    expect(res.summary).toContain("20:00");
  });

  it("growth compares the last 30 days with the previous 30", () => {
    const res = runQuery("growth", demoAnalyticsRows());
    expect(res.summary).toContain("Last 30 days");
    expect(res.summary).toContain("Previous 30 days");
    expect(typeof res.data.reachChangePct).toBe("number");
  });

  it("overview totals all rows", () => {
    const res = runQuery("overview", demoAnalyticsRows());
    expect(res.data.rowCount).toBe(12);
    expect(res.data.reach).toBe(30500);
  });

  it("with no rows it says so instead of inventing numbers", () => {
    const res = runQuery("top_posts", []);
    expect(res.summary).toMatch(/No analytics rows yet/);
  });

  it("answerQuestion in demo mode answers from rows, labelled demo", async () => {
    const client = new GeminiClient({});
    const ans = await answerQuestion("what was my best post last month?", demoAnalyticsRows(), client);
    expect(ans.query).toBe("top_posts");
    expect(ans.source).toBe("demo");
    expect(ans.answer).toContain("Winter sale is live");
  });

  it("answerQuestion with a key rephrases the computed summary via Gemini", async () => {
    const fetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "Your best post was Winter sale is live." }] } }],
      }),
      text: async () => "",
    });
    const client = new GeminiClient({ apiKey: "k", fetchFn: fetchFn as never });
    const ans = await answerQuestion("what was my best post last month?", demoAnalyticsRows(), client);
    expect(ans.source).toBe("gemini");
    expect(ans.answer).toContain("Winter sale is live");
  });
});
