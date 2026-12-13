/**
 * Calendar-day helpers.
 *
 * Every business date (entry date, payment date, bill period, rate effective date)
 * is a *calendar day*, stored as midnight UTC of that day. Always format with
 * timeZone "UTC" so the day never shifts, whatever the device timezone is.
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IST_OFFSET_MS = 330 * 60 * 1000;

export function isDayString(s: unknown): s is string {
  if (typeof s !== "string" || !DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** "2026-12-09" -> Date at 2026-12-09T00:00:00Z. Throws on bad input. */
export function parseDay(s: string): Date {
  if (!isDayString(s)) throw new Error(`Invalid date "${s}" (expected YYYY-MM-DD)`);
  return new Date(`${s}T00:00:00.000Z`);
}

/** Date | ISO string -> "YYYY-MM-DD" (UTC calendar day). */
export function dayString(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toISOString().slice(0, 10);
}

/** Today's calendar day in India (server side, independent of server TZ). */
export function todayIST(): string {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Today's calendar day on this device (client side). */
export function localToday(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setUTCDate(d.getUTCDate() + n);
  return dayString(d);
}

export function startOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

export function endOfMonth(day: string): string {
  const d = parseDay(startOfMonth(day));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return dayString(d);
}

/** "09 Dec 2026" */
export function formatDay(d: Date | string | null | undefined): string {
  if (!d) return "-";
  const date = typeof d === "string" ? new Date(isDayString(d) ? `${d}T00:00:00Z` : d) : d;
  return date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "Wed, 09 Dec" — for day group headers */
export function formatDayShort(d: Date | string): string {
  const date = typeof d === "string" ? new Date(isDayString(d) ? `${d}T00:00:00Z` : d) : d;
  return date.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
}
