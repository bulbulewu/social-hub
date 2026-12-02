// PDF report data builder tests — pure, no PDF library involved.
import { describe, expect, it } from "vitest";
import { aggregateMetrics, type MetricSnapshot } from "../metrics";
import {
  buildPdfReportData,
  latinSafe,
  pdfReportFilename,
  toPdfText,
  transliterateBengali,
  type PdfTopPost,
} from "../pdfReport";

function snap(overrides: Partial<MetricSnapshot> = {}): MetricSnapshot {
  return {
    postId: "p1",
    externalId: "ext1",
    platform: "facebook",
    date: "2026-11-27",
    hour: 20,
    reach: 1000,
    impressions: 1500,
    likes: 100,
    comments: 20,
    shares: 10,
    fetchedAt: "2026-11-28T02:00:00Z",
    ...overrides,
  };
}

const topPosts: PdfTopPost[] = [
  { title: "Winter sale is live", platform: "facebook", date: "2026-11-27", reach: 1000, engagement: 130 },
  { title: "Morning vlog", platform: "instagram", date: "2026-11-26", reach: 500, engagement: 200 },
];

describe("buildPdfReportData", () => {
  it("carries totals, per-platform rows, top posts and best hour", () => {
    const summary = aggregateMetrics([
      snap({ postId: "p1", platform: "facebook", reach: 1000, likes: 100, comments: 20, shares: 10, hour: 20 }),
      snap({ postId: "p2", externalId: "ext2", platform: "instagram", reach: 500, likes: 200, comments: 0, shares: 0, hour: 9 }),
    ]);
    const data = buildPdfReportData({
      summary,
      topPosts,
      workspaceName: "Test Workspace",
      periodLabel: "2026-11-26 – 2026-11-27",
      generatedAt: "2026-12-02T07:00:00Z",
    });
    expect(data.brand).toBe("Social Hub");
    expect(data.workspaceName).toBe("Test Workspace");
    expect(data.periodLabel).toBe("2026-11-26 – 2026-11-27");
    expect(data.generatedAt).toBe("2026-12-02T07:00:00Z");
    expect(data.totals.posts).toBe(2);
    expect(data.totals.reach).toBe(1500);
    expect(data.totals.engagement).toBe(330);
    expect(data.perPlatform).toHaveLength(2);
    expect(data.perPlatform[0]?.platform).toBe("facebook");
    expect(data.perPlatform[0]?.posts).toBe(1);
    expect(data.topPosts).toHaveLength(2);
    expect(data.topPosts[0]?.title).toBe("Winter sale is live");
    expect(data.bestHour).toBe(9);
  });

  it("caps top posts at 5", () => {
    const summary = aggregateMetrics([snap()]);
    const many = Array.from({ length: 7 }, (_, i) => ({
      title: `Post ${i + 1}`,
      platform: "facebook",
      date: "2026-11-27",
      reach: 100,
      engagement: 10,
    }));
    const data = buildPdfReportData({
      summary,
      topPosts: many,
      workspaceName: "W",
      periodLabel: "2026-11-27",
    });
    expect(data.topPosts).toHaveLength(5);
  });

  it("empty summary yields zero totals, no rows and null best hour", () => {
    const data = buildPdfReportData({
      summary: aggregateMetrics([]),
      topPosts: [],
      workspaceName: "W",
      periodLabel: "",
    });
    expect(data.totals).toEqual({ posts: 0, reach: 0, engagement: 0, avgEngagementRate: 0 });
    expect(data.perPlatform).toEqual([]);
    expect(data.topPosts).toEqual([]);
    expect(data.bestHour).toBeNull();
  });

  it("uses a custom brand name and color when white-label branding is on", () => {
    const data = buildPdfReportData({
      summary: aggregateMetrics([snap()]),
      topPosts,
      workspaceName: "W",
      periodLabel: "2026-11-27",
      brand: "My Studio",
      primaryColor: "#059669",
    });
    expect(data.brand).toBe("My Studio");
    expect(data.primaryColor).toBe("#059669");
  });

  it("falls back to Social Hub when no brand is given, and trims a blank brand", () => {
    const summary = aggregateMetrics([snap()]);
    expect(
      buildPdfReportData({ summary, topPosts, workspaceName: "W", periodLabel: "" }).brand,
    ).toBe("Social Hub");
    expect(
      buildPdfReportData({
        summary,
        topPosts,
        workspaceName: "W",
        periodLabel: "",
        brand: "   ",
      }).brand,
    ).toBe("Social Hub");
  });
});

describe("latinSafe", () => {
  it("leaves Latin text unchanged (em dash is outside Latin-1, so it becomes ?)", () => {
    expect(latinSafe("Social Hub ? Analytics 2026")).toBe("Social Hub ? Analytics 2026");
    expect(latinSafe("Social Hub — Analytics 2026")).toBe("Social Hub ? Analytics 2026");
    expect(latinSafe("Winter sale! 100%")).toBe("Winter sale! 100%");
  });

  it("replaces non-Latin-1 characters (e.g. Bengali) with ?", () => {
    expect(latinSafe("মজার ধামাকা")).toBe("???? ??????");
    expect(latinSafe("Test মজা")).toBe("Test ???");
  });
});

describe("pdfReportFilename", () => {
  it("slugifies the workspace name and stamps the date", () => {
    expect(pdfReportFilename("Test Workspace", new Date("2026-12-02T07:00:00Z"))).toBe(
      "social-hub-analytics-test-workspace-20261202.pdf",
    );
  });

  it("transliterates a Bengali workspace name into a readable English slug", () => {
    expect(pdfReportFilename("মজার ধামাকা", new Date("2026-12-02T07:00:00Z"))).toBe(
      "social-hub-analytics-majar-dhamaka-20261202.pdf",
    );
  });

  it("falls back to social-hub when the workspace name has no usable characters", () => {
    expect(pdfReportFilename("!!!", new Date("2026-12-02T07:00:00Z"))).toBe(
      "social-hub-analytics-social-hub-20261202.pdf",
    );
    expect(pdfReportFilename("   ", new Date("2026-12-02T07:00:00Z"))).toBe(
      "social-hub-analytics-social-hub-20261202.pdf",
    );
  });
});

describe("transliterateBengali", () => {
  it("romanises Bengali words (inherent vowel, virama, vowel signs)", () => {
    expect(transliterateBengali("মজার ধামাকা")).toBe("majar dhamaka");
    expect(transliterateBengali("চার্জার যুদ্ধ")).toBe("charjar yuddh");
    expect(transliterateBengali("ক্ত")).toBe("kt");
  });

  it("maps Bengali digits and leaves Latin text unchanged", () => {
    expect(transliterateBengali("২০২৬")).toBe("2026");
    expect(transliterateBengali("Test মজা")).toBe("Test maja");
    expect(transliterateBengali("Social Hub")).toBe("Social Hub");
    expect(transliterateBengali("")).toBe("");
  });
});

describe("toPdfText", () => {
  it("transliterates Bengali and normalises punctuation — no ? for Bengali names", () => {
    expect(toPdfText("মজার ধামাকা")).toBe("majar dhamaka");
    expect(toPdfText("চার্জার যুদ্ধ — প্রাইভেট টেস্ট")).toBe("charjar yuddh - praibhet test");
    expect(toPdfText("Social Hub — Analytics 2026")).toBe("Social Hub - Analytics 2026");
    expect(toPdfText("“Winter sale”")).toBe('"Winter sale"');
    expect(toPdfText("100%")).toBe("100%");
  });
});
