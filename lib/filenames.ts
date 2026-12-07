// File names supplied by users and agents. Pure: no I/O, safe in any bundle.
//
// A file name is display data only. It is stored on the documents row and used as the download
// name. It never builds a storage path: paths come from ids (see newStoragePath in
// lib/documents.server.ts).

export const MAX_FILENAME_LENGTH = 200;
const FALLBACK_BASE = "document";

/** The extension of a (sanitized) name, lowercase, without the dot. "" when there is none. */
export function fileExtension(name: string): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

/**
 * A safe display / download name:
 * - drops any directory part ("../../etc/passwd.pdf" -> "passwd.pdf"), forward or back slashes;
 * - drops control and invisible format characters;
 * - keeps letters (any script), digits, dot, dash, underscore and space; anything else becomes "_";
 * - collapses runs of spaces / underscores, trims leading dots, spaces and dashes (no hidden files,
 *   no ".."), trims trailing dots and spaces;
 * - at most MAX_FILENAME_LENGTH characters, the extension kept;
 * - never empty ("document" plus the extension when nothing else is left).
 */
export function sanitizeFilename(raw: unknown, maxLength = MAX_FILENAME_LENGTH): string {
  let name = typeof raw === "string" ? raw : "";
  name = name.normalize("NFC");
  // Control and format characters (NUL, newlines, RTL overrides, zero-width) out first, so they
  // cannot hide a separator.
  name = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
  // Keep only the last path component.
  name = name.split(/[\\/]/).pop() ?? "";
  name = name
    .replace(/[^\p{L}\p{M}\p{N}._ -]+/gu, "_")
    .replace(/\s+/g, " ")
    .replace(/_+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/[\s.]+$/, "");

  const ext = fileExtension(name);
  let base = ext ? name.slice(0, -(ext.length + 1)) : name;
  base = base.replace(/^[\s._-]+/, "").replace(/[\s._-]+$/, "");
  const suffix = ext ? `.${ext}` : "";
  const room = Math.max(1, maxLength - suffix.length);
  // Cut on code points, not UTF-16 units, so a letter outside the BMP is never split.
  base = Array.from(base).slice(0, room).join("").replace(/[\s._-]+$/, "");
  if (!base) base = FALLBACK_BASE;
  return `${base}${suffix}`;
}
