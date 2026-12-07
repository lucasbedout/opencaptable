import "server-only";
import { randomUUID } from "node:crypto";
import type { TenantDb } from "@/lib/tenant-db";
import { DOCUMENT_BUCKET, detectMimeType, sha256Hex, storeDocument } from "@/lib/documents.server";
import type { DbDocument } from "@/lib/database.types";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { recordedDefaultVesting } from "@/lib/vesting";
import { strikeTiersConfigured } from "@/lib/vesting-defaults";
import type { AgentIdentity } from "@/lib/agent/auth";
import { ToolError } from "@/lib/agent/tools";
import { MAX_PENDING_WITH_IMPORT, proposeChange } from "@/lib/agent/approvals";
import { computeTotals, guessMapping, normalizeRow, type ColumnMapping, type ImportField, type ImportRow, type ImportTotals } from "./columns";
import { MAX_IMPORT_ROWS, parseSpreadsheet, rowsFromSheet, type ParsedSheet } from "./spreadsheet.server";
import { duplicateProblems, grantArgsForRow, pendingDuplicateProblems, type ExistingGrant, type PendingDraft } from "./validate";
import { pdfText } from "./pdf.server";
import { FREE_LIMITS, extractGrants, resolveModel, type ExtractionResult } from "./llm.server";

// Onboarding by upload. Every row becomes a DRAFT (pending_changes, tool import_grant) in the
// company's approval inbox, linked to the uploaded file; nothing is written to the cap table until
// an admin applies the drafts. Used by /onboarding (admin session) and the import_cap_table MCP tool.

export class ImportError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface Importer {
  db: TenantDb;
  /** "admin:<email>" or "agent:<name>": proposes the drafts, shown in the inbox. */
  actor: string;
  /** "onboarding" | "mcp:<client>" | "api" */
  via: string;
}

export type FileKind = "sheet" | "pdf";

export function fileKind(fileName: string): FileKind | null {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "xlsx" || ext === "csv") return "sheet";
  if (ext === "pdf") return "pdf";
  return null;
}

/**
 * Store the uploaded file in the company's documents (it becomes the drafts' source), as an import
 * file: admins see it, holders never do, even once it is linked to their grant. The same bytes
 * uploaded again reuse the stored document instead of adding a copy.
 */
export async function storeImportFile(imp: Importer, fileName: string, bytes: Uint8Array): Promise<DbDocument> {
  const kind = fileKind(fileName);
  if (!kind) throw new ImportError("Upload an .xlsx, .csv or .pdf file.");
  const { data: same } = await imp.db
    .from("documents")
    .select("*")
    .eq("folder", IMPORT_FOLDER)
    .eq("sha256", sha256Hex(bytes))
    .is("superseded_at", null)
    .order("created_at", { ascending: false })
    .limit(10);
  const reuse = ((same ?? []) as DbDocument[]).find((d) => fileKind(d.file_name) === kind);
  if (reuse) return reuse;
  return storeDocument(imp.db, {
    bytes,
    fileName,
    title: `Import: ${fileName}`.slice(0, 300),
    folder: IMPORT_FOLDER,
    note: "Uploaded for a cap-table import",
    createdBy: imp.actor,
    via: imp.via,
  });
}

export const IMPORT_FOLDER = "import_source" as const;

/** The file being imported: the name the admin just uploaded and its bytes. */
export interface ImportSource {
  fileName: string;
  bytes: Uint8Array;
}

// Staging. The admin upload is kept in Storage under "<company_id>/staging/<sha256>.<ext>" while the
// admin previews it. It is NOT a document: no documents row, so no holder or admin list ever shows
// it and no signed URL can be made for it. It becomes a document only when drafts are created.
// The handle is "<sha256>.<ext>" and is always resolved under the caller's company prefix, so a
// handle from another company finds nothing (404). A staged object that never became a document is
// deleted after 30 days by the daily cleanup (lib/staging-cleanup.server.ts); documents never are.

const STAGING_RE = /^([0-9a-f]{64})\.(xlsx|csv|pdf)$/;

/** A valid staging handle, or null. */
export function parseStagingHandle(v: unknown): string | null {
  return typeof v === "string" && STAGING_RE.test(v) ? v : null;
}

/** "<sha256>.<ext>" for these bytes. Same bytes, same handle. */
export function stagingHandle(fileName: string, bytes: Uint8Array): string {
  const kind = fileKind(fileName);
  if (!kind) throw new ImportError("Upload an .xlsx, .csv or .pdf file.");
  return `${sha256Hex(bytes)}.${fileName.toLowerCase().split(".").pop()}`;
}

/** Keep the upload in this company's staging area (no documents row). Returns the handle. */
export async function stageImportFile(db: TenantDb, fileName: string, bytes: Uint8Array): Promise<string> {
  const handle = stagingHandle(fileName, bytes);
  const { error } = await db.storage.upload(DOCUMENT_BUCKET, db.storage.path(`staging/${handle}`), bytes, {
    contentType: detectMimeType(fileName, bytes),
    upsert: true,
  });
  if (error) {
    console.error("[import] staging upload failed:", error.message);
    throw new ImportError("Could not keep the file for the preview. Try again.", 502);
  }
  return handle;
}

/** The staged bytes for a handle, in THIS company only. Missing (or another company's) -> 404. */
export async function readStagedFile(db: TenantDb, handle: string): Promise<Uint8Array> {
  const valid = parseStagingHandle(handle);
  if (!valid) throw new ImportError("File not found.", 404);
  const { data: blob, error } = await db.storage.download(DOCUMENT_BUCKET, db.storage.path(`staging/${valid}`));
  if (error || !blob) throw new ImportError("File not found.", 404);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (`${sha256Hex(bytes)}.${valid.split(".")[1]}` !== valid) throw new ImportError("File not found.", 404);
  return bytes;
}

/** Bytes of an import file already registered as a document (agent imports, older sessions). */
export async function readStoredFile(db: TenantDb, documentId: string): Promise<{ doc: DbDocument; bytes: Uint8Array }> {
  const { data: doc } = await db.from("documents").select("*").eq("id", documentId).maybeSingle();
  if (!doc) throw new ImportError("File not found.", 404);
  const { data: blob, error } = await db.storage.download(DOCUMENT_BUCKET, doc.storage_path);
  if (error || !blob) throw new ImportError("File not found in storage.", 404);
  return { doc: doc as DbDocument, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

export interface SheetPreview {
  name: string;
  headers: string[];
  sample: string[][];
  rowCount: number;
  guess: ColumnMapping;
}

const show = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? "" : String(v)).slice(0, 120);

export async function previewSheets(src: ImportSource): Promise<SheetPreview[]> {
  const sheets = await parseSpreadsheet(src.fileName, src.bytes);
  if (sheets.length === 0) throw new ImportError("No table found in this file.");
  return sheets.map((s) => ({
    name: s.name,
    headers: s.headers,
    sample: s.rows.slice(0, 15).map((r) => r.map(show)),
    rowCount: s.rows.length,
    guess: guessMapping(s.headers),
  }));
}

/** Header names (or column indexes) per field -> indexes for this sheet. */
export function mappingFromInput(sheet: ParsedSheet, input: Partial<Record<ImportField, string | number>> | null | undefined): ColumnMapping {
  const guess = guessMapping(sheet.headers);
  if (!input) return guess;
  const out = { ...guess };
  for (const [field, v] of Object.entries(input) as [ImportField, string | number][]) {
    if (!(field in out)) continue;
    if (typeof v === "number" && Number.isInteger(v) && v >= -1 && v < sheet.headers.length) out[field] = v;
    else if (typeof v === "string") {
      const idx = sheet.headers.findIndex((h) => h.trim().toLowerCase() === v.trim().toLowerCase());
      if (idx < 0) throw new ImportError(`Column "${v}" not found. Columns: ${sheet.headers.join(", ")}`);
      out[field] = idx;
    }
  }
  return out;
}

export async function sheetRows(
  db: TenantDb,
  src: ImportSource,
  opts: { sheet?: string | null; mapping?: Partial<Record<ImportField, string | number>> | null; defaultType?: "BSPCE" | "BSA" | "SO" | null; expectedTotal?: number | null; vestingTemplate?: string | null }
) {
  const sheets = await parseSpreadsheet(src.fileName, src.bytes);
  const sheet = (opts.sheet ? sheets.find((s) => s.name === opts.sheet) : sheets[0]) ?? null;
  if (!sheet) throw new ImportError(opts.sheet ? `Sheet "${opts.sheet}" not found.` : "No table found in this file.");
  const mapping = mappingFromInput(sheet, opts.mapping);
  const parsed = rowsFromSheet(sheet, mapping, { equityType: opts.defaultType ?? null }, opts.expectedTotal ?? null);
  if (parsed.rowCount > MAX_IMPORT_ROWS)
    throw new ImportError(`This file has ${parsed.rowCount} rows, the limit is ${MAX_IMPORT_ROWS} per import: split the file.`);
  const checked = await checkRows(db, parsed.rows, parsed.totals.declaredTotal, opts.expectedTotal ?? null, sha256Hex(src.bytes), { vestingTemplate: opts.vestingTemplate ?? null });
  return { sheet: sheet.name, mapping, ...checked };
}

/** Active grants of this company with their holder's email (tenant-scoped, paged past the 1000-row cap). */
async function existingGrants(db: TenantDb): Promise<ExistingGrant[]> {
  const page = 1000;
  const emails = new Map<string, string>();
  for (let from = 0; ; from += page) {
    const { data, error } = await db.from("company_members").select("user_id, email").order("user_id").range(from, from + page - 1);
    if (error) throw new ImportError("Could not read the current holders.", 500);
    for (const m of data ?? []) emails.set(m.user_id, m.email);
    if (!data || data.length < page) break;
  }
  const out: ExistingGrant[] = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await db
      .from("allocations")
      .select("id, user_id, equity_type, shares, grant_date")
      .is("cancelled_at", null)
      .order("id")
      .range(from, from + page - 1);
    if (error) throw new ImportError("Could not read the current grants.", 500);
    for (const g of data ?? []) {
      const email = emails.get(g.user_id);
      if (email) out.push({ email, equity_type: g.equity_type, shares: g.shares, grant_date: g.grant_date });
    }
    if (!data || data.length < page) break;
  }
  return out;
}

/**
 * Grants already proposed and still pending in this company's approval inbox (import_grant and
 * create_grant drafts). `sameFile` marks drafts whose source document has these bytes (`fileHash`):
 * the same file imported again under another name.
 */
export async function pendingDrafts(db: TenantDb, fileHash: string | null): Promise<PendingDraft[]> {
  const sameFileDocs = new Set<string>();
  if (fileHash) {
    const { data, error } = await db.from("documents").select("id").eq("sha256", fileHash).limit(50);
    if (error) throw new ImportError("Could not read the stored files.", 500);
    for (const d of (data ?? []) as { id: string }[]) sameFileDocs.add(d.id);
  }
  const { data, error } = await db
    .from("pending_changes")
    .select("tool, args, document_id, expires_at")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(2000);
  if (error) throw new ImportError("Could not read the approval inbox.", 500);
  const now = Date.now();
  const out: PendingDraft[] = [];
  for (const c of (data ?? []) as { tool: string; args: unknown; document_id: string | null; expires_at: string | null }[]) {
    if (c.tool !== "import_grant" && c.tool !== "create_grant") continue;
    if (c.expires_at && Date.parse(c.expires_at) <= now) continue;
    const a = (c.args && typeof c.args === "object" ? c.args : {}) as Record<string, unknown>;
    if (typeof a.email !== "string" || typeof a.equity_type !== "string" || typeof a.shares !== "number" || typeof a.grant_date !== "string") continue;
    const docId = c.document_id ?? (typeof a.document_id === "string" ? a.document_id : null);
    out.push({ email: a.email, equity_type: a.equity_type, shares: a.shares, grant_date: a.grant_date, sameFile: !!docId && sameFileDocs.has(docId) });
  }
  return out;
}

/**
 * Every check the draft step runs, applied in the preview: vesting terms, strike, duplicates (in the
 * file, against the company's active grants, and against drafts already waiting in the approval
 * inbox, R2-3). A row that would fail carries the reason in `problems` and is not counted as valid, so
 * "Create N drafts" creates N drafts. `fileHash` (SHA-256 of the file) spots the same file imported
 * again under another name.
 */
export async function checkRows(db: TenantDb, rows: ImportRow[], declaredTotal: number | null, expectedTotal: number | null, fileHash: string | null = null, opts: { vestingTemplate?: string | null } = {}) {
  const facts = await getCompanyFacts(db.companyId);
  const dupes = duplicateProblems(rows, await existingGrants(db));
  const pending = pendingDuplicateProblems(rows, await pendingDrafts(db, fileHash));
  const placeholder = { id: "00000000-0000-0000-0000-000000000000", file_name: "" };
  const out = rows.map((r) => {
    if (r.problems.length) return r;
    // Already waiting in the inbox: that is the only thing to say about the row.
    const waiting = pending.get(r.line);
    if (waiting) return { ...r, problems: [waiting] };
    const problems = [...grantArgsForRow(r, facts, placeholder, opts).problems];
    const dupe = dupes.get(r.line);
    if (dupe) problems.push(dupe);
    return problems.length ? { ...r, problems } : r;
  });
  const strikeFromFile = out.some((r) => r.strike_price !== null);
  return {
    rows: out,
    totals: computeTotals(out, declaredTotal, expectedTotal),
    /** Shown once in the preview instead of a per-row comparison with a tier that does not exist. */
    /** The preview preselects the company default for rows without vesting when one is recorded. */
    defaultVestingRecorded: recordedDefaultVesting(facts) !== null,
    strikeNote: strikeTiersConfigured(facts)
      ? null
      : strikeFromFile
        ? "No strike tiers set for this company: strike taken from the file."
        : null,
  };
}

/** PDF -> local text -> LLM -> normalized rows. Free usage is reserved before the model is called. */
export async function pdfRows(db: TenantDb, src: ImportSource) {
  const { text, pages } = await pdfText(src.bytes);
  if (pages > FREE_LIMITS.maxPagesPerDocument) throw new ImportError(`This PDF has ${pages} pages; the limit is ${FREE_LIMITS.maxPagesPerDocument} per document.`);
  if (text.replace(/\s/g, "").length < 40) throw new ImportError("No text found in this PDF (a scan?). Upload a text PDF or use a spreadsheet.");
  const resolved = await resolveModel(db).catch(() => {
    throw new ImportError(
      "Reading PDFs is not available right now: add your company's own model key in /admin, or upload a spreadsheet.",
      503
    );
  });
  if (resolved.source === "free") {
    const ok = await db.reserveImportUsage(1, pages, FREE_LIMITS.documents, FREE_LIMITS.pages);
    if (!ok)
      throw new ImportError(
        `Free AI reading is capped at ${FREE_LIMITS.documents} documents and ${FREE_LIMITS.pages} pages a month per company. Add your own model key in /admin to continue.`,
        429
      );
  }
  const result = await extractGrants(text, resolved);
  const rows = rowsFromExtraction(result.grants);
  const checked = await checkRows(db, rows, null, null, sha256Hex(src.bytes));
  return { pages, model: result.model, source: resolved.source, notes: result.notes, ...checked };
}

/** Extracted grants -> import rows. The type comes from the label as written when there is one. */
export function rowsFromExtraction(grants: ExtractionResult["grants"]): ImportRow[] {
  return grants.map((g, i) =>
    normalizeRow(i + 1, (f) => {
      const map: Record<ImportField, unknown> = {
        email: g.holder_email,
        full_name: g.holder_name,
        shares: g.shares,
        // The label as written decides, through the same alias table as spreadsheets: the model's
        // three-way enum cannot say "ABSA" or "BSA AIR" and would turn them into a BSA.
        equity_type: g.instrument_label?.trim() ? g.instrument_label : g.equity_type,
        grant_date: g.grant_date,
        strike_price: g.strike_price,
        vesting_start_date: g.vesting_start_date,
        grant_reference: g.grant_reference,
        status: "signed",
        cliff_months: g.cliff_months,
        vesting_months: g.vesting_months,
        subscription_price: g.subscription_price,
        vesting_schedule: null,
      };
      return map[f];
    }, { equityType: null })
  );
}

/** Rows typed or corrected by an admin in the review screen: re-validated here, never trusted. */
export function rowsFromInput(input: unknown): ImportRow[] {
  if (!Array.isArray(input)) throw new ImportError("rows must be a list");
  if (input.length > MAX_IMPORT_ROWS) throw new ImportError(`At most ${MAX_IMPORT_ROWS} rows per import.`);
  return input.map((r, i) => {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    // Reviewed rows come back as ImportRow objects: their schedule is the parsed yearly_percentages.
    return normalizeRow(
      typeof o.line === "number" ? o.line : i + 1,
      (f) => (f === "vesting_schedule" ? (o.vesting_schedule ?? o.yearly_percentages) : o[f]),
      { equityType: null }
    );
  });
}

export interface DraftResult {
  batchId: string;
  drafted: { line: number; change_id: string; summary: string }[];
  skipped: { line: number; problems: string[] }[];
  totals: ImportTotals;
}

/** One import_grant draft per valid row, all in one batch, linked to the uploaded document. */
export async function draftRows(imp: Importer, doc: Pick<DbDocument, "id" | "file_name">, rows: ImportRow[], totals: ImportTotals, opts: { vestingTemplate?: string | null } = {}): Promise<DraftResult> {
  const facts = await getCompanyFacts(imp.db.companyId);
  const agent: AgentIdentity = {
    id: "import",
    companyId: imp.db.companyId,
    name: imp.actor,
    scopes: ["read", "write"],
    mode: "approval",
    actor: imp.actor,
    via: imp.via,
    clientName: null,
  };
  const batchId = randomUUID();
  const result: DraftResult = { batchId, drafted: [], skipped: [], totals };
  for (const row of rows) {
    if (row.problems.length) {
      result.skipped.push({ line: row.line, problems: row.problems });
      continue;
    }
    const { args, problems } = grantArgsForRow(row, facts, doc, opts);
    if (problems.length) {
      result.skipped.push({ line: row.line, problems });
      continue;
    }
    try {
      const r = (await proposeChange("import_grant", args, agent, { batchId, maxPending: MAX_PENDING_WITH_IMPORT })) as {
        status: string;
        change_id?: string;
        summary?: string;
      };
      if (r.change_id) result.drafted.push({ line: row.line, change_id: r.change_id, summary: r.summary ?? "" });
      else result.skipped.push({ line: row.line, problems: ["nothing to change"] });
    } catch (e) {
      result.skipped.push({ line: row.line, problems: [e instanceof ToolError ? e.message : "could not be drafted"] });
      if (!(e instanceof ToolError)) console.error("[import] draft failed", e);
    }
  }
  return result;
}
