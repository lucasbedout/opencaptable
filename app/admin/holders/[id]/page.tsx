import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { AccessTag } from "@/components/admin/holders/access-tag";
import { NewGrantButton } from "@/components/admin/holders/dialogs";
import { HolderDetail } from "@/components/admin/holders/holder-detail";
import { UUID } from "@/lib/tenant";
import { loadHolder } from "@/lib/register/holder-equity.server";
import { holdersContext, HoldersShell } from "../guard";

export const dynamic = "force-dynamic";

export default async function AdminHolderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await holdersContext(`/admin/holders/${id}`);
  if (!UUID.test(id)) notFound();
  // Through the company-scoped client: an account of another company is not found.
  const h = await loadHolder(ctx, id);
  if (!h) notFound();
  const canGrant = h.accounts.some((a) => a.id === id);
  return (
    <HoldersShell ctx={ctx}>
      <Link href="/admin/holders" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="h-4 w-4" />
        Holders
      </Link>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold tracking-tight">{h.name}</h2>
        <Link href="/admin/holders/access" aria-label={`Access of ${h.name}`}>
          <AccessTag access={h.access} />
        </Link>
        <div className="ml-auto">{canGrant && <NewGrantButton plans={h.plans} accounts={h.accounts} defaultVesting={h.defaultVesting} accountId={id} />}</div>
      </div>
      <HolderDetail accountId={id} equity={h.equity} documents={h.documents} />
    </HoldersShell>
  );
}
