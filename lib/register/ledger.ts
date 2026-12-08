// The register's derived figures, from posted operations only. Pure (no I/O, no company figure):
// the admin screens, the holder view, the exports and the importer preview all call these, so a
// holding, an issued total or a fully diluted total is computed in exactly one place.
//
// Order: an operation has two dates. The inscription date is when it is written in the holder's
// account (ownership passes then, Code de commerce L228-1); the effective date is the decision or
// event. Holdings "on a date" use the inscription date by default (basis "inscription"), or the
// effective date on request (basis "effective"); ties in legal sequence number order. "Before / after
// operation N" cuts the same order just before or just after N.
import type { InstrumentKind } from "@/lib/instruments";

export type OperationKind = "issuance" | "transfer" | "conversion" | "split" | "exercise" | "cancellation" | "correction";
export type Rounding = "down" | "up" | "nearest";

export interface LedgerClass {
  id: string;
  code: string;
  name: string;
  kind: InstrumentKind;
  category: "share" | "right";
  nominal_value: number | null;
  currency: string;
  underlying_class_id: string | null;
  exercise_ratio_numerator: number | null;
  exercise_ratio_denominator: number | null;
  characteristics: string | null;
  created_on: string;
  retired_on: string | null;
  /** A right's exercise price at creation (later versions in LedgerData.terms). */
  exercise_price?: number | null;
}
/** A dated version of a right's terms (e.g. adjusted by a split of its underlying class). */
export interface LedgerTerms {
  id?: string;
  security_class_id: string;
  effective_date: string;
  ratio_numerator: number | null;
  ratio_denominator: number | null;
  exercise_price: number | null;
  source_operation_id?: string | null;
}
export interface LedgerOperation {
  id: string;
  operation_number: number | null;
  kind: OperationKind;
  status: "pending" | "posted" | "withdrawn";
  effective_date: string;
  /** When it was written in the account (null while pending). Older callers may omit it: effective_date then. */
  inscription_date?: string | null;
  /** An exercise at a ratio other than the right's terms, with a reason. */
  adjustment?: boolean;
  posted_at: string | null;
  security_class_id: string | null;
  ratio_numerator: number | null;
  ratio_denominator: number | null;
  rounding: Rounding | null;
  nominal_value_after: number | null;
  corrects_operation_id: string | null;
  /** Price per unit recorded on the operation (issuance, transfer); absent when not loaded. */
  unit_price?: number | null;
}
export interface LedgerLine {
  id?: string;
  operation_id: string;
  line_no: number;
  account_id: string;
  security_class_id: string;
  quantity: number;
  pool_id: string | null;
  pool_effect: "grant" | "return" | "forfeit" | "exercise" | null;
  reverses_line_id?: string | null;
}
export interface LedgerPool {
  id: string;
  name: string;
  security_class_id: string;
  /** Rights cancelled go back to the pool (default true). */
  returns_lapsed?: boolean;
}
export interface LedgerAuthorization {
  id?: string;
  pool_id: string;
  quantity: number;
  authorized_on: string;
  /** Last day rights can be granted under it (the delegation's end); null or absent: no end. */
  expires_on?: string | null;
}
export interface LedgerData {
  classes: LedgerClass[];
  operations: LedgerOperation[];
  lines: LedgerLine[];
  pools: LedgerPool[];
  authorizations: LedgerAuthorization[];
  terms?: LedgerTerms[];
  /** Account numbers (readable), for the order of computed lines. */
  accounts?: { id: string; account_number: number }[];
}

export type Basis = "inscription" | "effective";

/** Where to cut the history: on a date (inclusive), or around one operation; by inscription date unless said. */
export type Cut = ({ asOf: string } | { before: string } | { after: string }) & { basis?: Basis };

/** The date an operation counts from on a basis. */
export function opDate(o: Pick<LedgerOperation, "effective_date" | "inscription_date">, basis: Basis = "inscription"): string {
  return basis === "effective" ? o.effective_date : o.inscription_date ?? o.effective_date;
}

/** q x num / den with the rounding the database applies (register_round). */
export function applyRatio(q: number, num: number, den: number, mode: Rounding | null = "down"): number {
  const sign = q < 0 ? -1 : 1;
  const exact = (Math.abs(q) * num) / den;
  const r = mode === "up" ? Math.ceil(exact - 1e-9) : mode === "nearest" ? Math.floor(exact + 0.5 + 1e-9) : Math.floor(exact + 1e-9);
  return sign * r;
}

export const orderKey = (o: LedgerOperation, basis: Basis = "inscription") => `${opDate(o, basis)}#${String(o.operation_number ?? 0).padStart(10, "0")}`;

/** Posted operations in register order (inscription or effective date, then number). */
export function postedInOrder(ops: LedgerOperation[], basis: Basis = "inscription"): LedgerOperation[] {
  return ops
    .filter((o) => o.status === "posted")
    .map((o) => [orderKey(o, basis), o] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, o]) => o);
}

/** The posted operations a cut includes. */
export function operationsUpTo(data: Pick<LedgerData, "operations">, cut: Cut): LedgerOperation[] {
  const basis = cut.basis ?? "inscription";
  const posted = postedInOrder(data.operations, basis);
  if ("asOf" in cut) return posted.filter((o) => opDate(o, basis) <= cut.asOf);
  const id = "before" in cut ? cut.before : cut.after;
  const at = posted.findIndex((o) => o.id === id);
  if (at < 0) throw new Error("cut: operation is not posted");
  return posted.slice(0, "before" in cut ? at : at + 1);
}

/** The date a cut stands for (for pools and nominal values). */
export function cutDate(data: Pick<LedgerData, "operations">, cut: Cut): string {
  if ("asOf" in cut) return cut.asOf;
  const op = data.operations.find((o) => o.id === ("before" in cut ? cut.before : cut.after));
  if (!op) throw new Error("cut: unknown operation");
  return opDate(op, cut.basis ?? "inscription");
}

/**
 * A right's terms in force on a date: the last dated version (security_class_terms) effective on or
 * before it, else the class's own. Null ratio: set per conversion (BSA AIR).
 */
export function termsAt(
  data: Pick<LedgerData, "classes" | "terms">,
  classId: string,
  date: string
): { ratio_numerator: number | null; ratio_denominator: number | null; exercise_price: number | null } | null {
  const c = data.classes.find((x) => x.id === classId);
  if (!c) return null;
  let t = { ratio_numerator: c.exercise_ratio_numerator, ratio_denominator: c.exercise_ratio_denominator, exercise_price: c.exercise_price ?? null };
  let best = "";
  for (const v of data.terms ?? []) {
    if (v.security_class_id !== classId || v.effective_date > date || v.effective_date < best) continue;
    best = v.effective_date;
    t = { ratio_numerator: v.ratio_numerator, ratio_denominator: v.ratio_denominator, exercise_price: v.exercise_price };
  }
  return t;
}

export type Holdings = Map<string, Map<string, number>>; // account -> class -> quantity

export function holdings(data: Pick<LedgerData, "operations" | "lines">, cut: Cut): Holdings {
  const included = new Set(operationsUpTo(data, cut).map((o) => o.id));
  const out: Holdings = new Map();
  for (const l of data.lines) {
    if (!included.has(l.operation_id)) continue;
    const byClass = out.get(l.account_id) ?? new Map<string, number>();
    byClass.set(l.security_class_id, (byClass.get(l.security_class_id) ?? 0) + l.quantity);
    out.set(l.account_id, byClass);
  }
  for (const [acct, byClass] of out) {
    for (const [cls, q] of byClass) if (q === 0) byClass.delete(cls);
    if (byClass.size === 0) out.delete(acct);
  }
  return out;
}

export function holdingOf(h: Holdings, accountId: string, classId: string): number {
  return h.get(accountId)?.get(classId) ?? 0;
}

export interface PoolStatus {
  pool_id: string;
  name: string;
  security_class_id: string;
  authorized: number;
  granted: number;
  returned: number;
  forfeited: number;
  exercised: number;
  /** Rights granted from this pool still held (granted - returned - forfeited - exercised). */
  outstanding: number;
  /** Rights of expired authorizations never granted: they can no longer be granted. */
  lapsed: number;
  /** Authorized under authorizations still open on the date and not granted (rights returned count again). Never below 0. */
  available: number;
}

export function poolStatus(data: LedgerData, cut: Cut): PoolStatus[] {
  // Pool coverage follows the grants' decision dates (effective dates), whatever the cut's basis.
  const date = cutDate(data, cut);
  const ops = operationsUpTo(data, cut);
  const included = new Set(ops.map((o) => o.id));
  const linesByOp = new Map<string, LedgerLine[]>();
  for (const l of data.lines) {
    if (!included.has(l.operation_id)) continue;
    const arr = linesByOp.get(l.operation_id);
    if (arr) arr.push(l);
    else linesByOp.set(l.operation_id, [l]);
  }
  return data.pools.map((p) => {
    const auths = data.authorizations.filter((a) => a.pool_id === p.id && a.authorized_on <= date);
    const authorized = auths.reduce((s, a) => s + a.quantity, 0);
    const sum = (effect: LedgerLine["pool_effect"]) =>
      data.lines.filter((l) => l.pool_id === p.id && l.pool_effect === effect && included.has(l.operation_id)).reduce((s, l) => s + l.quantity, 0);
    const granted = sum("grant");
    // `0 - x` rather than `-x`: never a -0 in a report.
    const returned = 0 - sum("return");
    const forfeited = 0 - sum("forfeit");
    const exercised = 0 - sum("exercise");
    const { lapsed, available } = replayPool(auths, poolMoves(ops, linesByOp, p.id), date);
    return {
      pool_id: p.id,
      name: p.name,
      security_class_id: p.security_class_id,
      authorized,
      granted,
      returned,
      forfeited,
      exercised,
      outstanding: granted - returned - forfeited - exercised,
      lapsed,
      available,
    };
  });
}

/** A pool's movements per operation, in effective-date then number order: net rights drawn or given back. */
export function poolMoves(ops: LedgerOperation[], linesByOp: Map<string, LedgerLine[]>, poolId: string) {
  const moves: { date: string; n: number; op: LedgerOperation; granted: number; returned: number }[] = [];
  for (const o of ops) {
    if (o.status !== "posted") continue;
    let g = 0;
    let r = 0;
    for (const l of linesByOp.get(o.id) ?? []) {
      if (l.pool_id !== poolId) continue;
      if (l.pool_effect === "grant") g += l.quantity; // a correction's reversal of a grant is negative
      else if (l.pool_effect === "return") r -= l.quantity; // a cancellation debits: returned is positive
    }
    const net = g - r;
    if (net !== 0) moves.push({ date: o.effective_date, n: o.operation_number ?? 0, op: o, granted: Math.max(0, net), returned: Math.max(0, -net) });
  }
  return moves.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.n - b.n));
}

/**
 * Replays a pool's grants and returns against its authorizations (the rule of register_assert_pool
 * and allocatePool): open from authorized_on through expires_on; a grant draws on open ones, the one
 * expiring first first; a return goes back to the open one expiring last. Reports the first grant
 * not covered, and what is left: available (open on `date`) and lapsed (expired).
 */
export function replayPool<M extends { date: string; granted: number; returned: number }>(
  auths: LedgerAuthorization[],
  moves: M[],
  date: string
): { over: { move: M | { date: string; granted: number; returned: number; reduction: true }; missing: number } | null; available: number; lapsed: number } {
  // A reduction (negative authorization) takes unused room on its date, like a grant that never
  // comes back: it cannot take room a grant already uses.
  const positive = auths.filter((a) => a.quantity > 0);
  const reductions = auths.filter((a) => a.quantity < 0).map((a) => ({ date: a.authorized_on, granted: -a.quantity, returned: 0, reduction: true as const }));
  const sorted = [...positive].sort(
    (a, b) => (a.expires_on ?? "9999-12-31").localeCompare(b.expires_on ?? "9999-12-31") || a.authorized_on.localeCompare(b.authorized_on) || String(a.id ?? "").localeCompare(String(b.id ?? ""))
  );
  const timeline: (M | (typeof reductions)[number])[] = [...reductions, ...moves].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  const left = sorted.map((a) => a.quantity);
  const open = (a: LedgerAuthorization, d: string) => a.authorized_on <= d && (!a.expires_on || a.expires_on >= d);
  let over: { move: (typeof timeline)[number]; missing: number } | null = null;
  for (const m of timeline) {
    let back = m.returned;
    for (let i = sorted.length - 1; i >= 0 && back > 0; i--) {
      if (!open(sorted[i], m.date)) continue;
      const take = Math.min(back, sorted[i].quantity - left[i]);
      left[i] += take;
      back -= take;
    }
    let need = m.granted;
    for (let i = 0; i < sorted.length && need > 0; i++) {
      if (!open(sorted[i], m.date)) continue;
      const take = Math.min(need, left[i]);
      left[i] -= take;
      need -= take;
    }
    if (need > 0 && !over) over = { move: m, missing: need };
  }
  let available = 0;
  let lapsed = 0;
  sorted.forEach((a, i) => {
    if (a.authorized_on > date) return;
    if (open(a, date)) available += left[i];
    else lapsed += left[i];
  });
  return { over, available, lapsed };
}

/**
 * Splits a pool's ungranted rights between still available and lapsed on `date` (replayPool).
 * Kept for callers that already have the moves.
 */
export function allocatePool(
  auths: LedgerAuthorization[],
  moves: { date: string; granted: number; returned: number }[],
  date: string
): { lapsed: number; available: number } {
  const { lapsed, available } = replayPool(auths, moves, date);
  return { lapsed, available };
}

/** Nominal value of a class on a date: the last split's new value, else the class's own. */
export function nominalValueAt(data: Pick<LedgerData, "classes" | "operations">, classId: string, ops: LedgerOperation[]): number | null {
  const cls = data.classes.find((c) => c.id === classId);
  let v = cls?.nominal_value ?? null;
  for (const o of ops) if (o.kind === "split" && o.security_class_id === classId && o.nominal_value_after !== null) v = o.nominal_value_after;
  return v;
}

export interface ClassTotal {
  security_class_id: string;
  code: string;
  name: string;
  kind: InstrumentKind;
  category: "share" | "right";
  /** Shares issued, or rights outstanding. */
  quantity: number;
  holders: number;
  nominal_value: number | null;
  retired: boolean;
  /** Rights: shares they become with the class's ratio; null when the ratio is set per conversion. */
  as_shares: number | null;
}

export interface CapTable {
  date: string;
  /** Number of the last operation included (null when none). */
  through_operation: number | null;
  holdings: { account_id: string; security_class_id: string; quantity: number }[];
  classes: ClassTotal[];
  pools: PoolStatus[];
  issued_shares: number;
  /** Share capital: issued shares x their nominal value on the date (classes without one are left out). */
  share_capital: number;
  /** issued + outstanding rights at their ratio + rights still available in pools at their ratio. */
  fully_diluted: number;
  /** Rights whose share count is only known at conversion (e.g. BSA AIR): not in fully_diluted. */
  undetermined: { security_class_id: string; code: string; quantity: number }[];
}

export function capTable(data: LedgerData, cut: Cut): CapTable {
  const ops = operationsUpTo(data, cut);
  const date = cutDate(data, cut);
  const h = holdings(data, cut);
  const rows: CapTable["holdings"] = [];
  const perClass = new Map<string, { q: number; holders: number }>();
  for (const [account_id, byClass] of h)
    for (const [security_class_id, quantity] of byClass) {
      rows.push({ account_id, security_class_id, quantity });
      const t = perClass.get(security_class_id) ?? { q: 0, holders: 0 };
      t.q += quantity;
      t.holders += 1;
      perClass.set(security_class_id, t);
    }
  const asShares = (c: LedgerClass, q: number) => {
    if (c.category === "share") return q;
    const t = termsAt(data, c.id, date);
    return t?.ratio_numerator && t.ratio_denominator ? applyRatio(q, t.ratio_numerator, t.ratio_denominator, "down") : null;
  };
  const classes: ClassTotal[] = data.classes
    .filter((c) => c.created_on <= date)
    .map((c) => {
      const t = perClass.get(c.id) ?? { q: 0, holders: 0 };
      return {
        security_class_id: c.id,
        code: c.code,
        name: c.name,
        kind: c.kind,
        category: c.category,
        quantity: t.q,
        holders: t.holders,
        nominal_value: c.category === "share" ? nominalValueAt(data, c.id, ops) : null,
        retired: c.retired_on !== null && c.retired_on <= date,
        as_shares: asShares(c, t.q),
      };
    });
  const pools = poolStatus(data, cut);
  const issued_shares = classes.filter((c) => c.category === "share").reduce((s, c) => s + c.quantity, 0);
  // Rounded to 1e-6 (numeric(20,6) in the database): no binary-float residue in a report.
  const share_capital =
    Math.round(classes.filter((c) => c.category === "share" && c.nominal_value !== null).reduce((s, c) => s + c.quantity * c.nominal_value!, 0) * 1e6) / 1e6;
  const undetermined: CapTable["undetermined"] = [];
  let dilutive = 0;
  for (const c of classes.filter((x) => x.category === "right" && x.quantity !== 0)) {
    if (c.as_shares === null) undetermined.push({ security_class_id: c.security_class_id, code: c.code, quantity: c.quantity });
    else dilutive += c.as_shares;
  }
  for (const p of pools) {
    if (p.available === 0) continue;
    const c = data.classes.find((x) => x.id === p.security_class_id);
    const s = c ? asShares(c, p.available) : null;
    if (s === null) undetermined.push({ security_class_id: p.security_class_id, code: `${c?.code ?? "?"} (pool ${p.name})`, quantity: p.available });
    else dilutive += s;
  }
  rows.sort((a, b) => (a.account_id + a.security_class_id < b.account_id + b.security_class_id ? -1 : 1));
  return {
    date,
    through_operation: ops.length ? Math.max(...ops.map((o) => o.operation_number ?? 0)) : null,
    holdings: rows,
    classes,
    pools,
    issued_shares,
    share_capital,
    fully_diluted: issued_shares + dilutive,
    undetermined,
  };
}
