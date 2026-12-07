import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCompanyContext, getSessionUser, isHostedMode } from "@/lib/tenant";
import { CreateCompanyForm } from "./create-company-form";
import { onboardingStepLabel, ONBOARDING_STEPS } from "@/lib/auth-redirect";

export const dynamic = "force-dynamic";

// Hosted onboarding. The account (magic link) is done by the time anyone lands here, so the steps
// shown are: 1. your company (you become owner) 2. authenticator (TOTP, on /mfa) 3. import the
// cap table (Excel / CSV or PDF grant letters) as drafts you review and apply.
export default async function OnboardingPage() {
  const session = await getSessionUser();
  if (!session) redirect(isHostedMode() ? "/signup" : "/login");
  const ctx = await getCompanyContext();

  if (!ctx) {
    if (!isHostedMode()) redirect("/login?error=" + encodeURIComponent("Ask an admin to add you."));
    return (
      <Shell step="company" title="Your company" description="You become its owner. You can invite admins and employees after.">
        <CreateCompanyForm />
      </Shell>
    );
  }
  if (!ctx.adminRole) redirect("/dashboard");
  if (ctx.mfaRequired) redirect("/mfa?next=/onboarding");

  return (
    <Shell step="import" title={`Import ${ctx.company.short_name}'s cap table`} description="Every row becomes a draft. Nothing is live until you review the totals and apply.">
      <div className="space-y-3">
        <Link href="/onboarding/import" className="block rounded-md border p-4 hover:bg-muted">
          <p className="font-medium">Upload a spreadsheet or grant letters</p>
          <p className="text-sm text-muted-foreground">.xlsx, .csv (columns mapped for you) or PDF grant letters (read by AI)</p>
        </Link>
        <Link href="/admin" className="block rounded-md border p-4 hover:bg-muted">
          <p className="font-medium">Skip: go to the admin</p>
          <p className="text-sm text-muted-foreground">Add people by hand, connect an AI agent over MCP, invite your team.</p>
        </Link>
      </div>
    </Shell>
  );
}

function Shell({ step, title, description, children }: { step: keyof typeof ONBOARDING_STEPS; title: string; description: string; children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <p className="text-xs text-muted-foreground mb-2">{onboardingStepLabel(step)}</p>
        <Card>
          <CardHeader>
            <CardTitle>{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
        <p className="mt-4 text-center text-xs text-muted-foreground">
          <a href="/logout" className="hover:underline">
            Sign out
          </a>
        </p>
      </div>
    </main>
  );
}
