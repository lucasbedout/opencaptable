"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { HelpCircle, Link as LinkIcon } from "lucide-react";
import Link from "next/link";
import type { User } from "@supabase/supabase-js";
import type { Viewer } from "@/components/auth/user-menu";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ThemeToggle } from "@/components/theme-toggle";
import { useCompanyFacts } from "@/components/company-facts-provider";
import { esopPercentage, growthMultiple } from "@/lib/company-facts";
import { apiToAllocation, type ApiAllocation } from "@/lib/allocations";
import { HeroSummary } from "@/components/hero-summary";
import { EquityBreakdown } from "@/components/equity-breakdown";
import { AllocationsList } from "@/components/allocations-list";
import { CompanyTimeline } from "@/components/company-timeline";
import { VestingProgress } from "@/components/vesting-progress";
import { FutureProjector } from "@/components/future-projector";
import { EducationSection } from "@/components/education-section";
import { UserMenu } from "@/components/auth/user-menu";
import { YourDocuments, type HolderDocument } from "@/components/your-documents";
import { BrandMark } from "@/components/brand-mark";
import { useBrand } from "@/components/company-brand";
import { calculateEquity, EquityData, generateAllocationId, getStrikePrice, parseDateOnly } from "@/lib/calculations";

interface DashboardClientProps {
  user: User | null;
  profile: Viewer | null;
  urlShares?: string;
  urlGranted?: string;
  urlType?: string;
  documents?: HolderDocument[];
}

export function DashboardClient({ user, profile, urlShares, urlGranted, urlType, documents = [] }: DashboardClientProps) {
  const brand = useBrand();
  const router = useRouter();
  const [data, setData] = useState<EquityData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFromUrl, setIsFromUrl] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const facts = useCompanyFacts();

  useEffect(() => {
    async function loadData() {
      // URL params mode (shared view)
      if (urlShares && urlGranted) {
        const shares = parseInt(urlShares, 10);
        const grantDate = /^\d{4}-\d{2}-\d{2}$/.test(urlGranted) ? parseDateOnly(urlGranted) : new Date(NaN);
        const equityType = urlType === "BSA" ? "BSA" : "BSPCE";

        if (!isNaN(shares) && shares > 0 && !isNaN(grantDate.getTime())) {
          setData({
            allocations: [{
              id: generateAllocationId(),
              grantDate,
              vestingStartDate: grantDate,
              shares,
              equityType,
              strikePrice: getStrikePrice(grantDate, facts.strikeTiers).price,
              subscriptionPrice: 0,
              status: "promised",
            }],
          });
          setIsFromUrl(true);
          setIsLoading(false);
          return;
        }
      }

      // Authenticated user - fetch from API
      if (user) {
        try {
          const response = await fetch("/api/allocations");
          if (response.ok) {
            const result = await response.json();
            if (result.allocations && result.allocations.length > 0) {
              setData({
                allocations: (result.allocations as ApiAllocation[]).map(apiToAllocation),
              });
              setIsLoading(false);
              return;
            }
          }
        } catch (error) {
          console.error("Failed to fetch allocations:", error);
        }

        // No data - show onboarding form
        setNeedsOnboarding(true);
        setIsLoading(false);
        return;
      }

      // Not authenticated, no URL params - shouldn't happen (server redirects)
      router.push("/login");
    }

    loadData();
  }, [user, urlShares, urlGranted, urlType, router, facts]);

  // Memoize the (non-trivial) equity aggregation so it only recomputes when the
  // allocation data changes, not on every render.
  const calculations = useMemo(
    () => (data && data.allocations.length > 0 ? calculateEquity(data, facts) : null),
    [data, facts]
  );

  const handleDataUpdate = async () => {
    if (user && !isFromUrl) {
      const response = await fetch("/api/allocations");
      if (response.ok) {
        const result = await response.json();
        setData({ allocations: (result.allocations as ApiAllocation[]).map(apiToAllocation) });
      }
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="animate-pulse text-muted-foreground">Loading your equity...</div>
      </div>
    );
  }

  // Show onboarding form if user has no allocations
  if (needsOnboarding) {
    return (
      <main className="min-h-screen bg-background">
        <div className="absolute top-4 right-4 flex items-center gap-2">
          <ThemeToggle />
          {user && <UserMenu user={user} profile={profile} />}
        </div>

        <div className="container mx-auto px-4 py-12 md:py-20">
          <div className="max-w-xl mx-auto">
            <motion.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              className="text-center mb-8"
            >
              <BrandMark size={48} className="rounded-lg mb-4 mx-auto" />
              <h1 className="font-display text-3xl font-semibold text-foreground mb-2">
                Welcome to {brand.companyShortName} Equity
              </h1>
              <p className="text-sm text-muted-foreground">
                Let&apos;s set up your equity dashboard
              </p>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 }}
              className="grid grid-cols-3 gap-3 mb-6"
            >
              <div className="rounded-lg bg-card/50 p-3 text-center border border-border/50">
                <p className="text-xl font-semibold text-primary">
                  {facts.valuation > 0
                    ? new Intl.NumberFormat(brand.locale, { style: "currency", currency: brand.currency, notation: "compact", maximumFractionDigits: 0 }).format(facts.valuation)
                    : "-"}
                </p>
                <p className="text-xs text-muted-foreground">Last Round Valuation</p>
              </div>
              <div className="rounded-lg bg-card/50 p-3 text-center border border-border/50">
                <p className="text-xl font-semibold text-primary">{facts.fullyDilutedShares > 0 ? `${esopPercentage(facts).toFixed(1)}%` : "-"}</p>
                <p className="text-xs text-muted-foreground">ESOP Pool</p>
              </div>
              <div className="rounded-lg bg-card/50 p-3 text-center border border-border/50">
                <p className="text-xl font-semibold text-primary">{growthMultiple(facts) != null ? `${growthMultiple(facts)!.toFixed(1)}x` : "-"}</p>
                <p className="text-xs text-muted-foreground">Growth Since First Round</p>
              </div>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 }}
            >
              <Card>
                {profile?.role === "admin" || profile?.mfaPending ? (
                  <>
                    <CardHeader className="text-center pb-2">
                      <CardTitle>Your cap table is empty</CardTitle>
                      <CardDescription>
                        {profile?.mfaPending
                          ? "You own this company. Set up your authenticator first, then import your cap table or add people by hand."
                          : "Import a spreadsheet or grant letters, or add people by hand in the admin."}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-2 sm:flex-row sm:justify-center">
                      {profile?.mfaPending ? (
                        <Link href="/mfa?next=/onboarding">
                          <Button className="w-full">Set up authenticator</Button>
                        </Link>
                      ) : (
                        <>
                          <Link href="/onboarding/import">
                            <Button className="w-full">Import cap table</Button>
                          </Link>
                          <Link href="/admin">
                            <Button variant="outline" className="w-full">Open admin</Button>
                          </Link>
                        </>
                      )}
                    </CardContent>
                  </>
                ) : (
                <>
                <CardHeader className="text-center pb-2">
                  <CardTitle>No grants recorded yet</CardTitle>
                  <CardDescription>
                    Grants are added by the {brand.companyShortName} team from your signed documents. If you have signed one,
                    reach out to the founders and it will show up here.
                  </CardDescription>
                </CardHeader>
                <CardContent />
                </>
                )}
              </Card>
            </motion.div>

            <motion.p
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.4 }}
              className="text-center text-xs text-muted-foreground mt-6"
            >
              Numbers come from your signed documents.
            </motion.p>
          </div>
        </div>
      </main>
    );
  }

  if (!data || !calculations) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="animate-pulse text-muted-foreground">Loading your equity...</div>
      </div>
    );
  }

  const primaryEquityType = data.allocations[0]?.equityType || "BSPCE";

  const legacyData = {
    joinDate: calculations.firstJoinDate,
    totalShares: calculations.totalShares,
    equityType: primaryEquityType,
  };

  return (
    <main className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 bg-background/80 backdrop-blur-lg border-b border-border/50">
        <div className="container mx-auto px-4 py-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <BrandMark size={28} />
              <div>
                <h1 className="text-sm font-medium text-foreground">{brand.companyShortName} Equity</h1>
                <p className="text-xs text-muted-foreground">{brand.companyName}</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <ThemeToggle />
              <Link href={brand.helpUrl}>
                <Button variant="ghost" size="sm">
                  <HelpCircle className="h-3.5 w-3.5 mr-1.5" />
                  Help
                </Button>
              </Link>
              {isFromUrl ? (
                <div className="flex items-center gap-2 ml-2 px-2 py-1 rounded-md bg-primary/10 text-primary text-xs">
                  <LinkIcon className="h-3 w-3" />
                  <span>Shared View</span>
                </div>
              ) : (
                user && <UserMenu user={user} profile={profile} />
              )}
            </div>
          </div>
        </div>
      </header>

      <div className="container mx-auto px-4 py-6">
        <div className="space-y-6">
          <HeroSummary calculations={calculations} totalShares={calculations.totalShares} />

          <div className="grid gap-6 lg:grid-cols-2">
            <EquityBreakdown data={legacyData} calculations={calculations} />
            <CompanyTimeline totalShares={calculations.totalShares} />
          </div>

          {!isFromUrl && (
            <AllocationsList allocations={calculations.allocations} onUpdate={handleDataUpdate} />
          )}

          {!isFromUrl && <YourDocuments documents={documents} />}

          <VestingProgress allocations={data.allocations} monthsEmployed={calculations.monthsEmployed} />

          <FutureProjector
            totalShares={calculations.totalShares}
            exerciseCost={calculations.exerciseCost}
          />

          <EducationSection equityType={primaryEquityType} />
        </div>

        <motion.footer
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1 }}
          className="mt-12 pb-6 text-center"
        >
          <p className="text-xs text-muted-foreground">
            {isFromUrl
              ? "This is a personalized equity view - Data is not stored"
              : "Numbers come from your signed documents"}{" "}
            - Built for the {brand.companyShortName} team
          </p>
        </motion.footer>
      </div>
    </main>
  );
}
