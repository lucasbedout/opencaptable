import "server-only";
import { randomUUID } from "node:crypto";
// Register import through the company-scoped client:
//   inspect  -> parse a file, guess its mapping; stores nothing
//   stage    -> keep an ENCRYPTED copy, one staged row per spreadsheet row, a batch to review
//   review   -> buildPlan(): what publishing would write, open problems, differences
//   decide   -> record an admin decision on one problem
//   publish  -> register_import_publish(): everything in one database transaction, or nothing;
//               then keep the original file as an admin-only import_source document (hash checked)
//   abandon  -> close the batch; the same file can be staged again
//   purge    -> past staging_expires_at, remove the encrypted copy and empty the staged rows
// No AI: no cell is ever sent to a model. Nothing here invites or emails anyone.
import type { TenantDb } from "@/lib/tenant-db";
import type { DbRegisterImportBatch, DbRegisterImportFile } from "@/lib/database.types";
import { detectMimeType, finalizeUpload, newStoragePath, sha256Hex, stageDocumentBytes, DocumentError, MAX_DOCUMENT_BYTES } from "@/lib/documents.server";
import { sanitizeFilename } from "@/lib/filenames";
import { decryptBytes, encryptBytes, secretsConfigured } from "@/lib/secrets.server";
import { loadLedger } from "../ledger.server";
import { readAll } from "../read-all.server";
import { RegisterError, type Attribution } from "../setup.server";
import { ROLES, type SheetMapping } from "./layout";
import type { StagedRow } from "./normalize";
import { buildPlan, rowLabel, validResolution, type ExistingRegister, type Plan, type Resolution } from "./plan";
import { stageSheets, type SheetSummary } from "./stage";
import { MAX_REGISTER_IMPORT_ROWS, readWorkbook } from "./workbook.server";

export const STAGING_BUCKET = "register-import-staging";
const PURPOSE = "register-import-staging";
export const MAX_IMPORT_FILES = 5;

export interface UploadedFile {
  name: string;
  bytes: Uint8Array;
}
export type ChosenMappings = Record<number, Record<string, SheetMapping>>; // file index -> sheet -> mapping

const aad = (batchId: string, fileIndex: number) => `register-import:${batchId}:${fileIndex}`;

function checkFiles(files: UploadedFile[]) {
  if (files.length === 0) throw new RegisterError("add at least one .xlsx or .csv file", 400);
  if (files.length > MAX_IMPORT_FILES) throw new RegisterError(`at most ${MAX_IMPORT_FILES} files per import`, 400);
  for (const f of files) {
    if (f.bytes.byteLength === 0) throw new RegisterError(`${f.name} is empty`, 400);
    if (f.bytes.byteLength > MAX_DOCUMENT_BYTES) throw new RegisterError(`${f.name} is larger than 25 MB`, 400);
    const ext = f.name.toLowerCase().split(".").pop();
    if (ext !== "xlsx" && ext !== "csv") throw new RegisterError(`${f.name}: use .xlsx or .csv`, 400);
    try {
      detectMimeType(f.name, f.bytes);
    } catch (e) {
      throw new RegisterError(e instanceof DocumentError ? `${f.name}: ${e.message}` : `${f.name} cannot be read`, 400);
    }
  }
}

async function savedMappings(db: TenantDb, source: string): Promise<Record<string, SheetMapping>> {
  const { data, error } = await db.from("register_import_mappings").select("signature, mapping").eq("source", source).is("archived_at", null);
  if (error) throw new RegisterError("could not read saved mappings", 500);
  return Object.fromEntries((data ?? []).map((m) => [m.signature, m.mapping as unknown as SheetMapping]));
}

async function parseAll(db: TenantDb, files: UploadedFile[], source: string, chosen: ChosenMappings) {
  const saved = await savedMappings(db, source);
  const perFile: { name: string; sha256: string; sheets: SheetSummary[] }[] = [];
  const rows: StagedRow[] = [];
  for (const [i, f] of files.entries()) {
    let sheets;
    try {
      sheets = await readWorkbook(f.name, f.bytes);
    } catch {
      throw new RegisterError(`${f.name} cannot be read as a spreadsheet`, 400);
    }
    const s = stageSheets(i, sheets, validMappings(chosen[i]), saved);
    perFile.push({ name: sanitizeFilename(f.name), sha256: sha256Hex(f.bytes), sheets: s.sheets });
    rows.push(...s.rows);
  }
  if (rows.length > MAX_REGISTER_IMPORT_ROWS) throw new RegisterError(`more than ${MAX_REGISTER_IMPORT_ROWS} rows: split the import`, 400);
  return { perFile, rows };
}

function validMappings(m: Record<string, SheetMapping> | undefined): Record<string, SheetMapping> {
  const out: Record<string, SheetMapping> = {};
  for (const [sheet, v] of Object.entries(m ?? {})) {
    if (!v || (v.role !== "ignore" && !(ROLES as readonly string[]).includes(v.role))) throw new RegisterError(`sheet ${sheet}: unknown role`, 400);
    const cols = v.columns ?? {};
    if (Object.values(cols).some((c) => !Number.isInteger(c) || c < 0 || c > 500)) throw new RegisterError(`sheet ${sheet}: column numbers must be 0-500`, 400);
    out[sheet] = { role: v.role, columns: cols };
  }
  return out;
}

/** Parse and guess, store nothing: the admin checks the mapping before anything is kept. */
export async function inspectFiles(db: TenantDb, files: UploadedFile[], source = "equify", chosen: ChosenMappings = {}) {
  checkFiles(files);
  const { perFile, rows } = await parseAll(db, files, source, chosen);
  const dup = await duplicates(db, perFile.map((f) => f.sha256));
  return {
    files: perFile.map((f) => ({ ...f, already_in_batch: dup.get(f.sha256) ?? null })),
    rows: rows.length,
    by_role: Object.fromEntries(ROLES.map((r) => [r, rows.filter((x) => x.role === r).length])),
  };
}

async function duplicates(db: TenantDb, hashes: string[]) {
  const { data, error } = await db.from("register_import_files").select("sha256, batch_id").in("sha256", hashes).is("released_at", null);
  if (error) throw new RegisterError("could not check earlier imports", 500);
  return new Map((data ?? []).map((d) => [d.sha256, d.batch_id]));
}

/**
 * Keep the files (encrypted) and their rows as a batch to review. The same file (same bytes) in a
 * batch that is not abandoned is refused, so an export cannot be imported twice by accident.
 */
export async function stageBatch(
  db: TenantDb,
  input: { files: UploadedFile[]; source?: string; label?: string | null; mappings?: ChosenMappings; saveMappings?: boolean },
  a: Attribution
): Promise<{ batch_id: string }> {
  if (!secretsConfigured()) throw new RegisterError("SECRETS_ENCRYPTION_KEY is not set: staged files are kept encrypted, so the import needs it", 503);
  const source = input.source ?? "equify";
  checkFiles(input.files);
  const { perFile, rows } = await parseAll(db, input.files, source, input.mappings ?? {});
  if (rows.length === 0) throw new RegisterError("no sheet was recognized: map at least one sheet", 400);
  const dup = await duplicates(db, perFile.map((f) => f.sha256));
  const seen = new Set<string>();
  for (const f of perFile) {
    if (dup.has(f.sha256)) throw new RegisterError(`${f.name} is already in import batch ${dup.get(f.sha256)} (abandon that batch to stage it again)`, 409);
    if (seen.has(f.sha256)) throw new RegisterError(`${f.name} is uploaded twice`, 409);
    seen.add(f.sha256);
  }

  const { data: batch, error } = await db
    .from("register_import_batches")
    .insert({ source, label: input.label ?? null, sheets: perFile as never, created_by: a.actor, changed_via: a.via, change_reason: a.reason ?? "Staged for review" })
    .select("id")
    .single();
  if (error || !batch) throw new RegisterError("could not create the import batch", 500);
  const batchId = batch.id as string;
  try {
    for (const [i, f] of input.files.entries()) {
      const path = db.storage.path(`import-staging/${randomUUID()}.bin`);
      const enc = encryptBytes(f.bytes, db.companyId, PURPOSE, aad(batchId, i));
      const up = await db.storage.upload(STAGING_BUCKET, path, enc, { contentType: "application/octet-stream", upsert: false });
      if (up.error) throw new RegisterError("could not store the staging copy", 503);
      const ins = await db.from("register_import_files").insert({
        batch_id: batchId,
        file_index: i,
        file_name: perFile[i].name,
        sha256: perFile[i].sha256,
        size_bytes: f.bytes.byteLength,
        staging_path: path,
      });
      if (ins.error) {
        await db.storage.removeStaging([path]);
        // A concurrent upload of the same file won the unique index.
        if (ins.error.code === "23505") throw new RegisterError(`${perFile[i].name} is already being imported`, 409);
        throw new RegisterError("could not record the file", 500);
      }
    }
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500).map((r) => ({
        batch_id: batchId,
        file_index: r.file,
        sheet: r.sheet,
        row_number: r.row,
        role: r.role,
        source_id: r.source_id,
        source_id_derived: r.source_id_derived,
        data: r.data as never,
        issues: r.issues as never,
      }));
      const ins = await db.from("register_import_rows").insert(chunk);
      if (ins.error) throw new RegisterError("could not stage the rows", 500);
    }
  } catch (e) {
    // Staging is not one transaction: close the half-made batch so its files can be staged again.
    await abandonBatch(db, batchId, { ...a, reason: `Staging failed: ${e instanceof Error ? e.message : "error"}` }).catch(() => undefined);
    throw e;
  }
  if (input.saveMappings !== false && input.mappings) {
    for (const [fileIndex, sheets] of Object.entries(input.mappings)) {
      const summary = perFile[Number(fileIndex)]?.sheets ?? [];
      for (const [sheet, mapping] of Object.entries(validMappings(sheets))) {
        const s = summary.find((x) => x.name === sheet);
        if (s) await saveMapping(db, source, s.signature, sheet, mapping, a);
      }
    }
  }
  return { batch_id: batchId };
}

/** Remember a mapping for the next file with the same headers (the previous one is archived). */
export async function saveMapping(db: TenantDb, source: string, signature: string, sheet: string, mapping: SheetMapping, a: Attribution) {
  await db
    .from("register_import_mappings")
    .update({ archived_at: new Date().toISOString(), updated_by: a.actor, changed_via: a.via, change_reason: "Replaced by a newer mapping" })
    .eq("source", source)
    .eq("signature", signature)
    .is("archived_at", null);
  const { error } = await db.from("register_import_mappings").insert({ source, signature, sheet_name: sheet, mapping: mapping as never, created_by: a.actor, changed_via: a.via });
  if (error && error.code !== "23505") throw new RegisterError("could not save the mapping", 500);
}

async function getBatch(db: TenantDb, batchId: string): Promise<DbRegisterImportBatch> {
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) throw new RegisterError("import batch not found", 404);
  const { data } = await db.from("register_import_batches").select("*").eq("id", batchId).maybeSingle();
  if (!data) throw new RegisterError("import batch not found", 404);
  return data as DbRegisterImportBatch;
}

async function loadExisting(db: TenantDb): Promise<ExistingRegister> {
  const [ledger, accounts, classes, pools, auths, ops] = await Promise.all([
    loadLedger(db),
    readAll((x, y) => db.from("shareholder_accounts").select("id, display_name, source_id, archived_at").order("id").range(x, y)),
    readAll((x, y) => db.from("security_classes").select("id, source_id").order("id").range(x, y)),
    readAll((x, y) => db.from("share_pools").select("id, name, security_class_id, source_id, returns_lapsed").order("id").range(x, y)),
    readAll((x, y) => db.from("pool_authorizations").select("source_id").not("source_id", "is", null).order("id").range(x, y)),
    readAll((x, y) => db.from("register_operations").select("source_id").not("source_id", "is", null).order("id").range(x, y)),
  ]);
  const src = new Map(classes.map((c) => [c.id, c.source_id as string | null]));
  return {
    accounts: accounts as ExistingRegister["accounts"],
    classes: ledger.classes.map((c) => ({ ...c, source_id: src.get(c.id) ?? null })),
    pools: pools as ExistingRegister["pools"],
    authorization_sources: auths.map((x) => x.source_id as string),
    operation_sources: ops.map((x) => x.source_id as string),
    ledger,
  };
}

async function stagedRows(db: TenantDb, batchId: string): Promise<StagedRow[]> {
  const rows = await readAll((x, y) =>
    db
      .from("register_import_rows")
      .select("file_index, sheet, row_number, role, source_id, source_id_derived, data, issues, purged_at")
      .eq("batch_id", batchId)
      .order("file_index")
      .order("sheet")
      .order("row_number")
      .range(x, y)
  );
  return rows.map((r) => ({
    file: r.file_index,
    sheet: r.sheet,
    row: r.row_number,
    role: r.role,
    source_id: r.source_id,
    source_id_derived: r.source_id_derived,
    data: r.data as unknown as Record<string, unknown>,
    issues: r.issues as unknown as StagedRow["issues"],
  }));
}

export interface Review {
  batch: Omit<DbRegisterImportBatch, "publish_result"> & { publish_result: unknown };
  files: Pick<DbRegisterImportFile, "file_index" | "file_name" | "sha256" | "size_bytes" | "document_id" | "purged_at">[];
  plan: Plan | null;
}

export async function reviewBatch(db: TenantDb, batchId: string): Promise<Review> {
  const batch = await getBatch(db, batchId);
  const { data: files } = await db
    .from("register_import_files")
    .select("file_index, file_name, sha256, size_bytes, document_id, purged_at")
    .eq("batch_id", batchId)
    .order("file_index");
  if (batch.status !== "staged") return { batch, files: files ?? [], plan: null };
  const plan = buildPlan({
    source: batch.source,
    files: (files ?? []).map((f) => f.file_name),
    rows: await stagedRows(db, batchId),
    resolutions: batch.resolutions as Record<string, Resolution>,
    existing: await loadExisting(db),
    as_of: batch.as_of,
  });
  return { batch, files: files ?? [], plan };
}

export async function listBatches(db: TenantDb) {
  const { data, error } = await db
    .from("register_import_batches")
    .select("id, source, status, label, created_at, created_by, published_at, published_by, publish_result, staging_expires_at, purged_at, last_error")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new RegisterError("could not list imports", 500);
  return data ?? [];
}

/** Record (or clear, with null) an admin decision on one problem of a staged batch. */
export async function decide(db: TenantDb, batchId: string, key: string, resolution: unknown, a: Attribution) {
  const batch = await getBatch(db, batchId);
  if (batch.status !== "staged") throw new RegisterError(`import batch is ${batch.status}`, 409);
  if (typeof key !== "string" || key.length === 0 || key.length > 400) throw new RegisterError("problem key required", 400);
  if (resolution !== null && !validResolution(resolution)) throw new RegisterError("invalid decision", 400);
  const next = { ...(batch.resolutions as Record<string, unknown>) };
  if (resolution === null) delete next[key];
  else next[key] = resolution;
  const { error } = await db
    .from("register_import_batches")
    .update({ resolutions: next as never, updated_by: a.actor, changed_via: a.via, change_reason: `Decision on ${key}` })
    .eq("id", batchId)
    .eq("status", "staged");
  if (error) throw new RegisterError("could not record the decision", 500);
}

export async function setAsOf(db: TenantDb, batchId: string, asOf: string | null, a: Attribution) {
  const batch = await getBatch(db, batchId);
  if (batch.status !== "staged") throw new RegisterError(`import batch is ${batch.status}`, 409);
  if (asOf !== null && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new RegisterError("use YYYY-MM-DD", 400);
  const { error } = await db.from("register_import_batches").update({ as_of: asOf, updated_by: a.actor, changed_via: a.via, change_reason: "Reconciliation date" }).eq("id", batchId);
  if (error) throw new RegisterError("could not set the date", 500);
}

/** What register_import_publish() receives: the plan, pinned to the batch version it was built from. */
export function publishPayload(batch: Pick<DbRegisterImportBatch, "id" | "updated_at">, plan: Plan, files: string[]) {
  return {
    batch_id: batch.id,
    batch_updated_at: batch.updated_at,
    blocking: plan.blocking,
    accounts: plan.accounts.map((x) => ({ ref: x.ref, source_id: x.source_id, data: x.data, source_document: rowLabel(files, x.rows[0]) })),
    classes: plan.classes.map((x) => ({ ref: x.ref, source_id: x.source_id, data: x.data })),
    pools: plan.pools.map((x) => ({ ref: x.ref, source_id: x.source_id, data: x.data })),
    authorizations: plan.authorizations.map((x) => ({ source_id: x.source_id, data: x.data })),
    operations: plan.operations.map((x) => ({ source_id: x.source_id, where: rowLabel(files, x.rows[0]), op: x.op, lines: x.lines })),
  };
}

export interface PublishResult {
  batch_id: string;
  created: Record<string, number>;
  first_operation: number | null;
  last_operation: number | null;
  duplicate: boolean;
  retained: { file: string; document_id: string }[];
}

/** Publish a reviewed batch, whole. A retry (or a concurrent click) returns the first result. */
export async function publishBatch(db: TenantDb, batchId: string, a: Attribution): Promise<PublishResult> {
  const review = await reviewBatch(db, batchId);
  const { batch } = review;
  if (batch.status === "published") return { ...(batch.publish_result as PublishResult), duplicate: true, retained: await retainOriginals(db, batchId, a) };
  if (batch.status !== "staged" || !review.plan) throw new RegisterError(`import batch is ${batch.status}`, 409);
  const plan = review.plan;
  if (plan.blocking > 0) throw new RegisterError(`${plan.blocking} problem${plan.blocking > 1 ? "s" : ""} still need a decision`, 409);
  const payload = publishPayload(batch, plan, review.files.map((f) => f.file_name));
  const { data, error } = await db.rpc<Omit<PublishResult, "retained">>("register_import_publish", { p_batch: batchId, p_plan: payload, p_actor: a.actor, p_via: a.via });
  if (error) {
    // Nothing was written (one transaction). Keep the reason on the batch for the next review.
    await db
      .from("register_import_batches")
      .update({ last_error: error.message.slice(0, 2000), last_error_at: new Date().toISOString(), updated_by: a.actor, changed_via: a.via, change_reason: "Publish failed" })
      .eq("id", batchId)
      .eq("status", "staged");
    const status = error.code === "P0002" ? 404 : error.code === "P0001" || error.code === "23514" || error.code === "23505" ? 409 : error.code === "23503" ? 400 : 500;
    throw new RegisterError(`nothing was published: ${error.message}`, status);
  }
  return { ...(data as Omit<PublishResult, "retained">), retained: await retainOriginals(db, batchId, a) };
}

/**
 * Keep each published file as an admin-only import_source document, after checking that the
 * decrypted staging copy still hashes to what was staged. Idempotent and safe to run concurrently:
 * the document takes the file record's id (and its path), so a second caller converges on it.
 */
export async function retainOriginals(db: TenantDb, batchId: string, a: Attribution): Promise<{ file: string; document_id: string }[]> {
  const { data: files } = await db.from("register_import_files").select("*").eq("batch_id", batchId).order("file_index");
  const out: { file: string; document_id: string }[] = [];
  for (const f of (files ?? []) as DbRegisterImportFile[]) {
    if (!f.document_id) {
      const { data: existing } = await db.from("documents").select("id, sha256").eq("id", f.id).maybeSingle();
      if (!existing) {
        if (!f.staging_path) continue; // purged before it could be kept: the review shows no document
        const { data: blob, error } = await db.storage.download(STAGING_BUCKET, f.staging_path);
        if (error || !blob) throw new RegisterError("could not read the staging copy", 503);
        const bytes = decryptBytes(new Uint8Array(await blob.arrayBuffer()), db.companyId, PURPOSE, aad(batchId, f.file_index));
        if (sha256Hex(bytes) !== f.sha256) throw new RegisterError(`${f.file_name}: the staging copy no longer matches its hash`, 500);
        let storagePath: string;
        try {
          storagePath = (await stageDocumentBytes(db, { bytes, fileName: f.file_name, folder: "import_source", id: f.id })).storagePath;
        } catch {
          // Another caller uploaded it first: register the object it put there (if not done yet).
          storagePath = newStoragePath(db, "import_source", f.file_name, f.id);
        }
        try {
          await finalizeUpload(db, {
            storagePath,
            fileName: f.file_name,
            title: `Import: ${f.file_name}`,
            folder: "import_source",
            note: `Register import, batch ${batchId}`,
            createdBy: a.actor,
            via: a.via,
            id: f.id,
            expectedSha256: f.sha256,
          });
        } catch (e) {
          const { data: again } = await db.from("documents").select("id").eq("id", f.id).maybeSingle();
          if (!again) throw e instanceof DocumentError ? new RegisterError(`${f.file_name}: ${e.message}`, e.status) : e;
        }
      } else if (existing.sha256 !== f.sha256) {
        throw new RegisterError(`${f.file_name}: the kept original does not match the staged file`, 500);
      }
      const { error: upErr } = await db.from("register_import_files").update({ document_id: f.id }).eq("id", f.id).is("document_id", null);
      if (upErr) throw new RegisterError("could not link the kept original", 500);
    }
    out.push({ file: f.file_name, document_id: f.document_id ?? f.id });
  }
  return out;
}

export async function abandonBatch(db: TenantDb, batchId: string, a: Attribution) {
  const batch = await getBatch(db, batchId);
  if (batch.status === "abandoned") return;
  if (batch.status !== "staged") throw new RegisterError(`import batch is ${batch.status}`, 409);
  const { error } = await db
    .from("register_import_batches")
    .update({ status: "abandoned", updated_by: a.actor, changed_via: a.via, change_reason: a.reason ?? "Abandoned" })
    .eq("id", batchId)
    .eq("status", "staged");
  if (error) throw new RegisterError("could not abandon the batch", 500);
  await db.from("register_import_files").update({ released_at: new Date().toISOString() }).eq("batch_id", batchId).is("released_at", null);
}

/**
 * Staging past its expiry: remove the encrypted copies and empty the staged rows (their file,
 * sheet and row references stay). Published originals are kept: they are documents, not staging.
 */
export async function purgeExpiredStaging(db: TenantDb, now = new Date(), a: Attribution = { actor: "system:staging-expiry", via: "system" }) {
  const { data: batches, error } = await db
    .from("register_import_batches")
    .select("id, status")
    .lt("staging_expires_at", now.toISOString())
    .is("purged_at", null);
  if (error) throw new RegisterError("could not list expired staging", 500);
  let purged = 0;
  for (const b of batches ?? []) {
    if (b.status === "published") await retainOriginals(db, b.id, a); // never lose an original that should be kept
    const { data: files } = await db.from("register_import_files").select("id, staging_path").eq("batch_id", b.id).not("staging_path", "is", null);
    const paths = (files ?? []).map((f) => f.staging_path as string);
    if (paths.length) {
      const rm = await db.storage.removeStaging(paths);
      if (rm.error) throw new RegisterError("could not remove staging copies", 503);
    }
    const stamp = now.toISOString();
    await db.from("register_import_files").update({ staging_path: null, purged_at: stamp }).eq("batch_id", b.id).not("staging_path", "is", null);
    await db.from("register_import_rows").update({ data: {} as never, issues: [] as never, purged_at: stamp }).eq("batch_id", b.id).is("purged_at", null);
    if (b.status === "staged")
      await db.from("register_import_batches").update({ status: "abandoned", updated_by: a.actor, changed_via: a.via, change_reason: "Staging expired" }).eq("id", b.id).eq("status", "staged");
    await db.from("register_import_files").update({ released_at: stamp }).eq("batch_id", b.id).is("released_at", null).is("document_id", null);
    await db.from("register_import_batches").update({ purged_at: stamp, updated_by: a.actor, changed_via: a.via, change_reason: "Staging purged" }).eq("id", b.id);
    purged += 1;
  }
  return { purged };
}
