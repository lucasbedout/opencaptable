import { describe, expect, it } from "vitest";
import { calculateEquity, calculateCombinedVestingScheduleData, parseDateOnly, resolveTerms, type Allocation } from "./calculations";
import { defaultCompanyFacts } from "./default-facts";
import { factsFromRows, validateVestingTerms, type CompanyFactRow } from "./company-facts";
import { factsWithRecordedVesting } from "./test/facts-fixture";
import {
  defaultVestingForApi,
  describeEffectiveVesting,
  effectiveVesting,
  grantVestingFromRow,
  grantsWithoutVesting,
  recordedDefaultVesting,
  vestingForApi,
} from "./vesting";
import {
  MAX_VESTING_MONTHS,
  VESTING_TEMPLATES,
  describeVestingTerms,
  parseYearlyPercentages,
  preselectedVesting,
  templateForTerms,
  templateToTerms,
  vestingFromRequest,
} from "./vesting-templates";
import { bspceSeniorityNotice, returnLabel, valueSummary } from "./equity-display";

const FRESH = defaultCompanyFacts();
const RECORDED = factsWithRecordedVesting();
const NONE = { cliffMonths: null, vestingMonths: null, vestingYearlyPct: null };

describe("effectiveVesting (one resolver for dashboard, admin, MCP)", () => {
  it("no own terms, no recorded default: not recorded (never the old 12/48/25 code fallback)", () => {
    expect(FRESH.defaultVesting).toBeNull();
    expect(effectiveVesting(NONE, FRESH)).toEqual({ recorded: false });
    expect(vestingForApi(effectiveVesting(NONE, FRESH))).toEqual({ recorded: false, label: "Vesting not recorded" });
  });

  it("no own terms, recorded default: the default, with its source", () => {
    expect(effectiveVesting(NONE, RECORDED)).toEqual({
      recorded: true,
      source: "company_default",
      terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [25, 25, 25, 25] },
    });
  });

  it("own terms win, missing pieces come from the recorded default only", () => {
    expect(effectiveVesting({ cliffMonths: 6, vestingMonths: 24, vestingYearlyPct: [40, 60] }, FRESH)).toEqual({
      recorded: true,
      source: "grant",
      terms: { cliffMonths: 6, totalMonths: 24, yearlyPercentages: [40, 60] },
    });
    // Length from the grant, cliff from the default; the default's 4-year split does not fit 24 months: linear.
    expect(effectiveVesting({ vestingMonths: 24 }, RECORDED)).toEqual({
      recorded: true,
      source: "grant",
      terms: { cliffMonths: 12, totalMonths: 24, yearlyPercentages: [] },
    });
    // Without a default, a length without a cliff (or a cliff without a length) is incomplete.
    expect(effectiveVesting({ vestingMonths: 24 }, FRESH)).toEqual({ recorded: false });
    expect(effectiveVesting({ cliffMonths: 12 }, FRESH)).toEqual({ recorded: false });
  });

  it("no vesting (0 months) is recorded and fully vested", () => {
    const v = effectiveVesting({ cliffMonths: 0, vestingMonths: 0, vestingYearlyPct: [] }, FRESH);
    expect(v).toEqual({ recorded: true, source: "grant", terms: { cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] } });
    expect(describeEffectiveVesting(v)).toBe("No vesting (fully vested at grant)");
  });

  it("a yearly table that does not fit the length vests linearly; corrupt terms are not recorded", () => {
    expect(effectiveVesting({ cliffMonths: 12, vestingMonths: 48, vestingYearlyPct: [50, 50] }, FRESH)).toMatchObject({
      recorded: true,
      terms: { yearlyPercentages: [] },
    });
    expect(effectiveVesting({ cliffMonths: 24, vestingMonths: 12, vestingYearlyPct: null }, FRESH)).toEqual({ recorded: false });
  });

  it("N5: null or malformed defaultVesting never crashes", () => {
    expect(recordedDefaultVesting(null)).toBeNull();
    expect(recordedDefaultVesting({ defaultVesting: null })).toBeNull();
    expect(recordedDefaultVesting({ defaultVesting: { cliffMonths: 12 } as never })).toBeNull();
    expect(effectiveVesting(NONE, undefined)).toEqual({ recorded: false });
    expect(resolveTerms(undefined, null)).toMatchObject({ totalMonths: 48 });
    const a: Allocation = {
      id: "g",
      grantDate: parseDateOnly("2024-01-01"),
      vestingStartDate: parseDateOnly("2024-01-01"),
      shares: 1000,
      equityType: "BSPCE",
      strikePrice: 1,
      subscriptionPrice: 0,
      status: "signed",
    };
    const calc = calculateEquity({ allocations: [a] }, { ...FRESH, defaultVesting: null }, parseDateOnly("2026-01-01"));
    expect(calc.allocations[0].scheduleRecorded).toBe(false);
    expect(calc.allocations[0].vesting).toEqual({ recorded: false });
    expect(calc.vestedShares).toBe(0);
    expect(calculateCombinedVestingScheduleData([a], FRESH)).toEqual([]);
  });

  it("company_facts with no default_vesting row: null, not a code value presented as recorded", () => {
    const rows: CompanyFactRow[] = [
      { key: "share_price", value: 2, effective_date: "2025-01-01", source_document: "x", created_by: "admin:a", created_at: "2025-01-01" },
    ];
    expect(factsFromRows(rows, defaultCompanyFacts()).defaultVesting).toBeNull();
    expect(defaultVestingForApi(factsFromRows(rows, defaultCompanyFacts()))).toEqual({ recorded: false, label: "Default vesting not recorded" });
    expect(defaultVestingForApi(RECORDED)).toMatchObject({ recorded: true, totalMonths: 48 });
  });

  it("counts grants without vesting for the admin banner", () => {
    const rows = [
      { cliff_months: null, vesting_months: null, vesting_yearly_pct: null },
      { cliff_months: 12, vesting_months: 48, vesting_yearly_pct: ["10", "20", "30", "40"] },
    ].map(grantVestingFromRow);
    expect(rows[1].vestingYearlyPct).toEqual([10, 20, 30, 40]);
    expect(grantsWithoutVesting(rows, FRESH)).toBe(1);
    expect(grantsWithoutVesting(rows, RECORDED)).toBe(0);
  });
});

describe("vesting templates", () => {
  it("offers the five product choices, standard first", () => {
    expect(VESTING_TEMPLATES.map((t) => t.id)).toEqual([
      "standard_4y_1y_cliff",
      "backloaded_4y_10_20_30_40",
      "3y_1y_cliff",
      "no_vesting",
      "custom",
    ]);
    for (const t of VESTING_TEMPLATES) if (t.terms) expect(validateVestingTerms(t.terms), t.id).toBeNull();
  });

  it("templateToTerms returns copies and validates Custom", () => {
    const a = templateToTerms("backloaded_4y_10_20_30_40");
    expect(a).toEqual({ terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] } });
    if ("terms" in a) a.terms.yearlyPercentages.push(1);
    expect(templateToTerms("backloaded_4y_10_20_30_40")).toEqual({ terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] } });
    expect(templateToTerms("custom", { cliffMonths: "0", totalMonths: "30" })).toEqual({ terms: { cliffMonths: 0, totalMonths: 30, yearlyPercentages: [] } });
    expect(templateToTerms("custom", { totalMonths: MAX_VESTING_MONTHS + 1 })).toHaveProperty("error");
    expect(templateToTerms("custom", { totalMonths: 12.5 })).toHaveProperty("error");
    expect(templateToTerms("custom", { totalMonths: 48, cliffMonths: 12, yearlyPercentages: "10/20/30" })).toHaveProperty("error");
    expect(templateToTerms("custom", { totalMonths: 0, cliffMonths: 0, yearlyPercentages: "100" })).toHaveProperty("error");
  });

  it("parses yearly percentages in the usual spellings", () => {
    expect(parseYearlyPercentages("10/20/30/40")).toEqual([10, 20, 30, 40]);
    expect(parseYearlyPercentages("10, 20, 30, 40")).toEqual([10, 20, 30, 40]);
    expect(parseYearlyPercentages("")).toEqual([]);
    expect(parseYearlyPercentages("ten")).toBeNull();
    expect(parseYearlyPercentages([120])).toBeNull();
  });

  it("maps terms back to a template (4 x 25% is the linear standard)", () => {
    expect(templateForTerms({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [25, 25, 25, 25] })).toBe("standard_4y_1y_cliff");
    expect(templateForTerms({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] })).toBe("backloaded_4y_10_20_30_40");
    expect(templateForTerms({ cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] })).toBe("no_vesting");
    expect(templateForTerms({ cliffMonths: 6, totalMonths: 24, yearlyPercentages: [] })).toBe("custom");
  });

  it("preselects the recorded company default, else the standard", () => {
    expect(preselectedVesting(null).templateId).toBe("standard_4y_1y_cliff");
    expect(preselectedVesting({ cliffMonths: 12, totalMonths: 36, yearlyPercentages: [] }).templateId).toBe("3y_1y_cliff");
    expect(preselectedVesting({ cliffMonths: 6, totalMonths: 24, yearlyPercentages: [40, 60] })).toEqual({
      templateId: "custom",
      custom: { cliffMonths: "6", totalMonths: "24", yearlyPercentages: "40/60" },
    });
  });

  it("vestingFromRequest requires an explicit choice", () => {
    expect(vestingFromRequest(undefined)).toHaveProperty("error");
    expect(vestingFromRequest({})).toHaveProperty("error");
    expect(vestingFromRequest({ template: "no_vesting" })).toEqual({ templateId: "no_vesting", terms: { cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] } });
  });

  it("describes terms in plain words", () => {
    expect(describeVestingTerms({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] })).toBe("4 years, 1-year cliff, linear");
    expect(describeVestingTerms({ cliffMonths: 0, totalMonths: 30, yearlyPercentages: [] })).toBe("30 months, no cliff, linear");
  });
});

// ---------------------------------------------------------------------------------------------
// Headline value and BSPCE notice
// ---------------------------------------------------------------------------------------------

const grant = (o: Partial<Allocation> = {}): Allocation => ({
  id: "g1",
  grantDate: parseDateOnly("2024-01-01"),
  vestingStartDate: parseDateOnly("2024-01-01"),
  shares: 4800,
  equityType: "BSPCE",
  strikePrice: 1,
  subscriptionPrice: 0,
  status: "signed",
  ...o,
});
const NOW = parseDateOnly("2026-01-01"); // 24 months in

describe("valueSummary: the headline counts vested shares only", () => {
  it("vested value and gain, with the fully vested figure apart", () => {
    const facts = factsWithRecordedVesting({ sharePrice: 5 });
    const calc = calculateEquity({ allocations: [grant()] }, facts, NOW);
    const v = valueSummary(calc, facts.sharePrice);
    expect(v.coverage).toBe("all");
    expect(v.vestedShares).toBe(2400);
    expect(v.vestedValue).toBe(12000);
    expect(v.vestedCost).toBe(2400);
    expect(v.vestedGain).toBe(9600);
    expect(v.fullValue).toBe(24000);
    expect(v.fullGain).toBe(24000 - 4800);
  });

  it("no recorded vesting: coverage none, vested only what was exercised", () => {
    const facts = { ...defaultCompanyFacts(), sharePrice: 5 };
    const calc = calculateEquity({ allocations: [grant({ exercisedShares: 100 })] }, facts, NOW);
    const v = valueSummary(calc, 5);
    expect(v.coverage).toBe("none");
    expect(v.unrecordedGrants).toBe(1);
    expect(v.vestedShares).toBe(100);
  });

  it("share price not recorded: nothing is valued", () => {
    const calc = calculateEquity({ allocations: [grant()] }, RECORDED, NOW);
    const v = valueSummary(calc, 0);
    expect(v.priceKnown).toBe(false);
    expect(v.vestedValue).toBe(0);
  });
});

describe("returnLabel never says +0% next to a gain", () => {
  it("shows a return only with a cost basis and a value", () => {
    expect(returnLabel(9600, 2400, 12000)).toBe("+400% on the exercise cost");
    expect(returnLabel(-100, 2000, 1900)).toBe("-5% on the exercise cost");
    expect(returnLabel(5000, 0, 5000)).toBeNull(); // strike 0: no basis
    expect(returnLabel(0, 0, 0)).toBeNull();
    expect(returnLabel(0.001, 1000, 1000.001)).toBeNull(); // rounds to 0
    expect(returnLabel(4, 1000, 1004)).toBe("+0.4% on the exercise cost");
  });
});

describe("BSPCE 3-year notice", () => {
  it("counts from the real grant dates and hides once reached", () => {
    const calc = calculateEquity({ allocations: [grant()] }, RECORDED, NOW);
    const n = bspceSeniorityNotice(calc.allocations, NOW);
    expect(n?.reachedOn.toISOString().slice(0, 10)).toBe("2027-01-01");
    expect(n?.monthsLeft).toBe(12);
    expect(bspceSeniorityNotice(calc.allocations, parseDateOnly("2027-01-01"))).toBeNull();
  });

  it("hidden when vesting is not recorded, and for BSA only", () => {
    const unrecorded = calculateEquity({ allocations: [grant()] }, FRESH, NOW);
    expect(bspceSeniorityNotice(unrecorded.allocations, NOW)).toBeNull();
    const bsa = calculateEquity({ allocations: [grant({ equityType: "BSA" })] }, RECORDED, NOW);
    expect(bspceSeniorityNotice(bsa.allocations, NOW)).toBeNull();
  });

  it("uses the earliest of grant date and vesting start", () => {
    const calc = calculateEquity(
      { allocations: [grant({ grantDate: parseDateOnly("2024-06-01"), vestingStartDate: parseDateOnly("2023-09-01") })] },
      RECORDED,
      NOW
    );
    expect(bspceSeniorityNotice(calc.allocations, NOW)?.since.toISOString().slice(0, 10)).toBe("2023-09-01");
  });
});
