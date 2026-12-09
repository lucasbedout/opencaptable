import "server-only";
import { redirect } from "next/navigation";
import type { Viewer } from "@/components/auth/user-menu";
import { getCompanyContext, getSessionUser, isHostedMode, membershipRows, type CompanyContext } from "@/lib/tenant";
import { invitationsPath, mfaStepUpRedirect } from "@/lib/auth-redirect";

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
 * Active (not cancelled) grants in the caller's active company. Only for owners and admins with MFA
 * satisfied (a company figure: aal2 when the company requires MFA); null for everyone else.
 * Tenant-scoped through ctx.db.
 */
export async function companyGrantCount(ctx: CompanyContext): Promise<number | null> {
  if (!ctx.isAdmin) return null;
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
 * An owner / admin of a company that requires MFA, with a verified second factor but an aal1
 * session, verifies it first (/mfa?next=<path>), whatever the page, onboarding included. Not enrolled
 * yet: no redirect here (onboarding is open to them; /admin, /settings and admin APIs ask for it).
 */
export async function pageContext(path: string): Promise<CompanyContext> {
  const ctx = await getCompanyContext();
  // Invitations waiting for an answer come before anything else (accept or decline each).
  if (ctx?.pendingInvitations) redirect(invitationsPath(path));
  if (ctx) {
    if (ctx.mfaRequired) {
      const to = mfaStepUpRedirect(path, { mfaRequired: true, enrolled: ctx.mfaEnrolled });
      if (to) redirect(to);
    }
    return ctx;
  }
  const session = await getSessionUser();
  if (!session) redirect(`/login?next=${encodeURIComponent(path)}`);
  if ((await membershipRows(session.user.id)).invited > 0) redirect(invitationsPath(path));
  redirect(isHostedMode() ? "/onboarding" : "/login?error=" + encodeURIComponent("You are not a member of this company."));
}
