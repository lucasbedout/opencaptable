import Link from "next/link";
import { planFormat } from "@/app/admin/plans/format";
import { AccessTag } from "@/components/admin/holders/access-tag";
import { NewGrantButton } from "@/components/admin/holders/dialogs";
import { Card } from "@/components/ui/card";
import { brandFor } from "@/lib/brand.server";
import { loadHolders } from "@/lib/register/holder-equity.server";
import { holdersContext, HoldersShell } from "./guard";

export const dynamic = "force-dynamic";

export default async function AdminHoldersPage() {
  const ctx = await holdersContext("/admin/holders");
  // Computed here, server-side, through the company-scoped client.
  const page = await loadHolders(ctx);
  const f = planFormat(brandFor(ctx));
  const th = "pb-1.5 pl-3 text-right font-normal";
  const num = "py-2.5 pl-3 text-right tabular-nums";
  return (
    <HoldersShell ctx={ctx} tab="people" action={<NewGrantButton plans={page.plans} accounts={page.accounts} defaultVesting={page.defaultVesting} />}>
      {page.holders.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">{page.plans.length === 0 ? "Create a plan in Register before adding grants." : "No grants yet."}</Card>
      ) : (
        <Card className="overflow-x-auto p-4">
          <table className="w-full min-w-[560px] border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-1.5 font-normal">Name</th>
                <th className={th}>Held</th>
                <th className={th}>Vested</th>
                <th className={th}>Pending signature</th>
                <th className="pb-1.5 pl-6 font-normal">Access</th>
              </tr>
            </thead>
            <tbody>
              {page.holders.map((h) => (
                <tr key={h.accountId} className="border-t border-line whitespace-nowrap">
                  <td className="py-2.5">
                    <Link href={`/admin/holders/${h.accountId}`} className="font-medium text-foreground underline-offset-4 hover:underline">
                      {h.name}
                    </Link>
                  </td>
                  <td className={num}>{f.qty(h.held)}</td>
                  <td className={num}>{f.qty(h.vested)}</td>
                  <td className={num}>{f.qty(h.pendingSignature)}</td>
                  <td className="py-2.5 pl-6">
                    <AccessTag access={h.access} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </HoldersShell>
  );
}
