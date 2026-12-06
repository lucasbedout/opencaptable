import "server-only";
import { randomUUID } from "node:crypto";
import type { TenantDb } from "@/lib/tenant-db";
import { DOCUMENT_BUCKET, storeDocument } from "@/lib/documents.server";
import type { DbDocument } from "@/lib/database.types";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { getStrikePrice, parseDateOnly } from "@/lib/calculations";
import type { AgentIdentity } from "@/lib/agent/auth";
import { ToolError } from "@/lib/agent/tools";
import { MAX_PENDING_WITH_IMPORT, proposeChange } from "@/lib/agent/approvals";
import { computeTotals, guessMapping, normalizeRow, type ColumnMapping, type ImportField, type ImportRow, type ImportTotals } from "./columns";
import { MAX_IMPORT_ROWS, parseSpreadsheet, rowsFromSheet, type ParsedSheet } from "./spreadsheet.server";
import { pdfText } from "./pdf.server";
import { FREE_LIMITS, extractGrants, resolveModel } from "./llm.server";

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

/** Store the uploaded file in the company's documents (it becomes the drafts' source). */
export async function storeImportFile(imp: Importer, fileName: string, bytes: Uint8Array): Promise<DbDocument> {
  const kind = fileKind(fileName);
  if (!kind) throw new ImportError("Upload an .xlsx, .csv or .pdf file.");
  return storeDocument(imp.db, {
    bytes,
    fileName,
    title: `Import: ${fileName}`.slice(0, 300),
    folder: kind === "pdf" ? "grant_letters" : "register",
    note: "Uploaded for a cap-table import",
    createdBy: imp.actor,
    via: imp.via,
  });
}

async function readStoredFile(db: TenantDb, documentId: string): Promise<{ doc: DbDocument; bytes: Uint8Array }> {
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

export async function previewSheets(db: TenantDb, documentId: string): Promise<SheetPreview[]> {
  const { doc, bytes } = await readStoredFile(db, documentId);
  const sheets = await parseSpreadsheet(doc.file_name, bytes);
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
  documentId: string,
  opts: { sheet?: string | null; mapping?: Partial<Record<ImportField, string | number>> | null; defaultType?: "BSPCE" | "BSA" | "SO" | null; expectedTotal?: number | null }
) {
  const { doc, bytes } = await readStoredFile(db, documentId);
  const sheets = await parseSpreadsheet(doc.file_name, bytes);
  const sheet = (opts.sheet ? sheets.find((s) => s.name === opts.sheet) : sheets[0]) ?? null;
  if (!sheet) throw new ImportError(opts.sheet ? `Sheet "${opts.sheet}" not found.` : "No table found in this file.");
  const mapping = mappingFromInput(sheet, opts.mapping);
  return { doc, sheet: sheet.name, mapping, ...rowsFromSheet(sheet, mapping, { equityType: opts.defaultType ?? null }, opts.expectedTotal ?? null) };
}

/** PDF -> local text -> LLM -> normalized rows. Free usage is reserved before the model is called. */
export async function pdfRows(db: TenantDb, documentId: string) {
  const { doc, bytes } = await readStoredFile(db, documentId);
  const { text, pages } = await pdfText(bytes);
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
  const rows = result.grants.map((g, i) =>
    normalizeRow(i + 1, (f) => {
      const map: Record<ImportField, unknown> = {
        email: g.holder_email,
        full_name: g.holder_name,
        shares: g.shares,
        equity_type: g.equity_type,
        grant_date: g.grant_date,
        strike_price: g.strike_price,
        vesting_start_date: g.vesting_start_date,
        grant_reference: g.grant_reference,
        status: "signed",
        cliff_months: g.cliff_months,
        vesting_months: g.vesting_months,
        subscription_price: g.subscription_price,
      };
      return map[f];
    }, { equityType: null })
  );
  return { doc, pages, model: result.model, source: resolved.source, notes: result.notes, rows, totals: computeTotals(rows, null) };
}

/** Rows typed or corrected by an admin in the review screen: re-validated here, never trusted. */
export function rowsFromInput(input: unknown): ImportRow[] {
  if (!Array.isArray(input)) throw new ImportError("rows must be a list");
  if (input.length > MAX_IMPORT_ROWS) throw new ImportError(`At most ${MAX_IMPORT_ROWS} rows per import.`);
  return input.map((r, i) => {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    return normalizeRow(typeof o.line === "number" ? o.line : i + 1, (f) => o[f], { equityType: null });
  });
}

export interface DraftResult {
  batchId: string;
  drafted: { line: number; change_id: string; summary: string }[];
  skipped: { line: number; problems: string[] }[];
  totals: ImportTotals;
}

/** One import_grant draft per valid row, all in one batch, linked to the uploaded document. */
export async function draftRows(imp: Importer, doc: Pick<DbDocument, "id" | "file_name">, rows: ImportRow[], totals: ImportTotals): Promise<DraftResult> {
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
    const args: Record<string, unknown> = {
      email: row.email,
      full_name: row.full_name,
      shares: row.shares,
      equity_type: row.equity_type,
      grant_date: row.grant_date,
      // No strike in the file: the company's strike tier for that date (a warning shows if it differs later).
      strike_price: row.strike_price ?? getStrikePrice(parseDateOnly(row.grant_date!), facts.strikeTiers).price,
      status: row.status,
      document_id: doc.id,
      reason: `Imported from ${doc.file_name}, line ${row.line}`,
    };
    if (row.vesting_start_date) args.vesting_start_date = row.vesting_start_date;
    if (row.grant_reference) args.grant_reference = row.grant_reference;
    if (row.cliff_months !== null) args.cliff_months = row.cliff_months;
    if (row.vesting_months !== null && row.vesting_months > 0) args.vesting_months = row.vesting_months;
    if (row.equity_type === "BSA" || row.subscription_price !== null) args.subscription_price = row.subscription_price ?? 0;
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
