// GET /api/documents/<id>/download?c=<company id>&t=<expiry>.<hmac>
// The 2-minute link MCP get_document hands an agent (lib/documents.server.ts agentDownloadUrl). The
// token is an HMAC over company, document and expiry, made only after the agent's token was checked
// for that company: it plays the part of a Storage signed URL, but the file is decrypted here.
import { NextResponse } from "next/server";
import { UUID_RE } from "@/lib/admin-guard";
import { DocumentError, documentResponse, readDocumentBytes } from "@/lib/documents.server";
import { EncryptionError, verifyDownloadToken } from "@/lib/field-crypto.server";
import { tenantDb } from "@/lib/tenant-db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const q = new URL(request.url).searchParams;
  const companyId = q.get("c") ?? "";
  const token = q.get("t") ?? "";
  const notFound = () => NextResponse.json({ error: "Not found or link expired" }, { status: 404 });
  if (!UUID_RE.test(id) || !UUID_RE.test(companyId)) return notFound();
  try {
    if (!verifyDownloadToken(companyId, id, token)) return notFound();
  } catch (e) {
    if (e instanceof EncryptionError) return notFound();
    throw e;
  }
  const db = tenantDb(companyId);
  const { data: doc } = await db.from("documents").select("id, company_id, storage_path, file_name, mime_type").eq("id", id).maybeSingle();
  if (!doc) return notFound();
  try {
    return documentResponse(await readDocumentBytes(db, doc), doc);
  } catch (e) {
    if (e instanceof DocumentError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[documents] agent download:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The file could not be read. Try again." }, { status: 500 });
  }
}
