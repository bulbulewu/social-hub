// PDF analytics export — jsPDF rendering (Phase 9 follow-up).
//
// jsPDF is LAZY-LOADED: `exportPdfReport` dynamic-imports it only
// when the user clicks Export PDF, so the ~300 KB library never
// lands in the main bundle (see the bundle note in PROGRESS.md).
// The data the PDF is built from comes from @social-hub/core
// (`buildPdfReportData`) — this file only draws it.
//
// The PDF is fully English by design: labels always come from the
// English i18n strings (the Analytics page passes them), and all
// drawn text goes through `toPdfText`, which transliterates Bengali
// names to Latin instead of rendering them as "?" (jsPDF's
// built-in Helvetica covers Latin-1 only). Numbers are always exact.
import type { jsPDF } from "jspdf";
import {
  buildPdfReportData,
  pdfReportFilename,
  toPdfText,
  type MetricsSummary,
  type PdfReportData,
  type PdfTopPost,
} from "@social-hub/core";

export interface PdfLabels {
  reportTitle: string;
  workspace: string;
  period: string;
  generated: string;
  totals: string;
  perPlatform: string;
  platform: string;
  posts: string;
  reach: string;
  engagement: string;
  avgEngagementRate: string;
  topPosts: string;
  postTitle: string;
  date: string;
  bestTime: string;
  bestTimeNone: string;
  page: string;
}

export interface PdfExportInput {
  summary: MetricsSummary;
  topPosts: PdfTopPost[];
  workspaceName: string;
  periodLabel: string;
  /** Brand name for the report header — the instance's effective brand. Defaults to "Social Hub". */
  brand?: string;
  /** Brand primary color, #RRGGBB. Defaults to Social Hub blue. */
  primaryColor?: string;
}

/** Parse #RRGGBB to [r, g, b]; falls back to Social Hub blue on bad input. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return [37, 99, 235];
  const n = parseInt(m[1] as string, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

type JsPdfLoader = () => Promise<{ jsPDF: new (options?: Record<string, unknown>) => jsPDF }>;

const MARGIN = 15;
const PAGE_WIDTH = 210; // A4, mm
const PAGE_HEIGHT = 297;
const CONTENT_BOTTOM = 282;

/** Draw the report into an already-created jsPDF document. Exported for tests (pass a fake doc). */
export function renderPdfReport(doc: jsPDF, data: PdfReportData, labels: PdfLabels): void {
  // Every drawn string goes through toPdfText: Bengali names are
  // transliterated to Latin, so no "?" ever appears in the report.
  const safe = (s: string) => toPdfText(s);
  let y = 20;

  const ensureSpace = (needed: number) => {
    if (y + needed > CONTENT_BOTTOM) {
      doc.addPage();
      y = 20;
    }
  };
  const heading = (text: string) => {
    ensureSpace(14);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text(safe(text), MARGIN, y);
    y += 8;
  };
  const bodyLine = (text: string) => {
    ensureSpace(7);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(51, 65, 85);
    doc.text(safe(text), MARGIN, y);
    y += 7;
  };

  // Header: brand + report title. The brand line uses the instance's
  // effective brand color (Social Hub blue by default).
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(...hexToRgb(data.primaryColor ?? "#2563EB"));
  doc.text(safe(data.brand), MARGIN, y);
  y += 9;
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(safe(labels.reportTitle), MARGIN, y);
  y += 8;
  doc.setTextColor(100, 116, 139);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(safe(`${labels.workspace}: ${data.workspaceName || "-"}`), MARGIN, y);
  y += 6;
  if (data.periodLabel) {
    doc.text(safe(`${labels.period}: ${data.periodLabel}`), MARGIN, y);
    y += 6;
  }
  doc.text(safe(`${labels.generated}: ${data.generatedAt.slice(0, 10)}`), MARGIN, y);
  y += 4;
  doc.setDrawColor(226, 232, 240);
  doc.line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
  y += 10;

  // Totals.
  heading(labels.totals);
  bodyLine(`${labels.posts}: ${data.totals.posts}`);
  bodyLine(`${labels.reach}: ${data.totals.reach.toLocaleString("en-US")}`);
  bodyLine(`${labels.engagement}: ${data.totals.engagement.toLocaleString("en-US")}`);
  bodyLine(`${labels.avgEngagementRate}: ${(data.totals.avgEngagementRate * 100).toFixed(1)}%`);
  y += 4;

  // Per-platform table.
  heading(labels.perPlatform);
  const cols = [
    { label: labels.platform, x: MARGIN },
    { label: labels.posts, x: 72 },
    { label: labels.reach, x: 98 },
    { label: labels.engagement, x: 132 },
    { label: labels.avgEngagementRate, x: 168 },
  ];
  const drawRow = (cells: string[], bold: boolean) => {
    ensureSpace(7);
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    cols.forEach((c, i) => doc.text(safe(cells[i] ?? ""), c.x, y));
    y += 7;
  };
  drawRow(cols.map((c) => c.label), true);
  doc.setDrawColor(226, 232, 240);
  doc.line(MARGIN, y - 2, PAGE_WIDTH - MARGIN, y - 2);
  for (const p of data.perPlatform) {
    drawRow([
      p.platform,
      String(p.posts),
      p.reach.toLocaleString("en-US"),
      p.engagement.toLocaleString("en-US"),
      `${(p.avgEngagementRate * 100).toFixed(1)}%`,
    ], false);
  }
  y += 4;

  // Best time.
  heading(labels.bestTime);
  bodyLine(
    data.bestHour !== null
      ? `${labels.bestTime}: ${String(data.bestHour).padStart(2, "0")}:00`
      : labels.bestTimeNone,
  );
  y += 4;

  // Top posts.
  heading(labels.topPosts);
  if (data.topPosts.length === 0) {
    bodyLine("-");
  }
  data.topPosts.forEach((t, i) => {
    const line = `${i + 1}. "${t.title}" - ${t.platform} - ${t.date} - ${labels.reach} ${t.reach.toLocaleString("en-US")} - ${labels.engagement} ${t.engagement}`;
    const wrapped = doc.splitTextToSize(safe(line), PAGE_WIDTH - MARGIN * 2);
    ensureSpace(wrapped.length * 7 + 2);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(51, 65, 85);
    doc.text(wrapped, MARGIN, y);
    y += wrapped.length * 7 + 2;
  });

  // Footer: page numbers on every page.
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(safe(`${labels.page} ${i}/${total}`), PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 10, { align: "right" });
  }
}

/**
 * Build the PDF report and trigger the browser download. The jsPDF
 * library is fetched only on this call (dynamic import); `loadJsPdf`
 * exists so tests can inject a fake. Returns the downloaded filename.
 */
export async function exportPdfReport(
  input: PdfExportInput,
  labels: PdfLabels,
  loadJsPdf: JsPdfLoader = () => import("jspdf"),
): Promise<string> {
  const data = buildPdfReportData({
    summary: input.summary,
    topPosts: input.topPosts,
    workspaceName: input.workspaceName,
    periodLabel: input.periodLabel,
    brand: input.brand,
    primaryColor: input.primaryColor,
  });
  const { jsPDF: JsPdfClass } = await loadJsPdf();
  const doc = new JsPdfClass({ orientation: "portrait", unit: "mm", format: "a4" });
  renderPdfReport(doc, data, labels);
  const filename = pdfReportFilename(input.workspaceName);
  doc.save(filename);
  return filename;
}
