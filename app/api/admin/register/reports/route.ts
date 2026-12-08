// Register reports as files (admin only, MFA when the company requires it).
//   GET ?type=cap_table&format=xlsx|pdf&date=YYYY-MM-DD | before=<op> | after=<op>
//   GET ?type=journal&format=...&from=YYYY-MM-DD&to=YYYY-MM-DD   registre des mouvements de titres
//   GET ?type=statement&format=...&account=<id>&date=YYYY-MM-DD  relevé de compte
// Nothing about the content is logged.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { cutFrom } from "@/lib/register/cut";
import { accountStatement, capTableReport, movementsRegister, type Report } from "@/lib/register/reports";
import { reportInput } from "@/lib/register/reports.server";
import { formatFrom, reportResponse } from "@/lib/register/report-response.server";
import { RegisterError } from "@/lib/register/setup.server";

export const dynamic = "force-dynamic";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`admin-register-reports:${auth.ctx.companyId}`, 120, 3600);
  if (limited) return limited;
  const q = new URL(request.url).searchParams;
  const format = formatFrom(q.get("format"));
  if (!format) return NextResponse.json({ error: "format must be xlsx or pdf" }, { status: 400 });
  const type = q.get("type");
  try {
    const input = await reportInput(auth.ctx.db, auth.actor, auth.ctx.company.name);
    let report: Report;
    if (type === "cap_table") {
      const cut = cutFrom(q);
      if (!cut) return NextResponse.json({ error: "date must be YYYY-MM-DD; before/after an operation id" }, { status: 400 });
      try {
        report = capTableReport(input, cut);
      } catch {
        return NextResponse.json({ error: "Operation not found or not posted" }, { status: 404 });
      }
    } else if (type === "journal") {
      const from = q.get("from") || undefined;
      const to = q.get("to") || undefined;
      if ((from && !DATE.test(from)) || (to && !DATE.test(to))) return NextResponse.json({ error: "from/to must be YYYY-MM-DD" }, { status: 400 });
      report = movementsRegister(input, { from, to });
    } else if (type === "statement") {
      const account = q.get("account") ?? "";
      const cut = cutFrom(q);
      if (!cut || !("asOf" in cut)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
      if (!UUID_RE.test(account) || !input.accounts.some((a) => a.id === account)) return NextResponse.json({ error: "account not found" }, { status: 404 });
      report = accountStatement(input, account, cut.asOf, cut.basis ?? "inscription");
    } else {
      return NextResponse.json({ error: "type must be cap_table, journal or statement" }, { status: 400 });
    }
    return await reportResponse(report, format);
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[admin register reports]", type, e instanceof Error ? e.name : "error");
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
