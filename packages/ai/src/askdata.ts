// Ask-Your-Data (Prompt 5.2).
// The model NEVER gets raw SQL access and never sees raw rows. All
// answers come from a FIXED set of read-only queries computed locally
// over the analytics rows the app already has:
//   - top_posts: highest-engagement posts
//   - best_time: the hour with the highest average engagement
//   - growth: total reach/engagement now vs the previous period
//   - overview: totals + platform split
// Routing (which query a question needs) is local keyword matching
// (Bangla + English). With a Gemini key, Gemini only rephrases the
// computed summary into a natural answer; in demo mode (no key) the
// answer is formatted locally from the same computed numbers. Either
// way the numbers come from real rows — demo rows when in demo mode.
import { buildAskDataPrompt } from "./prompts.js";
import { GeminiClient } from "./client.js";

export interface AnalyticsRow {
  id: string;
  title: string;
  platform: string;
  /** ISO date, YYYY-MM-DD. */
  date: string;
  /** Hour of day the post went out (0–23). */
  hour: number;
  reach: number;
  likes: number;
  comments: number;
  shares: number;
}

export function engagementOf(row: AnalyticsRow): number {
  return row.likes + row.comments + row.shares;
}

export type AskQueryId = "top_posts" | "best_time" | "growth" | "overview";

export const ASK_QUERIES: AskQueryId[] = ["top_posts", "best_time", "growth", "overview"];

/** Local routing only — no model, no SQL, no free-form query. */
export function detectQuery(question: string): AskQueryId {
  const q = question.toLowerCase();
  const has = (...words: string[]) => words.some((w) => q.includes(w));
  if (
    has("best post", "top post", "সেরা পোস্ট", "সেরা", "best", "top", "সবচেয়ে ভালো", "সবচেয়ে জনপ্রিয়")
  )
    return "top_posts";
  if (has("best time", "when", "কখন", "সময়", "time to post", "hour", "কোন সময়"))
    return "best_time";
  if (has("growth", "grew", "grow", "grown", "বৃদ্ধি", "বেড়েছে", "increase", "compare", "গত মাস", "last month", "previous"))
    return "growth";
  return "overview";
}

export interface QueryResult {
  query: AskQueryId;
  /** Plain-language summary of the computed numbers (the ONLY thing Gemini ever sees). */
  summary: string;
  /** Structured numbers behind the summary, for the UI. */
  data: Record<string, unknown>;
}

function topPosts(rows: AnalyticsRow[], n = 3): AnalyticsRow[] {
  return [...rows].sort((a, b) => engagementOf(b) - engagementOf(a)).slice(0, n);
}

function bestHour(rows: AnalyticsRow[]): { hour: number; avgEngagement: number } | null {
  if (rows.length === 0) return null;
  const byHour = new Map<number, { total: number; count: number }>();
  for (const r of rows) {
    const cur = byHour.get(r.hour) ?? { total: 0, count: 0 };
    cur.total += engagementOf(r);
    cur.count += 1;
    byHour.set(r.hour, cur);
  }
  let best: { hour: number; avgEngagement: number } | null = null;
  for (const [hour, v] of byHour) {
    const avg = v.total / v.count;
    if (!best || avg > best.avgEngagement) best = { hour, avgEngagement: avg };
  }
  return best;
}

/** Split rows into the last 30 days vs the 30 days before, by date. */
function splitPeriods(rows: AnalyticsRow[]): { current: AnalyticsRow[]; previous: AnalyticsRow[] } {
  if (rows.length === 0) return { current: [], previous: [] };
  const maxDate = rows.map((r) => r.date).sort().at(-1) as string;
  const max = new Date(`${maxDate}T00:00:00Z`).getTime();
  const current: AnalyticsRow[] = [];
  const previous: AnalyticsRow[] = [];
  for (const r of rows) {
    const t = new Date(`${r.date}T00:00:00Z`).getTime();
    const ageDays = (max - t) / 86_400_000;
    if (ageDays <= 30) current.push(r);
    else if (ageDays <= 60) previous.push(r);
  }
  return { current, previous };
}

export function runQuery(query: AskQueryId, rows: AnalyticsRow[]): QueryResult {
  if (rows.length === 0) {
    return {
      query,
      summary: "No analytics rows yet — publish a post first, then ask again.",
      data: { rowCount: 0 },
    };
  }
  if (query === "top_posts") {
    const top = topPosts(rows, 3);
    const lines = top.map(
      (r, i) => `${i + 1}. "${r.title}" (${r.platform}, ${r.date}) — reach ${r.reach}, engagement ${engagementOf(r)}`,
    );
    return {
      query,
      summary: `Top posts by engagement:\n${lines.join("\n")}`,
      data: {
        rowCount: rows.length,
        top: top.map((r) => ({ id: r.id, title: r.title, platform: r.platform, date: r.date, reach: r.reach, engagement: engagementOf(r) })),
      },
    };
  }
  if (query === "best_time") {
    const best = bestHour(rows);
    if (!best) return { query, summary: "No analytics rows yet.", data: { rowCount: 0 } };
    return {
      query,
      summary: `Best time to post: ${String(best.hour).padStart(2, "0")}:00 (average engagement ${Math.round(best.avgEngagement)} per post at that hour, from ${rows.length} posts).`,
      data: { rowCount: rows.length, bestHour: best.hour, avgEngagement: Math.round(best.avgEngagement) },
    };
  }
  if (query === "growth") {
    const { current, previous } = splitPeriods(rows);
    const sum = (list: AnalyticsRow[]) => ({
      reach: list.reduce((s, r) => s + r.reach, 0),
      engagement: list.reduce((s, r) => s + engagementOf(r), 0),
    });
    const cur = sum(current);
    const prev = sum(previous);
    const pct = (c: number, p: number) => (p === 0 ? null : Math.round(((c - p) / p) * 100));
    const reachPct = pct(cur.reach, prev.reach);
    const engPct = pct(cur.engagement, prev.engagement);
    return {
      query,
      summary:
        `Last 30 days: reach ${cur.reach}, engagement ${cur.engagement} (${current.length} posts). ` +
        (previous.length > 0
          ? `Previous 30 days: reach ${prev.reach}, engagement ${prev.engagement}. ` +
            `Reach changed ${reachPct === null ? "n/a" : `${reachPct}%`}, engagement ${engPct === null ? "n/a" : `${engPct}%`}.`
          : "No posts in the previous 30 days to compare against."),
      data: { rowCount: rows.length, current: cur, previous: prev, reachChangePct: reachPct, engagementChangePct: engPct },
    };
  }
  // overview
  const reach = rows.reduce((s, r) => s + r.reach, 0);
  const engagement = rows.reduce((s, r) => s + engagementOf(r), 0);
  const byPlatform = new Map<string, number>();
  for (const r of rows) byPlatform.set(r.platform, (byPlatform.get(r.platform) ?? 0) + engagementOf(r));
  const platformLines = [...byPlatform.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([p, e]) => `${p}: engagement ${e}`)
    .join(", ");
  return {
    query,
    summary: `${rows.length} posts in total — reach ${reach}, engagement ${engagement}. By platform: ${platformLines}.`,
    data: { rowCount: rows.length, reach, engagement, byPlatform: Object.fromEntries(byPlatform) },
  };
}

export interface AskAnswer {
  query: AskQueryId;
  answer: string;
  source: "gemini" | "demo";
  result: QueryResult;
}

/**
 * Answer a question about the user's analytics. Numbers always come
 * from runQuery() over the given rows; Gemini (when a key exists)
 * only rephrases that summary.
 */
export async function answerQuestion(
  question: string,
  rows: AnalyticsRow[],
  client: GeminiClient,
): Promise<AskAnswer> {
  const query = detectQuery(question);
  const result = runQuery(query, rows);
  if (!client.hasKey) {
    return { query, answer: result.summary, source: "demo", result };
  }
  const prompt = buildAskDataPrompt(question, result.summary);
  const res = await client.generateTextWithRetry(prompt, { usageFeature: "ask_data" });
  return { query, answer: res.text, source: "gemini", result };
}

/**
 * Demo analytics rows (labelled demo in the UI). Deterministic so
 * tests and the UI agree: 12 posts across 3 platforms over the last
 * ~50 days. The best post is the Facebook "Winter sale" post and the
 * best hour is 20:00 — tests assert exactly that.
 */
export function demoAnalyticsRows(): AnalyticsRow[] {
  const mk = (
    id: string,
    title: string,
    platform: string,
    date: string,
    hour: number,
    reach: number,
    likes: number,
    comments: number,
    shares: number,
  ): AnalyticsRow => ({ id, title, platform, date, hour, reach, likes, comments, shares });
  return [
    mk("a1", "Winter sale is live", "facebook", "2026-11-20", 20, 5200, 420, 86, 54),
    mk("a2", "New product teaser", "instagram", "2026-11-18", 20, 3800, 310, 64, 41),
    mk("a3", "How we pack your order", "facebook", "2026-11-15", 13, 2100, 150, 22, 9),
    mk("a4", "Customer story: Rina", "instagram", "2026-11-12", 20, 2900, 240, 51, 18),
    mk("a5", "Price list update", "facebook", "2026-11-08", 9, 900, 40, 5, 2),
    mk("a6", "Behind the scenes", "x", "2026-11-05", 13, 1400, 95, 18, 12),
    mk("a7", "Festival offer", "facebook", "2026-10-28", 20, 4600, 380, 70, 44),
    mk("a8", "Tutorial: use it right", "instagram", "2026-10-25", 18, 2600, 190, 33, 15),
    mk("a9", "Poll: what next?", "x", "2026-10-20", 13, 1100, 70, 41, 6),
    mk("a10", "Thank you, 1000 followers", "facebook", "2026-10-15", 20, 3300, 260, 48, 21),
    mk("a11", "New collection preview", "instagram", "2026-10-10", 9, 1800, 120, 19, 8),
    mk("a12", "Delivery update", "facebook", "2026-10-05", 13, 800, 35, 4, 1),
  ];
}
