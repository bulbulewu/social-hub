// Timezone helpers — the Composer schedules in a chosen IANA timezone
// (default Asia/Dhaka) and stores scheduled_at as UTC ISO, matching the
// posts.scheduled_at timestamptz column.
export const DEFAULT_TIMEZONE = "Asia/Dhaka";

export const COMMON_TIMEZONES: { id: string; city: string }[] = [
  { id: "Asia/Dhaka", city: "Dhaka" },
  { id: "Asia/Kolkata", city: "Kolkata" },
  { id: "Asia/Kathmandu", city: "Kathmandu" },
  { id: "Asia/Dubai", city: "Dubai" },
  { id: "Asia/Singapore", city: "Singapore" },
  { id: "Asia/Tokyo", city: "Tokyo" },
  { id: "Australia/Sydney", city: "Sydney" },
  { id: "Europe/London", city: "London" },
  { id: "Europe/Berlin", city: "Berlin" },
  { id: "America/New_York", city: "New York" },
  { id: "America/Chicago", city: "Chicago" },
  { id: "America/Los_Angeles", city: "Los Angeles" },
  { id: "UTC", city: "UTC" },
];

/** Offset of `tz` at `date` in minutes (e.g. +360 for Asia/Dhaka). */
function tzOffsetMinutes(tz: string, date: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(
    dtf.formatToParts(date).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  // Round: the input date's own seconds/milliseconds would otherwise
  // leave a fractional-minute offset (e.g. GMT+5:59.98).
  return Math.round((asUtc - date.getTime()) / 60000);
}

/**
 * Convert a wall-clock date+time in `tz` ("2026-11-29" + "10:30") to a
 * UTC ISO string. Iterates twice so DST transitions converge.
 */
export function zonedWallToUtc(date: string, time: string, tz: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wallAsUtc = Date.UTC(y, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
  let guess = wallAsUtc;
  for (let i = 0; i < 2; i++) {
    // Recompute from the original wall time each pass; subtracting the
    // offset from the running guess would subtract it twice.
    guess = wallAsUtc - tzOffsetMinutes(tz, new Date(guess)) * 60000;
  }
  return new Date(guess).toISOString();
}

/** Split a UTC ISO timestamp into date + time parts as seen in `tz`. */
export function utcToZonedParts(
  iso: string,
  tz: string,
): { date: string; time: string } {
  const date = new Date(iso);
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** Short label for a zone, e.g. "Asia/Dhaka (GMT+6)". */
export function timezoneLabel(tz: string, at: Date = new Date()): string {
  const off = tzOffsetMinutes(tz, at);
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${tz} (GMT${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""})`;
}

/** Format a UTC ISO timestamp for display in `tz` + locale. */
export function formatInZone(
  iso: string,
  tz: string,
  lang: "bn" | "en",
): string {
  return new Date(iso).toLocaleString(lang === "bn" ? "bn-BD" : "en-US", {
    timeZone: tz,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "YYYY-MM-DD" key of a UTC timestamp as seen in `tz` (calendar grouping). */
export function zonedDayKey(iso: string, tz: string): string {
  return utcToZonedParts(iso, tz).date;
}
