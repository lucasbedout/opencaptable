import { AccessTable } from "@/components/admin/holders/access-table";
import { Card } from "@/components/ui/card";
import { loadAccess } from "@/lib/register/holder-equity.server";
import { holdersContext, HoldersShell } from "../guard";

export const dynamic = "force-dynamic";

export default async function AdminHoldersAccessPage() {
  const ctx = await holdersContext("/admin/holders/access");
  const { rows, members } = await loadAccess(ctx);
  return (
    <HoldersShell ctx={ctx} tab="access">
      {rows.length === 0 ? <Card className="p-6 text-sm text-muted-foreground">No register accounts yet.</Card> : <AccessTable rows={rows} members={members} />}
    </HoldersShell>
  );
}
