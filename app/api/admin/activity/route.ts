// Audit log of the active company for the admin Activity tab: newest first, with the names needed
// to write plain sentences ("Grok granted 200 BSPCE to Alice, via MCP (Claude Code)").
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-guard";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const url = new URL(request.url);
  const before = Number(url.searchParams.get("before")) || null;
  const db = auth.ctx.db;

  let q = db.from("equity_audit_log").select("*").order("id", { ascending: false }).limit(100);
  if (before) q = q.lt("id", before);
  const { data: rows, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const docIds = [...new Set((rows ?? []).map((r) => r.document_id).filter((x): x is string => !!x))];
  const [{ data: members }, { data: docs }] = await Promise.all([
    db.from("company_members").select("user_id, email, full_name"),
    docIds.length ? db.from("documents").select("id, title").in("id", docIds) : Promise.resolve({ data: [] as { id: string; title: string }[] }),
  ]);
  return NextResponse.json({
    entries: rows ?? [],
    people: Object.fromEntries((members ?? []).map((p) => [p.user_id, p.full_name || p.email])),
    documents: Object.fromEntries((docs ?? []).map((d) => [d.id, d.title])),
  });
}
