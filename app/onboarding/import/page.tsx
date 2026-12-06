import { redirect } from "next/navigation";
import { pageContext } from "@/lib/viewer.server";
import { ImportClient } from "./import-client";

export const dynamic = "force-dynamic";

export default async function ImportPage() {
  const ctx = await pageContext("/onboarding/import");
  if (!ctx.adminRole) redirect("/dashboard");
  if (ctx.mfaRequired) redirect("/mfa?next=/onboarding/import");
  return (
    <main className="min-h-screen bg-background p-4 md:p-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="font-display text-2xl font-semibold">Import {ctx.company.short_name}&apos;s cap table</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Every row becomes a draft linked to your file. Check the totals, then apply. Nothing is visible to employees before that.
          </p>
        </div>
        <ImportClient currency={ctx.company.currency} />
      </div>
    </main>
  );
}
