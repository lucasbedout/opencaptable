import "server-only";
import { redirect } from "next/navigation";
import type { Viewer } from "@/components/auth/user-menu";
import { getCompanyContext, getSessionUser, isHostedMode, type CompanyContext } from "@/lib/tenant";

export function viewerFor(ctx: CompanyContext): Viewer {
  return {
    full_name: ctx.membership.full_name,
    avatar_url: (ctx.user.user_metadata?.avatar_url as string) || null,
    role: ctx.isAdmin ? "admin" : "user",
    mfaPending: ctx.mfaRequired,
    companies: ctx.memberships.map((m) => ({ id: m.company_id, name: m.company.name })),
    activeCompanyId: ctx.companyId,
  };
}

/** For pages: the company context, or a redirect (login, or onboarding when hosted and companyless). */
export async function pageContext(path: string): Promise<CompanyContext> {
  const ctx = await getCompanyContext();
  if (ctx) return ctx;
  const session = await getSessionUser();
  if (!session) redirect(`/login?next=${encodeURIComponent(path)}`);
  redirect(isHostedMode() ? "/onboarding" : "/login?error=" + encodeURIComponent("You are not a member of this company."));
}
