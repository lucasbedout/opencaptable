// Open a document: GET /api/documents/<id> streams the file, decrypted on the server.
// Access is decided by the database (RLS on `documents` via the caller's own session): admins see
// every document of their company (with MFA when required), a holder only the ones linked to their
// own grants or profile (can_read_document). Files are encrypted at rest (docs/encryption.md), so a
// raw Storage signed URL would serve ciphertext: the bytes come through here instead.
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/admin-guard";
import { DocumentError, documentResponse, readDocumentBytes } from "@/lib/documents.server";
import { codecFrom } from "@/lib/field-codec.server";
import { tenantDb } from "@/lib/tenant-db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // RLS returns nothing for a document the caller may not read: same 404 as a missing one.
  const { data: row } = await supabase.from("documents").select("id, company_id").eq("id", id).maybeSingle();
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // The row came back through RLS, so its company is one the caller may read in. Decrypt within it.
  const { data: doc } = await codecFrom(supabase, row.company_id)
    .from("documents")
    .select("id, company_id, storage_path, file_name, mime_type")
    .eq("id", id)
    .eq("company_id", row.company_id)
    .maybeSingle();
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const bytes = await readDocumentBytes(tenantDb(doc.company_id), doc);
    return documentResponse(bytes, doc);
  } catch (e) {
    if (e instanceof DocumentError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[documents] download:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The file could not be read. Try again." }, { status: 500 });
  }
}
