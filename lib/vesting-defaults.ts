import type { CompanyFacts, VestingTerms } from "@/lib/company-facts";
import { getStrikePrice, parseDateOnly } from "@/lib/calculations";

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
  companyDefault: Pick<VestingTerms, "yearlyPercentages"> | null | undefined
): number[] | undefined {
  if (explicit) return explicit;
  if (vestingMonths === null || vestingMonths === undefined) return undefined;
  // No recorded company default: store the equal split for this length so the grant is complete.
  if (!companyDefault) return defaultYearlyPercentages(vestingMonths);
  const d = companyDefault.yearlyPercentages;
  if (d.length === 0 || d.length * 12 === vestingMonths) return undefined;
  return defaultYearlyPercentages(vestingMonths);
}

/** True when the company recorded its strike tiers (not the neutral code fallback). */
export function strikeTiersConfigured(facts: Pick<CompanyFacts, "strikeTiers" | "provenance">): boolean {
  return Boolean(facts.provenance?.strike_tiers) && facts.strikeTiers.length > 0;
}

export const STRIKE_PRICE_REQUIRED = "Strike price required";

/**
 * The strike of the company's tier for a grant date, or null when the company has not recorded
 * strike tiers (or the tier price is not positive). Used to prefill the admin form and as the
 * server-side default when the strike is left empty.
 */
export function tierStrikeFor(
  grantDate: string | null | undefined,
  facts: Pick<CompanyFacts, "strikeTiers" | "provenance">
): number | null {
  if (!grantDate || !/^\d{4}-\d{2}-\d{2}$/.test(grantDate) || !strikeTiersConfigured(facts)) return null;
  const price = Number(getStrikePrice(parseDateOnly(grantDate), facts.strikeTiers).price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

/**
 * The strike to store for a grant added by hand. Every equity type (BSPCE, BSA, SO) has an exercise
 * price, so 0 is never valid. Empty or missing: the tier for the grant date when tiers are recorded,
 * else an error. Pure.
 */
export function resolveManualStrike(
  input: unknown,
  grantDate: string,
  facts: Pick<CompanyFacts, "strikeTiers" | "provenance">
): { strike: number } | { error: string } {
  const empty = input === undefined || input === null || (typeof input === "string" && input.trim() === "");
  if (empty) {
    const tier = tierStrikeFor(grantDate, facts);
    return tier === null ? { error: STRIKE_PRICE_REQUIRED } : { strike: tier };
  }
  const n = typeof input === "number" ? input : typeof input === "string" ? Number(input.trim()) : NaN;
  if (!Number.isFinite(n)) return { error: "Strike price must be a number" };
  if (n <= 0) return { error: STRIKE_PRICE_REQUIRED };
  return { strike: n };
}
