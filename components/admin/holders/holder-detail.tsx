"use client";

// What the holder sees on their own page, plus the way to add a missing signed document.
import { SignedDocumentButton } from "@/components/admin/holders/dialogs";
import { DocumentLink, EquitySummary, GrantsList, OtherHoldings, VestedCurve } from "@/components/holder-equity";
import { Card } from "@/components/ui/card";
import type { GrantDocument, HolderEquity } from "@/lib/register/holder-equity";

export function HolderDetail({ accountId, equity, documents }: { accountId: string; equity: HolderEquity; documents: GrantDocument[] }) {
  const shared = new Set(equity.grants.flatMap((g) => g.documents.map((d) => d.id)));
  const internal = documents.filter((d) => !shared.has(d.id));
  return (
    <div className="space-y-4">
      <EquitySummary equity={equity} />
      <VestedCurve equity={equity} />
      <GrantsList equity={equity} action={(g) => (g.signed || g.returned ? null : <SignedDocumentButton accountId={accountId} lineId={g.lineId} grantedOn={g.grantedOn} documents={documents} />)} />
      <OtherHoldings equity={equity} />
      {internal.length > 0 && (
        <Card className="p-5">
          <h2 className="mb-2 text-sm font-medium tracking-tight">Documents only admins see</h2>
          {internal.map((d) => (
            <DocumentLink key={d.id} id={d.id} title={d.title} />
          ))}
        </Card>
      )}
      {equity.grants.length === 0 && equity.shares.length === 0 && <Card className="p-6 text-sm text-muted-foreground">No grants yet.</Card>}
    </div>
  );
}
