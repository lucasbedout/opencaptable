import { describe, it, expect } from "vitest";
import { calculateCombinedVestingScheduleData, calculateEquity, parseDateOnly } from "./calculations";
import { defaultCompanyFacts } from "./default-facts";
import { factsWithRecordedVesting } from "./test/facts-fixture";
import type { ApiAllocation } from "./allocations";
import { emptyStateFor, formatCompactMoney, hasOwnVestingTerms, pickScenario, toDashboardAllocations } from "./dashboard";

// A grant added by hand in the admin: no vesting terms of its own (all three columns null).
function manualRow(overrides: Partial<ApiAllocation> = {}): ApiAllocation {
  return {
    id: "a1",
    grantDate: "2024-03-01",
    vestingStartDate: "2024-03-01",
    signatureDate: null,
    shares: 1200,
    equityType: "BSA",
    strikePrice: 0,
    subscriptionPrice: 0,
    status: "signed",
    grantReference: null,
    cliffMonths: null,
    vestingMonths: null,
    vestingYearlyPct: null,
    terminationDate: null,
    cancelledAt: null,
    sourceDocument: null,
    verifiedAt: null,
    exercisedShares: 0,
    exerciseDate: null,
    exercisePrice: null,
    lapsedShares: 0,
    lapsedDate: null,
    pendingExerciseShares: 0,
    pendingExerciseDate: null,
    pendingExerciseNote: null,
    pendingExerciseAmount: 0,
    exerciseState: "outstanding",
    ...overrides,
  };
}

// A brand-new hosted company: nothing recorded in company_facts (no scenarios, no FD shares).
const FRESH = defaultCompanyFacts();
const RECORDED = factsWithRecordedVesting();
const NOW = parseDateOnly("2026-12-07");

describe("employee dashboard with a manual grant (QA blocker 1)", () => {
  it("null vesting fields + no company default: schedule not recorded, nothing assumed vested", () => {
    const allocations = toDashboardAllocations([manualRow()], FRESH);
    expect(allocations).toHaveLength(1);
    expect(allocations[0].scheduleRecorded).toBe(false);
    const calc = calculateEquity({ allocations }, FRESH, NOW);
    expect(calc.totalShares).toBe(1200);
    expect(calc.vestedShares).toBe(0);
    expect(calc.unvestedShares).toBe(1200);
    expect(calc.allocations[0].nextVestingMilestone).toBeNull();
    expect(calc.isCliffMet).toBe(false);
    expect(calc.anyScheduleRecorded).toBe(false);
    expect(calc.allSchedulesRecorded).toBe(false);
    // No fully diluted count recorded: ownership is 0, not Infinity / NaN.
    expect(calc.percentageOwnership).toBe(0);
    expect(Number.isFinite(calc.vestingPercentage)).toBe(true);
    // No chart for a schedule nobody recorded.
    expect(calculateCombinedVestingScheduleData(allocations, FRESH)).toEqual([]);
  });

  it("null vesting fields + recorded company default: the default applies (schema contract)", () => {
    const allocations = toDashboardAllocations([manualRow()], RECORDED);
    expect(allocations[0].scheduleRecorded).toBe(true);
    const calc = calculateEquity({ allocations }, RECORDED, NOW);
    // 33 full months on 12/48 with 25%/year: 25 + 25 + 9/12*25 = 68.75%
    expect(calc.vestedShares).toBe(825);
    expect(calc.anyScheduleRecorded).toBe(true);
  });

  it("own terms count as recorded even without a company default", () => {
    expect(hasOwnVestingTerms(manualRow({ vestingMonths: 36 }))).toBe(true);
    expect(toDashboardAllocations([manualRow({ vestingMonths: 36, cliffMonths: 0 })], FRESH)[0].scheduleRecorded).toBe(true);
    // A cliff alone does not say how long the grant vests: not recorded (never a made-up length).
    expect(toDashboardAllocations([manualRow({ cliffMonths: 0 })], FRESH)[0].scheduleRecorded).toBe(false);
  });

  it("exercised shares still count as vested when the schedule is unknown", () => {
    const allocations = toDashboardAllocations([manualRow({ exercisedShares: 200 })], FRESH);
    const calc = calculateEquity({ allocations }, FRESH, NOW);
    expect(calc.vestedShares).toBe(200);
    expect(calc.vestingPercentage).toBeCloseTo((200 / 1200) * 100);
  });

  it("a terminated grant with an unknown schedule forfeits nothing it cannot compute", () => {
    const allocations = toDashboardAllocations([manualRow({ terminationDate: "2025-01-01" })], FRESH);
    expect(calculateEquity({ allocations }, FRESH, NOW).totalShares).toBe(1200);
  });

  it("tolerates a malformed payload instead of throwing", () => {
    expect(toDashboardAllocations(null, FRESH)).toEqual([]);
    expect(toDashboardAllocations({ allocations: [] }, FRESH)).toEqual([]);
    expect(toDashboardAllocations([null, { id: "x" }], FRESH)).toEqual([]);
  });

  it("no projection scenario recorded: pickScenario returns null (FutureProjector crashed on scenarios[-1])", () => {
    expect(FRESH.projectionScenarios).toEqual([]);
    expect(pickScenario(FRESH.projectionScenarios, 0)).toBeNull();
    expect(pickScenario(["a", "b"], 5)).toBe("b");
    expect(pickScenario(["a", "b"], -1)).toBe("a");
  });
});

describe("formatCompactMoney (QA 15: 2.5 M shown as 3 M)", () => {
  it("keeps one decimal", () => {
    const s = formatCompactMoney(2_500_000, "fr-FR", "EUR");
    expect(s).toMatch(/2,5/);
    expect(s).not.toMatch(/^3/);
    expect(formatCompactMoney(2_500_000, "en-US", "USD")).toBe("$2.5M");
  });
  it("shows a dash when no valuation is recorded, and survives a bad currency code", () => {
    expect(formatCompactMoney(0, "fr-FR", "EUR")).toBe("-");
    expect(formatCompactMoney(2_500_000, "en-US", "NOT A CODE")).toBe("2.5M");
  });
});

describe("emptyStateFor (QA 15 and 27)", () => {
  const base = { adminRole: true, mfaPending: false, mfaEnrolled: true, companyGrantCount: 10 };
  it("owner without personal grants but with company grants sees the admin card, not 'empty'", () => {
    expect(emptyStateFor(base)).toEqual({ kind: "admin-no-personal-grant", companyGrants: 10 });
  });
  it("owner of a company with no grant sees the empty cap table card", () => {
    expect(emptyStateFor({ ...base, companyGrantCount: 0 })).toEqual({ kind: "admin-empty" });
    expect(emptyStateFor({ ...base, companyGrantCount: null })).toEqual({ kind: "admin-empty" });
  });
  it("distinguishes 'set up' from 'verify' for an aal1 owner", () => {
    expect(emptyStateFor({ ...base, mfaPending: true, mfaEnrolled: true })).toEqual({ kind: "verify-mfa" });
    expect(emptyStateFor({ ...base, mfaPending: true, mfaEnrolled: false })).toEqual({ kind: "setup-mfa" });
  });
  it("holders get the holder card whatever the company holds", () => {
    expect(emptyStateFor({ ...base, adminRole: false })).toEqual({ kind: "holder-empty" });
  });
});

describe("strike lookup on a fresh company", () => {
  it("never throws without strike tiers or with an invalid date", async () => {
    const { getStrikePrice } = await import("./calculations");
    expect(getStrikePrice(parseDateOnly("2025-01-01"), [])).toEqual({ price: 0, roundName: "Not recorded yet" });
    expect(() => getStrikePrice(new Date(NaN), FRESH.strikeTiers)).not.toThrow();
    expect(parseDateOnly(null as unknown as string).getTime()).toBeNaN();
  });
});
