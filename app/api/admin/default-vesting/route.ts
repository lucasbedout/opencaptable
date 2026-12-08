// The company's default vesting template (owner / admin, MFA when the company requires it).
//   POST { vesting: { template, cliffMonths?, totalMonths?, yearlyPercentages? }, effectiveDate?, reason? }
// Writes a new default_vesting row in company_facts, exactly like set_company_fact: append-only,
// dated, audited by the company_facts_audit trigger (created_by = the admin, changed_via = admin-ui).
// It becomes the template preselected in grant forms and the vesting of grants without own terms.
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-guard";
import { validateFactValue } from "@/lib/company-facts";
import { vestingFromRequest } from "@/lib/vesting-templates";
import type { Json } from "@/lib/database.types";

export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = vestingFromRequest(body?.vesting);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const invalid = validateFactValue("default_vesting", parsed.terms);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  const today = new Date().toISOString().slice(0, 10);
  const effectiveDate =
    typeof body.effectiveDate === "string" && DATE_RE.test(body.effectiveDate) && !isNaN(Date.parse(body.effectiveDate))
      ? body.effectiveDate
      : today;
  const reason =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 500)
      : `Default vesting set to ${parsed.templateId} from admin UI`;

  const { data, error } = await auth.ctx.db
    .from("company_facts")
    .insert({
      key: "default_vesting",
      value: parsed.terms as unknown as Json,
      effective_date: effectiveDate,
      source_document: null,
      note: reason,
      created_by: auth.actor,
      changed_via: "admin-ui",
    })
    .select("id, key, value, effective_date")
    .single();
  if (error) {
    console.error("[default-vesting]", error.message);
    return NextResponse.json({ error: "Could not save the default vesting" }, { status: 500 });
  }
  return NextResponse.json({ fact: data, template: parsed.templateId });
}
