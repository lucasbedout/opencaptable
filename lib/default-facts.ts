import type { CompanyFacts } from "./company-facts";

/**
 * Neutral values used only when a fact is missing from the `company_facts` table (fresh install,
 * or the database is unreachable). Company figures never live in code: an agent or an admin
 * records them in the database with a source document. Facts built from these carry
 * source: "code-fallback" and get_cap_table warns about it.
 */
export function defaultCompanyFacts(): CompanyFacts {
  return {
    sharePrice: 0,
    fmvPerShare: 0,
    valuation: 0,
    fullyDilutedShares: 0,
    esopPoolShares: 0,
    // No default vesting until the company records one: never present a code value as recorded.
    defaultVesting: null,
    strikeTiers: [{ beforeDate: null, strikePrice: 0, roundName: "Not recorded yet" }],
    fundingRounds: [],
    projectionScenarios: [],
    source: "code-fallback",
    provenance: {},
  };
}
