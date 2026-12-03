// Minimal PDF renderer tests (Phase 11) — structural checks on the
// real bytes: header, xref offsets pointing at the right objects,
// trailer, and the report text present (Latin-1 safe).
import { describe, expect, it } from "vitest";
import { buildPdfReportData, aggregateMetrics, type MetricSnapshot } from "@social-hub/core";
import { renderReportPdf } from "./reportPdf";

function snap(overrides: Partial<MetricSnapshot> = {}): MetricSnapshot {
  return {
    postId: "p1",
    externalId: "fb_post_1",
    platform: "facebook",
    date: "2026-12-02",
    hour: 20,
    reach: 1000,
    impressions: 1200,
    likes: 40,
    comments: 5,
    shares: 5,
    fetchedAt: "2026-12-02T10:00:00Z",
    ...overrides,
  };
}

function asText(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => String.fromCharCode(b)).join("");
}

describe("renderReportPdf", () => {
  it("produces a structurally valid PDF with the report content", () => {
    const data = buildPdfReportData({
      summary: aggregateMetrics([snap()]),
      topPosts: [{ title: "Test post", platform: "facebook", date: "2026-12-02", reach: 1000, engagement: 50 }],
      workspaceName: "Test Workspace",
      periodLabel: "2026-12-01 – 2026-12-02",
      brand: "Social Hub",
    });
    const pdf = renderReportPdf(data);
    const text = asText(pdf);
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("Analytics Report");
    expect(text).toContain("Test Workspace");
    expect(text).toContain("Test post");
    expect(text).toContain("Reach: 1,000");

    // The xref table's offsets must point at the matching objects.
    const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1]);
    expect(Number.isFinite(startxref)).toBe(true);
    expect(text.slice(startxref, startxref + 4)).toBe("xref");
    const xrefBody = text.slice(startxref);
    const lines = xrefBody.split("\n");
    const count = Number(lines[1]?.trim().split(/\s+/)[1]);
    expect(count).toBeGreaterThan(4);
    for (let n = 1; n < count; n++) {
      const offset = Number(lines[2 + n]?.slice(0, 10));
      expect(text.slice(offset, offset + `${n} 0 obj`.length)).toBe(`${n} 0 obj`);
    }
    expect(text).toContain(`/Size ${count}`);
  });

  it("renders an empty report without throwing", () => {
    const data = buildPdfReportData({
      summary: aggregateMetrics([]),
      topPosts: [],
      workspaceName: "",
      periodLabel: "",
    });
    const pdf = renderReportPdf(data);
    expect(asText(pdf).startsWith("%PDF-1.4")).toBe(true);
    expect(asText(pdf)).toContain("Not enough data");
  });

  it("transliterates Bengali workspace names instead of emitting non-Latin bytes", () => {
    const data = buildPdfReportData({
      summary: aggregateMetrics([snap()]),
      topPosts: [],
      workspaceName: "মজার ধামাকা",
      periodLabel: "2026-12-02",
    });
    const pdf = renderReportPdf(data);
    expect([...pdf].every((b) => b < 256)).toBe(true);
    expect(asText(pdf)).toContain("majar dhamaka");
  });
});
