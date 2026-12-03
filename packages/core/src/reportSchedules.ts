// Scheduled report delivery — Phase 11.
//
// Pure logic shared by the web UI (schedule form + next-run display)
// and the metrics Worker (due check + report period + delivery
// branching). No I/O, no secrets, no email or storage calls here —
// the Worker owns those and injects them (see
// backend/workers/metrics/src/reports.ts).
//
// Delivery honesty, by design:
//   * IN-APP ARCHIVE is always available: every generated report is
//     saved to the Supabase Storage bucket `report-archives` and
//     listed for download. This is the default destination.
//   * EMAIL is sent only when the schedule has an email destination
//     AND the Worker has a Resend API key configured
//     (RESEND_API_KEY Worker secret). With no key, nothing is sent
//     and the report is archived instead, with status
//     "email_not_configured" — never silently dropped.
//   * GOOGLE DRIVE is NOT automated: the app has no Drive OAuth, so
//     there is no Drive upload path. The UI/docs tell the user to
//     download the archived report and save it to Drive manually.
//   * SMTP is NOT implemented in the Worker (Cloudflare Workers have
//     no SMTP client; sending needs an HTTP email API). The schedule
//     shape deliberately has no SMTP fields — email goes through
//     Resend only, or not at all.

import { pdfReportFilename } from "./pdfReport";

/** How often the report is generated. */
export type ReportFrequency = "daily" | "weekly" | "monthly";

/** Report file formats. "pdf_csv" generates both files. */
export type ReportFormat = "pdf" | "csv" | "pdf_csv";

/** Where the generated report goes. */
export type ReportDestination =
  | { kind: "archive" }
  | { kind: "email"; email: string };

/** Last-run outcome recorded on the schedule. */
export type ReportRunStatus =
  | "ok"
  | "failed"
  | "email_not_configured"
  | "no_data";

/** One scheduled report, as stored in `report_schedules` (migration 0013). */
export interface ReportSchedule {
  id: string;
  workspaceId: string;
  /** Display name, e.g. "Weekly analytics". */
  name: string;
  formats: ReportFormat;
  frequency: ReportFrequency;
  /** Weekly only: 0 = Sunday … 6 = Saturday (UTC). Defaults to 1 (Monday). */
  dayOfWeek?: number | null;
  /** Monthly only: 1–28 (capped so every month has the day). Defaults to 1. */
  dayOfMonth?: number | null;
  /** Hour of day the report is due, 0–23 UTC. Defaults to 2 (the metrics cron hour). */
  hourUtc: number;
  destination: ReportDestination;
  enabled: boolean;
  /** ISO timestamp of the last run, or null if never run. */
  lastRunAt: string | null;
  lastRunStatus: ReportRunStatus | null;
  lastRunError: string | null;
  /** ISO timestamp of the next due run. */
  nextRunAt: string;
  createdAt: string;
  updatedAt: string;
}

/** Input for creating/updating a schedule (no id / run bookkeeping). */
export interface ReportScheduleInput {
  name: string;
  formats: ReportFormat;
  frequency: ReportFrequency;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  hourUtc?: number;
  destination: ReportDestination;
  enabled?: boolean;
}

/** One generated report in the archive (`report_archives`, migration 0013). */
export interface ReportArchive {
  id: string;
  scheduleId: string;
  workspaceId: string;
  filename: string;
  /** "pdf" or "csv" — one row per generated file. */
  format: "pdf" | "csv";
  /** Supabase Storage path inside the `report-archives` bucket. */
  storagePath: string;
  periodLabel: string;
  deliveredVia: "archive" | "email" | "archive+email";
  status: ReportRunStatus;
  generatedAt: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ReportScheduleValidationError =
  | "name_required"
  | "frequency_invalid"
  | "formats_invalid"
  | "hour_invalid"
  | "day_of_week_invalid"
  | "day_of_month_invalid"
  | "email_required"
  | "email_invalid";

/** Validate a schedule form. Pure; returns the first problem found. */
export function validateReportSchedule(
  input: ReportScheduleInput,
): { ok: true } | { ok: false; error: ReportScheduleValidationError } {
  if (!input.name || !input.name.trim()) return { ok: false, error: "name_required" };
  if (!["daily", "weekly", "monthly"].includes(input.frequency)) {
    return { ok: false, error: "frequency_invalid" };
  }
  if (!["pdf", "csv", "pdf_csv"].includes(input.formats)) {
    return { ok: false, error: "formats_invalid" };
  }
  const hour = input.hourUtc ?? 2;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return { ok: false, error: "hour_invalid" };
  }
  if (input.frequency === "weekly") {
    const dow = input.dayOfWeek ?? 1;
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) {
      return { ok: false, error: "day_of_week_invalid" };
    }
  }
  if (input.frequency === "monthly") {
    const dom = input.dayOfMonth ?? 1;
    if (!Number.isInteger(dom) || dom < 1 || dom > 28) {
      return { ok: false, error: "day_of_month_invalid" };
    }
  }
  if (input.destination.kind === "email") {
    if (!input.destination.email || !input.destination.email.trim()) {
      return { ok: false, error: "email_required" };
    }
    if (!EMAIL_RE.test(input.destination.email.trim())) {
      return { ok: false, error: "email_invalid" };
    }
  }
  return { ok: true };
}

/**
 * Next due run at or after `from` (UTC). Daily: same hour every day.
 * Weekly: the configured weekday at the configured hour. Monthly:
 * the configured day-of-month at the configured hour (1–28, so the
 * day always exists). If the slot today already passed, the next
 * occurrence is returned.
 */
export function computeReportNextRun(
  input: Pick<ReportScheduleInput, "frequency" | "dayOfWeek" | "dayOfMonth" | "hourUtc">,
  from = new Date(),
): Date {
  const hour = input.hourUtc ?? 2;
  const base = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hour, 0, 0, 0),
  );
  if (input.frequency === "daily") {
    if (base.getTime() >= from.getTime()) return base;
    return new Date(base.getTime() + 24 * 60 * 60 * 1000);
  }
  if (input.frequency === "weekly") {
    const dow = input.dayOfWeek ?? 1;
    const delta = (dow - base.getUTCDay() + 7) % 7;
    const candidate = new Date(base.getTime() + delta * 24 * 60 * 60 * 1000);
    if (candidate.getTime() >= from.getTime()) return candidate;
    return new Date(candidate.getTime() + 7 * 24 * 60 * 60 * 1000);
  }
  // Monthly.
  const dom = input.dayOfMonth ?? 1;
  const thisMonth = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), dom, hour, 0, 0, 0));
  if (thisMonth.getTime() >= from.getTime()) return thisMonth;
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, dom, hour, 0, 0, 0));
}

/** True when an enabled schedule is due at `now` (next run reached). */
export function isReportDue(schedule: ReportSchedule, now = new Date()): boolean {
  if (!schedule.enabled) return false;
  return new Date(schedule.nextRunAt).getTime() <= now.getTime();
}

/**
 * The analytics period a run at `now` covers, in UTC dates.
 * Daily: yesterday. Weekly: the 7 days ending yesterday. Monthly:
 * the whole previous calendar month. The label is the same
 * "YYYY-MM-DD – YYYY-MM-DD" shape the Analytics page already uses.
 */
export function reportPeriodFor(
  frequency: ReportFrequency,
  now = new Date(),
): { startDate: string; endDate: string; label: string } {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const yesterday = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1),
  );
  if (frequency === "daily") {
    const s = day(yesterday);
    return { startDate: s, endDate: s, label: s };
  }
  if (frequency === "weekly") {
    const start = new Date(yesterday.getTime() - 6 * 24 * 60 * 60 * 1000);
    return { startDate: day(start), endDate: day(yesterday), label: `${day(start)} – ${day(yesterday)}` };
  }
  const firstPrev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const lastPrev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  return {
    startDate: day(firstPrev),
    endDate: day(lastPrev),
    label: `${day(firstPrev)} – ${day(lastPrev)}`,
  };
}

/** File formats a schedule actually generates. */
export function formatsFor(formats: ReportFormat): ("pdf" | "csv")[] {
  return formats === "pdf_csv" ? ["pdf", "csv"] : [formats];
}

/** Archive filename for one generated file. PDF reuses the branded-report name. */
export function reportArchiveFilename(
  workspaceName: string,
  format: "pdf" | "csv",
  generatedAt = new Date(),
): string {
  if (format === "pdf") return pdfReportFilename(workspaceName, generatedAt);
  const slug =
    workspaceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "social-hub";
  const stamp = generatedAt.toISOString().slice(0, 10).replace(/-/g, "");
  return `social-hub-analytics-${slug}-${stamp}.csv`;
}

/** Storage path inside the `report-archives` bucket: workspace/schedule/filename. */
export function reportStoragePath(
  workspaceId: string,
  scheduleId: string,
  filename: string,
): string {
  return `${workspaceId}/${scheduleId}/${filename}`;
}

export interface DeliveryPlan {
  /** The report is always archived, whatever else happens. */
  archive: true;
  /** Email is attempted only with a destination AND a configured email sender. */
  sendEmail: boolean;
  /** Email destination present but no sender configured — archive only. */
  emailNotConfigured: boolean;
}

/**
 * Decide what a run does, from the schedule and whether the Worker
 * has an email sender configured (Resend API key). Never throws;
 * the "email not configured" case is an explicit branch, not an error.
 */
export function planDelivery(
  schedule: Pick<ReportSchedule, "destination">,
  emailConfigured: boolean,
): DeliveryPlan {
  const wantsEmail = schedule.destination.kind === "email";
  return {
    archive: true,
    sendEmail: wantsEmail && emailConfigured,
    emailNotConfigured: wantsEmail && !emailConfigured,
  };
}

/** Build a new schedule record from validated input (ids/timestamps filled by caller/store). */
export function buildReportSchedule(
  input: ReportScheduleInput,
  workspaceId: string,
  id: string,
  now = new Date(),
): ReportSchedule {
  const nextRunAt = computeReportNextRun(input, now).toISOString();
  const iso = now.toISOString();
  return {
    id,
    workspaceId,
    name: input.name.trim(),
    formats: input.formats,
    frequency: input.frequency,
    dayOfWeek: input.frequency === "weekly" ? (input.dayOfWeek ?? 1) : null,
    dayOfMonth: input.frequency === "monthly" ? (input.dayOfMonth ?? 1) : null,
    hourUtc: input.hourUtc ?? 2,
    destination:
      input.destination.kind === "email"
        ? { kind: "email", email: input.destination.email.trim() }
        : { kind: "archive" },
    enabled: input.enabled ?? true,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    nextRunAt,
    createdAt: iso,
    updatedAt: iso,
  };
}
