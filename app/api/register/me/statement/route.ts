// A holder's own account statement as a file. Which account and which lines: read with the caller's
// own session (RLS and column grants decide): only accounts linked to their login, in the active
// company, and only number, kind, dates, quantity and class name for each movement. Descriptions,
// prices, ratios, source references and approvers are not in it (they can name a counterparty),
// and evidence links are admin-only. The account's own identity (their name and domicile, as the
// register records them) is read for that one account once the session has proved it is theirs.
//   GET /api/register/me/statement?format=xlsx|pdf&date=YYYY-MM-DD[&basis=inscription|effective][&account=<id>]
import { NextResponse } from "next/server";
import { requireCompany } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { codecFrom } from "@/lib/field-codec.server";
import { tenantDb } from "@/lib/tenant-db";
import { cutFrom } from "@/lib/register/cut";
import { accountStatement, type ReportInput } from "@/lib/register/reports";
import type { LedgerData } from "@/lib/register/ledger";
import { formatFrom, reportResponse } from "@/lib/register/report-response.server";
import { rateLimit } from "@/lib/rate-limit.server";
import { readAll } from "@/lib/register/read-all.server";

export const dynamic = "force-dynamic";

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
  const db = codecFrom(await createClient(), companyId);
  const { data: owned, error } = await db
    .from("shareholder_accounts")
    .select("id, account_number")
    .eq("company_id", companyId)
    .eq("user_id", guard.ctx.user.id)
    .order("account_number");
  if (error) return NextResponse.json({ error: "Could not read your register" }, { status: 500 });
  const wanted = q.get("account");
  const mine = wanted ? owned?.find((a) => a.id === wanted) : owned?.[0];
  if (!mine) return NextResponse.json({ error: "account not found" }, { status: 404 });

  try {
    // The session proved the account is the caller's: its identity, for the statement's header.
    const { data: account } = await tenantDb(companyId)
      .from("shareholder_accounts")
      .select("id, account_number, kind, display_name, first_name, last_name, birth_date, birth_place, nationality, legal_name, legal_form, registration_number, representative, address")
      .eq("id", mine.id as string)
      .maybeSingle();
    if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });
    // An account can hold more lines than one response returns (max_rows): read them in pages.
    const [lines, classes] = await Promise.all([
      readAll((a, b) =>
        db.from("register_lines").select("id, operation_id, line_no, account_id, security_class_id, quantity").eq("company_id", companyId).eq("account_id", account.id).order("id").range(a, b)
      ),
      readAll((a, b) => db.from("security_classes").select("id, name, kind, category").eq("company_id", companyId).order("id").range(a, b)),
    ]);
    const opIds = [...new Set(lines.map((l) => l.operation_id as string))];
    const ops: Record<string, unknown>[] = [];
    for (let i = 0; i < opIds.length; i += 200)
      ops.push(
        ...(await readAll((a, b) =>
          db.from("register_operations").select("id, operation_number, kind, status, effective_date, inscription_date").eq("company_id", companyId).in("id", opIds.slice(i, i + 200)).order("id").range(a, b)
        ))
      );
    const ledger: LedgerData = {
      // A holder sees class names only: the name stands for the code too.
      classes: classes.map((c) => ({
        id: c.id as string,
        code: c.name as string,
        name: c.name as string,
        kind: c.kind as LedgerData["classes"][number]["kind"],
        category: c.category as "share" | "right",
        nominal_value: null,
        currency: "",
        underlying_class_id: null,
        exercise_ratio_numerator: null,
        exercise_ratio_denominator: null,
        characteristics: null,
        created_on: "0001-01-01",
        retired_on: null,
      })),
      operations: ops.map((o) => ({
        ...o,
        posted_at: null,
        security_class_id: null,
        ratio_numerator: null,
        ratio_denominator: null,
        rounding: null,
        nominal_value_after: null,
        corrects_operation_id: null,
      })) as unknown as LedgerData["operations"],
      lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity), pool_id: null, pool_effect: null })) as LedgerData["lines"],
      pools: [],
      authorizations: [],
    };
    const input: ReportInput = {
      company: { name: guard.ctx.company.name },
      generated_at: new Date().toISOString(),
      generated_by: "le titulaire (relevé personnel)",
      ledger,
      accounts: [account] as ReportInput["accounts"],
      classes: ledger.classes.map((c) => ({ id: c.id, code: c.code, name: c.name, kind: c.kind, category: c.category, nominal_value: null, currency: "", characteristics: null, created_on: c.created_on, retired_on: null })),
      operations: ledger.operations.map((o) => ({ ...o, description: null, unit_price: null, source_document: null, evidence_document_id: null, approved_by: "" })),
      evidence: [],
      documents: [],
    };
    return reportResponse(accountStatement(input, account.id, cut.asOf, cut.basis ?? "inscription"), format);
  } catch {
    return NextResponse.json({ error: "Could not read your register" }, { status: 500 });
  }
}
