// Minimal PDF renderer for scheduled reports (Phase 11).
//
// The browser renders the branded PDF with jsPDF, but a Cloudflare
// Worker cannot (jsPDF is a ~300 KB browser library). The Worker
// therefore renders the same report data
// (`buildPdfReportData` from @social-hub/core) with this small,
// dependency-free writer: plain Helvetica text on A4 pages, built as
// raw PDF objects with a correct xref table. The output is a real,
// openable PDF — tests verify the header, the xref offsets and the
// trailer, not just that bytes were produced.
//
// All drawn text goes through `toPdfText` (Bengali transliterated to
// Latin, punctuation normalised), exactly like the jsPDF renderer,
// so the file is fully Latin-1 and byte offsets stay exact.

import { toPdfText, type PdfReportData } from "@social-hub/core";

/** PDF labels — English only, same wording as the web PDF export (en.ts analytics). */
export const REPORT_PDF_LABELS = {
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
  bestTime: "Best time to post",
  bestTimeNone: "Not enough data for a best time yet.",
} as const;

interface Line {
  text: string;
  size: number;
  bold: boolean;
}

function reportLines(data: PdfReportData): Line[] {
  const l = REPORT_PDF_LABELS;
  const lines: Line[] = [
    { text: data.brand, size: 18, bold: true },
    { text: l.reportTitle, size: 14, bold: true },
    { text: `${l.workspace}: ${data.workspaceName || "-"}`, size: 10, bold: false },
  ];
  if (data.periodLabel) {
    lines.push({ text: `${l.period}: ${data.periodLabel}`, size: 10, bold: false });
  }
  lines.push({ text: `${l.generated}: ${data.generatedAt.slice(0, 10)}`, size: 10, bold: false });
  lines.push({ text: l.totals, size: 13, bold: true });
  lines.push({ text: `${l.posts}: ${data.totals.posts}`, size: 11, bold: false });
  lines.push({ text: `${l.reach}: ${data.totals.reach.toLocaleString("en-US")}`, size: 11, bold: false });
  lines.push({ text: `${l.engagement}: ${data.totals.engagement.toLocaleString("en-US")}`, size: 11, bold: false });
  lines.push({
    text: `${l.avgEngagementRate}: ${(data.totals.avgEngagementRate * 100).toFixed(1)}%`,
    size: 11,
    bold: false,
  });
  lines.push({ text: l.perPlatform, size: 13, bold: true });
  lines.push({
    text: `${l.platform} | ${l.posts} | ${l.reach} | ${l.engagement} | ${l.avgEngagementRate}`,
    size: 10,
    bold: true,
  });
  for (const p of data.perPlatform) {
    lines.push({
      text:
        `${p.platform} | ${p.posts} | ${p.reach.toLocaleString("en-US")} | ` +
        `${p.engagement.toLocaleString("en-US")} | ${(p.avgEngagementRate * 100).toFixed(1)}%`,
      size: 10,
      bold: false,
    });
  }
  lines.push({ text: l.bestTime, size: 13, bold: true });
  lines.push({
    text:
      data.bestHour !== null
        ? `${l.bestTime}: ${String(data.bestHour).padStart(2, "0")}:00`
        : l.bestTimeNone,
    size: 11,
    bold: false,
  });
  lines.push({ text: l.topPosts, size: 13, bold: true });
  if (data.topPosts.length === 0) {
    lines.push({ text: "-", size: 11, bold: false });
  }
  data.topPosts.forEach((t, i) => {
    lines.push({
      text:
        `${i + 1}. "${t.title}" - ${t.platform} - ${t.date} - ` +
        `${l.reach} ${t.reach.toLocaleString("en-US")} - ${l.engagement} ${t.engagement}`,
      size: 10,
      bold: false,
    });
  });
  return lines;
}

/** Escape a string for a PDF literal; output is Latin-1 only. */
export function pdfEscape(text: string): string {
  return toPdfText(text)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

const PAGE_WIDTH = 595; // A4, points
const PAGE_HEIGHT = 842;
const MARGIN = 40;
const TOP = PAGE_HEIGHT - 50;
const BOTTOM = 50;

/** Split the report lines into A4 pages of draw commands. */
function paginate(lines: Line[]): Line[][] {
  const pages: Line[][] = [[]];
  let y = TOP;
  for (const line of lines) {
    const height = line.size * 1.5 + 2;
    if (y - height < BOTTOM && (pages[pages.length - 1]?.length ?? 0) > 0) {
      pages.push([]);
      y = TOP;
    }
    (pages[pages.length - 1] as Line[]).push(line);
    y -= height;
  }
  return pages;
}

/** Encode a string as Latin-1 bytes (every char is Latin-1 by construction). */
function latin1(s: string): Uint8Array {
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = (s.charCodeAt(i) ?? 0) & 0xff;
  return bytes;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Render the report data as a valid PDF (Uint8Array). Pure and
 * synchronous — no jsPDF, no DOM, safe to run in a Worker.
 */
export function renderReportPdf(data: PdfReportData): Uint8Array {
  const pages = paginate(reportLines(data));
  // Object numbers: 1 Catalog, 2 Pages, 3 Helvetica, 4 Helvetica-Bold,
  // then per page: page object + content-stream object.
  const pageObjNum = (i: number) => 5 + i * 2;
  const contentObjNum = (i: number) => 6 + i * 2;
  const totalObjects = 4 + pages.length * 2;

  const chunks: Uint8Array[] = [latin1("%PDF-1.4\n")];
  const offsets: number[] = [0]; // 1-based by object number
  let length = chunks[0]?.length ?? 0;
  const pushObject = (num: number, body: string) => {
    offsets[num] = length;
    const bytes = latin1(`${num} 0 obj\n${body}\nendobj\n`);
    chunks.push(bytes);
    length += bytes.length;
  };

  pushObject(1, "<< /Type /Catalog /Pages 2 0 R >>");
  pushObject(
    2,
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObjNum(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  );
  pushObject(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pushObject(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");

  pages.forEach((lines, i) => {
    pushObject(
      pageObjNum(i),
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum(i)} 0 R >>`,
    );
    let y = TOP;
    const ops: string[] = [];
    for (const line of lines) {
      const height = line.size * 1.5 + 2;
      ops.push(
        `BT /${line.bold ? "F2" : "F1"} ${line.size} Tf 1 0 0 1 ${MARGIN} ${y.toFixed(1)} Tm (${pdfEscape(line.text)}) Tj ET`,
      );
      y -= height;
    }
    const stream = ops.join("\n");
    pushObject(
      contentObjNum(i),
      `<< /Length ${latin1(stream).length} >>\nstream\n${stream}\nendstream`,
    );
  });

  const xrefStart = length;
  let xref = `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= totalObjects; n++) {
    xref += `${String(offsets[n] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref +=
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(latin1(xref));
  return concat(chunks);
}
