import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { TenantDb } from "@/lib/tenant-db";
import type { DbDocument, DocumentFolder } from "@/lib/database.types";
import { DOCUMENT_FOLDERS } from "@/lib/documents";
import { fileExtension, sanitizeFilename } from "@/lib/filenames";
import { friendlyDbError, friendlyStorageError } from "@/lib/storage-errors";
import { encryptionEnabled, signDownloadToken } from "@/lib/field-crypto.server";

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

/**
 * OCF cap-table packages (.zip, or a manifest .json). Accepted ONLY as the source file of a cap-table
 * import (StoreDocumentInput.ocfPackage), never as an ordinary document upload.
 */
const OCF_MIME_BY_EXT: Record<string, string> = { zip: "application/zip", json: "application/json" };

export class DocumentError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const STATUS_BY_KIND = { invalid_input: 400, not_found: 404, conflict: 409, unavailable: 503, internal: 500 } as const;

/** Log the raw storage error server-side; give the caller a message a person can act on. */
function storageFailure(where: string, err: unknown): DocumentError {
  console.error(`[documents] storage ${where} failed:`, err && typeof err === "object" && "message" in err ? (err as { message: unknown }).message : err);
  const f = friendlyStorageError(err);
  return new DocumentError(f.message, STATUS_BY_KIND[f.kind]);
}

function dbFailure(where: string, err: unknown): DocumentError {
  console.error(`[documents] ${where} failed:`, err && typeof err === "object" && "message" in err ? (err as { message: unknown }).message : err);
  const f = friendlyDbError(err);
  return new DocumentError(f.message, STATUS_BY_KIND[f.kind]);
}

export function isFolder(v: unknown): v is DocumentFolder {
  return typeof v === "string" && (DOCUMENT_FOLDERS as readonly string[]).includes(v);
}

/** MIME type from the extension, confirmed by the file's first bytes. Rejects anything else. */
export function detectMimeType(
  fileName: string,
  bytes: Uint8Array,
  opts: { ocfPackage?: boolean; registerPayload?: boolean } = {}
): string {
  const ext = fileExtension(sanitizeFilename(fileName));
  // A register import's JSON payload, kept as its original (ADR-0007, lib/register/import). Accepted
  // ONLY from that code path, never as an ordinary document upload.
  if (opts.registerPayload && ext === "json") {
    try {
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new DocumentError("The file content does not match its .json extension.");
    }
    return "application/json";
  }
  if (opts.ocfPackage && OCF_MIME_BY_EXT[ext]) {
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    let json = false;
    if (ext === "json") {
      try {
        json = typeof JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "")) === "object";
      } catch {
        json = false;
      }
    }
    if ((ext === "zip" && !zip) || (ext === "json" && !json)) throw new DocumentError(`The file content does not match its .${ext} extension.`);
    return OCF_MIME_BY_EXT[ext];
  }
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

/**
 * A new object path under this company: "<company_id>/<folder>/<uuid>.<ext>". Built from ids only:
 * the user's file name never reaches the path (it is stored on the row, sanitized). The extension
 * comes from the sanitized name and is letters/digits only.
 */
export function newStoragePath(db: TenantDb, folder: DocumentFolder, fileName: string, id: string = randomUUID()): string {
  const ext = fileExtension(sanitizeFilename(fileName)) || "bin";
  return db.storage.path(`${folder}/${id}.${ext}`);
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
  /** The source of an OCF cap-table import: .zip / .json are accepted (lib/import/ocf.server.ts only). */
  ocfPackage?: boolean;
}

/** Upload bytes to the private bucket and register them. Returns the document row. */
export async function storeDocument(db: TenantDb, input: StoreDocumentInput): Promise<DbDocument> {
  if (input.bytes.byteLength === 0) throw new DocumentError("The file is empty.");
  if (input.bytes.byteLength > MAX_DOCUMENT_BYTES) throw new DocumentError("The file is larger than 25 MB.");
  const mime = detectMimeType(input.fileName, input.bytes, { ocfPackage: input.ocfPackage === true });
  const path = newStoragePath(db, input.folder, input.fileName);
  const { error: upErr } = await db.storage.upload(DOCUMENT_BUCKET, path, input.bytes, { contentType: mime, upsert: false });
  if (upErr) throw storageFailure("upload", upErr);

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
 * Put bytes in the bucket WITHOUT registering them (no documents row): an agent upload waiting for
 * an admin's approval. Applying the draft calls finalizeUpload on the same path with the same id.
 * Until then nobody can reach the object: there is no row to sign a URL for.
 */
export async function stageDocumentBytes(
  db: TenantDb,
  input: { bytes: Uint8Array; fileName: string; folder: DocumentFolder; id: string; registerPayload?: boolean }
): Promise<{ storagePath: string; sha256: string; mime: string; size: number }> {
  if (input.bytes.byteLength === 0) throw new DocumentError("The file is empty.");
  if (input.bytes.byteLength > MAX_DOCUMENT_BYTES) throw new DocumentError("The file is larger than 25 MB.");
  const mime = detectMimeType(input.fileName, input.bytes, { registerPayload: input.registerPayload === true });
  const storagePath = newStoragePath(db, input.folder, input.fileName, input.id);
  const { error } = await db.storage.upload(DOCUMENT_BUCKET, storagePath, input.bytes, { contentType: mime, upsert: false });
  if (error) throw storageFailure("upload", error);
  return { storagePath, sha256: sha256Hex(input.bytes), mime, size: input.bytes.byteLength };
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
  /** Use this id for the new row (an approved agent upload whose id was handed out as a draft). */
  id?: string;
  /** Refuse the file unless its bytes hash to this (the hash checked when it was staged). */
  expectedSha256?: string;
  /** The kept payload of a register import: .json is accepted (lib/register/import only). */
  registerPayload?: boolean;
}): Promise<DbDocument> {
  // The path must be one this company was handed: "<company_id>/<folder>/<uuid>/<name>".
  if (!input.storagePath.startsWith(`${db.companyId}/${input.folder}/`) || input.storagePath.includes(".."))
    throw new DocumentError("Storage path does not match this company and folder.");
  const { data: blob, error } = await db.storage.download(DOCUMENT_BUCKET, input.storagePath);
  if (error || !blob) {
    if (error) console.error("[documents] storage download failed:", error.message);
    throw new DocumentError("The uploaded file was not found. Upload it again.", 404);
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOCUMENT_BYTES) throw new DocumentError("Invalid file size.");
  const mime = detectMimeType(input.fileName, bytes, { registerPayload: input.registerPayload === true });
  const sha256 = sha256Hex(bytes);
  if (input.expectedSha256 && input.expectedSha256 !== sha256)
    throw new DocumentError("The stored file does not match the one that was proposed. Upload it again.", 409);
  // A browser upload went straight to Storage through a signed upload URL, in plaintext: encrypt it
  // in place (same path) before the row exists. An agent's staged file is already encrypted (skipped).
  try {
    await db.storage.encryptInPlace(DOCUMENT_BUCKET, input.storagePath, mime);
  } catch (e) {
    throw storageFailure("encrypt", e);
  }
  return registerDocument(db, {
    id: input.id,
    storagePath: input.storagePath,
    fileName: input.fileName,
    title: input.title,
    folder: input.folder,
    mime,
    size: bytes.byteLength,
    sha256,
    note: input.note,
    createdBy: input.createdBy,
    via: input.via,
    replacesId: input.replacesId,
  });
}

async function registerDocument(db: TenantDb, d: {
  id?: string;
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
    if (error) throw dbFailure("read the document to replace", error);
    if (!old) throw new DocumentError("The document to replace does not exist.", 404);
    if (old.superseded_at) throw new DocumentError("That document was already replaced. Replace its latest version.", 409);
  }
  const fileName = sanitizeFilename(d.fileName);
  const title = (d.title?.replace(/[\p{Cc}\p{Cf}]/gu, "").trim() || fileName).slice(0, 300);
  const { data, error } = await supabase
    .from("documents")
    .insert({
      ...(d.id ? { id: d.id } : {}),
      folder: d.folder,
      title,
      file_name: fileName,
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
  if (error) throw dbFailure("register the document", error);

  if (d.replacesId) {
    await supabase
      .from("documents")
      .update({ superseded_at: new Date().toISOString(), superseded_by: d.createdBy })
      .eq("id", d.replacesId);
    // The new version takes over the old one's links, so holders keep seeing the current file.
    const { data: links } = await supabase
      .from("document_links")
      .select("allocation_id, profile_id, company_fact_id, shareholder_account_id")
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
 * The plaintext bytes of a document row read through `db` (so it belongs to that company), decrypted
 * server-side. Call only after checking the caller may read the document.
 */
export async function readDocumentBytes(db: TenantDb, doc: { company_id: string; storage_path: string }): Promise<Uint8Array> {
  const { data, error } = await db.storage.downloadForRow(DOCUMENT_BUCKET, doc);
  if (error || !data) {
    if (error) console.error("[documents] storage download failed:", error.message);
    throw new DocumentError("The file could not be read. Try again.", 500);
  }
  return new Uint8Array(await data.arrayBuffer());
}

/** A download response for a document's plaintext bytes (streamed, never cached). */
export function documentResponse(bytes: Uint8Array, doc: { file_name: string; mime_type?: string | null }): Response {
  const name = sanitizeFilename(doc.file_name);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const CHUNK = 1024 * 1024;
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, Math.min(offset + CHUNK, bytes.byteLength)));
      offset += CHUNK;
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": doc.mime_type || "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Short-lived download link for a document row read through `db` (so it belongs to that company).
 * Call only after checking the caller may read the document. Only when encryption is off: the
 * Storage object is served as stored. With encryption on, see agentDownloadUrl.
 */
export async function signedDocumentUrl(
  db: TenantDb,
  doc: { company_id: string; storage_path: string; file_name: string },
  seconds = SIGNED_URL_SECONDS
): Promise<string> {
  const { data, error } = await db.storage.signedUrlForRow(DOCUMENT_BUCKET, doc, seconds, sanitizeFilename(doc.file_name));
  if (error || !data) {
    if (error) console.error("[documents] signed URL failed:", error.message);
    throw new DocumentError("Could not create a download link. Try again.", 500);
  }
  return data.signedUrl;
}

/**
 * A 2-minute app URL an agent can fetch without a session (MCP get_document): an HMAC over the
 * company, the document and the expiry (lib/field-crypto.server.ts). The route streams the decrypted
 * file. Without encryption, the Storage signed URL as before.
 */
export async function agentDownloadUrl(db: TenantDb, doc: { id: string; company_id: string; storage_path: string; file_name: string }, seconds = SIGNED_URL_SECONDS): Promise<string> {
  if (!encryptionEnabled()) return signedDocumentUrl(db, doc, seconds);
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const base = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\\n/g, "").trim().replace(/\/+$/, "");
  return `${base}/api/documents/${doc.id}/download?c=${db.companyId}&t=${signDownloadToken(db.companyId, doc.id, exp)}`;
}

/** Signed upload URL for an admin's browser: the file goes straight to Storage, not through our API. */
export async function createUploadUrl(db: TenantDb, folder: DocumentFolder, fileName: string) {
  const path = newStoragePath(db, folder, fileName);
  const { data, error } = await db.storage.createSignedUploadUrl(DOCUMENT_BUCKET, path);
  if (error || !data) throw storageFailure("prepare upload", error ?? { message: "no data" });
  return { path, token: data.token, signedUrl: data.signedUrl };
}
