// Pure helpers for the employee dashboard (client-safe, no company figure in here).
import { apiToAllocation, type ApiAllocation } from "@/lib/allocations";
import type { Allocation } from "@/lib/calculations";
import type { CompanyFacts } from "@/lib/company-facts";
import { effectiveVesting, hasOwnVestingTerms as ownTerms } from "@/lib/vesting";

/** True when the grant row carries any vesting term of its own. */
export function hasOwnVestingTerms(a: Pick<ApiAllocation, "cliffMonths" | "vestingMonths" | "vestingYearlyPct">): boolean {
  return ownTerms(a);
}

/**
 * API rows to dashboard allocations. Each grant vests by effectiveVesting (lib/vesting.ts): its own
 * terms, else the company's RECORDED default_vesting. When neither exists the schedule is unknown:
 * the grant is shown, but no vesting is computed or charted for it (no made-up 4-year schedule).
 * Tolerates a malformed payload (non-array) by returning [].
 */
export function toDashboardAllocations(rows: unknown, facts: Pick<CompanyFacts, "defaultVesting"> | null): Allocation[] {
  if (!Array.isArray(rows)) return [];
  return (rows as ApiAllocation[])
    .filter((r) => r && typeof r === "object" && typeof r.grantDate === "string" && Number.isFinite(Number(r.shares)))
    .map((r) => {
      const v = effectiveVesting(r, facts);
      const base = apiToAllocation({ ...r, shares: Number(r.shares), strikePrice: Number(r.strikePrice) || 0 });
      return v.recorded
        ? { ...base, vesting: { ...v.terms }, scheduleRecorded: true }
        : { ...base, vesting: {}, scheduleRecorded: false };
    });
}

/** "2.5 M €" style valuation: one decimal at most, so 2.5 M never shows as 3 M. */
export function formatCompactMoney(value: number, locale: string, currency: string): string {
  if (!(value > 0)) return "-";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(value);
  } catch {
    // Unknown currency code in a company row: still show the number.
    return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
  }
}

export type EmptyState =
  /** Owner or admin, MFA still to do in this session, nothing enrolled yet. */
  | { kind: "setup-mfa" }
  /** Owner or admin, authenticator already enrolled, this session not verified yet. */
  | { kind: "verify-mfa" }
  /** Owner or admin, the company has grants but none is theirs. */
  | { kind: "admin-no-personal-grant"; companyGrants: number }
  /** Owner or admin of a company with no grant at all. */
  | { kind: "admin-empty" }
  /** Holder with no grant yet. */
  | { kind: "holder-empty" };

/**
 * What to show when the viewer has no grant of their own. Looks at the company (grant count,
 * passed by the server, tenant-scoped) and not only at the viewer's own grants.
 */
export function emptyStateFor(v: {
  adminRole: boolean;
  mfaPending: boolean;
  mfaEnrolled: boolean;
  companyGrantCount: number | null;
}): EmptyState {
  if (!v.adminRole) return { kind: "holder-empty" };
  if (v.mfaPending) return v.mfaEnrolled ? { kind: "verify-mfa" } : { kind: "setup-mfa" };
  if ((v.companyGrantCount ?? 0) > 0) return { kind: "admin-no-personal-grant", companyGrants: v.companyGrantCount! };
  return { kind: "admin-empty" };
}

/** The selected projection scenario, or null when the company has none recorded. Never throws. */
export function pickScenario<T>(scenarios: T[], index: number): T | null {
  if (scenarios.length === 0) return null;
  return scenarios[Math.max(0, Math.min(index, scenarios.length - 1))];
}
