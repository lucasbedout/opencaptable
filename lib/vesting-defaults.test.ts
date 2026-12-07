import { describe, expect, it } from "vitest";
import { validateVestingTerms } from "./company-facts";
import { defaultCompanyFacts } from "./default-facts";
import { STRIKE_PRICE_REQUIRED, defaultYearlyPercentages, resolveManualStrike, strikeTiersConfigured, tierStrikeFor, yearlyPercentagesFor } from "./vesting-defaults";

describe("defaultYearlyPercentages", () => {
  it("splits whole years equally and sums to exactly 100", () => {
    expect(defaultYearlyPercentages(12)).toEqual([100]);
    expect(defaultYearlyPercentages(24)).toEqual([50, 50]);
    expect(defaultYearlyPercentages(48)).toEqual([25, 25, 25, 25]);
    expect(defaultYearlyPercentages(36)).toEqual([33.33, 33.33, 33.34]);
    expect(defaultYearlyPercentages(84)).toEqual([14.28, 14.28, 14.28, 14.28, 14.28, 14.28, 14.32]);
  });

  it("is accepted by the validator for every whole-year length", () => {
    for (let years = 1; years <= 10; years++) {
      const pct = defaultYearlyPercentages(years * 12);
      expect(pct).toHaveLength(years);
      expect(Math.abs(pct.reduce((a, b) => a + b, 0) - 100)).toBeLessThanOrEqual(0.01);
      expect(validateVestingTerms({ cliffMonths: 0, totalMonths: years * 12, yearlyPercentages: pct })).toBeNull();
    }
  });

  it("returns [] (linear) when the length is not whole years, as the validator requires", () => {
    for (const m of [1, 18, 30, 42, 50]) {
      expect(defaultYearlyPercentages(m)).toEqual([]);
      expect(validateVestingTerms({ cliffMonths: 0, totalMonths: m, yearlyPercentages: defaultYearlyPercentages(m) })).toBeNull();
    }
    expect(defaultYearlyPercentages(0)).toEqual([]);
    expect(defaultYearlyPercentages(-12)).toEqual([]);
    expect(defaultYearlyPercentages(12.5)).toEqual([]);
  });
});

describe("yearlyPercentagesFor", () => {
  const fourYears = { yearlyPercentages: [25, 25, 25, 25] };
  it("keeps the company default when it covers the length or no length is given", () => {
    expect(yearlyPercentagesFor(48, null, fourYears)).toBeUndefined();
    expect(yearlyPercentagesFor(null, null, fourYears)).toBeUndefined();
    expect(yearlyPercentagesFor(undefined, undefined, fourYears)).toBeUndefined();
    expect(yearlyPercentagesFor(24, null, { yearlyPercentages: [] })).toBeUndefined();
  });
  it("derives the split for a length the default does not cover (24-month BSA)", () => {
    expect(yearlyPercentagesFor(24, null, fourYears)).toEqual([50, 50]);
    expect(yearlyPercentagesFor(30, null, fourYears)).toEqual([]);
  });
  it("an explicit table always wins", () => {
    expect(yearlyPercentagesFor(48, [10, 20, 30, 40], fourYears)).toEqual([10, 20, 30, 40]);
    expect(yearlyPercentagesFor(48, [], fourYears)).toEqual([]);
  });
});

describe("strikeTiersConfigured", () => {
  it("is false for the neutral fallback tier", () => {
    expect(strikeTiersConfigured(defaultCompanyFacts())).toBe(false);
  });
  it("is true once the company recorded tiers", () => {
    const f = defaultCompanyFacts();
    expect(
      strikeTiersConfigured({
        strikeTiers: [{ beforeDate: null, strikePrice: 1.5, roundName: "Seed" }],
        provenance: { ...f.provenance, strike_tiers: { effectiveDate: "2026-01-01", sourceDocument: "board minutes", createdBy: "admin:x" } },
      })
    ).toBe(true);
  });
});

describe("manual strike (QA round 2, #19 / #43)", () => {
  const tiers = {
    ...defaultCompanyFacts(),
    strikeTiers: [
      { beforeDate: "2025-06-01", strikePrice: 0.5, roundName: "Seed" },
      { beforeDate: null, strikePrice: 1.2, roundName: "Series A" },
    ],
    provenance: { strike_tiers: { effectiveDate: "2025-01-01", sourceDocument: "board", createdBy: "admin:x" } },
  };
  const none = defaultCompanyFacts();

  it("tierStrikeFor follows the grant date, null without recorded tiers", () => {
    expect(tierStrikeFor("2025-01-15", tiers)).toBe(0.5);
    expect(tierStrikeFor("2025-06-01", tiers)).toBe(1.2);
    expect(tierStrikeFor("", tiers)).toBeNull();
    expect(tierStrikeFor("2025-01-15", none)).toBeNull();
  });

  it("empty strike: the tier with tiers, refused without", () => {
    expect(resolveManualStrike(undefined, "2025-01-15", tiers)).toEqual({ strike: 0.5 });
    expect(resolveManualStrike("", "2026-01-15", tiers)).toEqual({ strike: 1.2 });
    expect(resolveManualStrike(null, "2025-01-15", none)).toEqual({ error: STRIKE_PRICE_REQUIRED });
  });

  it("0 is always refused, a positive value always wins", () => {
    expect(resolveManualStrike(0, "2025-01-15", tiers)).toEqual({ error: STRIKE_PRICE_REQUIRED });
    expect(resolveManualStrike("0", "2025-01-15", none)).toEqual({ error: STRIKE_PRICE_REQUIRED });
    expect(resolveManualStrike(-1, "2025-01-15", tiers)).toEqual({ error: STRIKE_PRICE_REQUIRED });
    expect(resolveManualStrike("abc", "2025-01-15", tiers)).toEqual({ error: "Strike price must be a number" });
    expect(resolveManualStrike(2.5, "2025-01-15", tiers)).toEqual({ strike: 2.5 });
    expect(resolveManualStrike("0.75", "2025-01-15", none)).toEqual({ strike: 0.75 });
  });
});
