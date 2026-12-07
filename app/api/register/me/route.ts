// A holder's own register: their account(s), the operations on them and their holdings on a date.
// Read with the caller's own session (RLS decides): a holder only ever receives lines on accounts
// linked to their login, in the active company. No company totals, no other holder.
//   GET /api/register/me?date=YYYY-MM-DD
import { NextResponse } from "next/server";
import { requireCompany } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { holdings, type LedgerData } from "@/lib/register/ledger";
import { cutFrom } from "@/lib/register/cut";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireCompany();
  if ("response" in guard) return guard.response;
  const cut = cutFrom(new URL(request.url).searchParams);
  if (!cut || !("asOf" in cut)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  const companyId = guard.ctx.companyId;
  const supabase = await createClient();
  const { data: accounts, error } = await supabase
    .from("shareholder_accounts")
    .select("id, account_number, display_name, kind")
    .eq("company_id", companyId)
    .eq("user_id", guard.ctx.user.id);
  if (error) return NextResponse.json({ error: "Could not read your register" }, { status: 500 });
  const ids = (accounts ?? []).map((a) => a.id);
  if (ids.length === 0) return NextResponse.json({ accounts: [], holdings: [], operations: [] });
  const [{ data: lines }, { data: classes }] = await Promise.all([
    supabase.from("register_lines").select("operation_id, line_no, account_id, security_class_id, quantity, pool_id, pool_effect").eq("company_id", companyId).in("account_id", ids),
    supabase.from("security_classes").select("id, code, name, kind, category").eq("company_id", companyId),
  ]);
  const opIds = [...new Set((lines ?? []).map((l) => l.operation_id))];
  const { data: ops } = opIds.length
    ? await supabase
        .from("register_operations")
        .select("id, operation_number, kind, status, effective_date, posted_at, security_class_id, ratio_numerator, ratio_denominator, rounding, nominal_value_after, corrects_operation_id")
        .eq("company_id", companyId)
        .in("id", opIds)
    : { data: [] };
  const data = { operations: (ops ?? []) as LedgerData["operations"], lines: (lines ?? []).map((l) => ({ ...l, quantity: Number(l.quantity) })) as LedgerData["lines"] };
  const h = holdings(data, cut);
  const out = [];
  for (const [account_id, byClass] of h) for (const [security_class_id, quantity] of byClass) out.push({ account_id, security_class_id, quantity });
  return NextResponse.json({
    date: cut.asOf,
    accounts: accounts ?? [],
    classes: classes ?? [],
    holdings: out,
    operations: (ops ?? [])
      .filter((o) => o.status === "posted")
      .sort((a, b) => (a.operation_number ?? 0) - (b.operation_number ?? 0))
      .map((o) => ({ ...o, lines: data.lines.filter((l) => l.operation_id === o.id) })),
  });
}
