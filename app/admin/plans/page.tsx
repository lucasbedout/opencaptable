import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Hint } from "@/components/ui/hint";
import { brandFor } from "@/lib/brand.server";
import { formatYearMonth } from "@/lib/date-only";
import { INSTRUMENT_LABELS } from "@/lib/instruments";
import { loadPlans } from "@/lib/register/plans.server";
import { pageContext } from "@/lib/viewer.server";
import { planFormat } from "./format";

export const dynamic = "force-dynamic";

export default async function AdminPlansPage() {
  const ctx = await pageContext("/admin/plans");
  if (!ctx.adminRole) redirect("/dashboard");
  // Same guard as /admin: admins of a company that requires MFA verify their authenticator first.
  if (ctx.mfaRequired) redirect("/mfa?next=/admin/plans");

  // Computed here, server-side, through the company-scoped client: only this admin page reaches the browser.
  const plans = await loadPlans(ctx);
  const f = planFormat(brandFor(ctx));
  const th = "pb-1.5 pl-2.5 text-right font-normal align-bottom";
  const num = "py-2.5 pl-2.5 text-right tabular-nums align-top";

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <Link href="/admin" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ChevronLeft className="h-4 w-4" />
          Admin
        </Link>
        <h1 className="mb-3 text-lg font-semibold tracking-tight">Share plans</h1>
        {plans.length === 0 ? (
          <Card className="p-6 text-sm text-muted-foreground">No plans yet.</Card>
        ) : (
          <Card className="p-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] border-collapse text-[13px]">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="pb-1.5 font-normal">Plan</th>
                    <th className={th}>Authorized</th>
                    <th className={th}>Granted</th>
                    <th className={th}>Exercised</th>
                    <th className={th}>
                      <Hint text="Rights given back by holders" align="end">
                        Cancelled
                      </Hint>
                    </th>
                    <th className={th}>Outstanding</th>
                    <th className={th}>Holders</th>
                    <th className={th}>
                      <Hint text="Rights that can still be granted" align="end">
                        Available
                      </Hint>
                    </th>
                    <th className={th}>Exercise price</th>
                  </tr>
                </thead>
                <tbody>
                  {plans.map((p) => (
                    <tr key={p.id} className="border-t border-line whitespace-nowrap">
                      <td className="py-2.5">
                        <Link href={`/admin/plans/${p.id}`} className="font-medium text-foreground underline-offset-4 hover:underline">
                          {p.name}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {[p.kind ? INSTRUMENT_LABELS[p.kind] : null, p.authorizedOn ? formatYearMonth(p.authorizedOn, f.locale, "short") : null].filter(Boolean).join(" · ")}
                        </span>
                      </td>
                      <td className={num}>{f.qty(p.authorized)}</td>
                      <td className={num}>{f.qty(p.granted)}</td>
                      <td className={num}>{f.qty(p.exercised)}</td>
                      <td className={num}>{f.qty(p.cancelled)}</td>
                      <td className={num}>{f.qty(p.outstanding)}</td>
                      <td className={num}>{f.qty(p.holders)}</td>
                      <td className={num}>{f.available(p)}</td>
                      <td className={num}>{f.price(p.exercisePrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </main>
  );
}
