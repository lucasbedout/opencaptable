import { redirect } from "next/navigation";
import { pageContext } from "@/lib/viewer.server";
import { ImportClient } from "./import-client";
import { onboardingAccessFor } from "@/lib/onboarding.server";
import { onboardingStepLabel } from "@/lib/auth-redirect";

export const dynamic = "force-dynamic";

export default async function ImportPage() {
  const ctx = await pageContext("/onboarding/import");
  if (!ctx.adminRole) redirect("/dashboard");
  // Second factor later: an owner / admin who never enrolled one imports drafts while the company is
  // empty (requireOnboardingOwner enforces the same rule on the API).
  const access = await onboardingAccessFor(ctx);
  if (access === "step_up") redirect(ctx.mfaEnrolled ? "/mfa?next=%2Fonboarding%2Fimport" : "/mfa?next=%2Fadmin");
  return (
    <main className="min-h-screen bg-background p-4 md:p-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          {access === "deferred" && <p className="text-xs text-muted-foreground mb-2">{onboardingStepLabel("import")}</p>}
          <h1 className="font-display text-2xl font-semibold">Import {ctx.company.short_name}&apos;s cap table</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Every row becomes a draft linked to your file. Check the totals, then apply. Nothing is visible to employees before that.
          </p>
        </div>
        <ImportClient currency={ctx.company.currency} secondFactorPending={access === "deferred"} />
      </div>
    </main>
  );
}
