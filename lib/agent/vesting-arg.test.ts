import { describe, expect, it } from "vitest";
import { defaultCompanyFacts } from "@/lib/default-facts";
import type { CompanyFacts } from "@/lib/company-facts";
import { factsWithRecordedVesting } from "@/lib/test/facts-fixture";
import { VESTING_REQUIRED, defaultVestingReport, factsForAgent, resolveNewGrantVesting } from "./vesting-arg";

const notRecorded = (): CompanyFacts => defaultCompanyFacts();
const recorded = (): CompanyFacts =>
  factsWithRecordedVesting({ defaultVesting: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] } });

describe("default vesting as agents see it", () => {
  it("get_company_facts says default_vesting: not recorded, with the reason", () => {
    const f = factsForAgent(notRecorded());
    expect(f.defaultVesting).toBeNull();
    expect(f.default_vesting).toMatchObject({ recorded: false });
    expect(f.default_vesting.source).toMatch(/^not recorded: no default_vesting fact/);
  });

  it("a recorded default comes with its source", () => {
    expect(defaultVestingReport(recorded())).toMatchObject({
      recorded: true,
      cliffMonths: 12,
      totalMonths: 48,
      yearlyPercentages: [10, 20, 30, 40],
      source: { effective_date: "2020-01-01", source_document: "plan.pdf" },
    });
  });
});

describe("new grants state their vesting", () => {
  it("nothing given: error, never a silent default (even with a recorded default)", () => {
    expect(resolveNewGrantVesting({}, notRecorded())).toEqual({ error: VESTING_REQUIRED });
    expect(resolveNewGrantVesting({}, recorded())).toEqual({ error: VESTING_REQUIRED });
  });

  it("the admin form templates (lib/vesting-templates.ts ids)", () => {
    expect(resolveNewGrantVesting({ template: "standard_4y_1y_cliff" }, notRecorded())).toMatchObject({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] });
    expect(resolveNewGrantVesting({ template: "backloaded_4y_10_20_30_40" }, notRecorded())).toMatchObject({ yearlyPercentages: [10, 20, 30, 40] });
    expect(resolveNewGrantVesting({ template: "3y_1y_cliff" }, notRecorded())).toMatchObject({ cliffMonths: 12, totalMonths: 36 });
    expect(resolveNewGrantVesting({ template: "no_vesting" }, notRecorded())).toMatchObject({ cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] });
    expect(resolveNewGrantVesting({ template: "standard_4y_1y" }, notRecorded())).toMatchObject({ error: expect.stringMatching(/must be one of/) });
    expect(resolveNewGrantVesting({ template: "no_vesting", totalMonths: 12 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/not both/) });
  });

  it("custom takes the terms; no vesting can be passed as terms too (0 months, 0 cliff)", () => {
    expect(resolveNewGrantVesting({ template: "custom" }, notRecorded())).toMatchObject({ error: expect.stringMatching(/custom: pass cliff_months/) });
    expect(resolveNewGrantVesting({ template: "custom", cliffMonths: 6, totalMonths: 24 }, notRecorded())).toMatchObject({ cliffMonths: 6, totalMonths: 24 });
    expect(resolveNewGrantVesting({ cliffMonths: 0, totalMonths: 0 }, notRecorded())).toMatchObject({ totalMonths: 0, cliffMonths: 0 });
    expect(resolveNewGrantVesting({ totalMonths: 0 }, notRecorded())).toMatchObject({ totalMonths: 0, cliffMonths: 0 });
    expect(resolveNewGrantVesting({ cliffMonths: 6, totalMonths: 0 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/cannot exceed/) });
  });

  it("company_default needs a recorded default and stores a copy of it", () => {
    expect(resolveNewGrantVesting({ template: "company_default" }, notRecorded())).toMatchObject({ error: expect.stringMatching(/no recorded default/) });
    expect(resolveNewGrantVesting({ template: "company_default" }, recorded())).toMatchObject({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] });
  });

  it("explicit terms: complete, bounded (120 months), valid", () => {
    expect(resolveNewGrantVesting({ cliffMonths: 12, totalMonths: 48 }, notRecorded())).toMatchObject({ yearlyPercentages: [] });
    expect(resolveNewGrantVesting({ totalMonths: 48 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/incomplete/) });
    expect(resolveNewGrantVesting({ totalMonths: 48 }, recorded())).toMatchObject({ cliffMonths: 12, yearlyPercentages: [10, 20, 30, 40] });
    expect(resolveNewGrantVesting({ cliffMonths: 12, totalMonths: 1200 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/between 0 and 120/) });
    expect(resolveNewGrantVesting({ cliffMonths: 12, totalMonths: 132 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/between 0 and 120/) });
    expect(resolveNewGrantVesting({ cliffMonths: 24, totalMonths: 12 }, notRecorded())).toMatchObject({ error: expect.stringMatching(/cannot exceed/) });
    expect(resolveNewGrantVesting({ cliffMonths: 12, totalMonths: 36, yearlyPercentages: [10, 20, 30, 40] }, notRecorded())).toMatchObject({
      error: expect.stringMatching(/one entry per 12 months/),
    });
  });
});
