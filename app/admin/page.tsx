import { redirect } from "next/navigation";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { pageContext, viewerFor } from "@/lib/viewer.server";
import { brandFor } from "@/lib/brand.server";
import { CompanyBrandProvider } from "@/components/company-brand";
import { AdminClient } from "./admin-client";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const ctx = await pageContext("/admin");
  if (!ctx.adminRole) redirect("/dashboard");
  // Admins of a company that requires MFA verify their authenticator before any admin screen.
  if (ctx.mfaRequired) redirect("/mfa?next=/admin");

  // Company figures are loaded here, server-side, and passed down: the client bundle holds none.
  const facts = await getCompanyFacts(ctx.companyId);
  return (
    <CompanyBrandProvider brand={brandFor(ctx)}>
      <AdminClient user={ctx.user} profile={viewerFor(ctx)} facts={facts} isOwner={ctx.role === "owner"} />
    </CompanyBrandProvider>
  );
}
