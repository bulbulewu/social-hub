// PDF analytics report — data builder (Phase 9 follow-up).
//
// Pure functions only: they turn the already-computed analytics
// numbers into the rows/sections a PDF report is built from. No PDF
// library is imported here — the web app renders these sections with
// jsPDF (lazy-loaded on click), so the core package stays free of
// any PDF dependency and this builder is unit-testable headlessly.
//
// Honest limit: jsPDF's built-in fonts (Helvetica) only cover the
// Latin-1 range, so Bengali workspace/post names cannot be drawn
// as-is. `latinSafe()` replaces characters outside that range with
// "?" at render time — the numbers (the actual report) are always
// exact; only non-Latin display text is degraded, and the code says
// so where it happens. Embedding a Bengali font would add ~100+ KB
// to the lazy chunk for a report whose data is numeric.

import type { MetricsSummary } from "./metrics";

/** One top post as the Analytics page already shows it. */
export interface PdfTopPost {
  title: string;
  platform: string;
  date: string;
  reach: number;
  engagement: number;
}

export interface PdfPlatformRow {
  platform: string;
  posts: number;
  reach: number;
  engagement: number;
  /** Mean engagement rate across the platform's posts (0–1). */
  avgEngagementRate: number;
}

export interface PdfReportData {
  /** Brand name — the instance's effective brand ("Social Hub" by default). */
  brand: string;
  /** Brand primary color, #RRGGBB (defaults to Social Hub blue when unset). */
  primaryColor?: string;
  workspaceName: string;
  /** e.g. "2026-11-20 – 2026-11-28" (already formatted by the caller). */
  periodLabel: string;
  /** ISO timestamp the report was generated. */
  generatedAt: string;
  totals: {
    posts: number;
    reach: number;
    engagement: number;
    avgEngagementRate: number;
  };
  perPlatform: PdfPlatformRow[];
  topPosts: PdfTopPost[];
  /** Best hour of day by mean engagement (0–23), or null with no rows. */
  bestHour: number | null;
}

export interface BuildPdfReportInput {
  summary: MetricsSummary;
  /** Top posts by engagement, most engaging first (max 5). */
  topPosts: PdfTopPost[];
  workspaceName: string;
  periodLabel: string;
  /** Brand name for the report header — the instance's effective
   *  brand from white-label branding. Defaults to "Social Hub". */
  brand?: string;
  /** Brand primary color, #RRGGBB. Defaults to Social Hub blue. */
  primaryColor?: string;
  /** Defaults to now. */
  generatedAt?: string;
}

/**
 * Build the sections of the PDF analytics report from the summary
 * the Analytics page already computes. Pure; never throws on empty
 * data — an empty summary yields zero totals, no rows and a null
 * best hour, and the caller disables the export button in that case.
 */
export function buildPdfReportData(input: BuildPdfReportInput): PdfReportData {
  const { summary } = input;
  return {
    brand: input.brand?.trim() ? input.brand.trim() : "Social Hub",
    primaryColor: input.primaryColor ?? "#2563EB",
    workspaceName: input.workspaceName,
    periodLabel: input.periodLabel,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    totals: {
      posts: summary.posts,
      reach: summary.reach,
      engagement: summary.engagement,
      avgEngagementRate: summary.avgEngagementRate,
    },
    perPlatform: summary.perPlatform.map((p) => ({
      platform: p.platform,
      posts: p.posts,
      reach: p.reach,
      engagement: p.engagement,
      avgEngagementRate: p.avgEngagementRate,
    })),
    topPosts: input.topPosts.slice(0, 5).map((t) => ({
      title: t.title,
      platform: t.platform,
      date: t.date,
      reach: t.reach,
      engagement: t.engagement,
    })),
    bestHour: summary.bestHour,
  };
}

/**
 * Replace every character jsPDF's built-in Latin-1 fonts cannot draw
 * with "?". ASCII + Latin-1 printable characters pass through
 * unchanged, so English text is never altered.
 */
export function latinSafe(text: string): string {
  return [...text]
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      // Printable Latin-1 (space..ÿ) plus tab/newline, which the
      // renderer splits on before drawing.
      return (code >= 0x20 && code <= 0xff) || code === 0x09 || code === 0x0a
        ? ch
        : "?";
    })
    .join("");
}

/** File name for the downloaded report, e.g. `social-hub-analytics-test-workspace-20261202.pdf`. */
export function pdfReportFilename(
  workspaceName: string,
  generatedAt = new Date(),
): string {
  const slug = workspaceName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const stamp = generatedAt.toISOString().slice(0, 10).replace(/-/g, "");
  return slug
    ? `social-hub-analytics-${slug}-${stamp}.pdf`
    : `social-hub-analytics-${stamp}.pdf`;
}
