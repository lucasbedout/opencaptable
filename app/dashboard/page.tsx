import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getUserWithProfile } from "@/lib/supabase/server";
import { DashboardClient } from "./dashboard-client";
import { getCompanyFacts, publicFacts } from "@/lib/company-facts.server";
import { CompanyFactsProvider } from "@/components/company-facts-provider";
import { getHolderDocuments } from "@/lib/holder-documents.server";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;

  // Everything on this page (company figures included) is for logged-in team members only.
  // That includes the legacy "shared view" (?shares=&granted=), which used to render without auth.
  const { user, profile } = await getUserWithProfile();
  if (!user) {
    redirect("/login");
  }

  const facts = publicFacts(await getCompanyFacts());

  if (params.shares && params.granted) {
    return (
      <Suspense fallback={<Loading />}>
        <CompanyFactsProvider facts={facts}>
          <DashboardClient
            user={null}
            profile={null}
            urlShares={String(params.shares)}
            urlGranted={String(params.granted)}
            urlType={params.type ? String(params.type) : undefined}
          />
        </CompanyFactsProvider>
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<Loading />}>
      <CompanyFactsProvider facts={facts}>
        <DashboardClient user={user} profile={profile} documents={await getHolderDocuments(user.id)} />
      </CompanyFactsProvider>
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
