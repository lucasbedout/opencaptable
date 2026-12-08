import "server-only";
import { randomUUID } from "node:crypto";
// Register import through the company-scoped client. The input is JSON (payload.ts), sent by an
// agent through /api/mcp: the agent reads whatever the company exports, the app knows no product.
//   check    -> checkImport(): the plan for a payload (what would be written, open problems and
//               conflicts, differences with the source's cap table, the register after); stores nothing
//   import   -> importPayload(): the same check; with no open problem, keep the payload (Storage,
//               encrypted by tenantDb.storage) and one staged row per record (encrypted), then publish
//   publish  -> the plan validated in memory against ledger version N, every value encrypted with
//               ids chosen here, then register_import_publish() inserts it in ONE transaction (or
//               nothing), numbers the operations, deletes the staged rows and closes the batch. The
//               ledger moved since N: build and validate again, at most 3 times. Then the payload is
//               kept as an admin-only import_source document (hash checked)
//   abandon  -> close a batch, delete its staged rows; the same payload can be imported again
//   purge    -> past staging_expires_at (daily cron), remove the staging copy and the staged rows
// No AI: no record is sent to a model. Nothing here invites or emails anyone.
import type { TenantDb } from "@/lib/tenant-db";
import type { DbRegisterImportBatch, DbRegisterImportFile } from "@/lib/database.types";
import { finalizeUpload, newStoragePath, sha256Hex, stageDocumentBytes, DocumentError } from "@/lib/documents.server";
import type { CapTable } from "../ledger";
import { encodePosting, loadLedger, todayUTC } from "../ledger.server";
import { readAll } from "../read-all.server";
import { RegisterError, type Attribution } from "../setup.server";
import { dbErrorCode, withVersionRetry, type Attempt } from "../errors";
import type { StagedRow } from "./normalize";
import { PAYLOAD_FILE_NAME, payloadBytes, payloadDecisions, payloadRows, type RegisterPayload } from "./payload";
import { buildPlan, rowLabel, validResolution, type ExistingRegister, type Plan, type Resolution, type RowRef } from "./plan";

export const STAGING_BUCKET = "register-import-staging";

const importReason = (source: string, batchId?: string) => `Import ${source}${batchId ? ` (batch ${batchId})` : ""}`;

/** The plan for a payload against the register as it is now. Stores nothing. */
export async function planPayload(db: TenantDb, payload: RegisterPayload): Promise<Plan> {
  const existing = await loadExisting(db);
  return buildPlan({
    source: payload.source,
    files: [PAYLOAD_FILE_NAME],
    rows: payloadRows(payload),
    resolutions: payloadDecisions(payload),
    existing,
    as_of: payload.as_of ?? null,
    today: todayUTC(),
    reason: importReason(payload.source),
  });
}

/** A record of the payload, as the agent sent it: "movements[3]" is the 4th movement. */
const recordRef = (r: RowRef) => `${r.sheet}[${r.row - 1}]`;

/** A plan as an agent reads it: counts, problems with their keys and options, differences, the result. */
export function summarizePlan(plan: Plan) {
  const label = (id: string | undefined) => (id ? plan.labels[id] ?? id : undefined);
  const p: CapTable | null = plan.preview;
  return {
    ready: plan.blocking === 0,
    blocking: plan.blocking,
    to_create: {
      accounts: plan.accounts.length,
      classes: plan.classes.length,
      pools: plan.pools.length,
      authorizations: plan.authorizations.length,
      operations: plan.operations.filter((o) => !o.corrects).length,
    },
    corrections: { operations: plan.operations.filter((o) => o.corrects).length, accounts: plan.account_updates.length },
    already_in_register: plan.already,
    conflicts: plan.conflicts,
    excluded_records: plan.excluded_rows,
    problems: plan.problems.map((x) => ({
      key: x.key,
      kind: x.kind,
      message: x.message,
      blocking: x.blocking,
      records: x.rows.slice(0, 20).map(recordRef),
      options: x.options,
      ...(x.differences ? { differences: x.differences } : {}),
      ...(x.candidates ? { candidates: x.candidates.slice(0, 50) } : {}),
      ...(x.resolution ? { decided: x.resolution } : {}),
    })),
    differences: plan.differences.map((d) => ({ ...d, account: undefined, account_label: d.account ? label(d.account) : undefined })),
    notices: plan.notices.map((n) => ({ message: n.message, records: n.rows.slice(0, 20).map(recordRef) })),
    register_after: p && {
      as_of: plan.as_of,
      issued_shares: p.issued_shares,
      fully_diluted: p.fully_diluted,
      share_capital: p.share_capital,
      classes: p.classes.map((c) => ({ code: c.code, quantity: c.quantity })),
      pools: p.pools.map((x) => ({ name: x.name, authorized: x.authorized, granted: x.granted, available: x.available })),
    },
    how_to_decide:
      plan.blocking > 0
        ? "Fix the records, or answer each blocking problem in `decisions`: {\"<key>\": {\"action\": \"create\"|\"use\"|\"kind\"|\"exclude\"|\"accept\"|\"keep\"|\"correct\", ...}} (use: \"id\" from candidates; kind: \"kind\"; accept and correct: \"reason\"; a conflict is kept as in the register or corrected with the file's values), then check again."
        : undefined,
  };
}

export async function checkImport(db: TenantDb, payload: RegisterPayload) {
  return summarizePlan(await planPayload(db, payload));
}

/**
 * Keep the payload (encrypted with the company key) and one staged row per record (encrypted) as a
 * batch. The same payload (same bytes) in a batch that is not abandoned is refused.
 */
export async function stagePayload(db: TenantDb, payload: RegisterPayload, a: Attribution): Promise<{ batch_id: string }> {
  const bytes = payloadBytes(payload);
  const sha256 = sha256Hex(bytes);
  const rows = payloadRows(payload);
  const dup = await duplicates(db, [sha256]);
  if (dup.has(sha256)) throw new RegisterError(`this payload is already in import batch ${dup.get(sha256)}`, 409, "duplicate");
  const { data: batch, error } = await db
    .from("register_import_batches")
    .insert({
      source: payload.source,
      label: payload.label ?? null,
      as_of: payload.as_of ?? null,
      resolutions: payloadDecisions(payload) as never,
      sheets: [{ name: PAYLOAD_FILE_NAME, sha256, records: Object.fromEntries(Object.entries(payload).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as unknown[]).length])) }] as never,
      created_by: a.actor,
      changed_via: a.via,
      change_reason: a.reason ?? "Staged",
    })
    .select("id")
    .single();
  if (error || !batch) throw new RegisterError("could not create the import batch", 500);
  const batchId = batch.id as string;
  try {
    const path = db.storage.path(`import-staging/${randomUUID()}.bin`);
    const up = await db.storage.upload(STAGING_BUCKET, path, bytes, { contentType: "application/octet-stream", upsert: false });
    if (up.error) throw new RegisterError("could not store the staging copy", 503);
    const ins = await db.from("register_import_files").insert({ batch_id: batchId, file_index: 0, file_name: PAYLOAD_FILE_NAME, sha256, size_bytes: bytes.byteLength, staging_path: path });
    if (ins.error) {
      await db.storage.removeStaging([path]);
      if (ins.error.code === "23505") throw new RegisterError("this payload is already being imported", 409, "duplicate");
      throw new RegisterError("could not record the payload", 500);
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
      const ins2 = await db.from("register_import_rows").insert(chunk);
      if (ins2.error) throw new RegisterError("could not stage the records", 500);
    }
  } catch (e) {
    // Staging is not one transaction: close the half-made batch so the payload can be sent again.
    await abandonBatch(db, batchId, { ...a, reason: "Staging failed" }).catch(() => undefined);
    throw e;
  }
  return { batch_id: batchId };
}

/**
 * Check, then publish whole: nothing is staged while a problem is open. The same payload again
 * returns the first result; another payload with the same source ids adds only what is new.
 */
export async function importPayload(db: TenantDb, payload: RegisterPayload, a: Attribution) {
  const plan = await planPayload(db, payload);
  const summary = summarizePlan(plan);
  if (plan.blocking > 0) return { published: false as const, ...summary };
  const sha256 = sha256Hex(payloadBytes(payload));
  const earlier = await duplicates(db, [sha256]);
  const prior = earlier.get(sha256);
  if (prior) {
    const b = await getBatch(db, prior);
    if (b.status === "published") return { published: true as const, duplicate: true, batch_id: prior, publish: b.publish_result, ...summary };
    await abandonBatch(db, prior, { ...a, reason: "Replaced by a new import of the same payload" });
  }
  const { batch_id } = await stagePayload(db, payload, a);
  try {
    const r = await publishBatch(db, batch_id, a);
    return { published: true as const, batch_id, publish: r, ...summary };
  } catch (e) {
    await abandonBatch(db, batch_id, { ...a, reason: "Publish failed" }).catch(() => undefined);
    throw e;
  }
}

async function duplicates(db: TenantDb, hashes: string[]) {
  const { data, error } = await db.from("register_import_files").select("sha256, batch_id").in("sha256", hashes).is("released_at", null);
  if (error) throw new RegisterError("could not check earlier imports", 500);
  return new Map((data ?? []).map((d) => [d.sha256, d.batch_id]));
}

async function getBatch(db: TenantDb, batchId: string): Promise<DbRegisterImportBatch> {
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) throw new RegisterError("import batch not found", 404);
  const { data } = await db.from("register_import_batches").select("*").eq("id", batchId).maybeSingle();
  if (!data) throw new RegisterError("import batch not found", 404);
  return data as DbRegisterImportBatch;
}

/** The register as the plan needs it, decrypted, with the ledger's version. */
async function loadExisting(db: TenantDb): Promise<ExistingRegister & { version: number }> {
  const [ledger, accounts, classes, pools, auths, ops] = await Promise.all([
    loadLedger(db),
    readAll((x, y) =>
      db
        .from("shareholder_accounts")
        .select("id, display_name, source_id, archived_at, kind, first_name, last_name, birth_date, birth_place, nationality, legal_name, legal_form, registration_number, representative, address, email")
        .order("id")
        .range(x, y)
    ),
    readAll((x, y) => db.from("security_classes").select("id, source_id, expires_on").order("id").range(x, y)),
    readAll((x, y) => db.from("share_pools").select("id, name, security_class_id, source_id, returns_lapsed").order("id").range(x, y)),
    readAll((x, y) => db.from("pool_authorizations").select("id, source_id, pool_id, quantity, authorized_on, expires_on, resolution").order("id").range(x, y)),
    readAll((x, y) => db.from("register_operations").select("id, source_id, unit_price").not("source_key", "is", null).order("id").range(x, y)),
  ]);
  const meta = new Map(classes.map((c) => [c.id, c]));
  return {
    version: ledger.version,
    accounts: accounts as ExistingRegister["accounts"],
    classes: ledger.classes.map((c) => ({ ...c, source_id: (meta.get(c.id)?.source_id as string | null) ?? null, expires_on: (meta.get(c.id)?.expires_on as string | null) ?? null })),
    pools: pools as ExistingRegister["pools"],
    authorizations: auths.map((x) => ({ ...x, quantity: Number(x.quantity) })) as ExistingRegister["authorizations"],
    operations: ops.map((o) => ({ id: o.id as string, source_id: o.source_id as string | null, unit_price: o.unit_price === null ? null : Number(o.unit_price) })),
    ledger,
  };
}

async function stagedRows(db: TenantDb, batchId: string): Promise<StagedRow[]> {
  const rows = await readAll((x, y) =>
    db
      .from("register_import_rows")
      .select("id, file_index, sheet, row_number, role, source_id, source_id_derived, data, issues")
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
  /** The ledger version the plan was validated against. */
  version: number;
}

export async function reviewBatch(db: TenantDb, batchId: string, opts: { newId?: () => string } = {}): Promise<Review> {
  const batch = await getBatch(db, batchId);
  const { data: files } = await db
    .from("register_import_files")
    .select("id, file_index, file_name, sha256, size_bytes, document_id, purged_at")
    .eq("batch_id", batchId)
    .order("file_index");
  if (batch.status !== "staged") return { batch, files: files ?? [], plan: null, version: -1 };
  const existing = await loadExisting(db);
  const plan = buildPlan({
    source: batch.source,
    files: (files ?? []).map((f) => f.file_name),
    rows: await stagedRows(db, batchId),
    resolutions: batch.resolutions as Record<string, Resolution>,
    existing,
    as_of: batch.as_of,
    today: todayUTC(),
    reason: importReason(batch.source, batchId),
    newId: opts.newId,
  });
  return { batch, files: files ?? [], plan, version: existing.version };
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

/**
 * What register_import_publish() receives: every record of the plan with the id it will have, its
 * values encrypted with this company's key (AAD = table, column, id), pinned to the batch version it
 * was built from. The database never sees a plaintext value.
 */
export function encryptedPlan(db: TenantDb, batch: Pick<DbRegisterImportBatch, "id" | "updated_at" | "source">, plan: Plan, files: string[], a: Attribution) {
  // Refs ("@a:", "@c:", "@p:", "@z:", "@o:") -> the ids the records get.
  const ids = new Map<string, string>();
  const id = (v: string | null | undefined): string | null => {
    if (v === null || v === undefined) return null;
    if (!v.startsWith("@")) return v;
    let x = ids.get(v);
    if (!x) ids.set(v, (x = randomUUID()));
    return x;
  };
  const reason = importReason(batch.source, batch.id);
  const accounts = db.encodeRows(
    "shareholder_accounts",
    plan.accounts.map((x) => {
      const d = x.data as Record<string, unknown>;
      return {
        id: id(x.ref)!,
        kind: d.kind,
        display_name: d.display_name,
        first_name: d.first_name ?? null,
        last_name: d.last_name ?? null,
        birth_date: d.birth_date ?? null,
        birth_place: d.birth_place ?? null,
        nationality: d.nationality ?? null,
        legal_name: d.legal_name ?? null,
        legal_form: d.legal_form ?? null,
        registration_number: d.registration_number ?? null,
        representative: d.representative ?? null,
        address: d.address ?? null,
        email: d.email ?? null,
        note: d.note ?? null,
        source_id: x.source_id,
        change_reason: reason,
        source_document: rowLabel(files, x.rows[0]),
      };
    })
  );
  const classes = db.encodeRows(
    "security_classes",
    plan.classes.map((x) => {
      const d = x.data as Record<string, unknown>;
      return {
        id: id(x.ref)!,
        code: d.code,
        name: d.name,
        kind: d.kind,
        nominal_value: d.nominal_value ?? null,
        currency: d.currency ?? null,
        underlying_class_id: id(d.underlying_class_id as string | null),
        exercise_ratio_numerator: d.exercise_ratio_numerator ?? null,
        exercise_ratio_denominator: d.exercise_ratio_denominator ?? null,
        exercise_price: d.exercise_price ?? null,
        attached_to_class_id: id(d.attached_to_class_id as string | null),
        characteristics: d.characteristics ?? null,
        created_on: d.created_on,
        retired_on: d.retired_on ?? null,
        expires_on: d.expires_on ?? null,
        source_id: x.source_id,
        change_reason: reason,
      };
    })
  );
  const pools = db.encodeRows(
    "share_pools",
    plan.pools.map((x) => ({ id: id(x.ref)!, name: x.data.name, security_class_id: id(x.data.security_class_id), returns_lapsed: x.data.returns_lapsed, source_id: x.source_id, change_reason: reason }))
  );
  const authorizations = db.encodeRows(
    "pool_authorizations",
    plan.authorizations.map((x) => ({
      id: id(x.ref)!,
      pool_id: id(x.data.pool_id),
      quantity: x.data.quantity,
      authorized_on: x.data.authorized_on,
      expires_on: x.data.expires_on,
      resolution: x.data.resolution,
      source_id: x.source_id,
      change_reason: reason,
      source_document: x.data.source_document,
    }))
  );
  const byRef = new Map(plan.operations.map((o) => [o.ref, o]));
  const operations: Record<string, unknown>[] = [];
  const lines: Record<string, unknown>[] = [];
  const terms: Record<string, unknown>[] = [];
  for (const p of plan.postings) {
    const o = byRef.get(p.op.id);
    if (!o) continue;
    const resolved = {
      op: { ...p.op, id: id(p.op.id)!, security_class_id: id(p.op.security_class_id), corrects_operation_id: id(p.op.corrects_operation_id) },
      lines: p.lines.map((l) => ({ ...l, id: id(l.id)!, operation_id: id(l.operation_id)!, account_id: id(l.account_id)!, security_class_id: id(l.security_class_id)!, pool_id: id(l.pool_id), reverses_line_id: id(l.reverses_line_id ?? null) })),
      terms: p.terms.map((t) => ({ ...t, id: id(t.id)!, security_class_id: id(t.security_class_id)!, source_operation_id: id(t.source_operation_id ?? null) })),
    };
    const rows = encodePosting(
      db,
      resolved,
      {
        pending: false,
        source_id: o.source_id,
        description: (o.op.description as string | undefined) ?? null,
        unit_price: (o.op.unit_price as number | undefined) ?? null,
        source_document: (o.op.source_document as string | undefined) ?? null,
        inscription_date_inferred: o.inscription_inferred,
      },
      { ...a, reason: o.reason ?? reason }
    );
    operations.push(rows.op);
    lines.push(...rows.lines);
    terms.push(...rows.terms);
  }
  const account_updates = plan.account_updates.map((u) => ({ id: u.id, ...db.encodeUpdate("shareholder_accounts", u.id, { ...u.data, change_reason: `Re-import: ${u.reason}` }) }));
  return {
    batch_id: batch.id,
    batch_updated_at: batch.updated_at,
    blocking: plan.blocking,
    corrections: plan.operations.filter((o) => o.corrects).length,
    change_reason: db.encodeUpdate("register_import_batches", batch.id, { change_reason: "Published" }).change_reason,
    accounts,
    classes,
    pools,
    authorizations,
    operations,
    lines,
    terms,
    account_updates,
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

/** Keep only an error code on the batch (never a value). */
async function recordFailure(db: TenantDb, batchId: string, code: string, a: Attribution) {
  const { error } = await db
    .from("register_import_batches")
    .update({ last_error: code.slice(0, 200), last_error_at: new Date().toISOString(), updated_by: a.actor, changed_via: a.via, change_reason: "Publish failed" })
    .eq("id", batchId)
    .eq("status", "staged");
  if (error) console.error("[register import] could not record a publish failure", error.code ?? "error");
}

/** Publish a reviewed batch, whole. A retry (or a concurrent click) returns the first result. */
export async function publishBatch(db: TenantDb, batchId: string, a: Attribution): Promise<PublishResult> {
  const result = await withVersionRetry(async (): Promise<Attempt<Omit<PublishResult, "retained">>> => {
    const review = await reviewBatch(db, batchId, { newId: randomUUID });
    const { batch } = review;
    if (batch.status === "published") return { done: { ...(batch.publish_result as PublishResult), duplicate: true } };
    if (batch.status !== "staged" || !review.plan) throw new RegisterError(`import batch is ${batch.status}`, 409, "state_conflict");
    const plan = review.plan;
    if (plan.blocking > 0) {
      await recordFailure(db, batchId, "open_problems", a);
      throw new RegisterError(`${plan.blocking} problem${plan.blocking > 1 ? "s" : ""} still need a decision`, 409, "open_problems");
    }
    const payload = encryptedPlan(db, batch, plan, review.files.map((f) => f.file_name), a);
    const { data, error } = await db.rpc<Omit<PublishResult, "retained">>("register_import_publish", { p_batch: batchId, p_version: review.version, p_plan: payload, p_actor: a.actor, p_via: a.via });
    if (error) {
      const { code, status } = dbErrorCode(error);
      if (code === "version_conflict") return { conflict: true };
      // Nothing was written (one transaction). Keep the code on the batch for the next review.
      await recordFailure(db, batchId, code, a);
      throw new RegisterError(`nothing was published (${code})`, status, code);
    }
    return { done: data as Omit<PublishResult, "retained"> };
  }).catch(async (e) => {
    if (e instanceof RegisterError) throw e;
    if ((e as { code?: string }).code === "version_conflict") {
      await recordFailure(db, batchId, "version_conflict", a);
      throw new RegisterError("the register kept changing while publishing: try again", 409, "version_conflict");
    }
    throw e;
  });
  return { ...result, retained: await retainOriginals(db, batchId, a) };
}

/**
 * Keep each published file as an admin-only import_source document, after checking that the
 * staging copy still hashes to what was staged. Idempotent and safe to run concurrently: the
 * document takes the file record's id (and its path), so a second caller converges on it.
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
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (sha256Hex(bytes) !== f.sha256) throw new RegisterError(`${f.file_name}: the staging copy no longer matches its hash`, 500);
        // Concurrent publishers race to upload the same object. Storage can drop it when a losing
        // upload cleans up after itself, so a missing object is uploaded again (a few times).
        for (let attempt = 1; ; attempt++) {
          let storagePath: string;
          try {
            storagePath = (await stageDocumentBytes(db, { bytes, fileName: f.file_name, folder: "import_source", id: f.id, registerPayload: true })).storagePath;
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
              registerPayload: true,
            });
            break;
          } catch (e) {
            const { data: again } = await db.from("documents").select("id").eq("id", f.id).maybeSingle();
            if (again) break;
            const missing = e instanceof DocumentError && e.status === 404;
            if (!missing || attempt >= 4) throw e instanceof DocumentError ? new RegisterError(`${f.file_name}: ${e.message}`, e.status) : e;
            await new Promise((r) => setTimeout(r, 50 * attempt + Math.floor(Math.random() * 50)));
          }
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

/** Delete a batch's staged records (personal data): after publishing, abandoning or expiry. */
async function deleteStagedRows(db: TenantDb, batchId: string) {
  const { error } = await db.from("register_import_rows").delete().eq("batch_id", batchId);
  if (error) throw new RegisterError("could not delete the staged records", 500, dbErrorCode(error).code);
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
  const rel = await db.from("register_import_files").update({ released_at: new Date().toISOString() }).eq("batch_id", batchId).is("released_at", null);
  if (rel.error) throw new RegisterError("could not release the payload", 500);
  await deleteStagedRows(db, batchId);
}

/**
 * Staging past its expiry: remove the staging copies and delete the staged rows. Published
 * originals are kept: they are documents, not staging. Every step's error is checked; a batch that
 * fails is logged (code only) and left for the next run, the others go on.
 */
export async function purgeExpiredStaging(db: TenantDb, now = new Date(), a: Attribution = { actor: "system:staging-expiry", via: "system" }) {
  const { data: batches, error } = await db
    .from("register_import_batches")
    .select("id, status")
    .lt("staging_expires_at", now.toISOString())
    .is("purged_at", null);
  if (error) throw new RegisterError("could not list expired staging", 500);
  let purged = 0;
  let failed = 0;
  const check = (r: { error: { code?: string } | null }, step: string) => {
    if (r.error) throw new RegisterError(`purge: ${step}`, 500, dbErrorCode(r.error).code);
  };
  for (const b of batches ?? []) {
    try {
      if (b.status === "published") await retainOriginals(db, b.id, a); // never lose an original that should be kept
      const files = await db.from("register_import_files").select("id, staging_path").eq("batch_id", b.id).not("staging_path", "is", null);
      check(files, "list files");
      const paths = (files.data ?? []).map((f) => f.staging_path as string);
      if (paths.length) {
        const rm = await db.storage.removeStaging(paths);
        if (rm.error) throw new RegisterError("purge: remove staging copies", 503, "storage");
      }
      const stamp = now.toISOString();
      check(await db.from("register_import_files").update({ staging_path: null, purged_at: stamp }).eq("batch_id", b.id).not("staging_path", "is", null), "files");
      await deleteStagedRows(db, b.id);
      if (b.status === "staged")
        check(await db.from("register_import_batches").update({ status: "abandoned", updated_by: a.actor, changed_via: a.via, change_reason: "Staging expired" }).eq("id", b.id).eq("status", "staged"), "abandon");
      check(await db.from("register_import_files").update({ released_at: stamp }).eq("batch_id", b.id).is("released_at", null).is("document_id", null), "release");
      check(await db.from("register_import_batches").update({ purged_at: stamp, updated_by: a.actor, changed_via: a.via, change_reason: "Staging purged" }).eq("id", b.id), "mark purged");
      purged += 1;
    } catch (e) {
      failed += 1;
      console.error("[register import purge]", e instanceof RegisterError ? e.code : e instanceof Error ? e.name : "error");
    }
  }
  return { purged, failed };
}
