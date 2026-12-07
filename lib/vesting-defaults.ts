import type { CompanyFacts, VestingTerms } from "@/lib/company-facts";

// Defaults derived from a grant's own terms. Pure, client-safe (no figures), unit-tested.

/**
 * Equal yearly split for a vesting length, in the shape validateVestingTerms accepts:
 * one entry per 12 months, summing to exactly 100 (2 decimals, the remainder on the last year).
 * A length that is not a whole number of years gets [] (linear vesting): the validator
 * only accepts a yearly table when it covers totalMonths exactly.
 */
export function defaultYearlyPercentages(vestingMonths: number): number[] {
  if (!Number.isInteger(vestingMonths) || vestingMonths <= 0 || vestingMonths % 12 !== 0) return [];
  const years = vestingMonths / 12;
  const each = Math.floor((100 / years) * 100) / 100;
  const out = Array.from({ length: years }, () => each);
  out[years - 1] = Math.round((100 - each * (years - 1)) * 100) / 100;
  return out;
}

/**
 * Yearly percentages to store for a grant, or undefined to keep the company default.
 * An explicit table wins. A vesting length the company default does not cover (a 24-month BSA
 * when the default is 4 x 25%) gets the equal split for that length instead of failing.
 */
export function yearlyPercentagesFor(
  vestingMonths: number | null | undefined,
  explicit: number[] | null | undefined,
  companyDefault: Pick<VestingTerms, "yearlyPercentages">
): number[] | undefined {
  if (explicit) return explicit;
  if (vestingMonths === null || vestingMonths === undefined) return undefined;
  const d = companyDefault.yearlyPercentages;
  if (d.length === 0 || d.length * 12 === vestingMonths) return undefined;
  return defaultYearlyPercentages(vestingMonths);
}

/** True when the company recorded its strike tiers (not the neutral code fallback). */
export function strikeTiersConfigured(facts: Pick<CompanyFacts, "strikeTiers" | "provenance">): boolean {
  return Boolean(facts.provenance?.strike_tiers) && facts.strikeTiers.length > 0;
}
