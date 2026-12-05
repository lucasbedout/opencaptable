// Audit log for the admin Activity tab: newest first, with the names needed to write
// plain sentences ("Grok granted 200 BSPCE to Alice, via MCP (Claude Code)").
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-guard";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const url = new URL(request.url);
  const before = Number(url.searchParams.get("before")) || null;
  const supabase = createAdminClient();

  let q = supabase.from("equity_audit_log").select("*").order("id", { ascending: false }).limit(100);
  if (before) q = q.lt("id", before);
  const { data: rows, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const [{ data: profiles }, { data: docs }] = await Promise.all([
    supabase.from("profiles").select("id, email, full_name"),
    supabase
      .from("documents")
      .select("id, title, file_name")
      .in("id", [...new Set((rows ?? []).map((r) => r.document_id).filter((x): x is string => !!x))]),
  ]);
  return NextResponse.json({
    entries: rows ?? [],
    people: Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name || p.email])),
    documents: Object.fromEntries((docs ?? []).map((d) => [d.id, d.title])),
  });
}
