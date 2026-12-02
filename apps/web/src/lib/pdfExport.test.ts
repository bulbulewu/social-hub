// PDF export tests — the jsPDF library itself is replaced by a
// fake (dynamic import is injected), so no real PDF is rendered
// headlessly. What IS verified: the report data is drawn (title,
// workspace, per-platform rows, top posts, best time), pagination
// adds a page when content overflows, and the export saves a file
// with the expected name.
import { describe, expect, it } from "vitest";
import { aggregateMetrics, type MetricSnapshot } from "@social-hub/core";
import {
  exportPdfReport,
  hexToRgb,
  renderPdfReport,
  type PdfLabels,
} from "./pdfExport";
import type { PdfReportData } from "@social-hub/core";

const LABELS: PdfLabels = {
  reportTitle: "Analytics Report",
  workspace: "Workspace",
  period: "Period",
  generated: "Generated",
  totals: "Totals",
  perPlatform: "Platform comparison",
  platform: "Platform",
  posts: "Posts",
  reach: "Reach",
  engagement: "Engagement",
  avgEngagementRate: "Avg engagement rate",
  topPosts: "Top posts",
  postTitle: "Post",
  date: "Date",
  bestTime: "Best time to post",
  bestTimeNone: "Not enough data for a best time yet.",
  page: "Page",
};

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

interface TextCall {
  text: string | string[];
  x: number;
  y: number;
}

/** Minimal fake jsPDF: records every text draw + page/save call. */
class FakeJsPdf {
  texts: TextCall[] = [];
  colors: [number, number, number][] = [];
  pages = 1;
  savedFilename = "";
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  constructor(_options?: Record<string, unknown>) {}
  setFont() {}
  setFontSize() {}
  setTextColor(r: number, g: number, b: number) {
    this.colors.push([r, g, b]);
  }
  setDrawColor() {}
  line() {}
  text(text: string | string[], x: number, y: number) {
    this.texts.push({ text, x, y });
  }
  splitTextToSize(text: string, _maxWidth: number): string[] {
    // Fake wrapping: split long lines into 60-char chunks.
    const out: string[] = [];
    for (let i = 0; i < text.length; i += 60) out.push(text.slice(i, i + 60));
    return out.length > 0 ? out : [""];
  }
  addPage() {
    this.pages += 1;
  }
  getNumberOfPages() {
    return this.pages;
  }
  setPage() {}
  save(filename: string) {
    this.savedFilename = filename;
  }
}

function drawnText(doc: FakeJsPdf): string {
  return doc.texts
    .map((t) => (Array.isArray(t.text) ? t.text.join(" ") : t.text))
    .join("\n");
}

describe("renderPdfReport", () => {
  it("draws the custom brand name in the custom brand color when white-label branding is on", () => {
    const data: PdfReportData = {
      brand: "My Studio",
      primaryColor: "#059669",
      workspaceName: "W",
      periodLabel: "",
      generatedAt: "2026-12-02T07:00:00Z",
      totals: { posts: 0, reach: 0, engagement: 0, avgEngagementRate: 0 },
      perPlatform: [],
      topPosts: [],
      bestHour: null,
    };
    const fake = new FakeJsPdf();
    renderPdfReport(fake as unknown as import("jspdf").jsPDF, data, LABELS);
    const text = drawnText(fake);
    expect(text).toContain("My Studio");
    expect(text).not.toContain("Social Hub");
    // The first setTextColor call is the brand header color.
    expect(fake.colors[0]).toEqual([5, 150, 105]);
  });

  it("draws brand, workspace, totals, per-platform rows, top posts and best time", () => {
    const summary = aggregateMetrics([
      snap({ postId: "p1", platform: "facebook", reach: 1000, likes: 100, comments: 20, shares: 10, hour: 20 }),
      snap({ postId: "p2", externalId: "ext2", platform: "instagram", reach: 500, likes: 200, comments: 0, shares: 0, hour: 9 }),
    ]);
    const data: PdfReportData = {
      brand: "Social Hub",
      workspaceName: "Test Workspace",
      periodLabel: "2026-11-26 – 2026-11-27",
      generatedAt: "2026-12-02T07:00:00Z",
      totals: { posts: 2, reach: 1500, engagement: 330, avgEngagementRate: 0.22 },
      perPlatform: summary.perPlatform.map((p) => ({ ...p })),
      topPosts: [
        { title: "Winter sale is live", platform: "facebook", date: "2026-11-27", reach: 1000, engagement: 130 },
      ],
      bestHour: 9,
    };
    const doc = new FakeJsPdf() as unknown as import("jspdf").jsPDF;
    renderPdfReport(doc, data, LABELS);
    const text = drawnText(doc as unknown as FakeJsPdf);
    expect(text).toContain("Social Hub");
    expect(text).toContain("Analytics Report");
    expect(text).toContain("Workspace: Test Workspace");
    expect(text).toContain("Posts: 2");
    expect(text).toContain("facebook");
    expect(text).toContain("instagram");
    expect(text).toContain("Winter sale is live");
    expect(text).toContain("Best time to post: 09:00");
    expect(text).toContain("Page 1/1");
  });

  it("shows the no-best-time line when bestHour is null", () => {
    const data: PdfReportData = {
      brand: "Social Hub",
      workspaceName: "W",
      periodLabel: "",
      generatedAt: "2026-12-02T07:00:00Z",
      totals: { posts: 0, reach: 0, engagement: 0, avgEngagementRate: 0 },
      perPlatform: [],
      topPosts: [],
      bestHour: null,
    };
    const doc = new FakeJsPdf() as unknown as import("jspdf").jsPDF;
    renderPdfReport(doc, data, LABELS);
    expect(drawnText(doc as unknown as FakeJsPdf)).toContain("Not enough data for a best time yet.");
  });

  it("adds a page when long top posts overflow one page", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      title: `Post number ${i + 1} — ${"a very long title that keeps going ".repeat(10)}`,
      platform: "facebook",
      date: "2026-11-27",
      reach: 100,
      engagement: 10,
    }));
    const data: PdfReportData = {
      brand: "Social Hub",
      workspaceName: "W",
      periodLabel: "",
      generatedAt: "2026-12-02T07:00:00Z",
      totals: { posts: 40, reach: 4000, engagement: 400, avgEngagementRate: 0.1 },
      perPlatform: [{ platform: "facebook", posts: 40, reach: 4000, engagement: 400, avgEngagementRate: 0.1 }],
      topPosts: many.slice(0, 5),
      bestHour: 20,
    };
    const fake = new FakeJsPdf();
    renderPdfReport(fake as unknown as import("jspdf").jsPDF, data, LABELS);
    // 5 very long wrapped top posts push the content past one page.
    expect(fake.pages).toBeGreaterThanOrEqual(2);
    expect(drawnText(fake)).toContain("Page 1/2");
  });
});

describe("hexToRgb", () => {
  it("parses #RRGGBB and falls back to Social Hub blue on bad input", () => {
    expect(hexToRgb("#059669")).toEqual([5, 150, 105]);
    expect(hexToRgb("#2563EB")).toEqual([37, 99, 235]);
    expect(hexToRgb("blue")).toEqual([37, 99, 235]);
    expect(hexToRgb("#12345")).toEqual([37, 99, 235]);
  });
});

describe("exportPdfReport", () => {
  it("passes the custom brand through to the drawn report", async () => {
    const summary = aggregateMetrics([snap()]);
    const captured: FakeJsPdf[] = [];
    class CapturingFake extends FakeJsPdf {
      constructor() {
        super();
        captured.push(this);
      }
    }
    await exportPdfReport(
      {
        summary,
        topPosts: [],
        workspaceName: "W",
        periodLabel: "",
        brand: "My Studio",
        primaryColor: "#059669",
      },
      LABELS,
      async () => {
        return { jsPDF: CapturingFake as unknown as new (options?: Record<string, unknown>) => import("jspdf").jsPDF };
      },
    );
    expect(captured).toHaveLength(1);
    const text = drawnText(captured[0] as FakeJsPdf);
    expect(text).toContain("My Studio");
    expect(text).not.toContain("Social Hub");
    expect((captured[0] as FakeJsPdf).colors[0]).toEqual([5, 150, 105]);
  });

  it("saves a transliterated English filename for a Bengali workspace name", async () => {
    const summary = aggregateMetrics([snap()]);
    const filename = await exportPdfReport(
      {
        summary,
        topPosts: [],
        workspaceName: "মজার ধামাকা",
        periodLabel: "2026-12-02",
      },
      LABELS,
      async () => {
        return { jsPDF: FakeJsPdf as unknown as new (options?: Record<string, unknown>) => import("jspdf").jsPDF };
      },
    );
    expect(filename).toMatch(/^social-hub-analytics-majar-dhamaka-\d{8}\.pdf$/);
    expect(filename).not.toMatch(/[^\x00-\x7F]/);
  });
});

describe("renderPdfReport with Bengali names", () => {
  it("transliterates Bengali workspace and post titles — no ? in the drawn text", () => {
    const summary = aggregateMetrics([
      snap({ postId: "p1", platform: "youtube", reach: 1000, likes: 100, comments: 20, shares: 10, hour: 20 }),
    ]);
    const data: PdfReportData = {
      brand: "Social Hub",
      workspaceName: "মজার ধামাকা",
      periodLabel: "2026-12-02",
      generatedAt: "2026-12-02T07:00:00Z",
      totals: { posts: 1, reach: 1000, engagement: 130, avgEngagementRate: 0.13 },
      perPlatform: summary.perPlatform.map((p) => ({ ...p })),
      topPosts: [
        { title: "চার্জার যুদ্ধ", platform: "youtube", date: "2026-12-02", reach: 1000, engagement: 130 },
      ],
      bestHour: 20,
    };
    const doc = new FakeJsPdf() as unknown as import("jspdf").jsPDF;
    renderPdfReport(doc, data, LABELS);
    const text = drawnText(doc as unknown as FakeJsPdf);
    expect(text).toContain("majar dhamaka");
    expect(text).toContain("charjar yuddh");
    expect(text).not.toContain("?");
    expect(text).not.toMatch(/[^\x00-\x7F\n]/);
    // Numbers stay exact.
    expect(text).toContain("Posts: 1");
    expect(text).toContain("1,000");
  });
});
