// Bulk schedule import (v0.4.0 Phase 2) — paste + CSV, preview-first.
//
// Two input shapes, one row model:
//   Paste (one post per line):
//     2027-01-05 10:30 | পোস্টের লেখা | https://example.com/page
//     2027-01-06 18:00 | লিংক ছাড়া পোস্ট
//   CSV (header row, order-flexible, extra columns ignored):
//     date,time,text,link
//     2027-01-05,10:30,"Hello, world",https://example.com/page
//   The legacy Phase 3 columns (timezone, platforms, media_url) are
//   still accepted in CSV so old files keep working.
//
// Everything here is pure: parsing, row validation, duplicate
// detection (same link + platform already scheduled/published in the
// SAME workspace, or repeated inside the batch) and the final
// schedule plan. The web UI previews every row, lets the user edit /
// remove rows, and only schedules after an explicit confirm — this
// module never writes anything itself.

import { PLATFORM_IDS, PLATFORM_LIMITS, type PlatformId } from "@social-hub/providers";
import { isValidTimezone, parseCsvRecords, zonedTimeToUtc } from "./bulk";

/** Hard cap per import — keeps one confirm from creating unbounded posts. */
export const MAX_BULK_SCHEDULE_ROWS = 100;

export interface BulkScheduleRow {
  /** Stable preview id (unique within one parse). */
  id: string;
  /** 1-based source line (CSV header is line 1). */
  line: number;
  date: string;
  time: string;
  text: string;
  /** Optional link, preserved exactly as typed. */
  link: string;
  /** Row timezone (legacy CSV); empty = use the workspace timezone. */
  timezone: string;
  /** Row platforms (legacy CSV); empty = use the selected accounts. */
  platforms: string[];
  /** Legacy CSV media_url; empty when absent. */
  mediaUrl: string;
}

export type BulkRowErrorCode =
  | "invalid_date"
  | "invalid_time"
  | "invalid_timezone"
  | "empty_text"
  | "invalid_link"
  | "invalid_media_url"
  | "past"
  | "text_too_long"
  | "unknown_platform"
  | "platform_not_selected"
  | "no_platform_selected"
  | "unparsable_line";

export interface BulkRowError {
  rowId: string;
  line: number;
  field: "date" | "time" | "text" | "link" | "platforms" | "row";
  code: BulkRowErrorCode;
  /** Bilingual detail (platform names / limits); UI maps code → label. */
  detail: string;
}

export interface BulkParseResult {
  rows: BulkScheduleRow[];
  headerErrors: string[];
  /** True when the row count exceeds MAX_BULK_SCHEDULE_ROWS. */
  overLimit: boolean;
}

export interface ExistingPostLike {
  id: string;
  workspaceId: string;
  body: string;
  status: string;
  targets: { platform: string; status?: string }[];
}

export interface BulkDuplicateWarning {
  rowId: string;
  line: number;
  platform: string;
  link: string;
  source: "existing" | "batch";
  /** Existing post id (source=existing). */
  existingPostId?: string;
  existingStatus?: string;
  /** Earlier batch line carrying the same link+platform (source=batch). */
  otherLine?: number;
}

export type DuplicateMode = "skip" | "override";

export interface PlannedBulkPost {
  row: BulkScheduleRow;
  /** Post body: text, with the link appended exactly when not present. */
  body: string;
  platforms: PlatformId[];
  /** ISO UTC timestamp. */
  scheduledAt: string;
  media: { url: string; kind: "image" | "video" }[];
  /** Platforms dropped as duplicates in skip mode (honest partial). */
  skippedDuplicatePlatforms: string[];
}

export interface BulkSchedulePlan {
  toSchedule: PlannedBulkPost[];
  /** Rows fully skipped because every platform was a duplicate. */
  skippedDuplicates: { row: BulkScheduleRow; warnings: BulkDuplicateWarning[] }[];
  /** Rows with validation errors (never scheduled). */
  invalid: { row: BulkScheduleRow; errors: BulkRowError[] }[];
  duplicates: BulkDuplicateWarning[];
  errors: BulkRowError[];
}

let rowSeq = 0;
function nextRowId(): string {
  rowSeq += 1;
  return `bulk-row-${rowSeq}`;
}

export function isValidBulkDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return (
    d.getUTCFullYear() === Number(m[1]) &&
    d.getUTCMonth() === Number(m[2]) - 1 &&
    d.getUTCDate() === Number(m[3])
  );
}

export function isValidBulkTime(value: string): boolean {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(value.trim());
}

export function isValidBulkLink(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** Downloadable template for the new date,time,text,link shape. */
export function bulkScheduleCsvTemplate(): string {
  return [
    "date,time,text,link",
    '2027-01-05,10:30,"শুভ সকাল! নতুন অফার দেখুন",https://example.com/offer',
    "2027-01-06,18:00,আজকের আপডেট — নতুন ভিডিও এসেছে!,https://example.com/video",
    "",
  ].join("\n");
}

const PASTE_LINE = /^(\d{4}-\d{2}-\d{2})[ ,]+(\d{1,2}:\d{2})\s*(?:\|\s*)?(.*)$/;

/**
 * Parse pasted posts, one per line:
 *   YYYY-MM-DD HH:mm | text | link   (link optional)
 * Blank lines are ignored. A line that does not start with a
 * date+time still becomes a preview row (with the raw line as text)
 * so the user sees and can fix it — nothing is silently dropped.
 */
export function parseBulkPaste(text: string): BulkParseResult {
  const rows: BulkScheduleRow[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const m = PASTE_LINE.exec(line);
    if (!m) {
      rows.push({
        id: nextRowId(),
        line: i + 1,
        date: "",
        time: "",
        text: line,
        link: "",
        timezone: "",
        platforms: [],
        mediaUrl: "",
      });
      return;
    }
    const rest = (m[3] ?? "").trim();
    const parts = rest.split("|").map((p) => p.trim());
    let link = "";
    let bodyText = rest;
    const last = parts[parts.length - 1] ?? "";
    if (parts.length > 1 && isValidBulkLink(last)) {
      link = last;
      bodyText = parts.slice(0, -1).join(" | ").trim();
    }
    rows.push({
      id: nextRowId(),
      line: i + 1,
      date: m[1] ?? "",
      time: (m[2] ?? "").padStart(5, "0"),
      text: bodyText,
      link,
      timezone: "",
      platforms: [],
      mediaUrl: "",
    });
  });
  return { rows, headerErrors: [], overLimit: rows.length > MAX_BULK_SCHEDULE_ROWS };
}

/**
 * Parse CSV with header date,time,text,link (link optional column;
 * legacy timezone/platforms/media_url columns still honoured).
 * Quoted fields may contain commas and newlines (parseCsvRecords).
 */
export function parseBulkCsv(text: string): BulkParseResult {
  const records = parseCsvRecords(text.replace(/^\uFEFF/, ""));
  if (records.length === 0) {
    return { rows: [], headerErrors: ["empty"], overLimit: false };
  }
  const header = (records[0] ?? []).map((h) => h.trim().toLowerCase());
  const colIndex = new Map<string, number>();
  header.forEach((h, i) => colIndex.set(h, i));
  const headerErrors: string[] = [];
  for (const col of ["date", "time", "text"]) {
    if (!colIndex.has(col)) headerErrors.push(col);
  }
  const rows: BulkScheduleRow[] = [];
  for (let r = 1; r < records.length; r++) {
    const rec = records[r] ?? [];
    const get = (col: string) => rec[colIndex.get(col) ?? -1]?.trim() ?? "";
    const platformsRaw = get("platforms");
    rows.push({
      id: nextRowId(),
      line: r + 1,
      date: get("date"),
      time: get("time"),
      text: get("text"),
      link: get("link") || get("url"),
      timezone: get("timezone"),
      platforms: platformsRaw
        ? platformsRaw.split(/[,;|]/).map((p) => p.trim().toLowerCase()).filter(Boolean)
        : [],
      mediaUrl: get("media_url"),
    });
  }
  return { rows, headerErrors, overLimit: rows.length > MAX_BULK_SCHEDULE_ROWS };
}

/** Effective platforms for a row: its own (legacy CSV) or the selection. */
export function effectivePlatforms(
  row: BulkScheduleRow,
  selectedPlatforms: string[],
): string[] {
  return row.platforms.length > 0 ? row.platforms : selectedPlatforms;
}

export interface ValidateBulkOptions {
  now?: Date;
  /** Workspace timezone for rows without their own. */
  timezone: string;
  selectedPlatforms: string[];
}

/** Validate every row; returns all errors (row-level, never throws). */
export function validateBulkRows(
  rows: BulkScheduleRow[],
  opts: ValidateBulkOptions,
): BulkRowError[] {
  const now = opts.now ?? new Date();
  const errors: BulkRowError[] = [];
  for (const row of rows) {
    const push = (field: BulkRowError["field"], code: BulkRowErrorCode, detail = "") =>
      errors.push({ rowId: row.id, line: row.line, field, code, detail });
    const dateOk = isValidBulkDate(row.date);
    const timeOk = isValidBulkTime(row.time);
    if (!dateOk) push("date", "invalid_date", row.date);
    if (!timeOk) push("time", "invalid_time", row.time);
    const tz = row.timezone.trim() || opts.timezone;
    const tzOk = isValidTimezone(tz);
    if (!tzOk) push("date", "invalid_timezone", tz);
    if (!row.text.trim()) push("text", "empty_text");
    if (row.link.trim() && !isValidBulkLink(row.link)) push("link", "invalid_link", row.link);
    if (row.mediaUrl.trim()) {
      let mediaOk = false;
      try {
        mediaOk = new URL(row.mediaUrl.trim()).protocol === "https:";
      } catch {
        mediaOk = false;
      }
      if (!mediaOk) push("link", "invalid_media_url", row.mediaUrl);
    }
    const platforms = effectivePlatforms(row, opts.selectedPlatforms);
    const unknown = platforms.filter((p) => !(PLATFORM_IDS as string[]).includes(p));
    if (platforms.length === 0) {
      push("platforms", "no_platform_selected");
    } else if (unknown.length > 0) {
      push("platforms", "unknown_platform", unknown.join(", "));
    } else {
      const notSelected = platforms.filter((p) => !opts.selectedPlatforms.includes(p));
      if (notSelected.length > 0) {
        push("platforms", "platform_not_selected", notSelected.join(", "));
      }
      const limit = Math.min(
        ...platforms.map((p) => PLATFORM_LIMITS[p as PlatformId].text),
      );
      const bodyLen = bulkRowBody(row).length;
      if (row.text.trim() && bodyLen > limit) {
        push("text", "text_too_long", `${bodyLen}/${limit}`);
      }
    }
    if (dateOk && timeOk && tzOk) {
      const scheduled = zonedTimeToUtc(row.date, row.time, tz);
      if (scheduled.getTime() <= now.getTime()) push("date", "past");
    }
  }
  return errors;
}

/** Post body for a row — link appended exactly once, never rewritten. */
export function bulkRowBody(row: BulkScheduleRow): string {
  const text = row.text.trim();
  const link = row.link.trim();
  if (!link) return text;
  if (text.includes(link)) return text;
  return text ? `${text}\n${link}` : link;
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;

/** Links contained in a post body (for duplicate detection). */
export function extractLinks(body: string): string[] {
  return (body.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:!?]+$/, ""));
}

function normalizeLink(link: string): string {
  return link.trim().replace(/\/$/, "").toLowerCase();
}

/**
 * Duplicate warnings: same link + platform already scheduled or
 * published in the SAME workspace, or repeated earlier in this batch.
 * Other workspaces' posts are ignored entirely (isolation).
 */
export function findBulkDuplicates(
  rows: BulkScheduleRow[],
  existingPosts: ExistingPostLike[],
  workspaceId: string,
  selectedPlatforms: string[],
): BulkDuplicateWarning[] {
  const warnings: BulkDuplicateWarning[] = [];
  const existing = existingPosts.filter(
    (p) =>
      p.workspaceId === workspaceId &&
      (p.status === "scheduled" || p.status === "published" || p.status === "pending_approval"),
  );
  const seenInBatch = new Map<string, number>(); // link|platform -> line
  for (const row of rows) {
    const link = row.link.trim() || extractLinks(row.text)[0] || "";
    if (!link) continue;
    const key = normalizeLink(link);
    for (const platform of effectivePlatforms(row, selectedPlatforms)) {
      const hit = existing.find(
        (p) =>
          p.targets.some((t) => t.platform === platform) &&
          extractLinks(p.body).some((l) => normalizeLink(l) === key),
      );
      if (hit) {
        warnings.push({
          rowId: row.id,
          line: row.line,
          platform,
          link,
          source: "existing",
          existingPostId: hit.id,
          existingStatus: hit.status,
        });
        continue;
      }
      const batchKey = `${key}|${platform}`;
      const otherLine = seenInBatch.get(batchKey);
      if (otherLine !== undefined) {
        warnings.push({
          rowId: row.id,
          line: row.line,
          platform,
          link,
          source: "batch",
          otherLine,
        });
      } else {
        seenInBatch.set(batchKey, row.line);
      }
    }
  }
  return warnings;
}

export interface PlanBulkOptions extends ValidateBulkOptions {
  workspaceId: string;
  existingPosts: ExistingPostLike[];
  duplicateMode: DuplicateMode;
}

/**
 * The confirm-time plan: valid rows to schedule (duplicate platforms
 * dropped in skip mode, kept in override mode), fully-skipped
 * duplicate rows, and invalid rows — each reported honestly.
 */
export function planBulkSchedule(
  rows: BulkScheduleRow[],
  opts: PlanBulkOptions,
): BulkSchedulePlan {
  const errors = validateBulkRows(rows, opts);
  const errorsByRow = new Map<string, BulkRowError[]>();
  for (const e of errors) {
    const list = errorsByRow.get(e.rowId) ?? [];
    list.push(e);
    errorsByRow.set(e.rowId, list);
  }
  const duplicates = findBulkDuplicates(
    rows,
    opts.existingPosts,
    opts.workspaceId,
    opts.selectedPlatforms,
  );
  const dupByRow = new Map<string, BulkDuplicateWarning[]>();
  for (const d of duplicates) {
    const list = dupByRow.get(d.rowId) ?? [];
    list.push(d);
    dupByRow.set(d.rowId, list);
  }

  const toSchedule: PlannedBulkPost[] = [];
  const skippedDuplicates: BulkSchedulePlan["skippedDuplicates"] = [];
  const invalid: BulkSchedulePlan["invalid"] = [];

  for (const row of rows) {
    const rowErrors = errorsByRow.get(row.id) ?? [];
    if (rowErrors.length > 0) {
      invalid.push({ row, errors: rowErrors });
      continue;
    }
    const platforms = effectivePlatforms(row, opts.selectedPlatforms) as PlatformId[];
    const rowDups = dupByRow.get(row.id) ?? [];
    const dupPlatforms = [...new Set(rowDups.map((d) => d.platform))];
    const keep =
      opts.duplicateMode === "override"
        ? platforms
        : platforms.filter((p) => !dupPlatforms.includes(p));
    if (keep.length === 0) {
      skippedDuplicates.push({ row, warnings: rowDups });
      continue;
    }
    const tz = row.timezone.trim() || opts.timezone;
    const media: PlannedBulkPost["media"] = [];
    if (row.mediaUrl.trim()) {
      const url = row.mediaUrl.trim();
      media.push({
        url,
        kind: /\.(mp4|mov|webm)$/i.test(url.split("?")[0] ?? "") ? "video" : "image",
      });
    }
    toSchedule.push({
      row,
      body: bulkRowBody(row),
      platforms: keep,
      scheduledAt: zonedTimeToUtc(row.date, row.time, tz).toISOString(),
      media,
      skippedDuplicatePlatforms:
        opts.duplicateMode === "override" ? [] : dupPlatforms,
    });
  }
  return { toSchedule, skippedDuplicates, invalid, duplicates, errors };
}
