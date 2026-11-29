// Bulk CSV tests (Phase 3, Prompt 3.4 — DONE WHEN).
// A 100-row CSV imports with exactly 3 intentionally bad rows flagged,
// and every valid row converts to a scheduled post in UTC.
import { describe, expect, it } from "vitest";
import { csvTemplate, parseCsv, rowsToScheduledPosts, zonedTimeToUtc } from "../bulk";

function buildCsv(): string {
  const lines = ["date,time,timezone,platforms,text,media_url"];
  for (let i = 1; i <= 100; i++) {
    const day = String((i % 28) + 1).padStart(2, "0");
    if (i === 10) {
      // Bad row 1: impossible date.
      lines.push(`2027-02-30,10:30,Asia/Dhaka,facebook,Bad date row,`);
    } else if (i === 50) {
      // Bad row 2: unknown platform + bad time.
      lines.push(`2027-01-${day},25:99,Asia/Dhaka,myspace,Bad platform and time,`);
    } else if (i === 90) {
      // Bad row 3: empty text + http (not https) media URL.
      lines.push(`2027-01-${day},10:30,Asia/Dhaka,instagram,,http://example.com/pic.jpg`);
    } else {
      const platforms = i % 2 === 0 ? `"facebook,instagram"` : "x";
      const media = i % 3 === 0 ? ",https://example.com/pic.jpg" : ",";
      lines.push(`2027-01-${day},10:30,Asia/Dhaka,${platforms},Post number ${i}${media}`);
    }
  }
  return lines.join("\n") + "\n";
}

describe("bulk CSV import", () => {
  it("imports a 100-row CSV with exactly 3 bad rows flagged", () => {
    const result = parseCsv(buildCsv(), new Date("2026-11-28T00:00:00Z"));
    expect(result.rows.length).toBe(100);
    expect(result.headerOk).toBe(true);
    expect(result.validRows.length).toBe(97);
    const badLines = [...new Set(result.errors.map((e) => e.line))].sort((a, b) => a - b);
    // Header is line 1, so rows 10/50/90 are lines 11/51/91.
    expect(badLines).toEqual([11, 51, 91]);
    expect(result.errors.length).toBeGreaterThanOrEqual(3);
  });

  it("flags the bad date row on the date column", () => {
    const result = parseCsv(buildCsv(), new Date("2026-11-28T00:00:00Z"));
    const dateErrors = result.errors.filter((e) => e.line === 11);
    expect(dateErrors.some((e) => e.column === "date")).toBe(true);
  });

  it("flags the unknown platform and bad time", () => {
    const result = parseCsv(buildCsv(), new Date("2026-11-28T00:00:00Z"));
    const errs = result.errors.filter((e) => e.line === 51);
    expect(errs.some((e) => e.column === "platforms")).toBe(true);
    expect(errs.some((e) => e.column === "time")).toBe(true);
  });

  it("converts valid rows to scheduled posts in UTC (Dhaka +6)", () => {
    const result = parseCsv(buildCsv(), new Date("2026-11-28T00:00:00Z"));
    const posts = rowsToScheduledPosts(result.validRows);
    expect(posts.length).toBe(97);
    const first = posts[0];
    expect(first?.body).toBe("Post number 1");
    expect(first?.platforms).toEqual(["x"]);
    // 2027-01-02 10:30 Asia/Dhaka = 04:30 UTC.
    expect(first?.scheduledAt).toBe("2027-01-02T04:30:00.000Z");
    const withMedia = posts.find((p) => p.media.length > 0);
    expect(withMedia?.media[0]?.kind).toBe("image");
  });

  it("rejects a row scheduled in the past", () => {
    const csv = `date,time,timezone,platforms,text,media_url\n2020-01-01,10:30,Asia/Dhaka,facebook,Old post,\n`;
    const result = parseCsv(csv, new Date("2026-11-28T00:00:00Z"));
    expect(result.validRows.length).toBe(0);
    expect(result.errors.length).toBe(1);
  });

  it("rejects a missing required column", () => {
    const csv = `date,time,timezone,platforms,text\n2027-01-05,10:30,Asia/Dhaka,facebook,Hi\n`;
    const result = parseCsv(csv);
    expect(result.headerOk).toBe(false);
    expect(result.headerErrors.join(" ")).toContain("media_url");
  });

  it("parses quoted fields containing commas", () => {
    const csv = `date,time,timezone,platforms,text,media_url\n2027-01-05,10:30,Asia/Dhaka,"facebook,instagram","Hello, world!",\n`;
    const result = parseCsv(csv, new Date("2026-11-28T00:00:00Z"));
    expect(result.validRows.length).toBe(1);
    expect(result.validRows[0]?.text).toBe("Hello, world!");
    expect(rowsToScheduledPosts(result.validRows)[0]?.platforms).toEqual(["facebook", "instagram"]);
  });

  it("rejects text over the smallest platform limit", () => {
    const csv = `date,time,timezone,platforms,text,media_url\n2027-01-05,10:30,Asia/Dhaka,x,${"y".repeat(281)},\n`;
    const result = parseCsv(csv, new Date("2026-11-28T00:00:00Z"));
    expect(result.validRows.length).toBe(0);
  });

  it("the downloadable template parses cleanly", () => {
    const result = parseCsv(csvTemplate(), new Date("2026-11-28T00:00:00Z"));
    expect(result.headerOk).toBe(true);
    expect(result.validRows.length).toBe(2);
  });
});

describe("zonedTimeToUtc", () => {
  it("converts Asia/Dhaka 10:30 to 04:30 UTC", () => {
    expect(zonedTimeToUtc("2027-01-05", "10:30", "Asia/Dhaka").toISOString()).toBe(
      "2027-01-05T04:30:00.000Z",
    );
  });
});
