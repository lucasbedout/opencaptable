// The one place that decides how a grant vests. Pure, client-safe, no company figure.
//
// Rule (product decision): a schedule is never invented. A grant vests by its own terms, or by the
// company's RECORDED default_vesting fact. When neither exists the vesting is "not recorded": no
// vested figure, no cliff, no countdown. The code never falls back to a made-up 4-year schedule.
//
// Used by the employee dashboard (lib/dashboard.ts, lib/allocations.ts), the admin grants table
// (app/api/admin/allocations) and the agent tools (get_holder, list_holders, get_cap_table,
// get_company_facts in lib/agent/tools.ts via vestingForApi / defaultVestingForApi).
import { validateVestingTerms, type CompanyFacts, type VestingTerms } from "@/lib/company-facts";
import { describeVestingTerms } from "@/lib/vesting-templates";

export type VestingSource = "grant" | "company_default";

export type EffectiveVesting =
  | { recorded: true; source: VestingSource; terms: VestingTerms }
  | { recorded: false };

/** A grant's own vesting columns (API shape). null / undefined = not set on the grant. */
export interface GrantVestingFields {
  cliffMonths?: number | null;
  vestingMonths?: number | null;
  vestingYearlyPct?: number[] | null;
}

/** DB row (allocations) to GrantVestingFields. */
export function grantVestingFromRow(row: {
  cliff_months?: number | null;
  vesting_months?: number | null;
  vesting_yearly_pct?: (number | string)[] | null;
}): GrantVestingFields {
  return {
    cliffMonths: row.cliff_months ?? null,
    vestingMonths: row.vesting_months ?? null,
    vestingYearlyPct: row.vesting_yearly_pct ? row.vesting_yearly_pct.map(Number) : null,
  };
}

/** True when the grant row carries any vesting term of its own. */
export function hasOwnVestingTerms(g: GrantVestingFields): boolean {
  return g.cliffMonths != null || g.vestingMonths != null || g.vestingYearlyPct != null;
}

/**
 * The company's recorded default vesting, or null. Null-safe: facts may be missing, or carry
 * defaultVesting null (not recorded) or a malformed value.
 */
export function recordedDefaultVesting(facts: Pick<CompanyFacts, "defaultVesting"> | null | undefined): VestingTerms | null {
  const d = facts?.defaultVesting ?? null;
  if (!d || validateVestingTerms(d) !== null) return null;
  return { cliffMonths: d.cliffMonths, totalMonths: d.totalMonths, yearlyPercentages: [...d.yearlyPercentages] };
}

/**
 * How one grant vests. Own terms first; a term the grant does not set comes from the recorded
 * company default. Length and cliff must both be known (own or default), else "not recorded".
 * The yearly split is the grant's, else the default's when it covers the same length, else linear.
 */
export function effectiveVesting(
  grant: GrantVestingFields,
  facts: Pick<CompanyFacts, "defaultVesting"> | null | undefined
): EffectiveVesting {
  const def = recordedDefaultVesting(facts);
  if (!hasOwnVestingTerms(grant)) return def ? { recorded: true, source: "company_default", terms: def } : { recorded: false };

  const ownYearly = grant.vestingYearlyPct ?? null;
  const totalMonths =
    grant.vestingMonths ?? (ownYearly && ownYearly.length > 0 ? ownYearly.length * 12 : def?.totalMonths ?? null);
  const cliffMonths = grant.cliffMonths ?? def?.cliffMonths ?? (totalMonths === 0 ? 0 : null);
  if (totalMonths == null || cliffMonths == null) return { recorded: false };

  let yearlyPercentages =
    ownYearly ?? (def && def.yearlyPercentages.length * 12 === totalMonths ? def.yearlyPercentages : []);
  let terms: VestingTerms = { cliffMonths, totalMonths, yearlyPercentages: [...yearlyPercentages] };
  if (validateVestingTerms(terms) !== null && yearlyPercentages.length > 0) {
    // A yearly table that does not fit the length vests linearly (calculateVestedPercentage does the same).
    yearlyPercentages = [];
    terms = { ...terms, yearlyPercentages };
  }
  if (validateVestingTerms(terms) !== null) return { recorded: false };
  return { recorded: true, source: "grant", terms };
}

export const VESTING_NOT_RECORDED = "Vesting not recorded";

/** Human label: "4 years, 1-year cliff, linear (company default)" or "Vesting not recorded". */
export function describeEffectiveVesting(v: EffectiveVesting): string {
  if (!v.recorded) return VESTING_NOT_RECORDED;
  return `${describeVestingTerms(v.terms)}${v.source === "company_default" ? " (company default)" : ""}`;
}

/** JSON for agents and REST: what is recorded, never a fallback. */
export type VestingApi =
  | { recorded: false; label: string }
  | ({ recorded: true; source: VestingSource; label: string } & VestingTerms);

export function vestingForApi(v: EffectiveVesting): VestingApi {
  if (!v.recorded) return { recorded: false, label: VESTING_NOT_RECORDED };
  return { recorded: true, source: v.source, label: describeEffectiveVesting(v), ...v.terms };
}

/** get_company_facts: the default vesting as recorded, or { recorded: false }. */
export function defaultVestingForApi(
  facts: Pick<CompanyFacts, "defaultVesting"> | null | undefined
): { recorded: false; label: string } | ({ recorded: true; label: string } & VestingTerms) {
  const d = recordedDefaultVesting(facts);
  return d ? { recorded: true, label: describeVestingTerms(d), ...d } : { recorded: false, label: "Default vesting not recorded" };
}

/** Admin prompt: how many active grants have no vesting at all. */
export function grantsWithoutVesting(
  grants: GrantVestingFields[],
  facts: Pick<CompanyFacts, "defaultVesting"> | null | undefined
): number {
  return grants.filter((g) => !effectiveVesting(g, facts).recorded).length;
}
