// The cap table derived from the register (admin only).
//   GET /api/admin/register/cap-table?date=YYYY-MM-DD   (default today, inclusive)
//       &basis=inscription (default: ownership passes at inscription, L228-1) | effective
//   GET /api/admin/register/cap-table?before=<operation id> | ?after=<operation id>
// -> { capTable, accounts: [{ id, account_number, display_name, kind }] }
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-guard";
import { capTable } from "@/lib/register/ledger";
import { cutFrom } from "@/lib/register/cut";
import { loadLedger } from "@/lib/register/ledger.server";
import { RegisterError } from "@/lib/register/setup.server";
import { readAll } from "@/lib/register/read-all.server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const cut = cutFrom(new URL(request.url).searchParams);
  if (!cut) return NextResponse.json({ error: "date must be YYYY-MM-DD; before/after an operation id" }, { status: 400 });
  try {
    const [data, accounts] = await Promise.all([
      loadLedger(auth.ctx.db),
      readAll((a, b) => auth.ctx.db.from("shareholder_accounts").select("id, account_number, display_name, kind, archived_at").order("account_number").range(a, b)),
    ]);
    let table;
    try {
      table = capTable(data, cut);
    } catch {
      return NextResponse.json({ error: "Operation not found or not posted" }, { status: 404 });
    }
    return NextResponse.json({ capTable: table, accounts });
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
