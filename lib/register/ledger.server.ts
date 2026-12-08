import "server-only";
// Register movements through the company-scoped client. Posting goes through register_post(): one
// database transaction per operation, all sides at once, numbered in order, refused if a balance
// would be negative on any date or a pool over-granted. Reads load the company's whole ledger and
// derive figures with lib/register/ledger.ts.
import type { TenantDb } from "@/lib/tenant-db";
import { capTable, type Cut, type LedgerData } from "./ledger";
import { buildOperation, OperationInput } from "./operations";
import { readAll } from "./read-all.server";
import { issuesText } from "./setup";
import { RegisterError, type Attribution } from "./setup.server";

export interface PostResult {
  id: string;
  operation_number: number | null;
  status: "pending" | "posted" | "withdrawn";
  duplicate?: boolean;
}

/** Postgres errors raised by the register's rules -> 4xx with their message (numbers and codes, no names). */
function rpcError(error: { message: string; code?: string }): RegisterError {
  if (error.code === "P0001" || error.code === "23514") return new RegisterError(error.message, 409);
  if (error.code === "P0002") return new RegisterError(error.message, 404);
  if (error.code === "23503") return new RegisterError("refers to an account, class, pool or document that is not in this company", 400);
  if (error.code === "23505") return new RegisterError("already recorded (duplicate source id or second correction)", 409);
  if (error.code === "22P02" || error.code === "22007" || error.code === "22008") return new RegisterError("invalid value in the operation", 400);
  return new RegisterError("posting failed", 500);
}

export async function loadLedger(db: TenantDb): Promise<LedgerData> {
  const all = <T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) =>
    readAll(page).then(
      (data) => ({ data, error: null }),
      () => ({ data: null as T[] | null, error: true })
    );
  // Every row, in a stable order: a register can hold more rows than one response returns.
  const [classes, operations, lines, pools, authorizations] = await Promise.all([
    all((a, b) => db.from("security_classes").select("id, code, name, kind, category, nominal_value, currency, underlying_class_id, exercise_ratio_numerator, exercise_ratio_denominator, characteristics, created_on, retired_on").order("id").range(a, b)),
    all((a, b) => db.from("register_operations").select("id, operation_number, kind, status, effective_date, posted_at, security_class_id, ratio_numerator, ratio_denominator, rounding, nominal_value_after, corrects_operation_id").order("id").range(a, b)),
    all((a, b) => db.from("register_lines").select("operation_id, line_no, account_id, security_class_id, quantity, pool_id, pool_effect").order("operation_id").order("line_no").range(a, b)),
    all((a, b) => db.from("share_pools").select("id, name, security_class_id").order("id").range(a, b)),
    all((a, b) => db.from("pool_authorizations").select("id, pool_id, quantity, authorized_on, expires_on").order("id").range(a, b)),
  ]);
  for (const r of [classes, operations, lines, pools, authorizations]) if (r.error) throw new RegisterError("could not read the register", 500);
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    classes: (classes.data ?? []).map((c) => ({
      ...c,
      nominal_value: num(c.nominal_value),
      exercise_ratio_numerator: num(c.exercise_ratio_numerator),
      exercise_ratio_denominator: num(c.exercise_ratio_denominator),
    })) as LedgerData["classes"],
    operations: (operations.data ?? []).map((o) => ({
      ...o,
      ratio_numerator: num(o.ratio_numerator),
      ratio_denominator: num(o.ratio_denominator),
      nominal_value_after: num(o.nominal_value_after),
    })) as LedgerData["operations"],
    lines: (lines.data ?? []).map((l) => ({ ...l, quantity: Number(l.quantity) })) as LedgerData["lines"],
    pools: (pools.data ?? []) as LedgerData["pools"],
    authorizations: (authorizations.data ?? []).map((a) => ({ pool_id: a.pool_id, quantity: Number(a.quantity), authorized_on: a.authorized_on, expires_on: a.expires_on })),
  };
}

export async function capTableFor(db: TenantDb, cut: Cut) {
  return capTable(await loadLedger(db), cut);
}

/** Validate, build and post one operation. The caller is the approver (admin) or names one. */
export async function postOperation(db: TenantDb, input: unknown, a: Attribution & { approvedBy?: string }): Promise<PostResult> {
  const parsed = OperationInput.safeParse(input);
  if (!parsed.success) throw new RegisterError(issuesText(parsed.error), 400);
  const v = parsed.data;
  let terms: { numerator: number; denominator: number } | null = null;
  if (v.kind === "exercise" && (v.ratio_numerator === undefined || v.ratio_denominator === undefined)) {
    const { data: right } = await db
      .from("security_classes")
      .select("exercise_ratio_numerator, exercise_ratio_denominator")
      .eq("id", v.from_class_id)
      .maybeSingle();
    if (!right) throw new RegisterError("the right's class is not in this company", 404);
    if (right.exercise_ratio_numerator && right.exercise_ratio_denominator)
      terms = { numerator: Number(right.exercise_ratio_numerator), denominator: Number(right.exercise_ratio_denominator) };
  }
  let payload;
  try {
    payload = buildOperation(v, terms);
  } catch (e) {
    throw new RegisterError(e instanceof Error ? e.message : "invalid operation", 400);
  }
  const { data, error } = await db.rpc<PostResult>("register_post", {
    p_op: {
      ...payload.op,
      approved_by: a.approvedBy ?? a.actor,
      created_by: a.actor,
      changed_via: a.via,
      change_reason: a.reason ?? null,
    },
    p_lines: payload.lines,
  });
  if (error) throw rpcError(error);
  return data!;
}

export async function completeExercise(
  db: TenantDb,
  operationId: string,
  a: Attribution,
  opts: { effectiveDate?: string | null; evidenceDocumentId?: string | null } = {}
): Promise<PostResult> {
  const { data, error } = await db.rpc<PostResult>("register_complete_exercise", {
    p_operation: operationId,
    p_approved_by: a.actor,
    p_effective_date: opts.effectiveDate ?? null,
    p_evidence_document_id: opts.evidenceDocumentId ?? null,
  });
  if (error) throw rpcError(error);
  return data!;
}

export async function withdrawExercise(db: TenantDb, operationId: string, a: Attribution): Promise<PostResult> {
  const { data, error } = await db.rpc<PostResult>("register_withdraw_exercise", { p_operation: operationId, p_approved_by: a.actor });
  if (error) throw rpcError(error);
  return data!;
}

/** Operations with their lines, newest number first (pending ones on top). */
export async function listOperations(db: TenantDb, limit = 500) {
  const { data: ops, error } = await db
    .from("register_operations")
    .select("*")
    .order("operation_number", { ascending: false, nullsFirst: true })
    .limit(limit);
  if (error) throw new RegisterError("could not read the register", 500);
  const ids = (ops ?? []).map((o) => o.id);
  const { data: lines, error: lErr } = ids.length
    ? await db.from("register_lines").select("*").in("operation_id", ids).order("line_no")
    : { data: [], error: null };
  if (lErr) throw new RegisterError("could not read the register", 500);
  return (ops ?? []).map((o) => ({ ...o, lines: (lines ?? []).filter((l) => l.operation_id === o.id) }));
}
