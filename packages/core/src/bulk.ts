// Bulk CSV import — parse, validate and convert rows into scheduled
// posts (Phase 3, Prompt 3.4).
//
// Columns (header row, order-flexible, extra columns are ignored):
//   date,time,timezone,platforms,text,media_url
// Example row:
//   2027-01-05,10:30,Asia/Dhaka,"facebook,instagram",শুভ সকাল!,https://example.com/pic.jpg
//
// Validation is row-level: every row reports its own errors and valid
// rows still import even when other rows fail. A row is an ERROR when:
//   - date is not a real YYYY-MM-DD date, or time is not HH:MM
//   - timezone is not a known IANA zone
//   - platforms is empty or names an unknown platform
//   - text is empty or longer than the smallest character limit of the
//     chosen platforms
//   - media_url is present but not an https:// URL
//   - the resulting scheduled time is in the past
// The CSV parser handles quoted fields (commas/newlines inside quotes)
// and "" escapes. No dependencies — pure TypeScript, shared by the web
// UI (import preview) and the Worker.

import { PLATFORM_IDS, PLATFORM_LIMITS, type PlatformId } from "@social-hub/providers";

export const CSV_COLUMNS = [
  "date",
  "time",
  "timezone",
  "platforms",
  "text",
  "media_url",
] as const;

export interface CsvRow {
  /** 1-based line number in the file (header is line 1). */
  line: number;
  date: string;
  time: string;
  timezone: string;
  platforms: string;
  text: string;
  mediaUrl: string;
}

export interface CsvRowError {
  line: number;
  column: string;
  message: string;
}

export interface CsvParseResult {
  rows: CsvRow[];
  /** Rows with no validation errors. */
  validRows: CsvRow[];
  /** One entry per failed row (a row may have several errors). */
  errors: CsvRowError[];
  /** True when the header row named every required column. */
  headerOk: boolean;
  headerErrors: string[];
}

export interface ScheduledPostDraft {
  body: string;
  platforms: PlatformId[];
  /** ISO UTC timestamp. */
  scheduledAt: string;
  media: { url: string; kind: "image" | "video" }[];
}

/** Downloadable template: header + two example rows (one per platform set). */
export function csvTemplate(): string {
  const lines = [
    CSV_COLUMNS.join(","),
    `2027-01-05,10:30,Asia/Dhaka,"facebook,instagram",শুভ সকাল! নতুন অফার দেখুন,https://example.com/pic.jpg`,
    `2027-01-06,18:00,Asia/Dhaka,x,আজকের আপডেট — নতুন ভিডিও এসেছে!,`,
  ];
  return lines.join("\n") + "\n";
}

/** Parse CSV text into records (arrays of fields), honouring quotes. */
export function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    record.push(field);
    field = "";
  };
  const pushRecord = () => {
    pushField();
    records.push(record);
    record = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      pushField();
      i += 1;
      continue;
    }
    if (ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushRecord();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  // Last record without a trailing newline.
  if (field.length > 0 || record.length > 0) pushRecord();
  // Drop a trailing empty record from a final newline.
  return records.filter((r) => !(r.length === 1 && r[0] === ""));
}

function isValidDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return (
    d.getUTCFullYear() === Number(m[1]) &&
    d.getUTCMonth() === Number(m[2]) - 1 &&
    d.getUTCDate() === Number(m[3])
  );
}

function isValidTime(value: string): boolean {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m !== null;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

/** Offset (ms) of a time zone at a given instant. */
function tzOffsetMs(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** "2027-01-05 10:30 Asia/Dhaka" -> UTC Date. */
export function zonedTimeToUtc(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.trim().split("-").map(Number);
  const [h, mi] = time.trim().split(":").map(Number);
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi));
  // Two passes converge the offset (DST boundaries included).
  const off1 = tzOffsetMs(timeZone, guess);
  const utc1 = new Date(guess.getTime() - off1);
  const off2 = tzOffsetMs(timeZone, utc1);
  return new Date(guess.getTime() - off2);
}

export function parseCsv(text: string, now: Date = new Date()): CsvParseResult {
  const records = parseCsvRecords(text);
  const errors: CsvRowError[] = [];
  const headerErrors: string[] = [];
  if (records.length === 0) {
    return { rows: [], validRows: [], errors, headerOk: false, headerErrors: ["CSV খালি — হেডার লাইন নেই। / CSV is empty — no header row."] };
  }
  const header = (records[0] ?? []).map((h) => h.trim().toLowerCase());
  const colIndex = new Map<string, number>();
  header.forEach((h, i) => colIndex.set(h, i));
  for (const col of CSV_COLUMNS) {
    if (!colIndex.has(col)) headerErrors.push(`কলাম নেই: ${col} / Missing column: ${col}`);
  }
  const headerOk = headerErrors.length === 0;
  const rows: CsvRow[] = [];
  const validRows: CsvRow[] = [];
  for (let r = 1; r < records.length; r++) {
    const rec = records[r] ?? [];
    const get = (col: string) => rec[colIndex.get(col) ?? -1]?.trim() ?? "";
    const row: CsvRow = {
      line: r + 1,
      date: get("date"),
      time: get("time"),
      timezone: get("timezone"),
      platforms: get("platforms"),
      text: get("text"),
      mediaUrl: get("media_url"),
    };
    rows.push(row);
    const rowErrors: CsvRowError[] = [];
    if (!isValidDate(row.date)) {
      rowErrors.push({ line: row.line, column: "date", message: `ভুল তারিখ: ${row.date || "(খালি)"} — YYYY-MM-DD হতে হবে / Invalid date, expected YYYY-MM-DD` });
    }
    if (!isValidTime(row.time)) {
      rowErrors.push({ line: row.line, column: "time", message: `ভুল সময়: ${row.time || "(খালি)"} — HH:MM হতে হবে / Invalid time, expected HH:MM` });
    }
    if (!isValidTimezone(row.timezone)) {
      rowErrors.push({ line: row.line, column: "timezone", message: `ভুল টাইমজোন: ${row.timezone || "(খালি)"} / Unknown timezone` });
    }
    const platforms = row.platforms
      .split(/[,;|]/)
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    const unknown = platforms.filter((p) => !(PLATFORM_IDS as string[]).includes(p));
    if (platforms.length === 0) {
      rowErrors.push({ line: row.line, column: "platforms", message: "কোনো প্ল্যাটফর্ম দেওয়া হয়নি / No platform given" });
    } else if (unknown.length > 0) {
      rowErrors.push({ line: row.line, column: "platforms", message: `অচেনা প্ল্যাটফর্ম: ${unknown.join(", ")} / Unknown platform(s)` });
    }
    if (row.text.length === 0) {
      rowErrors.push({ line: row.line, column: "text", message: "পোস্টের লেখা খালি / Post text is empty" });
    } else if (platforms.length > 0 && unknown.length === 0) {
      const limit = Math.min(...platforms.map((p) => PLATFORM_LIMITS[p as PlatformId].text));
      if (row.text.length > limit) {
        rowErrors.push({ line: row.line, column: "text", message: `লেখা ${limit} অক্ষরের সীমা ছাড়িয়েছে (${row.text.length}) / Text exceeds the ${limit}-character limit` });
      }
    }
    if (row.mediaUrl.length > 0) {
      try {
        const u = new URL(row.mediaUrl);
        if (u.protocol !== "https:") {
          rowErrors.push({ line: row.line, column: "media_url", message: "media_url https:// হতে হবে / media_url must be https://" });
        }
      } catch {
        rowErrors.push({ line: row.line, column: "media_url", message: `ভুল URL: ${row.mediaUrl} / Invalid media_url` });
      }
    }
    if (rowErrors.length === 0 && isValidDate(row.date) && isValidTime(row.time) && isValidTimezone(row.timezone)) {
      const scheduled = zonedTimeToUtc(row.date, row.time, row.timezone);
      if (scheduled.getTime() <= now.getTime()) {
        rowErrors.push({ line: row.line, column: "date", message: "সময় অতীতে — ভবিষ্যতের তারিখ/সময় দিন / Scheduled time is in the past" });
      }
    }
    if (rowErrors.length === 0) validRows.push(row);
    errors.push(...rowErrors);
  }
  return { rows, validRows, errors, headerOk, headerErrors };
}

/** Convert validated rows into scheduled-post drafts (UTC). */
export function rowsToScheduledPosts(validRows: CsvRow[]): ScheduledPostDraft[] {
  return validRows.map((row) => {
    const platforms = row.platforms
      .split(/[,;|]/)
      .map((p) => p.trim().toLowerCase())
      .filter((p) => (PLATFORM_IDS as string[]).includes(p)) as PlatformId[];
    const media: ScheduledPostDraft["media"] = [];
    if (row.mediaUrl) {
      const isVideo = /\.(mp4|mov|webm)$/i.test(row.mediaUrl.split("?")[0] ?? "");
      media.push({ url: row.mediaUrl, kind: isVideo ? "video" : "image" });
    }
    return {
      body: row.text,
      platforms,
      scheduledAt: zonedTimeToUtc(row.date, row.time, row.timezone).toISOString(),
      media,
    };
  });
}
