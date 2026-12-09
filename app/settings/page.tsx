import { redirect } from "next/navigation";
import { getCompanyContext, getSessionUser, membershipRows } from "@/lib/tenant";
import { invitationsPath } from "@/lib/auth-redirect";

export const dynamic = "force-dynamic";

// There is no separate settings page: company settings, members, keys and MCP tokens live in /admin.
export default async function SettingsPage() {
  const session = await getSessionUser();
  if (!session) redirect("/login?next=/settings");
  const ctx = await getCompanyContext();
  // Invitations waiting for an answer come first.
  if (ctx ? ctx.pendingInvitations > 0 : (await membershipRows(session.user.id)).invited > 0) redirect(invitationsPath("/admin"));
  if (!ctx) redirect("/onboarding");
  if (ctx.mfaRequired) redirect("/mfa?next=/admin");
  redirect(ctx.isAdmin ? "/admin" : "/dashboard");
}
