"use client";

// The signed-in person's own equity page. Admins see the company overview above it.
import type { User } from "@supabase/supabase-js";
import { Download } from "lucide-react";
import type { Viewer } from "@/components/auth/user-menu";
import { CompanyOverviewSection } from "@/components/company-overview";
import { DashboardHeader } from "@/components/dashboard-header";
import { DocumentLink, EquitySummary, GrantsList, OtherHoldings, VestedCurve } from "@/components/holder-equity";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useBrand } from "@/components/company-brand";
import { formatTimestamp } from "@/lib/date-only";
import type { HolderDocument } from "@/components/your-documents";
import type { CompanyOverview } from "@/lib/register/overview";
import type { OwnEquity } from "@/lib/register/holder-equity.server";

export function MyEquity({
  user,
  profile,
  own,
  documents,
  overview,
  setupCard,
}: {
  user: User;
  profile: Viewer;
  own: OwnEquity;
  /** Documents linked to the person's profile or portal grants; signed grant documents are inside each grant. */
  documents: HolderDocument[];
  overview: CompanyOverview | null;
  setupCard: React.ReactNode;
}) {
  const { locale } = useBrand();
  const { equity, accountId } = own;
  const inGrants = new Set(equity.grants.flatMap((g) => g.documents.map((d) => d.id)));
  const other = documents.filter((d) => !inGrants.has(d.id));
  return (
    <main className="min-h-screen bg-background">
      <DashboardHeader user={user} profile={profile} isFromUrl={false} />
      <div className="container mx-auto px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-6">
          {setupCard}
          {overview && <CompanyOverviewSection overview={overview} />}
          <section className="space-y-4" aria-labelledby="my-equity-title">
            <div className="flex items-center justify-between gap-3">
              <h2 id="my-equity-title" className="text-lg font-semibold tracking-tight">
                My equity
              </h2>
              <a href={`/api/register/me/statement?format=pdf&date=${equity.today}&account=${accountId}`} className={buttonVariants({ variant: "outline" })}>
                <Download className="mr-1.5 h-3.5 w-3.5" />
                Statement
              </a>
            </div>
            <EquitySummary equity={equity} />
            <VestedCurve equity={equity} />
            <GrantsList equity={equity} />
            <OtherHoldings equity={equity} />
            {other.length > 0 && (
              <Card className="p-5">
                <h2 className="mb-2 text-sm font-medium tracking-tight">{inGrants.size > 0 ? "Other documents" : "Documents"}</h2>
                {other.map((d) => (
                  <DocumentLink key={d.id} id={d.id} title={d.title} note={formatTimestamp(d.created_at, locale)} />
                ))}
              </Card>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
