// Uploads a document from the admin screens. 1. signed upload URL, 2. the browser sends the file
// straight to Storage, 3. the server re-reads it, checks the type, hashes it and registers it.
import type { DocumentFolder } from "@/lib/database.types";
import { createClient } from "@/lib/supabase/client";

const BUCKET = "equity-documents";

/** POST JSON to an admin route; throws the route's own message. */
export async function postJson<T = Record<string, unknown>>(url: string, body: Record<string, unknown>): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message || d.error || "Failed");
  return d as T;
}

export async function uploadDocument(
  file: File,
  opts: { folder: DocumentFolder; title?: string; replacesId?: string | null; link?: Record<string, string> | null }
): Promise<{ id: string }> {
  const url = "/api/admin/documents";
  const prep = await postJson<{ path: string; token: string }>(url, { action: "prepare", folder: opts.folder, fileName: file.name });
  const { error } = await createClient().storage.from(BUCKET).uploadToSignedUrl(prep.path, prep.token, file, { contentType: file.type || undefined });
  if (error) throw new Error(error.message);
  const done = await postJson<{ document: { id: string } }>(url, {
    action: "finalize",
    path: prep.path,
    folder: opts.folder,
    fileName: file.name,
    title: opts.title,
    replacesId: opts.replacesId ?? null,
    link: opts.link ?? null,
  });
  return done.document;
}
