import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { TenantDb } from "@/lib/tenant-db";
import type { DbDocument, DocumentFolder } from "@/lib/database.types";
import { DOCUMENT_FOLDERS } from "@/lib/documents";

// Equity documents (statuts, AG minutes, BSPCE plans, grant letters, ...).
//
// Files live in the private Storage bucket below, under "<company_id>/" (ADR-0006). Every function
// takes the caller's company-scoped client (tenantDb), so it can only touch that company's files.
// Only the service role writes the bucket:
// callers check access first (RLS on `documents` via the user's own client, or admin role),
// then get a short-lived signed URL from here. Files are never deleted: a new version
// supersedes the old one (documents.replaces_id / superseded_at).

export const DOCUMENT_BUCKET = "equity-documents";
/** Matches the bucket's file_size_limit. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
/** Files sent inline by an agent (base64 in a JSON body): Vercel caps request bodies at 4.5 MB. */
export const MAX_INLINE_DOCUMENT_BYTES = 3 * 1024 * 1024;
export const SIGNED_URL_SECONDS = 120;

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
};

export class DocumentError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export function isFolder(v: unknown): v is DocumentFolder {
  return typeof v === "string" && (DOCUMENT_FOLDERS as readonly string[]).includes(v);
}

/** Safe file name for the storage path: keeps letters, digits, dot, dash, underscore. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+/, "")
    .slice(-120);
  return cleaned || "file";
}

/** MIME type from the extension, confirmed by the file's first bytes. Rejects anything else. */
export function detectMimeType(fileName: string, bytes: Uint8Array): string {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  const mime = MIME_BY_EXT[ext];
  if (!mime) throw new DocumentError(`Unsupported file type .${ext}. Use PDF, PNG, JPEG, DOCX, XLSX or CSV.`);
  if (mime === "text/csv") {
    // Text only: valid UTF-8, no NUL bytes (a binary renamed .csv is refused).
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new DocumentError("The file content does not match its .csv extension.");
    }
    if (bytes.slice(0, 65536).includes(0)) throw new DocumentError("The file content does not match its .csv extension.");
    return mime;
  }
  const head = Array.from(bytes.slice(0, 8));
  const starts = (...sig: number[]) => sig.every((b, i) => head[i] === b);
  const ok =
    (mime === "application/pdf" && starts(0x25, 0x50, 0x44, 0x46)) || // %PDF
    (mime === "image/png" && starts(0x89, 0x50, 0x4e, 0x47)) ||
    (mime === "image/jpeg" && starts(0xff, 0xd8, 0xff)) ||
    (mime.includes("openxmlformats") && starts(0x50, 0x4b, 0x03, 0x04)); // zip
  if (!ok) throw new DocumentError(`The file content does not match its .${ext} extension.`);
  return mime;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function newStoragePath(db: TenantDb, folder: DocumentFolder, fileName: string): string {
  return db.storage.path(`${folder}/${randomUUID()}/${safeFileName(fileName)}`);
}

export interface StoreDocumentInput {
  bytes: Uint8Array;
  fileName: string;
  title?: string;
  folder: DocumentFolder;
  note?: string | null;
  createdBy: string;
  via: string;
  /** Upload a new version of this document: the old one is marked superseded. */
  replacesId?: string | null;
}

/** Upload bytes to the private bucket and register them. Returns the document row. */
export async function storeDocument(db: TenantDb, input: StoreDocumentInput): Promise<DbDocument> {
  if (input.bytes.byteLength === 0) throw new DocumentError("The file is empty.");
  if (input.bytes.byteLength > MAX_DOCUMENT_BYTES) throw new DocumentError("The file is larger than 25 MB.");
  const mime = detectMimeType(input.fileName, input.bytes);
  const path = newStoragePath(db, input.folder, input.fileName);
  const { error: upErr } = await db.storage.upload(DOCUMENT_BUCKET, path, input.bytes, { contentType: mime, upsert: false });
  if (upErr) throw new DocumentError(`Upload failed: ${upErr.message}`, 500);

  return registerDocument(db, {
    storagePath: path,
    fileName: input.fileName,
    title: input.title,
    folder: input.folder,
    mime,
    size: input.bytes.byteLength,
    sha256: sha256Hex(input.bytes),
    note: input.note,
    createdBy: input.createdBy,
    via: input.via,
    replacesId: input.replacesId,
  });
}

/**
 * Register a file already in the bucket (admin browser uploads go straight to Storage with a
 * signed upload URL). Re-reads the object to hash it and check its type: the client is not trusted.
 */
export async function finalizeUpload(db: TenantDb, input: {
  storagePath: string;
  fileName: string;
  title?: string;
  folder: DocumentFolder;
  note?: string | null;
  createdBy: string;
  via: string;
  replacesId?: string | null;
}): Promise<DbDocument> {
  // The path must be one this company was handed: "<company_id>/<folder>/<uuid>/<name>".
  if (!input.storagePath.startsWith(`${db.companyId}/${input.folder}/`) || input.storagePath.includes(".."))
    throw new DocumentError("Storage path does not match this company and folder.");
  const { data: blob, error } = await db.storage.download(DOCUMENT_BUCKET, input.storagePath);
  if (error || !blob) throw new DocumentError("The uploaded file was not found. Upload it again.", 404);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOCUMENT_BYTES) throw new DocumentError("Invalid file size.");
  const mime = detectMimeType(input.fileName, bytes);
  return registerDocument(db, {
    storagePath: input.storagePath,
    fileName: input.fileName,
    title: input.title,
    folder: input.folder,
    mime,
    size: bytes.byteLength,
    sha256: sha256Hex(bytes),
    note: input.note,
    createdBy: input.createdBy,
    via: input.via,
    replacesId: input.replacesId,
  });
}

async function registerDocument(db: TenantDb, d: {
  storagePath: string;
  fileName: string;
  title?: string;
  folder: DocumentFolder;
  mime: string;
  size: number;
  sha256: string;
  note?: string | null;
  createdBy: string;
  via: string;
  replacesId?: string | null;
}): Promise<DbDocument> {
  const supabase = db;
  if (d.replacesId) {
    const { data: old, error } = await supabase.from("documents").select("id, superseded_at").eq("id", d.replacesId).maybeSingle();
    if (error) throw new DocumentError(error.message, 500);
    if (!old) throw new DocumentError("The document to replace does not exist.", 404);
    if (old.superseded_at) throw new DocumentError("That document was already replaced. Replace its latest version.", 409);
  }
  const title = (d.title?.trim() || d.fileName).slice(0, 300);
  const { data, error } = await supabase
    .from("documents")
    .insert({
      folder: d.folder,
      title,
      file_name: d.fileName.slice(0, 300),
      storage_path: d.storagePath,
      mime_type: d.mime,
      size_bytes: d.size,
      sha256: d.sha256,
      replaces_id: d.replacesId ?? null,
      created_by: d.createdBy,
      changed_via: d.via,
      note: d.note ?? null,
    })
    .select()
    .single();
  if (error) throw new DocumentError(error.message, 500);

  if (d.replacesId) {
    await supabase
      .from("documents")
      .update({ superseded_at: new Date().toISOString(), superseded_by: d.createdBy })
      .eq("id", d.replacesId);
    // The new version takes over the old one's links, so holders keep seeing the current file.
    const { data: links } = await supabase
      .from("document_links")
      .select("allocation_id, profile_id, company_fact_id")
      .eq("document_id", d.replacesId)
      .is("removed_at", null);
    if (links?.length) {
      await supabase
        .from("document_links")
        .insert(links.map((l) => ({ ...l, document_id: data.id, created_by: d.createdBy })));
    }
  }
  return data as DbDocument;
}

/**
 * Short-lived download link for a document row read through `db` (so it belongs to that company).
 * Call only after checking the caller may read the document.
 */
export async function signedDocumentUrl(
  db: TenantDb,
  doc: { company_id: string; storage_path: string; file_name: string },
  seconds = SIGNED_URL_SECONDS
): Promise<string> {
  const { data, error } = await db.storage.signedUrlForRow(DOCUMENT_BUCKET, doc, seconds, doc.file_name);
  if (error || !data) throw new DocumentError("Could not create a download link.", 500);
  return data.signedUrl;
}

/** Signed upload URL for an admin's browser: the file goes straight to Storage, not through our API. */
export async function createUploadUrl(db: TenantDb, folder: DocumentFolder, fileName: string) {
  const path = newStoragePath(db, folder, fileName);
  const { data, error } = await db.storage.createSignedUploadUrl(DOCUMENT_BUCKET, path);
  if (error || !data) throw new DocumentError(`Could not prepare the upload: ${error?.message ?? "unknown error"}`, 500);
  return { path, token: data.token, signedUrl: data.signedUrl };
}
