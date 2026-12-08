import "server-only";
import type { TenantDb } from "@/lib/tenant-db";
import { companyById } from "@/lib/tenant";
import { DOCUMENT_BUCKET, sha256Hex, storeDocument } from "@/lib/documents.server";
import type { DbDocument } from "@/lib/database.types";
import { readOcfPackage, OcfError } from "@/lib/ocf/package";
import { ocfToRows } from "@/lib/ocf/import";
import { ImportError, IMPORT_FOLDER, checkRows, draftRows, type Importer } from "./import.server";
import { MAX_IMPORT_ROWS } from "./spreadsheet.server";
import type { ImportTotals } from "./columns";

// OCF (Open Cap Format) cap-table import. Same contract as the spreadsheet import
// (lib/import/import.server.ts): the package is kept in the company's staging area while the admin
// previews it, every grant becomes an import_grant DRAFT in one batch, nothing is written to the cap
// table here. The rows go through the same checks (vesting, strike, duplicates in the file and against
// the company's active grants, totals). The package is re-read from staging at the draft step: rows
// are never taken from the browser. Mapping: lib/ocf/import.ts, docs/ocf.md.

/** "<sha256>.ocf.zip" or "<sha256>.ocf.json", always resolved under the caller's company. */
const OCF_STAGING_RE = /^([0-9a-f]{64})\.ocf\.(zip|json)$/;

export function isOcfUpload(fileName: string): boolean {
  return /\.(zip|json)$/i.test(fileName);
}

export function parseOcfStagingHandle(v: unknown): string | null {
  return typeof v === "string" && OCF_STAGING_RE.test(v) ? v : null;
}

const extOf = (handle: string) => handle.split(".").pop() as "zip" | "json";
const mimeOf = (ext: "zip" | "json") => (ext === "zip" ? "application/zip" : "application/json");

async function stage(db: TenantDb, fileName: string, bytes: Uint8Array): Promise<string> {
  const ext = fileName.toLowerCase().endsWith(".json") ? "json" : "zip";
  const handle = `${sha256Hex(bytes)}.ocf.${ext}`;
  const { error } = await db.storage.upload(DOCUMENT_BUCKET, db.storage.path(`staging/${handle}`), bytes, { contentType: mimeOf(ext), upsert: true });
  if (error) {
    console.error("[ocf import] staging upload failed:", error.message);
    throw new ImportError("Could not keep the file for the preview. Try again.", 502);
  }
  return handle;
}

async function readStaged(db: TenantDb, handle: string): Promise<Uint8Array> {
  const valid = parseOcfStagingHandle(handle);
  if (!valid) throw new ImportError("File not found.", 404);
  const { data: blob, error } = await db.storage.download(DOCUMENT_BUCKET, db.storage.path(`staging/${valid}`));
  if (error || !blob) throw new ImportError("File not found.", 404);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (`${sha256Hex(bytes)}.ocf.${extOf(valid)}` !== valid) throw new ImportError("File not found.", 404);
  return bytes;
}

export interface OcfImportOptions {
  optionType?: "SO" | "BSPCE";
  expectedTotal?: number | null;
}

/** Parse + map + run every check the draft step runs. */
async function previewBytes(db: TenantDb, fileName: string, bytes: Uint8Array, opts: OcfImportOptions) {
  const company = await companyById(db.companyId);
  if (!company) throw new ImportError("Company not found.", 404);
  let parsed;
  try {
    parsed = await readOcfPackage(fileName, bytes);
  } catch (e) {
    if (e instanceof OcfError) throw new ImportError(e.message, e.status);
    throw e;
  }
  const mapped = ocfToRows(parsed.pkg, { currency: company.currency, companyName: company.name, optionType: opts.optionType });
  if (mapped.rows.length > MAX_IMPORT_ROWS)
    throw new ImportError(`This package has ${mapped.rows.length} grants, the limit is ${MAX_IMPORT_ROWS} per import.`);
  const checked = await checkRows(db, mapped.rows, null, opts.expectedTotal ?? null);
  return { issuer: mapped.issuer, warnings: [...parsed.warnings, ...mapped.warnings], ...checked };
}

/** Upload step: stage the package, return the preview. */
export async function ocfUpload(db: TenantDb, fileName: string, bytes: Uint8Array, opts: OcfImportOptions = {}) {
  // Parse first: a file that is not an OCF package is refused before anything is stored.
  const preview = await previewBytes(db, fileName, bytes, opts);
  const staging = await stage(db, fileName, bytes);
  return { kind: "ocf" as const, staging, fileName, ...preview };
}

export async function ocfPreview(db: TenantDb, handle: string, fileName: string, opts: OcfImportOptions) {
  return previewBytes(db, fileName, await readStaged(db, handle), opts);
}

/** The package as the drafts' source document (same bytes = same document). */
async function storeOcfSource(imp: Importer, fileName: string, bytes: Uint8Array): Promise<DbDocument> {
  const { data: same } = await imp.db
    .from("documents")
    .select("*")
    .eq("folder", IMPORT_FOLDER)
    .eq("sha256", sha256Hex(bytes))
    .is("superseded_at", null)
    .limit(1);
  const reuse = ((same ?? []) as DbDocument[])[0];
  if (reuse) return reuse;
  return storeDocument(imp.db, {
    bytes,
    fileName,
    title: `Import: ${fileName}`.slice(0, 300),
    folder: IMPORT_FOLDER,
    note: "OCF package uploaded for a cap-table import",
    createdBy: imp.actor,
    via: imp.via,
    ocfPackage: true,
  });
}

export class TotalsMismatch extends Error {
  constructor(public totals: ImportTotals) {
    super(`The total does not match: expected ${totals.target}, the valid rows add up to ${totals.shares}. Tick "Create anyway" to draft them.`);
  }
}

/** Draft step: re-read the staged package, re-check, draft every valid grant. */
export async function ocfDraft(imp: Importer, handle: string, fileName: string, opts: OcfImportOptions & { confirmMismatch?: boolean }) {
  const ext = extOf(parseOcfStagingHandle(handle) ?? "x.ocf.zip");
  const name = fileName && fileName.toLowerCase().endsWith(`.${ext}`) ? fileName : `import.${ext}`;
  const bytes = await readStaged(imp.db, handle);
  const r = await previewBytes(imp.db, name, bytes, opts);
  if (r.totals.matches === false && !opts.confirmMismatch) throw new TotalsMismatch(r.totals);
  const doc = r.rows.some((x) => x.problems.length === 0) ? await storeOcfSource(imp, name, bytes) : { id: "", file_name: name };
  const drafts = await draftRows(imp, { id: doc.id, file_name: name }, r.rows, r.totals);
  return { ...drafts, warnings: r.warnings };
}
