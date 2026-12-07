// Open a document: GET /api/documents/<id> redirects to a 2-minute signed URL.
// Access is decided by the database (RLS on `documents` via the caller's own session): admins see
// every document of their company (with MFA when required), a holder only the ones linked to their own grants or profile.
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/admin-guard";
import { signedDocumentUrl } from "@/lib/documents.server";
import { tenantDb } from "@/lib/tenant-db";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // RLS returns nothing for a document the caller may not read: same 404 as a missing one.
  const { data: doc } = await supabase.from("documents").select("id, company_id, storage_path, file_name").eq("id", id).maybeSingle();
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // The row came back through RLS, so its company is one the caller may read in. Sign within it.
  const url = await signedDocumentUrl(tenantDb(doc.company_id), doc);
  return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "no-store" } });
}
