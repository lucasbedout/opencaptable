// Display of calendar dates ("YYYY-MM-DD": grant dates, departure dates, fact effective dates).
// Pure, client-safe.
//
// `new Date("2026-03-01").toLocaleDateString()` shows Feb 28 to anyone west of UTC: the string is
// parsed as UTC midnight and printed in local time. A calendar date has no time zone, so we parse
// it as UTC midnight (parseDateOnly) and print it in UTC.
import { parseDateOnly } from "./calculations";

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateOnly(value: unknown): value is string {
  return typeof value === "string" && DATE_ONLY_RE.test(value) && !Number.isNaN(parseDateOnly(value).getTime());
}

/**
 * "2026-03-01" -> "Mar 1, 2026" (en-US). Also accepts a timestamp string whose date part is a
 * calendar date ("2026-03-01T00:00:00Z"): the date part is used as is. Anything else comes back
 * unchanged; null / empty gives "".
 */
export function formatDateOnly(
  value: string | null | undefined,
  locale: string = "en-US",
  options: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" }
): string {
  if (!value) return "";
  const day = value.slice(0, 10);
  if (!isDateOnly(day)) return value;
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(parseDateOnly(day));
}

/** Today as the viewer's calendar date ("YYYY-MM-DD"), for date inputs. toISOString() would give
 *  tomorrow's date to anyone west of UTC in the evening. */
export function todayLocalDateOnly(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
