import type { CompanyFacts } from "@/lib/company-facts";
import { defaultCompanyFacts } from "@/lib/default-facts";

/**
 * Neutral facts plus a RECORDED default vesting (48 months, 12-month cliff, 25% a year). Tests
 * that need grants without own terms to vest use this: defaultCompanyFacts() has none.
 */
export function factsWithRecordedVesting(overrides: Partial<CompanyFacts> = {}): CompanyFacts {
  const f = defaultCompanyFacts();
  return {
    ...f,
    defaultVesting: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [25, 25, 25, 25] },
    ...overrides,
    provenance: {
      default_vesting: { effectiveDate: "2020-01-01", sourceDocument: "plan.pdf", createdBy: "admin:test" },
      ...(overrides.provenance ?? {}),
    },
  };
}
