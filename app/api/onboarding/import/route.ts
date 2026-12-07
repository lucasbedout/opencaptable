// Cap-table import, after the upload (owner / admin with MFA, active company only):
//   POST { action: "preview", documentId, sheet?, mapping, defaultType?, expectedTotal? } -> rows + totals
//   POST { action: "draft",   documentId, sheet?, mapping, defaultType?, expectedTotal? } -> drafts (spreadsheet)
//   POST { action: "draft",   documentId, rows }                                         -> drafts (reviewed PDF rows)
// Drafts are pending_changes (tool import_grant) in one batch; nothing is applied here.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { computeTotals, IMPORT_FIELDS, type ImportField } from "@/lib/import/columns";
import { ImportError, draftRows, rowsFromInput, sheetRows } from "@/lib/import/import.server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function mappingArg(v: unknown): Partial<Record<ImportField, number>> | null {
  if (!v || typeof v !== "object") return null;
  const out: Partial<Record<ImportField, number>> = {};
  for (const f of IMPORT_FIELDS) {
    const n = (v as Record<string, unknown>)[f];
    if (typeof n === "number" && Number.isInteger(n)) out[f] = n;
  }
  return out;
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const documentId = typeof body.documentId === "string" && UUID_RE.test(body.documentId) ? body.documentId : null;
  if (!documentId) return NextResponse.json({ error: "documentId is required" }, { status: 400 });
  const db = auth.ctx.db;
  const defaultType = body.defaultType === "BSPCE" || body.defaultType === "BSA" || body.defaultType === "SO" ? body.defaultType : null;
  const expectedTotal = typeof body.expectedTotal === "number" && Number.isInteger(body.expectedTotal) ? body.expectedTotal : null;

  try {
    if (body.action === "preview") {
      const r = await sheetRows(db, documentId, { sheet: typeof body.sheet === "string" ? body.sheet : null, mapping: mappingArg(body.mapping), defaultType, expectedTotal });
      return NextResponse.json({ rows: r.rows, totals: r.totals, mapping: r.mapping });
    }
    if (body.action === "draft") {
      const limited = await limitOr429(`import-draft:${auth.ctx.companyId}`, 30, 3600);
      if (limited) return limited;
      const imp = { db, actor: auth.actor, via: "onboarding" };
      const { data: doc } = await db.from("documents").select("id, file_name").eq("id", documentId).maybeSingle();
      if (!doc) return NextResponse.json({ error: "File not found" }, { status: 404 });
      if (Array.isArray(body.rows)) {
        const rows = rowsFromInput(body.rows);
        return NextResponse.json(await draftRows(imp, doc, rows, computeTotals(rows, null, expectedTotal)));
      }
      const r = await sheetRows(db, documentId, { sheet: typeof body.sheet === "string" ? body.sheet : null, mapping: mappingArg(body.mapping), defaultType, expectedTotal });
      return NextResponse.json(await draftRows(imp, doc, r.rows, r.totals));
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    if (e instanceof ImportError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[onboarding import]", e);
    return NextResponse.json({ error: "Import failed" }, { status: 500 });
  }
}
