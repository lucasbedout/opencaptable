import { redirect } from "next/navigation";
import { pageContext, viewerFor } from "@/lib/viewer.server";
import { brandFor } from "@/lib/brand.server";
import { CompanyBrandProvider } from "@/components/company-brand";
import { loadDocumentsByPerson, loadLinkTargets } from "@/lib/documents-by-person.server";
import { AdminShell } from "@/components/admin/admin-shell";
import { DocumentsClient } from "./documents-client";

export const dynamic = "force-dynamic";

export default async function AdminDocumentsPage() {
  const ctx = await pageContext("/admin/documents");
  if (!ctx.adminRole) redirect("/dashboard");
  // Same guard as /admin: admins of a company that requires MFA verify their authenticator first.
  if (ctx.mfaRequired) redirect("/mfa?next=/admin/documents");

  // Loaded here, server-side, through the company-scoped client: only this admin page's props
  // reach the browser.
  const [byPerson, targets] = await Promise.all([loadDocumentsByPerson(ctx), loadLinkTargets(ctx)]);
  return (
    <CompanyBrandProvider brand={brandFor(ctx)}>
      <AdminShell user={ctx.user} profile={viewerFor(ctx)} active="documents">
        <DocumentsClient byPerson={byPerson} targets={targets} isOwner={ctx.role === "owner"} />
      </AdminShell>
    </CompanyBrandProvider>
  );
}
