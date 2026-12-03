// Content queues — Phase 11.
//
// A queue is an ordered list of post drafts that goes out on a
// repeating cadence (daily at HH:MM, every N days, or N times per
// week). The scheduler Worker drains due queues in order: when a
// queue is due it takes the next item and schedules it through the
// existing publish path — never auto-approving (see
// backend/workers/scheduler/src/queues.ts).
//
// This module is pure (no I/O, no Supabase): the web UI uses it to
// show the next run, and the scheduler Worker uses it to advance a
// queue after a drain. Time math reuses zonedTimeToUtc from bulk.ts so
// both sides agree on the next run to the minute.
import { isValidTimezone, zonedTimeToUtc } from "./bulk";

export type QueueCadenceType = "daily" | "every_n_days" | "times_per_week";

export interface QueueCadence {
  type: QueueCadenceType;
  /** "HH:MM" wall-clock time in the queue's timezone. */
  timeOfDay: string;
  /** every_n_days only: gap between runs (>= 1). */
  intervalDays?: number;
  /** times_per_week only: weekdays, 0 = Sunday .. 6 = Saturday. */
  daysOfWeek?: number[];
}

export type QueueStatus = "active" | "paused";

export type QueueItemStatus =
  | "queued"
  | "scheduled"
  | "published"
  | "failed"
  | "skipped";

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidTimeOfDay(value: string): boolean {
  return TIME_RE.test(value);
}

/** Human-readable validation errors for a cadence (empty = valid). */
export function validateQueueCadence(cadence: QueueCadence): string[] {
  const errors: string[] = [];
  if (!isValidTimeOfDay(cadence.timeOfDay)) {
    errors.push(`timeOfDay must be HH:MM, got "${cadence.timeOfDay}"`);
  }
  if (cadence.type === "every_n_days") {
    if (
      typeof cadence.intervalDays !== "number" ||
      !Number.isInteger(cadence.intervalDays) ||
      cadence.intervalDays < 1
    ) {
      errors.push("intervalDays must be an integer >= 1 for every_n_days");
    }
  }
  if (cadence.type === "times_per_week") {
    const days = cadence.daysOfWeek ?? [];
    if (days.length === 0) {
      errors.push("daysOfWeek must list at least one weekday for times_per_week");
    }
    for (const d of days) {
      if (!Number.isInteger(d) || d < 0 || d > 6) {
        errors.push(`daysOfWeek entries must be 0-6, got ${d}`);
      }
    }
    if (new Set(days).size !== days.length) {
      errors.push("daysOfWeek must not repeat a weekday");
    }
  }
  return errors;
}

function parseDayKey(day: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

function dayKeyOf(y: number, m: number, d: number): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Calendar date of `instant` in `timeZone`, as YYYY-MM-DD. */
export function zonedDateKey(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return dayKeyOf(Number(get("year")), Number(get("month")), Number(get("day")));
}

/** Whole days from day A to day B (both YYYY-MM-DD). Negative if B < A. */
export function daysBetween(a: string, b: string): number | null {
  const pa = parseDayKey(a);
  const pb = parseDayKey(b);
  if (!pa || !pb) return null;
  const ms = Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d);
  return Math.round(ms / 86_400_000);
}

/** Weekday of a YYYY-MM-DD calendar date: 0 = Sunday .. 6 = Saturday. */
export function weekdayOf(day: string): number | null {
  const p = parseDayKey(day);
  if (!p) return null;
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
}

function addDays(day: string, n: number): string | null {
  const p = parseDayKey(day);
  if (!p) return null;
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return dayKeyOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Next run strictly after `from` for a cadence, or null when the
 * cadence can never fire (invalid input, or every_n_days anchored in
 * the future with no matching day within a year).
 *
 * `anchorDate` is the queue's creation date (YYYY-MM-DD in its
 * timezone): day 0 for every_n_days. `from` is normally "now".
 * Scans at most 370 days ahead, one candidate day at a time.
 */
export function computeNextRun(
  cadence: QueueCadence,
  from: Date,
  anchorDate: string,
  timeZone: string,
): Date | null {
  if (validateQueueCadence(cadence).length > 0) return null;
  if (!isValidTimezone(timeZone)) return null;
  if (!parseDayKey(anchorDate)) return null;

  const startDay = zonedDateKey(from, timeZone);
  for (let offset = 0; offset <= 370; offset++) {
    const day = addDays(startDay, offset);
    if (!day) return null;
    if (!cadenceMatchesDay(cadence, day, anchorDate)) continue;
    const instant = zonedTimeToUtc(day, cadence.timeOfDay, timeZone);
    if (instant.getTime() > from.getTime()) return instant;
  }
  return null;
}

function cadenceMatchesDay(
  cadence: QueueCadence,
  day: string,
  anchorDate: string,
): boolean {
  if (cadence.type === "daily") return true;
  if (cadence.type === "every_n_days") {
    const gap = daysBetween(anchorDate, day);
    if (gap === null || gap < 0) return false;
    return gap % (cadence.intervalDays ?? 1) === 0;
  }
  // times_per_week
  const weekday = weekdayOf(day);
  if (weekday === null) return false;
  return (cadence.daysOfWeek ?? []).includes(weekday);
}
