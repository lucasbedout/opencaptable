// Display of dates. Pure, client-safe. Every human-facing date in the app goes through here so the
// whole app speaks one locale: the company brand locale (useBrand().locale, lib/brand.server.ts),
// else "en-US". Never the browser's own locale.
//
// - formatDateOnly: calendar dates ("YYYY-MM-DD": grant, departure, fact effective dates), in UTC.
// - formatCalendarDate: a calendar Date (UTC midnight) in a long / month-year style.
// - formatDateTime / formatTimestamp: instants (created_at, decided_at...), in the viewer's time zone.
//
// `new Date("2026-03-01").toLocaleDateString()` shows Feb 28 to anyone west of UTC: the string is
// parsed as UTC midnight and printed in local time. A calendar date has no time zone, so we parse
// it as UTC midnight (parseDateOnly) and print it in UTC.
import { parseDateOnly } from "./calculations";

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_LOCALE = "en-US";

/** The locale to print with: the brand locale when it is a valid BCP 47 tag, else "en-US". */
export function displayLocale(locale?: string | null): string {
  if (!locale) return DEFAULT_LOCALE;
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([locale]).length ? locale : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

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
  locale?: string | null,
  options: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" }
): string {
  if (!value) return "";
  const day = value.slice(0, 10);
  if (!isDateOnly(day)) return value;
  return new Intl.DateTimeFormat(displayLocale(locale), { ...options, timeZone: "UTC" }).format(parseDateOnly(day));
}

const CALENDAR_STYLES: Record<"long" | "monthYear" | "shortMonthYear", Intl.DateTimeFormatOptions> = {
  long: { year: "numeric", month: "long", day: "numeric" },
  monthYear: { year: "numeric", month: "long" },
  shortMonthYear: { year: "numeric", month: "short" },
};

/** A calendar date held as a Date at UTC midnight: "March 1, 2026", "March 2026", "Mar 2026". */
export function formatCalendarDate(
  value: Date | string | null | undefined,
  locale?: string | null,
  style: "long" | "monthYear" | "shortMonthYear" = "long"
): string {
  if (value === null || value === undefined || value === "") return "";
  const d = typeof value === "string" ? (isDateOnly(value.slice(0, 10)) ? parseDateOnly(value.slice(0, 10)) : new Date(NaN)) : value;
  if (Number.isNaN(d.getTime())) return typeof value === "string" ? value : "";
  return new Intl.DateTimeFormat(displayLocale(locale), { ...CALENDAR_STYLES[style], timeZone: "UTC" }).format(d);
}

/** A round date as precise as the document: "2025-08-01" / "2025-08" -> "August 2025", "2025" -> "2025". */
export function formatYearMonth(value: string | null | undefined, locale?: string | null, style: "long" | "short" = "long"): string {
  if (!value) return style === "short" ? "n/a" : "Date unknown";
  const [y, m] = value.split("-");
  if (!m || !/^\d{4}$/.test(y) || !/^\d{2}$/.test(m)) return y;
  return formatCalendarDate(`${y}-${m}-01`, locale, style === "short" ? "shortMonthYear" : "monthYear");
}

function toInstant(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** An instant with its time: "Dec 7, 2026, 6:05 PM" (viewer's time zone, app locale). */
export function formatDateTime(value: Date | string | null | undefined, locale?: string | null): string {
  const d = toInstant(value);
  if (!d) return typeof value === "string" ? value : "";
  return new Intl.DateTimeFormat(displayLocale(locale), { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/** The day of an instant: "Dec 7, 2026" (viewer's time zone, app locale). */
export function formatTimestamp(value: Date | string | null | undefined, locale?: string | null): string {
  const d = toInstant(value);
  if (!d) return typeof value === "string" ? value : "";
  return new Intl.DateTimeFormat(displayLocale(locale), { year: "numeric", month: "short", day: "numeric" }).format(d);
}

/** Today as the viewer's calendar date ("YYYY-MM-DD"), for date inputs. toISOString() would give
 *  tomorrow's date to anyone west of UTC in the evening. */
export function todayLocalDateOnly(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
