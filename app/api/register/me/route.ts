// A holder's own register: their account(s), the operations on them and their holdings on a date.
// Read with the caller's own session (RLS and column grants decide): a holder only ever receives
// lines on accounts linked to their login, in the active company, and only these fields: operation
// number, kind, dates, quantity (decrypted here), class name. No description, price, ratio, source
// id or approver; no company totals; no other holder.
//   GET /api/register/me?date=YYYY-MM-DD[&basis=inscription|effective][&offset=0&limit=200]
// Holdings use every line on the date; the operations list is paged (`next_offset`).
import { NextResponse } from "next/server";
import { requireCompany } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { codecFrom } from "@/lib/field-codec.server";
import { holdings, postedInOrder, type LedgerData } from "@/lib/register/ledger";
import { cutFrom } from "@/lib/register/cut";
import { readAll } from "@/lib/register/read-all.server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireCompany();
  if ("response" in guard) return guard.response;
  const q = new URL(request.url).searchParams;
  const cut = cutFrom(q);
  if (!cut || !("asOf" in cut)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  const offset = Math.max(0, Number.parseInt(q.get("offset") ?? "0", 10) || 0);
  const limit = Math.min(1000, Math.max(1, Number.parseInt(q.get("limit") ?? "200", 10) || 200));
  const companyId = guard.ctx.companyId;
  const db = codecFrom(await createClient(), companyId);
  try {
    const { data: accounts, error } = await db
      .from("shareholder_accounts")
      .select("id, account_number, display_name, kind")
      .eq("company_id", companyId)
      .eq("user_id", guard.ctx.user.id);
    if (error) throw error;
    const ids = (accounts ?? []).map((a) => a.id as string);
    if (ids.length === 0) return NextResponse.json({ date: cut.asOf, accounts: [], classes: [], holdings: [], operations: [], next_offset: null });
    const [lines, classes] = await Promise.all([
      readAll((a, b) =>
        db.from("register_lines").select("id, operation_id, line_no, account_id, security_class_id, quantity").eq("company_id", companyId).in("account_id", ids).order("id").range(a, b)
      ),
      readAll((a, b) => db.from("security_classes").select("id, name, kind, category").eq("company_id", companyId).order("id").range(a, b)),
    ]);
    const opIds = [...new Set(lines.map((l) => l.operation_id as string))];
    const ops: Record<string, unknown>[] = [];
    for (let i = 0; i < opIds.length; i += 200) {
      const page = await readAll((a, b) =>
        db
          .from("register_operations")
          .select("id, operation_number, kind, status, effective_date, inscription_date")
          .eq("company_id", companyId)
          .in("id", opIds.slice(i, i + 200))
          .order("id")
          .range(a, b)
      );
      ops.push(...page);
    }
    const data = {
      operations: ops as unknown as LedgerData["operations"],
      lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity), pool_id: null, pool_effect: null })) as LedgerData["lines"],
    };
    const h = holdings(data, cut);
    const out = [];
    for (const [account_id, byClass] of h) for (const [security_class_id, quantity] of byClass) out.push({ account_id, security_class_id, quantity });
    const posted = postedInOrder(data.operations, cut.basis ?? "inscription");
    const page = posted.slice(offset, offset + limit);
    return NextResponse.json({
      date: cut.asOf,
      basis: cut.basis ?? "inscription",
      accounts: accounts ?? [],
      classes,
      holdings: out,
      operations: page.map((o) => ({
        id: o.id,
        operation_number: o.operation_number,
        kind: o.kind,
        effective_date: o.effective_date,
        inscription_date: o.inscription_date ?? null,
        lines: data.lines.filter((l) => l.operation_id === o.id).map((l) => ({ account_id: l.account_id, security_class_id: l.security_class_id, quantity: l.quantity })),
      })),
      total_operations: posted.length,
      next_offset: offset + limit < posted.length ? offset + limit : null,
    });
  } catch {
    return NextResponse.json({ error: "Could not read your register" }, { status: 500 });
  }
}
