import { describe, it, expect } from "vitest";
import {
  addMonthsUTC,
  calculateAllocation,
  calculateCombinedVestingScheduleData,
  calculateEquity,
  calculateVestedPercentage,
  formatDateUTC,
  fullMonthsBetween,
  getStrikePrice,
  parseDateOnly,
  vestedSharesAt,
  type Allocation,
} from "./calculations";
import { exerciseState } from "./allocations";
import { defaultCompanyFacts } from "./default-facts";
import {
  factsFromRows,
  formatRoundDate,
  scenarioShares,
  validateFactValue,
  type CompanyFactRow,
  type CompanyFacts,
} from "./company-facts";

// Fixed, synthetic facts so tests never depend on the DB or on default values.
const FACTS: CompanyFacts = {
  ...defaultCompanyFacts(),
  sharePrice: 200,
  fmvPerShare: 100,
  valuation: 20_000_000,
  fullyDilutedShares: 100_000,
  esopPoolShares: 10_000,
  defaultVesting: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
  strikeTiers: [
    { beforeDate: "2025-09-08", strikePrice: 20, roundName: "Tier A" },
    { beforeDate: null, strikePrice: 100, roundName: "Tier B" },
  ],
  source: "database",
};

const d = parseDateOnly;

function grant(overrides: Partial<Allocation> = {}): Allocation {
  const start = overrides.vestingStartDate ?? overrides.grantDate ?? d("2024-01-01");
  return {
    id: "g1",
    grantDate: start,
    vestingStartDate: start,
    shares: 1000,
    equityType: "BSPCE",
    strikePrice: 20,
    subscriptionPrice: 0,
    status: "signed",
    ...overrides,
  };
}

describe("fullMonthsBetween (day-precise, UTC)", () => {
  it("does not count a month until the day-of-month is reached", () => {
    // The old code said 12 months on 2025-07-01 for a 2024-07-22 start: cliff 21 days early.
    expect(fullMonthsBetween(d("2024-07-22"), d("2025-07-01"))).toBe(11);
    expect(fullMonthsBetween(d("2024-07-22"), d("2025-07-21"))).toBe(11);
    expect(fullMonthsBetween(d("2024-07-22"), d("2025-07-22"))).toBe(12);
  });

  it("clamps month ends (Jan 31 + 1 month = Feb 28/29)", () => {
    expect(addMonthsUTC(d("2025-01-31"), 1).toISOString().slice(0, 10)).toBe("2025-02-28");
    expect(fullMonthsBetween(d("2025-01-31"), d("2025-02-28"))).toBe(1);
    expect(fullMonthsBetween(d("2025-01-31"), d("2025-02-27"))).toBe(0);
  });

  it("is 0 before the start", () => {
    expect(fullMonthsBetween(d("2026-01-01"), d("2025-01-01"))).toBe(0);
  });
});

describe("calculateVestedPercentage", () => {
  const terms = FACTS.defaultVesting!;
  it("nothing before the cliff, accrued amount at the cliff", () => {
    expect(calculateVestedPercentage(0, terms)).toBe(0);
    expect(calculateVestedPercentage(11, terms)).toBe(0);
    expect(calculateVestedPercentage(12, terms)).toBe(10);
  });
  it("back-loaded yearly schedule, monthly within the year", () => {
    expect(calculateVestedPercentage(13, terms)).toBeCloseTo(10 + 20 / 12);
    expect(calculateVestedPercentage(24, terms)).toBeCloseTo(30);
    expect(calculateVestedPercentage(36, terms)).toBeCloseTo(60);
    expect(calculateVestedPercentage(48, terms)).toBe(100);
    expect(calculateVestedPercentage(60, terms)).toBe(100);
  });
  it("linear when yearly percentages are empty", () => {
    const linear = { cliffMonths: 6, totalMonths: 24, yearlyPercentages: [] };
    expect(calculateVestedPercentage(5, linear)).toBe(0);
    expect(calculateVestedPercentage(6, linear)).toBe(25);
    expect(calculateVestedPercentage(12, linear)).toBe(50);
  });
});

describe("getStrikePrice (from DB tiers)", () => {
  it("uses the tier for the grant date", () => {
    expect(getStrikePrice(d("2025-09-07"), FACTS.strikeTiers).price).toBe(20);
    expect(getStrikePrice(d("2025-09-08"), FACTS.strikeTiers).price).toBe(100);
    expect(getStrikePrice(d("2030-01-01"), FACTS.strikeTiers).roundName).toBe("Tier B");
  });
});

describe("calculateAllocation", () => {
  const now = d("2026-01-01");

  it("charges subscription only where the grant has one (not 2.93 on every type)", () => {
    const bspce = calculateAllocation(grant({ strikePrice: 20, subscriptionPrice: 0 }), FACTS, now);
    expect(bspce.exerciseCost).toBe(1000 * 20);
    const bsa = calculateAllocation(grant({ equityType: "BSA", strikePrice: 20, subscriptionPrice: 2 }), FACTS, now);
    expect(bsa.exerciseCost).toBe(1000 * 22);
  });

  it("values at the last-round price from facts, and splits vested value", () => {
    const c = calculateAllocation(grant({ vestingStartDate: d("2024-01-01") }), FACTS, now); // 24 months -> 30%
    expect(c.vestedShares).toBe(300);
    expect(c.currentValue).toBe(1000 * 200);
    expect(c.vestedValue).toBe(300 * 200);
  });

  it("per-grant terms override the company default", () => {
    const c = calculateAllocation(
      grant({ vestingStartDate: d("2025-01-01"), vesting: { cliffMonths: 0, totalMonths: 12, yearlyPercentages: [] } }),
      FACTS,
      d("2025-07-01")
    );
    expect(c.vestingPercentage).toBe(50);
  });

  it("termination stops vesting and forfeits unvested shares", () => {
    const c = calculateAllocation(
      grant({ vestingStartDate: d("2024-01-01"), terminationDate: d("2025-01-01") }),
      FACTS,
      d("2026-06-01")
    );
    expect(c.vestedShares).toBe(100); // 12 months at termination -> 10%
    expect(c.shares).toBe(100);
    expect(c.unvestedShares).toBe(0);
    expect(c.nextVestingMilestone).toBeNull();
  });

  it("cliff and next milestone are calendar dates in UTC", () => {
    const c = calculateAllocation(grant({ vestingStartDate: d("2026-02-01") }), FACTS, d("2026-03-15"));
    expect(c.cliffDate.toISOString().slice(0, 10)).toBe("2027-02-01");
    expect(c.nextVestingMilestone?.toISOString().slice(0, 10)).toBe("2027-02-01");
    expect(formatDateUTC(c.cliffDate)).toBe("February 1, 2027");
  });
});

describe("calculateEquity (multi-grant)", () => {
  const now = d("2026-01-01");
  const grants = [
    grant({ id: "a", vestingStartDate: d("2024-01-01"), shares: 1000, strikePrice: 20 }),
    grant({ id: "b", vestingStartDate: d("2025-06-01"), shares: 500, strikePrice: 100 }),
  ];

  it("sums each grant on its own schedule", () => {
    const e = calculateEquity({ allocations: grants }, FACTS, now);
    expect(e.totalShares).toBe(1500);
    expect(e.totalVestedShares).toBe(300 + 0); // b has not reached its cliff
    expect(e.percentageOwnership).toBeCloseTo(1.5);
    expect(e.averageStrikePrice).toBeCloseTo((1000 * 20 + 500 * 100) / 1500);
    expect(e.nextVestingMilestone?.toISOString().slice(0, 10)).toBe("2026-02-01");
  });

  it("combined chart starts at the earliest grant and ends when the last one is vested", () => {
    const points = calculateCombinedVestingScheduleData(grants, FACTS);
    expect(points[0].date.toISOString().slice(0, 10)).toBe("2024-01-01");
    expect(points[points.length - 1].date.toISOString().slice(0, 10)).toBe("2029-06-01");
    expect(points[points.length - 1].vestedShares).toBe(1500);
    // At 2025-06-01 grant a is 17 months in, grant b just started.
    const june25 = points.find((p) => p.date.toISOString().startsWith("2025-06-01"))!;
    expect(june25.vestedShares).toBe(Math.floor(1000 * (10 + (20 * 5) / 12) / 100));
  });
});

describe("company facts from DB rows", () => {
  const row = (key: string, value: unknown, effective_date: string, created_at = "2026-01-01T00:00:00Z"): CompanyFactRow => ({
    key,
    value,
    effective_date,
    source_document: "doc.pdf",
    created_by: "agent:test",
    created_at,
  });
  const base = [
    row("share_price", 100, "2025-01-01"),
    row("fmv_per_share", 50, "2025-01-01"),
    row("valuation", 10_000_000, "2025-01-01"),
    row("fully_diluted_shares", 100_000, "2025-01-01"),
    row("esop_pool_shares", 10_000, "2025-01-01"),
    row("default_vesting", { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [25, 25, 25, 25] }, "2025-01-01"),
    row("strike_tiers", [{ beforeDate: null, strikePrice: 50, roundName: "Only" }], "2025-01-01"),
    row("funding_rounds", [], "2025-01-01"),
    row("projection_scenarios", [], "2025-01-01"),
  ];

  it("latest effective row wins; future rows are ignored", () => {
    const f = factsFromRows(
      [...base, row("share_price", 300, "2026-01-01"), row("share_price", 999, "2099-01-01")],
      defaultCompanyFacts(),
      d("2026-06-01")
    );
    expect(f.sharePrice).toBe(300);
    expect(f.source).toBe("database");
    expect(f.provenance.share_price?.sourceDocument).toBe("doc.pdf");
  });

  it("same effective date: the newest correction wins", () => {
    const f = factsFromRows(
      [...base, row("share_price", 120, "2025-01-01", "2026-02-01T00:00:00Z")],
      defaultCompanyFacts(),
      d("2026-06-01")
    );
    expect(f.sharePrice).toBe(120);
  });

  it("missing or invalid keys fall back and are flagged", () => {
    const f = factsFromRows([row("share_price", -5, "2025-01-01")], defaultCompanyFacts(), d("2026-06-01"));
    expect(f.source).toBe("code-fallback");
    expect(f.sharePrice).toBe(defaultCompanyFacts().sharePrice);
  });

  it("validates agent-written values", () => {
    expect(validateFactValue("fully_diluted_shares", 1.5)).not.toBeNull();
    expect(validateFactValue("default_vesting", { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30] })).not.toBeNull();
    expect(validateFactValue("strike_tiers", [{ beforeDate: "2025-01-01", strikePrice: 1, roundName: "x" }])).not.toBeNull();
    expect(
      validateFactValue("strike_tiers", [
        { beforeDate: "2025-01-01", strikePrice: 1, roundName: "x" },
        { beforeDate: null, strikePrice: 2, roundName: "y" },
      ])
    ).toBeNull();
  });

  it("derives scenario shares and price from fully diluted count", () => {
    const s = scenarioShares(FACTS, { ...FACTS.projectionScenarios[0], valuation: 40, dilutionFromCurrent: 0.2 });
    expect(s.totalShares).toBe(125_000);
    expect(s.sharePrice).toBe(320);
  });
});

describe("exercise and lapse", () => {
  it("leaver: 200 granted, 40 exercised, 160 lapsed -> holds 40, all vested", () => {
    const c = calculateAllocation(
      grant({
        shares: 200,
        vestingStartDate: d("2023-01-01"),
        terminationDate: d("2025-01-01"), // 24 months -> 30% -> 60 vested at departure
        exercisedShares: 40,
        exercisePrice: 20,
        lapsedShares: 160,
      }),
      FACTS,
      d("2026-06-01")
    );
    expect(c.shares).toBe(40);
    expect(c.vestedShares).toBe(40);
    expect(c.unvestedShares).toBe(0);
    expect(c.exercisedShares).toBe(40);
    expect(c.lapsedShares).toBe(160);
    expect(c.currentValue).toBe(40 * 200);
    expect(c.exerciseCost).toBe(40 * 20);
  });

  it("exercised shares count as vested and use the price actually paid", () => {
    const c = calculateAllocation(
      grant({ vestingStartDate: d("2025-06-01"), exercisedShares: 100, exercisePrice: 5 }), // before cliff: 0% vested
      FACTS,
      d("2026-01-01")
    );
    expect(c.shares).toBe(1000);
    expect(c.vestedShares).toBe(100);
    expect(c.exerciseCost).toBe(100 * 5 + 900 * 20);
  });

  it("partial lapse leaves the rest vesting normally", () => {
    const c = calculateAllocation(grant({ vestingStartDate: d("2024-01-01"), lapsedShares: 900 }), FACTS, d("2026-01-01"));
    expect(c.shares).toBe(100);
    expect(c.vestedShares).toBe(100); // 30% of 1000 = 300, capped at the 100 still held
  });

  it("combined schedule excludes lapsed shares", () => {
    const pts = calculateCombinedVestingScheduleData([grant({ shares: 1000, lapsedShares: 400 })], FACTS);
    expect(Math.max(...pts.map((p) => p.vestedShares))).toBe(600);
  });

  it("derives the exercise state", () => {
    expect(exerciseState(200, 0, 0)).toBe("outstanding");
    expect(exerciseState(200, 40, 160)).toBe("partially_exercised");
    expect(exerciseState(200, 200, 0)).toBe("exercised");
    expect(exerciseState(200, 0, 200)).toBe("lapsed");
    expect(exerciseState(200, 0, 50)).toBe("partially_lapsed");
  });

  it("pending exercise is a state of its own and does not count as exercised or lapsed", () => {
    expect(exerciseState(200, 0, 0, 80)).toBe("pending_exercise");
    expect(exerciseState(200, 0, 40, 80)).toBe("pending_exercise");
    expect(exerciseState(200, 40, 0, 20)).toBe("pending_exercise");
    expect(exerciseState(200, 200, 0, 0)).toBe("exercised");
    expect(exerciseState(200, 0, 200, 0)).toBe("lapsed");

    const base = grant({
      shares: 200,
      vestingStartDate: d("2023-01-01"),
      terminationDate: d("2025-01-01"),
    });
    const pending = {
      ...base,
      pendingExerciseShares: 60,
      pendingExerciseDate: d("2026-04-01"),
      pendingExerciseNote: "form signed, payment to follow",
    };
    const held = calculateAllocation(base, FACTS, d("2026-06-01"));
    const marked = calculateAllocation(pending, FACTS, d("2026-06-01"));
    expect(marked.shares).toBe(held.shares);
    expect(marked.vestedShares).toBe(held.vestedShares);
    expect(marked.unvestedShares).toBe(held.unvestedShares);
    expect(marked.exercisedShares).toBe(0);
    expect(marked.lapsedShares).toBe(0);
    expect(marked.exerciseCost).toBe(held.exerciseCost);
    expect(marked.currentValue).toBe(held.currentValue);
    expect(marked.pendingExerciseShares).toBe(60);
    expect(held.pendingExerciseShares).toBe(0);
    expect(marked.pendingExerciseNote).toBe("form signed, payment to follow");
  });
});

describe("funding round dates", () => {
  const round = (date: unknown) => [{ name: "Seed", date, sharePrice: 1, valuation: 1 }];
  it("accepts a full date, a month, a year or null", () => {
    for (const date of ["2025-08-01", "2025-08", "2025", null]) expect(validateFactValue("funding_rounds", round(date))).toBeNull();
  });
  it("rejects malformed dates", () => {
    for (const date of ["2025-13", "Aug 2025", "2025-02-30", "", 2025]) expect(validateFactValue("funding_rounds", round(date))).not.toBeNull();
  });
  it("formats only as precisely as known", () => {
    expect(formatRoundDate("2025-08-01")).toBe("August 2025");
    expect(formatRoundDate("2025-08", "short")).toBe("Aug 2025");
    expect(formatRoundDate("2025")).toBe("2025");
    expect(formatRoundDate(null)).toBe("Date unknown");
  });
});

describe("vestedSharesAt", () => {
  it("vests the exact whole number of shares each month, never one short", () => {
    const start = parseDateOnly("2024-02-05");
    const terms = { cliffMonths: 0, totalMonths: 48, yearlyPercentages: [] };
    for (const shares of [2400, 4800, 1200, 1000, 3333, 9_999_999])
      for (let m = 0; m <= 48; m++) expect(vestedSharesAt({ shares, vestingStartDate: start }, terms, addMonthsUTC(start, m)), `${shares} at ${m} months`).toBe(Number((BigInt(shares) * BigInt(m)) / BigInt(48)));
  });
});
