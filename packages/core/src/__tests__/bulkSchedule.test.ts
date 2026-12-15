// Bulk schedule import tests (v0.4.0 Phase 2, Acceptance F).
// Mocked data only — no live publishing, no network.
import { describe, expect, it } from "vitest";
import {
  MAX_BULK_SCHEDULE_ROWS,
  bulkScheduleCsvTemplate,
  findBulkDuplicates,
  parseBulkCsv,
  parseBulkPaste,
  planBulkSchedule,
  validateBulkRows,
  type ExistingPostLike,
} from "../bulkSchedule";

const NOW = new Date("2026-12-15T00:00:00Z");
const WS = "ws-1";
const baseOpts = {
  now: NOW,
  timezone: "Asia/Dhaka",
  selectedPlatforms: ["facebook", "instagram"],
  workspaceId: WS,
  existingPosts: [] as ExistingPostLike[],
  duplicateMode: "skip" as const,
};

describe("paste parser", () => {
  it("parses date time | text | link lines, link optional", () => {
    const { rows } = parseBulkPaste(
      [
        "2027-01-05 10:30 | শুভ সকাল! | https://example.com/offer",
        "2027-01-06 18:00 | লিংক ছাড়া পোস্ট",
        "",
        "2027-01-07, 09:15 | comma separator | https://example.com/a?x=1&y=2",
      ].join("\n"),
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      date: "2027-01-05",
      time: "10:30",
      text: "শুভ সকাল!",
      link: "https://example.com/offer",
    });
    expect(rows[1]?.link).toBe("");
    expect(rows[2]?.link).toBe("https://example.com/a?x=1&y=2");
  });

  it("keeps an unparsable line as a preview row with errors, never drops it", () => {
    const { rows } = parseBulkPaste("hello without a date");
    expect(rows).toHaveLength(1);
    const errors = validateBulkRows(rows, baseOpts);
    expect(errors.map((e) => e.code)).toContain("invalid_date");
    expect(errors.map((e) => e.code)).toContain("invalid_time");
  });
});

describe("CSV parser (date,time,text,link)", () => {
  it("handles quoted commas and quoted newlines, preserves the link exactly", () => {
    const csv = [
      "date,time,text,link",
      '2027-01-05,10:30,"Hello, world",https://example.com/a?b=1&c=2',
      '2027-01-06,18:00,"Line one\nLine two",https://example.com/b',
    ].join("\n");
    const { rows, headerErrors } = parseBulkCsv(csv);
    expect(headerErrors).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.text).toBe("Hello, world");
    expect(rows[0]?.link).toBe("https://example.com/a?b=1&c=2");
    expect(rows[1]?.text).toContain("Line two");
    const plan = planBulkSchedule(rows, baseOpts);
    expect(plan.toSchedule).toHaveLength(2);
    expect(plan.toSchedule[0]?.body).toBe(
      "Hello, world\nhttps://example.com/a?b=1&c=2",
    );
    // 2027-01-05 10:30 Asia/Dhaka = 04:30 UTC.
    expect(plan.toSchedule[0]?.scheduledAt).toBe("2027-01-05T04:30:00.000Z");
  });

  it("still accepts the legacy timezone/platforms/media_url columns", () => {
    const csv = [
      "date,time,timezone,platforms,text,media_url",
      '2027-01-05,10:30,Asia/Dhaka,"facebook,instagram",Legacy row,https://example.com/pic.jpg',
    ].join("\n");
    const { rows } = parseBulkCsv(csv);
    const plan = planBulkSchedule(rows, baseOpts);
    expect(plan.toSchedule).toHaveLength(1);
    expect(plan.toSchedule[0]?.platforms).toEqual(["facebook", "instagram"]);
    expect(plan.toSchedule[0]?.media[0]?.kind).toBe("image");
  });

  it("reports missing header columns and invalid/past rows", () => {
    const bad = parseBulkCsv("date,text\n2027-01-05,Hi");
    expect(bad.headerErrors).toContain("time");
    const { rows } = parseBulkCsv(
      [
        "date,time,text,link",
        "2027-02-30,10:30,Bad date,",
        "2020-01-01,10:30,Past row,",
        "2027-01-05,25:99,Bad time,not-a-url",
        "2027-01-05,10:30,,https://example.com/x",
      ].join("\n"),
    );
    const plan = planBulkSchedule(rows, baseOpts);
    expect(plan.toSchedule).toHaveLength(0);
    expect(plan.invalid).toHaveLength(4);
    const codes = plan.errors.map((e) => e.code);
    expect(codes).toContain("invalid_date");
    expect(codes).toContain("past");
    expect(codes).toContain("invalid_time");
    expect(codes).toContain("invalid_link");
    expect(codes).toContain("empty_text");
  });

  it("template parses cleanly", () => {
    const { rows, headerErrors } = parseBulkCsv(bulkScheduleCsvTemplate());
    expect(headerErrors).toEqual([]);
    expect(planBulkSchedule(rows, baseOpts).toSchedule).toHaveLength(2);
  });

  it("flags imports over the bulk limit", () => {
    const lines = ["date,time,text,link"];
    for (let i = 0; i < MAX_BULK_SCHEDULE_ROWS + 1; i++) {
      lines.push(`2027-02-01,10:30,Post ${i},`);
    }
    expect(parseBulkCsv(lines.join("\n")).overLimit).toBe(true);
  });
});

describe("Acceptance F — bulk 3 posts preview → schedule", () => {
  it("creates 3 workspace-scoped scheduled posts with targets (mocked store)", () => {
    const { rows } = parseBulkPaste(
      [
        "2027-01-05 10:30 | প্রথম পোস্ট | https://example.com/1",
        "2027-01-06 12:00 | দ্বিতীয় পোস্ট | https://example.com/2",
        "2027-01-07 18:45 | তৃতীয় পোস্ট | https://example.com/3",
      ].join("\n"),
    );
    const plan = planBulkSchedule(rows, baseOpts);
    expect(plan.toSchedule).toHaveLength(3);
    // Mocked data layer standing in for posts/post_targets inserts.
    const store = plan.toSchedule.map((item, i) => ({
      id: `post-${i + 1}`,
      workspaceId: WS,
      body: item.body,
      status: "scheduled",
      scheduledAt: item.scheduledAt,
      targets: item.platforms.map((platform) => ({
        platform,
        status: "pending",
      })),
    }));
    expect(store).toHaveLength(3);
    expect(store.every((p) => p.workspaceId === WS)).toBe(true);
    expect(store.every((p) => p.targets.length === 2)).toBe(true);
    expect(store[0]?.scheduledAt).toBe("2027-01-05T04:30:00.000Z");
    expect(store[2]?.scheduledAt).toBe("2027-01-07T12:45:00.000Z");
  });
});

describe("duplicate warning / skip / override", () => {
  const existing: ExistingPostLike[] = [
    {
      id: "existing-1",
      workspaceId: WS,
      body: "Old post\nhttps://example.com/offer",
      status: "published",
      targets: [{ platform: "facebook", status: "published" }],
    },
    {
      id: "other-ws",
      workspaceId: "ws-2",
      body: "Other workspace\nhttps://example.com/only-other",
      status: "scheduled",
      targets: [{ platform: "facebook", status: "pending" }],
    },
  ];

  it("warns per row+platform for an existing link in the same workspace only", () => {
    const { rows } = parseBulkPaste(
      [
        "2027-01-05 10:30 | আবার অফার | https://example.com/offer",
        "2027-01-06 10:30 | অন্য ওয়ার্কস্পেসের লিংক | https://example.com/only-other",
      ].join("\n"),
    );
    const warnings = findBulkDuplicates(rows, existing, WS, [
      "facebook",
      "instagram",
    ]);
    // Only facebook is a duplicate (instagram never carried the link),
    // and the other workspace's post produces no warning at all.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      line: 1,
      platform: "facebook",
      source: "existing",
      existingPostId: "existing-1",
      existingStatus: "published",
    });
  });

  it("skip mode drops only the duplicate platform (honest partial)", () => {
    const { rows } = parseBulkPaste(
      "2027-01-05 10:30 | আবার অফার | https://example.com/offer",
    );
    const plan = planBulkSchedule(rows, { ...baseOpts, existingPosts: existing });
    expect(plan.toSchedule).toHaveLength(1);
    expect(plan.toSchedule[0]?.platforms).toEqual(["instagram"]);
    expect(plan.toSchedule[0]?.skippedDuplicatePlatforms).toEqual(["facebook"]);
  });

  it("skip mode skips the whole row when every platform duplicates; override schedules it", () => {
    const { rows } = parseBulkPaste(
      "2027-01-05 10:30 | আবার অফার | https://example.com/offer",
    );
    const single = { ...baseOpts, existingPosts: existing, selectedPlatforms: ["facebook"] };
    const skipped = planBulkSchedule(rows, single);
    expect(skipped.toSchedule).toHaveLength(0);
    expect(skipped.skippedDuplicates).toHaveLength(1);
    const overridden = planBulkSchedule(rows, {
      ...single,
      duplicateMode: "override",
    });
    expect(overridden.toSchedule).toHaveLength(1);
    expect(overridden.toSchedule[0]?.platforms).toEqual(["facebook"]);
  });

  it("detects duplicates inside the batch", () => {
    const { rows } = parseBulkPaste(
      [
        "2027-01-05 10:30 | এক | https://example.com/same",
        "2027-01-06 10:30 | দুই | https://example.com/same",
      ].join("\n"),
    );
    const plan = planBulkSchedule(rows, baseOpts);
    expect(plan.duplicates).toHaveLength(2); // facebook + instagram on line 2
    expect(plan.duplicates[0]).toMatchObject({ source: "batch", otherLine: 1 });
    expect(plan.toSchedule).toHaveLength(1);
    expect(plan.skippedDuplicates).toHaveLength(1);
  });
});

describe("workspace isolation + selection scope", () => {
  it("a row platform outside the selected accounts is an error, never scheduled elsewhere", () => {
    const { rows } = parseBulkCsv(
      [
        "date,time,timezone,platforms,text,media_url",
        "2027-01-05,10:30,Asia/Dhaka,youtube,Wrong account row,",
      ].join("\n"),
    );
    const plan = planBulkSchedule(rows, baseOpts);
    expect(plan.toSchedule).toHaveLength(0);
    expect(plan.errors.map((e) => e.code)).toContain("platform_not_selected");
  });

  it("no selected account = row error, not a silent schedule", () => {
    const { rows } = parseBulkPaste("2027-01-05 10:30 | পোস্ট");
    const plan = planBulkSchedule(rows, { ...baseOpts, selectedPlatforms: [] });
    expect(plan.toSchedule).toHaveLength(0);
    expect(plan.errors.map((e) => e.code)).toContain("no_platform_selected");
  });
});
