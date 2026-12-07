import { redirect } from "next/navigation";
import { getCompanyContext, getSessionUser } from "@/lib/tenant";

export const dynamic = "force-dynamic";

// There is no separate settings page: company settings, members, keys and MCP tokens live in /admin.
export default async function SettingsPage() {
  if (!(await getSessionUser())) redirect("/login?next=/settings");
  const ctx = await getCompanyContext();
  if (!ctx) redirect("/onboarding");
  if (ctx.mfaRequired) redirect("/mfa?next=/admin");
  redirect(ctx.isAdmin ? "/admin" : "/dashboard");
}
