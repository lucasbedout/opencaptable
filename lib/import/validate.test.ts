import { describe, expect, it } from "vitest";
import { resolveTerms, vestedSharesAt, parseDateOnly } from "@/lib/calculations";
import { validateVestingTerms, type CompanyFacts } from "@/lib/company-facts";
import { defaultCompanyFacts } from "@/lib/default-facts";
import { factsWithRecordedVesting } from "@/lib/test/facts-fixture";
import { guessMapping, normalizeRow, type ImportField, type ImportRow } from "./columns";
import { STRIKE_REQUIRED, STRIKE_ZERO, duplicateProblems, grantArgsForRow, pendingDuplicateProblems } from "./validate";

const DOC = { id: "11111111-1111-4111-8111-111111111111", file_name: "captable.csv" };
const HEADERS = ["Name", "Email", "Shares", "Type", "Grant date", "Strike", "Vesting (months)", "Cliff", "Vesting schedule", "Subscription price"];

function row(line: number, cells: unknown[], defaultType: "BSPCE" | "BSA" | "SO" | null = null): ImportRow {
  const m = guessMapping(HEADERS);
  return normalizeRow(line, (f: ImportField) => (m[f] >= 0 ? cells[m[f]] : undefined), { equityType: defaultType });
}

function withTiers(): CompanyFacts {
  const f = factsWithRecordedVesting();
  return {
    ...f,
    strikeTiers: [
      { beforeDate: "2025-06-01", strikePrice: 0.5, roundName: "Seed" },
      { beforeDate: null, strikePrice: 1.2, roundName: "Series A" },
    ],
    provenance: { ...f.provenance, strike_tiers: { effectiveDate: "2025-01-01", sourceDocument: "board", createdBy: "admin:test" } },
  };
}

/** The terms import_grant will validate and store for these args (same resolution as grantFromArgs). */
function termsOf(args: Record<string, unknown>, facts: CompanyFacts) {
  return resolveTerms(
    {
      ...(args.cliff_months !== undefined ? { cliffMonths: args.cliff_months as number } : {}),
      ...(args.vesting_months !== undefined ? { totalMonths: args.vesting_months as number } : {}),
      ...(args.vesting_yearly_pct !== undefined ? { yearlyPercentages: args.vesting_yearly_pct as number[] } : {}),
    },
    facts.defaultVesting
  );
}

describe("grantArgsForRow: what the preview promises is what gets drafted", () => {
  it("a 24-month BSA is valid: yearly percentages follow the length, not the 4 x 25% default (QA #3)", () => {
    const facts = withTiers();
    const r = row(5, ["Bob", "bob@acme.test", 1000, "BSA", "2025-03-01", 0.5, 24, 0, "", 0.1]);
    expect(r.problems).toEqual([]);
    const { args, problems } = grantArgsForRow(r, facts, DOC);
    expect(problems).toEqual([]);
    expect(args.vesting_months).toBe(24);
    expect(args.vesting_yearly_pct).toEqual([50, 50]);
    expect(args.subscription_price).toBe(0.1);
    expect(validateVestingTerms(termsOf(args, facts))).toBeNull();
  });

  it("the old default would have failed exactly like production", () => {
    const facts = withTiers();
    expect(validateVestingTerms(resolveTerms({ totalMonths: 24 }, facts.defaultVesting))).toMatch(/one entry per 12 months/);
  });

  it("a vesting length that is not whole years falls back to linear and stays valid", () => {
    const { args, problems } = grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-03-01", 1, 30, 6, ""]), withTiers(), DOC);
    expect(problems).toEqual([]);
    expect(args.vesting_yearly_pct).toEqual([]);
  });

  it("a cliff longer than the vesting is reported in the preview, not lost at draft time", () => {
    const { problems } = grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-03-01", 1, 12, 24, ""]), withTiers(), DOC);
    expect(problems.join()).toMatch(/cliff_months \(24\) cannot exceed vesting_months \(12\)/);
  });

  it("a schedule that does not match the vesting length is a problem", () => {
    const { problems } = grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-03-01", 1, 36, 12, "10/20/30/40"]), withTiers(), DOC);
    expect(problems.join()).toMatch(/one entry per 12 months/);
  });

  it("a schedule alone sets the vesting length (one year per entry)", () => {
    const { args, problems } = grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-03-01", 1, "", 12, "20/30/50"]), withTiers(), DOC);
    expect(problems).toEqual([]);
    expect(args.vesting_months).toBe(36);
    expect(args.vesting_yearly_pct).toEqual([20, 30, 50]);
  });
});

describe("back-loaded vesting survives the import (QA #4)", () => {
  // 3,000 options, 48 months, 12-month cliff, 10/20/30/40: at the 1-year cliff 10% has vested.
  // Linear (the bug) shows 750; back-loaded is 300.
  const cells = (schedule: string) => ["Alice", "alice@acme.test", 3000, "BSPCE", "2025-01-01", 0.5, 48, 12, schedule];
  const at = parseDateOnly("2026-01-01");
  const vested = (schedule: string) => {
    const facts = withTiers();
    const { args, problems } = grantArgsForRow(row(3, cells(schedule)), facts, DOC);
    expect(problems).toEqual([]);
    const terms = termsOf(args, facts);
    expect(validateVestingTerms(terms)).toBeNull();
    return { args, shares: vestedSharesAt({ shares: 3000, vestingStartDate: parseDateOnly("2025-01-01"), terminationDate: null, lapsedShares: 0 }, terms, at) };
  };

  for (const schedule of ["10/20/30/40", "10,20,30,40", "10%-20%-30%-40%", "10% / 20% / 30% / 40%", "back-loaded", "Back loaded"]) {
    it(`"${schedule}" -> [10,20,30,40], 300 vested, not 750`, () => {
      const { args, shares } = vested(schedule);
      expect(args.vesting_yearly_pct).toEqual([10, 20, 30, 40]);
      expect(shares).toBe(300);
    });
  }

  it("with no schedule column the company default applies (linear 25%/year): 750", () => {
    const { args, shares } = vested("");
    expect(args.vesting_yearly_pct).toBeUndefined();
    expect(shares).toBe(750);
  });

  it('"linear" stores [] explicitly', () => {
    const { args, shares } = vested("linear");
    expect(args.vesting_yearly_pct).toEqual([]);
    expect(shares).toBe(750);
  });
});

describe("strike price (QA #19, #33)", () => {
  it("a missing strike takes the company's tier for the grant date", () => {
    const facts = withTiers();
    expect(grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-03-01", "", "", "", ""]), facts, DOC).args.strike_price).toBe(0.5);
    expect(grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-09-01", "", "", "", ""]), facts, DOC).args.strike_price).toBe(1.2);
  });

  it("a missing strike with no tiers set is an error, never 0", () => {
    const r = grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-03-01", "", "", "", ""]), defaultCompanyFacts(), DOC);
    expect(r.problems).toContain(STRIKE_REQUIRED);
    expect(r.args.strike_price).toBeNull();
  });

  it("a strike from the file is kept as is, with or without tiers", () => {
    expect(grantArgsForRow(row(2, ["A", "a@acme.test", 10, "BSPCE", "2025-03-01", "0,75", 48, 12, ""]), defaultCompanyFacts(), DOC)).toMatchObject({
      problems: [],
      args: { strike_price: 0.75 },
    });
  });
});

describe("duplicateProblems (QA #18)", () => {
  const r1 = row(2, ["Alice", "alice@acme.test", 1000, "BSPCE", "2025-01-01", 1, "", "", ""]);
  const r2 = row(3, ["Alice", "ALICE@acme.test", 1000, "BSPCE", "2025-01-01", 1, "", "", ""]);
  const r3 = row(4, ["Alice", "alice@acme.test", 1000, "BSPCE", "2025-06-01", 1, "", "", ""]);
  const r4 = row(5, ["Alice", "alice@acme.test", 1000, "BSA", "2025-01-01", 1, "", "", ""]);
  const r5 = row(6, ["Bob", "bob@acme.test", 500, "SO", "2024-01-01", 1, "", "", ""]);

  it("flags a repeat of an earlier row of the file, keeping the first", () => {
    const d = duplicateProblems([r1, r2, r3, r4, r5], []);
    expect(d.has(2)).toBe(false);
    expect(d.get(3)).toMatch(/duplicate of line 2/);
    expect(d.get(4)).toMatch(/same holder, type and quantity as line 2/);
    expect(d.has(5)).toBe(false);
    expect(d.has(6)).toBe(false);
  });

  it("flags a row matching an active grant of the company", () => {
    const d = duplicateProblems([r5], [{ email: "Bob@acme.test", equity_type: "SO", shares: 500, grant_date: "2024-01-01" }]);
    expect(d.get(6)).toMatch(/already has an active grant of 500 SO/);
  });
});

describe("strike 0 (QA round 2, #19 / #43)", () => {
  it("a strike of 0 in the file is a problem: import_grant would refuse it", () => {
    const r = row(2, ["Alice", "alice@acme.test", 1000, "BSPCE", "2025-01-01", 0, "", "", ""]);
    const { problems } = grantArgsForRow(r, defaultCompanyFacts(), { id: "d", file_name: "f.csv" });
    expect(problems).toContain(STRIKE_ZERO);
  });
});

describe("pendingDuplicateProblems (R2-3)", () => {
  const row = (line: number, email: string, shares: number, grant_date = "2025-01-01") =>
    normalizeRow(line, (f) => ({ email, full_name: "X", shares, equity_type: "BSPCE", grant_date, strike_price: 1 } as Record<string, unknown>)[f], { equityType: null });

  it("flags exact pending grants and same-file grants, nothing else", () => {
    const m = pendingDuplicateProblems(
      [row(2, "a@x.test", 100), row(3, "b@x.test", 100, "2025-02-01"), row(4, "c@x.test", 100), row(5, "a@x.test", 101)],
      [
        { email: "A@x.test", equity_type: "BSPCE", shares: 100, grant_date: "2025-01-01", sameFile: false },
        { email: "b@x.test", equity_type: "BSPCE", shares: 100, grant_date: "2024-12-31", sameFile: true },
        { email: "c@x.test", equity_type: "BSA", shares: 100, grant_date: "2025-01-01", sameFile: true },
      ]
    );
    expect(m.get(2)).toMatch(/^already drafted: the same grant/);
    expect(m.get(3)).toMatch(/^already drafted: this file was imported before/);
    expect(m.has(4)).toBe(false);
    expect(m.has(5)).toBe(false);
  });
});

// R2-5: the spreadsheet import follows the same BSA rule as import_grant (no silent 0).
import { describe as describeBsa, expect as expectBsa, it as itBsa } from "vitest";
import { bsaSubscriptionRule } from "@/lib/validation";
describeBsa("BSA subscription price in the import (R2-5)", () => {
  itBsa("a BSA row without a subscription price is a problem, not a silent 0", () => {
    expectBsa(bsaSubscriptionRule("BSA", null)).toHaveProperty("error");
  });
  itBsa("an explicit 0 is accepted for a BSA", () => {
    expectBsa(bsaSubscriptionRule("BSA", 0)).toEqual({ value: 0 });
  });
  itBsa("validate.ts applies the rule (no `?? 0` fallback left)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/import/validate.ts", "utf8");
    expectBsa(src).toContain("bsaSubscriptionRule(row.equity_type, row.subscription_price)");
    expectBsa(src).not.toContain("row.subscription_price ?? 0");
  });
});

// Rows without vesting columns: the admin's choice in the preview (Jeremy: choose, template preselected).
import { describe as describeVc, expect as expectVc, it as itVc } from "vitest";
import { grantArgsForRow as argsVc, importVestingChoice } from "./validate";
describeVc("vesting choice for rows without vesting columns", () => {
  const facts = defaultCompanyFacts();
  const doc = { id: "00000000-0000-0000-0000-000000000001", file_name: "cap.csv" };
  const bare = row(2, ["Ana", "ana@acme.test", 1000, "BSPCE", "2025-01-15", 0.5, "", "", ""]);
  itVc("no choice and no recorded default: a problem, nothing invented", () => {
    const r = argsVc(bare, facts, doc);
    expectVc(r.problems.join(" ")).toMatch(/choose a vesting template/);
    expectVc(r.args.vesting_template).toBeUndefined();
  });
  itVc("the chosen template is drafted explicitly", () => {
    const r = argsVc(bare, facts, doc, { vestingTemplate: "standard_4y_1y_cliff" });
    expectVc(r.problems).toEqual([]);
    expectVc(r.args.vesting_template).toBe("standard_4y_1y_cliff");
  });
  itVc("company_default without a recorded default is refused", () => {
    const r = argsVc(bare, facts, doc, { vestingTemplate: "company_default" });
    expectVc(r.problems.join(" ")).toMatch(/no recorded default vesting/);
  });
  itVc("custom and unknown ids are not import choices", () => {
    expectVc(importVestingChoice("custom")).toBeNull();
    expectVc(importVestingChoice("whatever")).toBeNull();
    expectVc(importVestingChoice("no_vesting")).toBe("no_vesting");
  });
  itVc("a row with its own vesting columns ignores the choice", () => {
    const own = row(3, ["Bo", "bo@acme.test", 1000, "BSPCE", "2025-01-15", 0.5, 36, 12, ""]);
    const r = argsVc(own, facts, doc, { vestingTemplate: "no_vesting" });
    expectVc(r.args.vesting_template).toBeUndefined();
    expectVc(r.args.vesting_months).toBe(36);
  });
});
