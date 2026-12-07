import "server-only";
import { redirect } from "next/navigation";
import type { Viewer } from "@/components/auth/user-menu";
import { createClient } from "@/lib/supabase/server";
import { getCompanyContext, getSessionUser, isHostedMode, type CompanyContext } from "@/lib/tenant";
import { mfaStepUpRedirect } from "@/lib/auth-redirect";

export function viewerFor(ctx: CompanyContext, extra: { mfaEnrolled?: boolean } = {}): Viewer {
  return {
    full_name: ctx.membership.full_name,
    avatar_url: (ctx.user.user_metadata?.avatar_url as string) || null,
    role: ctx.isAdmin ? "admin" : "user",
    adminRole: ctx.adminRole,
    mfaPending: ctx.mfaRequired,
    mfaEnrolled: extra.mfaEnrolled,
    companies: ctx.memberships.map((m) => ({ id: m.company_id, name: m.company.name })),
    activeCompanyId: ctx.companyId,
  };
}

/**
 * Does the signed-in user have a verified authenticator (TOTP) factor? Read server-side from the
 * session cookies, so it never waits on the browser auth lock. False on any error.
 */
export async function hasVerifiedTotp(): Promise<boolean> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error || !data) return false;
    return data.totp.some((f) => f.status === "verified");
  } catch {
    return false;
  }
}

/**
 * Active (not cancelled) grants in the caller's active company. Only for owners and admins; null
 * for everyone else. Tenant-scoped through ctx.db.
 */
export async function companyGrantCount(ctx: CompanyContext): Promise<number | null> {
  if (!ctx.adminRole) return null;
  try {
    const { count, error } = await ctx.db
      .from("allocations")
      .select("id", { count: "exact", head: true })
      .is("cancelled_at", null);
    return error ? null : (count ?? 0);
  } catch {
    return null;
  }
}

/**
 * For pages: the company context, or a redirect (login, or onboarding when hosted and companyless).
 * An owner / admin of a company that requires MFA, with an enrolled authenticator but an aal1
 * session, verifies the code first (/mfa?next=<path>), whatever the page. Not enrolled yet: no
 * redirect here (the dashboard offers the setup, /admin forces it).
 */
export async function pageContext(path: string): Promise<CompanyContext> {
  const ctx = await getCompanyContext();
  if (ctx) {
    if (ctx.mfaRequired) {
      const to = mfaStepUpRedirect(path, { mfaRequired: true, enrolled: await hasVerifiedTotp() });
      if (to) redirect(to);
    }
    return ctx;
  }
  const session = await getSessionUser();
  if (!session) redirect(`/login?next=${encodeURIComponent(path)}`);
  redirect(isHostedMode() ? "/onboarding" : "/login?error=" + encodeURIComponent("You are not a member of this company."));
}
