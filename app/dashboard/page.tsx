import { Suspense } from "react";
import { DashboardClient } from "./dashboard-client";
import { getCompanyFacts, publicFacts } from "@/lib/company-facts.server";
import { CompanyFactsProvider } from "@/components/company-facts-provider";
import { CompanyBrandProvider } from "@/components/company-brand";
import { getHolderDocuments } from "@/lib/holder-documents.server";
import { companyGrantCount, hasVerifiedTotp, pageContext, viewerFor } from "@/lib/viewer.server";
import { brandFor } from "@/lib/brand.server";

export const dynamic = "force-dynamic";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;

  // Everything on this page (company figures included) is for logged-in members of the active
  // company only. That includes the legacy "shared view" (?shares=&granted=).
  const ctx = await pageContext("/dashboard");
  const allFacts = await getCompanyFacts(ctx.companyId);
  const facts = publicFacts(allFacts);
  // A grant without its own terms uses the company default, but only if one was recorded.
  const defaultVestingRecorded = !!allFacts.provenance.default_vesting;
  const brand = brandFor(ctx);

  if (params.shares && params.granted) {
    return (
      <Suspense fallback={<Loading />}>
        <CompanyBrandProvider brand={brand}>
          <CompanyFactsProvider facts={facts}>
            <DashboardClient
              user={null}
              profile={null}
              urlShares={String(params.shares)}
              urlGranted={String(params.granted)}
              urlType={params.type ? String(params.type) : undefined}
              defaultVestingRecorded={defaultVestingRecorded}
            />
          </CompanyFactsProvider>
        </CompanyBrandProvider>
      </Suspense>
    );
  }

  const [documents, mfaEnrolled, grantCount] = await Promise.all([
    getHolderDocuments(ctx.companyId, ctx.user.id),
    ctx.adminRole ? hasVerifiedTotp() : Promise.resolve(false),
    companyGrantCount(ctx),
  ]);

  return (
    <Suspense fallback={<Loading />}>
      <CompanyBrandProvider brand={brand}>
        <CompanyFactsProvider facts={facts}>
          <DashboardClient
            user={ctx.user}
            profile={viewerFor(ctx, { mfaEnrolled })}
            documents={documents}
            companyGrantCount={grantCount}
            defaultVestingRecorded={defaultVestingRecorded}
          />
        </CompanyFactsProvider>
      </CompanyBrandProvider>
    </Suspense>
  );
}

function Loading() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="animate-pulse text-muted-foreground">Loading your equity...</div>
    </div>
  );
}
