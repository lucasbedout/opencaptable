"use client";

import { RegisterHoldings } from "@/components/register-holdings";
import { CompanyOverviewSection } from "@/components/company-overview";
import type { CompanyOverview } from "@/lib/register/overview";
import { useState, useEffect, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { HelpCircle, Link as LinkIcon, Info } from "lucide-react";
import Link from "next/link";
import type { User } from "@supabase/supabase-js";
import type { Viewer } from "@/components/auth/user-menu";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ThemeToggle } from "@/components/theme-toggle";
import { useCompanyFacts } from "@/components/company-facts-provider";
import { esopPercentage, growthMultiple } from "@/lib/company-facts";
import { emptyStateFor, formatCompactMoney, toDashboardAllocations } from "@/lib/dashboard";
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
  /** Owners/admins with MFA satisfied only: active grants in the whole company (server-side, tenant-scoped). */
  companyGrantCount?: number | null;
  /** Owner/admin with no second factor yet, company still empty: the import (drafts only) is open. */
  importOpen?: boolean;
  /** Admins with the second factor done, when the company has a register: computed on the server. */
  overview?: CompanyOverview | null;
}

/** Give up on /api/allocations after this long and show an error with a retry, never an endless spinner. */
const LOAD_TIMEOUT_MS = 15_000;

async function fetchAllocations(): Promise<unknown[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOAD_TIMEOUT_MS);
  try {
    const response = await fetch("/api/allocations", { signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new Error(`Could not load your grants (${response.status}).`);
    const result = await response.json();
    return Array.isArray(result?.allocations) ? result.allocations : [];
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw new Error("Loading your grants took too long.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function DashboardClient({
  user,
  profile,
  urlShares,
  urlGranted,
  urlType,
  documents = [],
  companyGrantCount = null,
  importOpen = false,
  overview = null,
}: DashboardClientProps) {
  const brand = useBrand();
  const router = useRouter();
  const [data, setData] = useState<EquityData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFromUrl, setIsFromUrl] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const facts = useCompanyFacts();
  const retry = useCallback(() => {
    setLoadError(null);
    setIsLoading(true);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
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
              // No terms of its own: vests by the company's recorded default, else "not recorded".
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
          const allocations = toDashboardAllocations(await fetchAllocations(), facts);
          if (cancelled) return;
          if (allocations.length > 0) {
            setData({ allocations });
            setNeedsOnboarding(false);
          } else {
            // No grant of their own: empty state (admins see the company's grants count there).
            setNeedsOnboarding(true);
          }
        } catch (error) {
          // A failed load is an error with a retry, not "no grants".
          console.error("Failed to fetch allocations:", error);
          if (!cancelled) setLoadError(error instanceof Error ? error.message : "Could not load your grants.");
        }
        if (!cancelled) setIsLoading(false);
        return;
      }

      // Not authenticated, no URL params - shouldn't happen (server redirects)
      router.push("/login");
    }

    loadData();
    return () => {
      cancelled = true;
    };
  }, [user, urlShares, urlGranted, urlType, router, facts, attempt]);

  // Memoize the (non-trivial) equity aggregation so it only recomputes when the
  // allocation data changes, not on every render.
  const calculations = useMemo(
    () => (data && data.allocations.length > 0 ? calculateEquity(data, facts) : null),
    [data, facts]
  );

  const handleDataUpdate = async () => {
    if (user && !isFromUrl) {
      try {
        const allocations = toDashboardAllocations(await fetchAllocations(), facts);
        if (allocations.length > 0) setData({ allocations });
      } catch (error) {
        console.error("Failed to refresh allocations:", error);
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

  if (loadError) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="w-full max-w-sm">
          <CardHeader className="text-center">
            <CardTitle>We could not load your equity</CardTitle>
            <CardDescription>{loadError} Your data is safe. Try again in a moment.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Button onClick={retry}>Try again</Button>
            <a href="/logout" className="text-center text-sm text-muted-foreground hover:underline">
              Sign out
            </a>
          </CardContent>
        </Card>
      </main>
    );
  }

  const emptyState = emptyStateFor({
    adminRole: !!(profile?.adminRole || profile?.role === "admin" || profile?.mfaPending),
    mfaPending: !!profile?.mfaPending,
    mfaEnrolled: !!profile?.mfaEnrolled,
    companyGrantCount,
  });

  // An admin with no grant of their own, in a company that has a register: the company overview
  // takes the place of the empty state.
  if (needsOnboarding && overview) {
    return (
      <main className="min-h-screen bg-background">
        <DashboardHeader user={user} profile={profile} isFromUrl={false} />
        <div className="container mx-auto px-4 py-6">
          <div className="mx-auto max-w-3xl">
            <CompanyOverviewSection overview={overview} />
          </div>
        </div>
      </main>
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
                  {formatCompactMoney(facts.valuation, brand.locale, brand.currency)}
                </p>
                <p className="text-xs text-muted-foreground">Last Round Valuation</p>
              </div>
              <div className="rounded-lg bg-card/50 p-3 text-center border border-border/50">
                <p className="text-xl font-semibold text-primary">{facts.fullyDilutedShares > 0 && facts.esopPoolShares > 0 ? `${esopPercentage(facts).toFixed(1)}%` : "-"}</p>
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
                {emptyState.kind === "holder-empty" ? (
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
                ) : emptyState.kind === "setup-mfa" || emptyState.kind === "verify-mfa" ? (
                  <>
                    <CardHeader className="text-center pb-2">
                      <CardTitle>{emptyState.kind === "verify-mfa" ? "Verify it's you" : importOpen ? "Import your cap table" : "Secure your admin access"}</CardTitle>
                      <CardDescription>
                        {emptyState.kind === "verify-mfa"
                          ? "Use your passkey or the code from your authenticator app to manage the cap table."
                          : importOpen
                            ? "Upload a spreadsheet or grant letters: every row becomes a draft. Add a second factor to apply them."
                            : "Add a second factor to apply your drafts and open the admin. It protects your cap table."}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-2 sm:flex-row sm:justify-center">
                      {importOpen && (
                        <Link href="/onboarding/import">
                          <Button className="w-full">Import your cap table</Button>
                        </Link>
                      )}
                      <Link href="/mfa?next=%2Fadmin">
                        <Button className="w-full" variant={importOpen ? "outline" : "default"}>
                          {emptyState.kind === "verify-mfa" ? "Verify it's you" : "Add a second factor"}
                        </Button>
                      </Link>
                    </CardContent>
                  </>
                ) : emptyState.kind === "admin-no-personal-grant" ? (
                  <>
                    <CardHeader className="text-center pb-2">
                      <CardTitle>You have no personal grant</CardTitle>
                      <CardDescription>
                        Open the admin to manage the {emptyState.companyGrants} grant{emptyState.companyGrants === 1 ? "" : "s"} of{" "}
                        {brand.companyShortName}.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-2 sm:flex-row sm:justify-center">
                      <Link href="/admin">
                        <Button className="w-full">Open admin</Button>
                      </Link>
                    </CardContent>
                  </>
                ) : (
                  <>
                    <CardHeader className="text-center pb-2">
                      <CardTitle>Your cap table is empty</CardTitle>
                      <CardDescription>Import a spreadsheet or grant letters, or add people by hand in the admin.</CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-2 sm:flex-row sm:justify-center">
                      <Link href="/onboarding/import">
                        <Button className="w-full">Import cap table</Button>
                      </Link>
                      <Link href="/admin">
                        <Button variant="outline" className="w-full">Open admin</Button>
                      </Link>
                    </CardContent>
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
      <DashboardHeader user={user} profile={profile} isFromUrl={isFromUrl} />

      <div className="container mx-auto px-4 py-6">
        <div className="space-y-6">
          {overview && !isFromUrl && <CompanyOverviewSection overview={overview} />}

          <HeroSummary calculations={calculations} totalShares={calculations.totalShares} />

          <div className="grid gap-6 lg:grid-cols-2">
            <EquityBreakdown data={legacyData} calculations={calculations} />
            <CompanyTimeline totalShares={calculations.totalShares} />
          </div>

          {!calculations.allSchedulesRecorded && (
            <div className="flex items-start gap-2.5 rounded-lg bg-primary/5 p-3 border border-primary/10 text-xs">
              <Info className="h-4 w-4 text-primary flex-shrink-0 mt-0.5" />
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">Vesting schedule not recorded. </span>
                {calculations.anyScheduleRecorded
                  ? "Some of your grants have no vesting schedule on file, so they are shown without vesting."
                  : "Your grant is shown, but its vesting schedule is not on file yet, so no vesting is computed."}{" "}
                Ask the {brand.companyShortName} team to add it.
              </p>
            </div>
          )}

          {!isFromUrl && (
            <AllocationsList allocations={calculations.allocations} onUpdate={handleDataUpdate} />
          )}

          {!isFromUrl && <RegisterHoldings />}
          {!isFromUrl && <YourDocuments documents={documents} />}

          {calculations.anyScheduleRecorded && (
            <VestingProgress allocations={data.allocations} monthsEmployed={calculations.monthsEmployed} />
          )}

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

function DashboardHeader({ user, profile, isFromUrl }: { user: User | null; profile: Viewer | null; isFromUrl: boolean }) {
  const brand = useBrand();
  return (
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
  );
}
