import { Suspense } from "react";
import { DashboardClient } from "./dashboard-client";
import { getCompanyFacts, publicFacts } from "@/lib/company-facts.server";
import { CompanyFactsProvider } from "@/components/company-facts-provider";
import { CompanyBrandProvider } from "@/components/company-brand";
import { getHolderDocuments } from "@/lib/holder-documents.server";
import { companyGrantCount, pageContext, viewerFor } from "@/lib/viewer.server";
import { onboardingAccessFor } from "@/lib/onboarding.server";
import { brandFor } from "@/lib/brand.server";
import { MyEquity } from "@/components/my-equity";
import { loadOwnEquity } from "@/lib/register/holder-equity.server";
import { loadCompanyOverview } from "@/lib/register/overview.server";
import { setupChecklistFor } from "@/lib/setup/state.server";
import { SetupChecklistCard } from "@/components/setup/setup-checklist";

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
            />
          </CompanyFactsProvider>
        </CompanyBrandProvider>
      </Suspense>
    );
  }

  // Company figures (the grant count) are for owners / admins with MFA satisfied only. An owner who
  // has not enrolled a second factor yet may still import drafts while the company is empty.
  // The company overview is whole-company data: computed here, for admins with the second factor
  // done (ctx.isAdmin) only; null for everyone else.
  // The setup checklist (owners / admins, hosted): step facts and the founder's own draft count only.
  const [documents, grantCount, access, overview, setup, own] = await Promise.all([
    getHolderDocuments(ctx.companyId, ctx.user.id),
    companyGrantCount(ctx),
    ctx.mfaRequired ? onboardingAccessFor(ctx) : Promise.resolve(null),
    ctx.isAdmin ? loadCompanyOverview(ctx) : Promise.resolve(null),
    setupChecklistFor(ctx),
    // The person's own register account only; null when their equity is not (all) in the register.
    loadOwnEquity(ctx),
  ]);
  const setupCard = setup ? (
    <SetupChecklistCard key="setup" companyId={ctx.companyId} companyName={ctx.company.short_name} checklist={setup.checklist} sampleDrafts={setup.sampleDrafts} />
  ) : null;

  if (own) {
    return (
      <CompanyBrandProvider brand={brand}>
        <MyEquity user={ctx.user} profile={viewerFor(ctx, { mfaEnrolled: ctx.mfaEnrolled })} own={own} documents={documents} overview={overview} setupCard={setupCard} />
      </CompanyBrandProvider>
    );
  }

  return (
    <Suspense fallback={<Loading />}>
      <CompanyBrandProvider brand={brand}>
        <CompanyFactsProvider facts={facts}>
          <DashboardClient
            user={ctx.user}
            profile={viewerFor(ctx, { mfaEnrolled: ctx.mfaEnrolled })}
            documents={documents}
            companyGrantCount={grantCount}
            importOpen={access === "deferred"}
            overview={overview}
            setupCard={setupCard}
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
