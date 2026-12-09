// Turn raw database / storage / upstream errors into messages a user or an agent can act on.
// Pure: no I/O. The raw error is logged by the caller, never shown.

export type FriendlyErrorKind = "invalid_input" | "not_found" | "conflict" | "unavailable" | "internal";

export interface FriendlyError {
  kind: FriendlyErrorKind;
  message: string;
}

interface RawError {
  message?: unknown;
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  error?: unknown;
}

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** An HTML page (a proxy or firewall answered instead of the API), not a JSON error. */
export function looksLikeHtml(s: string): boolean {
  return /<\s*(!doctype|html|head|body|title)\b/i.test(s);
}

/** A request blocked by the upstream firewall (Cloudflare / WAF) before reaching the database. */
export function looksBlockedUpstream(s: string): boolean {
  return looksLikeHtml(s) && /cloudflare|attention required|access denied|sorry, you have been blocked|request blocked/i.test(s);
}

/** Supabase Storage error (upload, download, signed URL). */
export function friendlyStorageError(err: unknown): FriendlyError {
  const e = (err && typeof err === "object" ? err : {}) as RawError;
  const msg = text(e.message) || text(e.error);
  const status = Number(e.statusCode ?? e.status);
  if (looksLikeHtml(msg)) return { kind: "unavailable", message: "File storage is not reachable right now. Try again in a minute." };
  if (status === 413 || /payload too large|exceeded the maximum allowed size|too large/i.test(msg))
    return { kind: "invalid_input", message: "The file is too large for the document store (max 25 MB)." };
  if (/mime type|content type|invalid_mime/i.test(msg))
    return { kind: "invalid_input", message: "This file type is not accepted. Use PDF, PNG, JPEG, DOCX, XLSX, CSV or JSON." };
  if (status === 409 || /already exists|duplicate/i.test(msg))
    return { kind: "conflict", message: "A file is already stored at this place. Upload it again." };
  if (status === 404 || /not found|object not found|bucket not found/i.test(msg))
    return { kind: "not_found", message: "The file was not found in storage. Upload it again." };
  if (status === 429 || /rate limit|too many/i.test(msg))
    return { kind: "unavailable", message: "File storage is busy. Try again in a minute." };
  return { kind: "internal", message: "Could not store or read the file. Try again; if it keeps failing, contact an admin." };
}

/** PostgREST / Postgres error from a supabase-js query. */
export function friendlyDbError(err: unknown): FriendlyError {
  const e = (err && typeof err === "object" ? err : {}) as RawError;
  const msg = text(e.message);
  const code = text(e.code);
  if (looksBlockedUpstream(msg))
    return {
      kind: "invalid_input",
      message: "The request was blocked by the hosting firewall. Remove SQL-like text or unusual punctuation from the input and try again.",
    };
  if (looksLikeHtml(msg)) return { kind: "unavailable", message: "The database is not reachable right now. Try again in a minute." };
  if (code === "23505") return { kind: "conflict", message: "This record already exists." };
  if (code === "23503") return { kind: "invalid_input", message: "A referenced record does not exist (wrong id?)." };
  if (code === "23514" || code === "23502" || code === "22P02" || code === "22007" || code === "22003")
    return { kind: "invalid_input", message: "A value was rejected by the database (wrong format or out of range)." };
  // Our own triggers raise readable messages ("documents is append-only (DELETE blocked)").
  if (code === "P0001" && msg && msg.length <= 200) return { kind: "conflict", message: msg };
  if (code === "57014") return { kind: "unavailable", message: "The database took too long to answer. Try again." };
  return { kind: "internal", message: "Database error. Try again; if it keeps failing, contact an admin." };
}
