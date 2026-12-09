import "server-only";
// Who may use onboarding (company import) right now. The rule itself is onboardingAccess
// (lib/auth-redirect.ts, tested); this file reads the one fact it needs from the database.
import type { CompanyContext } from "@/lib/tenant";
import type { TenantDb } from "@/lib/tenant-db";
import { onboardingAccess, type OnboardingAccess } from "@/lib/auth-redirect";

/**
 * Does the company hold applied cap-table data: an active grant or a recorded company fact?
 * Tenant-scoped head counts (no value is read). Fails closed: true on any error.
 */
export async function companyHasAppliedData(db: TenantDb): Promise<boolean> {
  try {
    const [grants, facts] = await Promise.all([
      db.from("allocations").select("id", { count: "exact", head: true }).is("cancelled_at", null),
      db.from("company_facts").select("key", { count: "exact", head: true }),
    ]);
    if (grants.error || facts.error) return true;
    return (grants.count ?? 0) > 0 || (facts.count ?? 0) > 0;
  } catch {
    return true;
  }
}

/** onboardingAccess for this caller; reads the company only when the answer depends on it. */
export async function onboardingAccessFor(ctx: CompanyContext): Promise<OnboardingAccess> {
  const base = { adminRole: ctx.adminRole, mfaRequired: ctx.mfaRequired, enrolled: ctx.mfaEnrolled };
  const pre = onboardingAccess({ ...base, companyHasData: false });
  if (pre !== "deferred") return pre;
  return onboardingAccess({ ...base, companyHasData: await companyHasAppliedData(ctx.db) });
}
