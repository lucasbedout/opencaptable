import { describe, expect, it } from "vitest";
import { defaultCompanyFacts } from "@/lib/default-facts";
import type { CompanyFacts } from "@/lib/company-facts";
import { grantRow } from "@/lib/test/allocation-fixture";
import {
  VESTING_REQUIRED,
  defaultVestingReport,
  factsForAgent,
  grantVestingLabel,
  grantVestingRecorded,
  recordedDefaultVesting,
  resolveNewGrantVesting,
} from "./vesting-arg";

const notRecorded = (): CompanyFacts => defaultCompanyFacts();
const recorded = (): CompanyFacts => ({
  ...defaultCompanyFacts(),
  defaultVesting: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
  provenance: { default_vesting: { effectiveDate: "2025-01-01", sourceDocument: "BSPCE plan", createdBy: "admin:a" } },
});

describe("recorded default vs code fallback", () => {
  it("the code fallback is not a recorded default", () => {
    expect(recordedDefaultVesting(notRecorded())).toBeNull();
    expect(recordedDefaultVesting(recorded())).toEqual({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] });
    expect(recordedDefaultVesting({ defaultVesting: null as never, provenance: { default_vesting: {} as never } })).toBeNull();
  });

  it("get_company_facts says default_vesting: not recorded, with the reason", () => {
    const f = factsForAgent(notRecorded());
    expect(f.defaultVesting).toBeNull();
    expect(f.default_vesting).toMatchObject({ recorded: false, value: null, description: "not recorded" });
    expect(f.default_vesting.source).toMatch(/No default_vesting fact is recorded/);
    expect(defaultVestingReport(recorded())).toMatchObject({
      recorded: true,
      description: "4 years, 1-year cliff, 10/20/30/40%",
      source: { effective_date: "2025-01-01", source_document: "BSPCE plan" },
    });
  });

  it("a grant without terms and without a recorded default has no recorded vesting", () => {
    expect(grantVestingRecorded(grantRow(), notRecorded())).toBe(false);
    expect(grantVestingLabel(grantRow(), notRecorded())).toBe("not recorded");
    expect(grantVestingRecorded(grantRow(), recorded())).toBe(true);
    expect(grantVestingLabel(grantRow(), recorded())).toBe("4 years, 1-year cliff, 10/20/30/40% (company default)");
    expect(grantVestingRecorded(grantRow({ cliff_months: 12, vesting_months: 48 }), notRecorded())).toBe(true);
    // Length without cliff, nothing to fill it: not recorded.
    expect(grantVestingRecorded(grantRow({ vesting_months: 48 }), notRecorded())).toBe(false);
    expect(grantVestingLabel(grantRow({ cliff_months: 0, vesting_months: 0, vesting_yearly_pct: [] }), notRecorded())).toBe("No vesting (fully vested at grant)");
  });
});

describe("new grants state their vesting", () => {
  it("nothing given: error, never a silent default", () => {
    expect(resolveNewGrantVesting({}, notRecorded())).toEqual({ error: VESTING_REQUIRED });
    expect(resolveNewGrantVesting({}, recorded())).toEqual({ error: VESTING_REQUIRED });
  });

  it("templates, including the admin form ids as aliases", () => {
    expect(resolveNewGrantVesting({ template: "standard_4y_1y" }, notRecorded())).toEqual({
      cliffMonths: 12,
      totalMonths: 48,
      yearlyPercentages: [],
      description: "4 years, 1-year cliff, linear",
    });
    expect(resolveNewGrantVesting({ template: "backloaded_10_20_30_40" }, notRecorded())).toMatchObject({ yearlyPercentages: [10, 20, 30, 40] });
    expect(resolveNewGrantVesting({ template: "3y_1y" }, notRecorded())).toMatchObject({ cliffMonths: 12, totalMonths: 36 });
    expect(resolveNewGrantVesting({ template: "none" }, notRecorded())).toMatchObject({ cliffMonths: 0, totalMonths: 0, description: "No vesting (fully vested at grant)" });
    expect(resolveNewGrantVesting({ template: "standard_4y_1y_cliff" }, notRecorded())).toMatchObject({ totalMonths: 48 });
    expect(resolveNewGrantVesting({ template: "bogus" }, notRecorded())).toMatchObject({ error: expect.stringMatching(/must be one of/) });
    expect(resolveNewGrantVesting({ template: "none", totalMonths: 12 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/not both/) });
  });

  it("company_default needs a recorded default and stores a copy of it", () => {
    expect(resolveNewGrantVesting({ template: "company_default" }, notRecorded())).toMatchObject({ error: expect.stringMatching(/no recorded default/) });
    expect(resolveNewGrantVesting({ template: "company_default" }, recorded())).toMatchObject({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] });
  });

  it("explicit terms: complete, bounded, valid", () => {
    expect(resolveNewGrantVesting({ cliffMonths: 12, totalMonths: 48 }, notRecorded())).toMatchObject({ yearlyPercentages: [] });
    expect(resolveNewGrantVesting({ totalMonths: 48 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/incomplete/) });
    // A recorded default fills the missing cliff and its table fits 48 months.
    expect(resolveNewGrantVesting({ totalMonths: 48 }, recorded())).toMatchObject({ cliffMonths: 12, yearlyPercentages: [10, 20, 30, 40] });
    expect(resolveNewGrantVesting({ cliffMonths: 12, totalMonths: 1200 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/between 0 and 240/) });
    expect(resolveNewGrantVesting({ cliffMonths: 24, totalMonths: 12 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/cannot exceed/) });
    expect(resolveNewGrantVesting({ cliffMonths: 12, totalMonths: 36, yearlyPercentages: [10, 20, 30, 40] }, notRecorded())).toMatchObject({
      error: expect.stringMatching(/one entry per 12 months/),
    });
    expect(resolveNewGrantVesting({ cliffMonths: 6, totalMonths: 0 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/cannot exceed/) });
  });
});
