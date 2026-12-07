import { afterEach, describe, expect, it } from "vitest";
import { formatDateOnly, isDateOnly, todayLocalDateOnly } from "./date-only";

const TZ = process.env.TZ;
afterEach(() => {
  process.env.TZ = TZ;
});

describe("formatDateOnly", () => {
  it("prints the calendar date, never the day before, whatever the viewer's time zone", () => {
    // The bug: new Date("2024-03-01").toLocaleDateString() printed Feb 29 west of UTC.
    for (const tz of ["America/New_York", "America/Los_Angeles", "Pacific/Honolulu", "Europe/Paris", "Asia/Tokyo"]) {
      process.env.TZ = tz;
      expect(formatDateOnly("2024-03-01")).toBe("Mar 1, 2024");
      expect(formatDateOnly("2026-01-01")).toBe("Jan 1, 2026");
    }
  });

  it("uses the date part of a timestamp and the requested locale", () => {
    expect(formatDateOnly("2026-12-31T23:30:00Z")).toBe("Dec 31, 2026");
    expect(formatDateOnly("2026-03-01", "fr-FR")).toBe("1 mars 2026");
  });

  it("passes other values through", () => {
    expect(formatDateOnly(null)).toBe("");
    expect(formatDateOnly("")).toBe("");
    expect(formatDateOnly("soon")).toBe("soon");
    expect(isDateOnly("2026-03-01")).toBe(true);
    expect(isDateOnly("2026-3-1")).toBe(false);
  });

  it("gives today's local calendar date for date inputs", () => {
    expect(todayLocalDateOnly(new Date(2026, 11, 7, 23, 59))).toBe("2026-12-07");
    expect(todayLocalDateOnly(new Date(2026, 0, 5, 0, 1))).toBe("2026-01-05");
  });
});
