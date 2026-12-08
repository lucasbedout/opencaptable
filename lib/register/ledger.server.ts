import "server-only";
// Register movements through the company-scoped client (decision 1 of the encryption review).
//
// Quantities, ratios and prices are encrypted, so the rules run here: read the whole ledger
// (decrypted by tenantDb) with its version, validate with lib/register/validate.ts, encrypt the
// rows, and hand them to a thin database writer that locks the company's register, refuses the
// write if the version moved (another posting landed in between), numbers and inserts. On a
// version conflict: read again, validate again, write again, at most 3 times.
import { randomUUID } from "node:crypto";
import type { TenantDb } from "@/lib/tenant-db";
import { capTable, termsAt, type Cut, type LedgerData } from "./ledger";
import { buildOperation, OperationInput } from "./operations";
import { readAll } from "./read-all.server";
import { issuesText } from "./setup";
import { RegisterError, type Attribution } from "./setup.server";
import { DB_MESSAGES, dbErrorCode, issuesStatus, withVersionRetry, type Attempt } from "./errors";
import { issuesMessage, validateAuthorization, validateCompletion, validatePosting, validateRetirement, type Issue, type ValidatedPosting } from "./validate";

export interface PostResult {
  id: string;
  operation_number: number | null;
  status: "pending" | "posted" | "withdrawn";
  duplicate?: boolean;
}

export type VersionedLedger = LedgerData & { version: number };

/** Today in UTC: the inscription date the server gives a live operation. */
export const todayUTC = () => new Date().toISOString().slice(0, 10);

/** A database error -> RegisterError with a generic message (never the database's text). */
export function rpcError(error: { message: string; code?: string }): RegisterError {
  const { code, status } = dbErrorCode(error);
  return new RegisterError(DB_MESSAGES[code] ?? DB_MESSAGES.internal, status, code);
}

export function validationError(issues: Issue[]): RegisterError {
  return new RegisterError(issuesMessage(issues), issuesStatus(issues), issues[0]?.code, issues);
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** The version first, then the rows: a write between the two makes the version stale (safe). */
export async function loadLedger(db: TenantDb): Promise<VersionedLedger> {
  const { data: counter, error: cErr } = await db.from("register_counters").select("ledger_version").maybeSingle();
  if (cErr) throw new RegisterError("could not read the register", 500);
  const all = <T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) =>
    readAll(page).then(
      (data) => ({ data, error: null }),
      () => ({ data: null as T[] | null, error: true })
    );
  // Every row, in a stable order: a register can hold more rows than one response returns.
  const [classes, operations, lines, pools, authorizations, terms, accounts] = await Promise.all([
    all((a, b) => db.from("security_classes").select("id, code, name, kind, category, nominal_value, currency, underlying_class_id, exercise_ratio_numerator, exercise_ratio_denominator, exercise_price, characteristics, created_on, retired_on").order("id").range(a, b)),
    all((a, b) => db.from("register_operations").select("id, operation_number, kind, status, effective_date, inscription_date, adjustment, posted_at, security_class_id, ratio_numerator, ratio_denominator, rounding, unit_price, nominal_value_after, corrects_operation_id").order("id").range(a, b)),
    all((a, b) => db.from("register_lines").select("id, operation_id, line_no, account_id, security_class_id, quantity, pool_id, pool_effect, reverses_line_id").order("id").range(a, b)),
    all((a, b) => db.from("share_pools").select("id, name, security_class_id, returns_lapsed").order("id").range(a, b)),
    all((a, b) => db.from("pool_authorizations").select("id, pool_id, quantity, authorized_on, expires_on").order("id").range(a, b)),
    all((a, b) => db.from("security_class_terms").select("id, security_class_id, effective_date, ratio_numerator, ratio_denominator, exercise_price, source_operation_id").order("id").range(a, b)),
    all((a, b) => db.from("shareholder_accounts").select("id, account_number").order("id").range(a, b)),
  ]);
  for (const r of [classes, operations, lines, pools, authorizations, terms, accounts]) if (r.error) throw new RegisterError("could not read the register", 500);
  return {
    version: Number(counter?.ledger_version ?? 0),
    classes: (classes.data ?? []).map((c) => ({
      ...c,
      nominal_value: num(c.nominal_value),
      exercise_ratio_numerator: num(c.exercise_ratio_numerator),
      exercise_ratio_denominator: num(c.exercise_ratio_denominator),
      exercise_price: num(c.exercise_price),
    })) as LedgerData["classes"],
    operations: (operations.data ?? []).map((o) => ({
      ...o,
      ratio_numerator: num(o.ratio_numerator),
      ratio_denominator: num(o.ratio_denominator),
      unit_price: num(o.unit_price),
      nominal_value_after: num(o.nominal_value_after),
    })) as LedgerData["operations"],
    lines: (lines.data ?? []).map((l) => ({ ...l, quantity: Number(l.quantity) })) as LedgerData["lines"],
    pools: (pools.data ?? []) as LedgerData["pools"],
    authorizations: (authorizations.data ?? []).map((a) => ({ id: a.id, pool_id: a.pool_id, quantity: Number(a.quantity), authorized_on: a.authorized_on, expires_on: a.expires_on })),
    terms: (terms.data ?? []).map((t) => ({
      ...t,
      ratio_numerator: num(t.ratio_numerator),
      ratio_denominator: num(t.ratio_denominator),
      exercise_price: num(t.exercise_price),
    })) as LedgerData["terms"],
    accounts: (accounts.data ?? []).map((a) => ({ id: a.id, account_number: Number(a.account_number) })),
  };
}

export async function capTableFor(db: TenantDb, cut: Cut) {
  return capTable(await loadLedger(db), cut);
}

/** A posting's rows, encrypted for the writer. */
export function encodePosting(
  db: TenantDb,
  p: ValidatedPosting,
  extra: { pending: boolean; source_id?: string | null; description?: string | null; unit_price?: number | null; evidence_document_id?: string | null; source_document?: string | null; inscription_date_inferred?: boolean },
  a: Attribution & { approvedBy?: string }
) {
  const [op] = db.encodeRows("register_operations", [
    {
      id: p.op.id,
      kind: p.op.kind,
      pending: extra.pending,
      effective_date: p.op.effective_date,
      inscription_date: p.op.inscription_date ?? null,
      inscription_date_inferred: !!extra.inscription_date_inferred,
      source_id: extra.source_id ?? null,
      description: extra.description ?? null,
      ratio_numerator: p.op.ratio_numerator,
      ratio_denominator: p.op.ratio_denominator,
      rounding: p.op.rounding,
      unit_price: extra.unit_price ?? null,
      nominal_value_after: p.op.nominal_value_after,
      security_class_id: p.op.security_class_id,
      adjustment: p.op.adjustment,
      evidence_document_id: extra.evidence_document_id ?? null,
      corrects_operation_id: p.op.corrects_operation_id,
      approved_by: a.approvedBy ?? a.actor,
      created_by: a.actor,
      changed_via: a.via,
      change_reason: a.reason ?? null,
      source_document: extra.source_document ?? null,
    },
  ]);
  const lines = db.encodeRows(
    "register_lines",
    p.lines.map((l) => ({ id: l.id, operation_id: l.operation_id, line_no: l.line_no, account_id: l.account_id, security_class_id: l.security_class_id, quantity: l.quantity, pool_id: l.pool_id, pool_effect: l.pool_effect, reverses_line_id: l.reverses_line_id ?? null }))
  );
  const terms = db.encodeRows(
    "security_class_terms",
    p.terms.map((t) => ({ ...t, created_by: a.actor, changed_via: a.via, approved_by: a.approvedBy ?? a.actor }))
  );
  return { op, lines, terms };
}

/** An operation already recorded under this source id (a retry): returned as is, nothing posted. */
async function bySource(db: TenantDb, sourceId: string | undefined): Promise<PostResult | null> {
  if (!sourceId) return null;
  const { data } = await db.from("register_operations").select("id, operation_number, status").eq("source_key", db.blindKey("register_operations", "source_id", sourceId)).maybeSingle();
  return data ? { id: data.id, operation_number: data.operation_number, status: data.status, duplicate: true } : null;
}

/** Validate, build and post one operation. The caller is the approver (admin) or names one. */
export async function postOperation(db: TenantDb, input: unknown, a: Attribution & { approvedBy?: string }): Promise<PostResult> {
  const parsed = OperationInput.safeParse(input);
  if (!parsed.success) throw new RegisterError(issuesText(parsed.error), 400, "invalid");
  const v = parsed.data;
  const prior = await bySource(db, v.source_id);
  if (prior) return prior;
  const id = randomUUID();
  const today = todayUTC();
  // A correction's description is what is corrected and why: it is the reason too.
  const reason = a.reason ?? (v.kind === "correction" ? v.description : null);
  return withVersionRetry(async (): Promise<Attempt<PostResult>> => {
    const ledger = await loadLedger(db);
    let terms: { numerator: number; denominator: number } | null = null;
    if (v.kind === "exercise" && (v.ratio_numerator === undefined || v.ratio_denominator === undefined)) {
      const t = termsAt(ledger, v.from_class_id, v.effective_date);
      if (!t) throw new RegisterError("the right's class is not in this company", 404, "unknown_class");
      if (t.ratio_numerator && t.ratio_denominator) terms = { numerator: t.ratio_numerator, denominator: t.ratio_denominator };
    }
    let payload;
    try {
      payload = buildOperation(v, terms);
    } catch (e) {
      throw new RegisterError(e instanceof Error ? e.message : "invalid operation", 400, "invalid");
    }
    const pending = payload.op.pending === true;
    const result = validatePosting(
      ledger,
      {
        op: {
          id,
          kind: v.kind,
          effective_date: (payload.op.effective_date as string | undefined) ?? null,
          inscription_date: today,
          pending,
          security_class_id: (payload.op.security_class_id as string | undefined) ?? null,
          ratio_numerator: (payload.op.ratio_numerator as number | undefined) ?? null,
          ratio_denominator: (payload.op.ratio_denominator as number | undefined) ?? null,
          rounding: (payload.op.rounding as "down" | "up" | "nearest" | undefined) ?? null,
          nominal_value_after: (payload.op.nominal_value_after as number | undefined) ?? null,
          corrects_operation_id: (payload.op.corrects_operation_id as string | undefined) ?? null,
          adjustment: payload.op.adjustment === true,
        },
        lines: payload.lines,
        origin: "live",
        reason,
      },
      { today }
    );
    if (!result.ok) throw validationError(result.issues);
    const posting = result.postings[0];
    const rows = encodePosting(db, posting, { pending, source_id: v.source_id, description: v.description, unit_price: v.unit_price, evidence_document_id: v.evidence_document_id, source_document: v.source_document }, { ...a, reason });
    const { data, error } = await db.rpc<PostResult & { version: number }>("register_post_operation", { p_version: ledger.version, p_op: rows.op, p_lines: rows.lines, p_terms: rows.terms });
    if (error) {
      if (dbErrorCode(error).code === "version_conflict") return { conflict: true };
      throw rpcError(error);
    }
    if (!data!.duplicate) await linkGrants(db, posting, payload.lines, a);
    return { done: { id: data!.id, operation_number: data!.operation_number, status: data!.status, duplicate: data!.duplicate } };
  });
}

/** Grant links given with the lines (decision 2): optional, never created from the grant itself. */
async function linkGrants(db: TenantDb, posting: ValidatedPosting, given: { account_id: string; security_class_id: string; quantity: number; allocation_id?: string }[], a: Attribution) {
  const links: { id: string; line_id: string; allocation_id: string; created_by: string; changed_via: string }[] = [];
  given.forEach((g) => {
    if (!g.allocation_id) return;
    const line = posting.lines.find((l) => l.account_id === g.account_id && l.security_class_id === g.security_class_id && l.quantity === g.quantity && !links.some((x) => x.line_id === l.id));
    if (line) links.push({ id: randomUUID(), line_id: line.id, allocation_id: g.allocation_id, created_by: a.actor, changed_via: a.via });
  });
  if (!links.length) return;
  const { error } = await db.from("register_grant_links").insert(links);
  if (error) throw new RegisterError("the operation is recorded, but its grant link could not be: link it again", dbErrorCode(error).status, "grant_link");
}

export async function completeExercise(
  db: TenantDb,
  operationId: string,
  a: Attribution,
  opts: { effectiveDate?: string | null; evidenceDocumentId?: string | null } = {}
): Promise<PostResult> {
  const today = todayUTC();
  return withVersionRetry(async (): Promise<Attempt<PostResult>> => {
    const ledger = await loadLedger(db);
    const r = validateCompletion(ledger, operationId, { effectiveDate: opts.effectiveDate ?? null, inscriptionDate: today }, { today });
    if (!r.ok) throw validationError(r.issues);
    const { data, error } = await db.rpc<PostResult>("register_complete_exercise", {
      p_version: ledger.version,
      p_operation: operationId,
      p_approved_by: a.actor,
      p_effective_date: opts.effectiveDate ?? null,
      p_inscription_date: today,
      p_evidence_document_id: opts.evidenceDocumentId ?? null,
    });
    if (error) {
      if (dbErrorCode(error).code === "version_conflict") return { conflict: true };
      if (dbErrorCode(error).code === "state_conflict") throw new RegisterError("this exercise is already posted or withdrawn", 409, "not_pending");
      throw rpcError(error);
    }
    return { done: data! };
  });
}

export async function withdrawExercise(db: TenantDb, operationId: string, a: Attribution): Promise<PostResult> {
  if (!a.actor?.trim()) throw new RegisterError("an approver is required to withdraw an exercise", 400, "invalid");
  return withVersionRetry(async (): Promise<Attempt<PostResult>> => {
    const ledger = await loadLedger(db);
    const op = ledger.operations.find((o) => o.id === operationId);
    if (!op) throw new RegisterError("exercise not found", 404, "operation_missing");
    if (op.status !== "pending") throw new RegisterError(`this exercise is already ${op.status}`, 409, "not_pending");
    const { data, error } = await db.rpc<PostResult>("register_withdraw_exercise", { p_version: ledger.version, p_operation: operationId, p_approved_by: a.actor });
    if (error) {
      if (dbErrorCode(error).code === "version_conflict") return { conflict: true };
      if (dbErrorCode(error).code === "state_conflict") throw new RegisterError("this exercise is already posted or withdrawn", 409, "not_pending");
      throw rpcError(error);
    }
    return { done: data! };
  });
}

/** A pool authorization or reduction (validated: the pool stays covered on every date). */
export async function writeAuthorization(
  db: TenantDb,
  v: { pool_id: string; quantity: number; authorized_on: string; expires_on: string | null; resolution: string | null; source_id: string | null; document_id: string | null; source_document?: string | null },
  a: Attribution
): Promise<{ id: string; duplicate: boolean }> {
  if (v.source_id) {
    const { data } = await db.from("pool_authorizations").select("id").eq("source_key", db.blindKey("pool_authorizations", "source_id", v.source_id)).maybeSingle();
    if (data) return { id: data.id, duplicate: true };
  }
  const id = randomUUID();
  return withVersionRetry(async (): Promise<Attempt<{ id: string; duplicate: boolean }>> => {
    const ledger = await loadLedger(db);
    const r = validateAuthorization(ledger, { id, pool_id: v.pool_id, quantity: v.quantity, authorized_on: v.authorized_on, expires_on: v.expires_on });
    if (!r.ok) throw validationError(r.issues);
    const [row] = db.encodeRows("pool_authorizations", [{ id, ...v, source_document: v.source_document ?? null, created_by: a.actor, change_reason: a.reason ?? null, changed_via: a.via, approved_by: a.actor }]);
    const { data, error } = await db.rpc<{ id: string; duplicate: boolean }>("register_add_authorization", { p_version: ledger.version, p_row: row });
    if (error) {
      if (dbErrorCode(error).code === "version_conflict") return { conflict: true };
      throw rpcError(error);
    }
    return { done: { id: data!.id, duplicate: data!.duplicate } };
  });
}

/** Retire (or un-retire, null) a class: nothing credited to it from that date on. */
export async function setClassRetired(db: TenantDb, classId: string, retiredOn: string | null, a: Attribution) {
  return withVersionRetry(async (): Promise<Attempt<{ id: string }>> => {
    const ledger = await loadLedger(db);
    const r = validateRetirement(ledger, classId, retiredOn);
    if (!r.ok) throw validationError(r.issues);
    const reason = a.reason ?? (retiredOn ? `Retired on ${retiredOn}` : "Retirement removed");
    const enc = db.encodeUpdate("security_classes", classId, { change_reason: reason });
    const { error } = await db.rpc("register_set_class_retired", { p_version: ledger.version, p_class: classId, p_retired_on: retiredOn, p_actor: a.actor, p_via: a.via, p_reason: enc.change_reason });
    if (error) {
      if (dbErrorCode(error).code === "version_conflict") return { conflict: true };
      throw rpcError(error);
    }
    return { done: { id: classId } };
  });
}

/**
 * Operations with their lines, newest number first (pending ones on top), one page at a time
 * (decision 9). Operation numbers are readable, so the order is the database's.
 */
export async function listOperations(db: TenantDb, page: { offset?: number; limit?: number } = {}) {
  const limit = Math.min(Math.max(page.limit ?? 200, 1), 1000);
  const offset = Math.max(page.offset ?? 0, 0);
  const { data: ops, error } = await db
    .from("register_operations")
    .select("*")
    .order("operation_number", { ascending: false, nullsFirst: true })
    .order("id")
    .range(offset, offset + limit - 1);
  if (error) throw new RegisterError("could not read the register", 500);
  const ids = (ops ?? []).map((o) => o.id);
  const lines: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = await readAll((x, y) => db.from("register_lines").select("*").in("operation_id", ids.slice(i, i + 100)).order("id").range(x, y));
    lines.push(...(chunk as Record<string, unknown>[]));
  }
  const byOp = new Map<string, Record<string, unknown>[]>();
  for (const l of lines) byOp.set(l.operation_id as string, [...(byOp.get(l.operation_id as string) ?? []), l]);
  return {
    operations: (ops ?? []).map((o) => ({ ...o, lines: (byOp.get(o.id) ?? []).sort((x, y) => (x.line_no as number) - (y.line_no as number)) })),
    next_offset: (ops ?? []).length === limit ? offset + limit : null,
  };
}
