// A holder's own account statement as a file. Read with the caller's own session (RLS decides):
// only the lines on accounts linked to their login, in the active company. No company totals, no
// other holder: operation descriptions and source references (which can name a counterparty) are
// left out, and evidence links are admin-only.
//   GET /api/register/me/statement?format=xlsx|pdf&date=YYYY-MM-DD[&account=<id>]
import { NextResponse } from "next/server";
import { requireCompany } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { cutFrom } from "@/lib/register/cut";
import { accountStatement, type ReportInput } from "@/lib/register/reports";
import type { LedgerData } from "@/lib/register/ledger";
import { formatFrom, reportResponse } from "@/lib/register/report-response.server";
import { rateLimit } from "@/lib/rate-limit.server";
import { readAll } from "@/lib/register/read-all.server";

export const dynamic = "force-dynamic";
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function GET(request: Request) {
  const guard = await requireCompany();
  if ("response" in guard) return guard.response;
  const q = new URL(request.url).searchParams;
  const format = formatFrom(q.get("format"));
  if (!format) return NextResponse.json({ error: "format must be xlsx or pdf" }, { status: 400 });
  const cut = cutFrom(q);
  if (!cut || !("asOf" in cut)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  if (!(await rateLimit(`register-statement:${guard.ctx.user.id}`, 60, 3600))) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const companyId = guard.ctx.companyId;
  const supabase = await createClient();
  const { data: accounts, error } = await supabase
    .from("shareholder_accounts")
    .select("id, account_number, kind, display_name, first_name, last_name, birth_date, birth_place, nationality, legal_name, legal_form, registration_number, representative, address")
    .eq("company_id", companyId)
    .eq("user_id", guard.ctx.user.id)
    .order("account_number");
  if (error) return NextResponse.json({ error: "Could not read your register" }, { status: 500 });
  const wanted = q.get("account");
  const account = wanted ? accounts?.find((a) => a.id === wanted) : accounts?.[0];
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });

  // An account can hold more lines than one response returns (max_rows): read them in pages.
  const linesRead = readAll((a, b) =>
    supabase
      .from("register_lines")
      .select("operation_id, line_no, account_id, security_class_id, quantity, pool_id, pool_effect")
      .eq("company_id", companyId)
      .eq("account_id", account.id)
      .order("operation_id")
      .order("line_no")
      .range(a, b)
  ).then(
    (data) => ({ data, error: null }),
    () => ({ data: null, error: true })
  );
  const [{ data: lines, error: le }, { data: classes, error: ce }] = await Promise.all([
    linesRead,
    supabase
      .from("security_classes")
      .select("id, code, name, kind, category, nominal_value, currency, underlying_class_id, exercise_ratio_numerator, exercise_ratio_denominator, characteristics, created_on, retired_on")
      .eq("company_id", companyId),
  ]);
  if (le || ce) return NextResponse.json({ error: "Could not read your register" }, { status: 500 });
  const opIds = [...new Set((lines ?? []).map((l) => l.operation_id))];
  const ops: Record<string, unknown>[] = [];
  for (let i = 0; i < opIds.length; i += 200) {
    const { data, error: oe } = await supabase
      .from("register_operations")
      .select("id, operation_number, kind, status, effective_date, posted_at, security_class_id, ratio_numerator, ratio_denominator, rounding, nominal_value_after, corrects_operation_id, unit_price")
      .eq("company_id", companyId)
      .in("id", opIds.slice(i, i + 200));
    if (oe) return NextResponse.json({ error: "Could not read your register" }, { status: 500 });
    ops.push(...(data ?? []));
  }
  const ledger: LedgerData = {
    classes: (classes ?? []).map((c) => ({ ...c, nominal_value: num(c.nominal_value), exercise_ratio_numerator: num(c.exercise_ratio_numerator), exercise_ratio_denominator: num(c.exercise_ratio_denominator) })) as LedgerData["classes"],
    operations: ops.map((o) => ({ ...o, ratio_numerator: num(o.ratio_numerator), ratio_denominator: num(o.ratio_denominator), nominal_value_after: num(o.nominal_value_after) })) as unknown as LedgerData["operations"],
    lines: (lines ?? []).map((l) => ({ ...l, quantity: Number(l.quantity) })) as LedgerData["lines"],
    pools: [],
    authorizations: [],
  };
  const input: ReportInput = {
    company: { name: guard.ctx.company.name },
    generated_at: new Date().toISOString(),
    generated_by: "le titulaire (relevé personnel)",
    ledger,
    accounts: [account] as ReportInput["accounts"],
    classes: ledger.classes.map((c) => ({ id: c.id, code: c.code, name: c.name, kind: c.kind, category: c.category, nominal_value: c.nominal_value, currency: c.currency, characteristics: c.characteristics, created_on: c.created_on, retired_on: c.retired_on })),
    operations: ledger.operations.map((o) => ({ ...o, description: null, unit_price: null, source_document: null, evidence_document_id: null, approved_by: "" })),
    evidence: [],
    documents: [],
  };
  return reportResponse(accountStatement(input, account.id, cut.asOf), format);
}
