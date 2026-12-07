// The register's derived figures, from posted operations only. Pure (no I/O, no company figure):
// the admin screens, the holder view, the exports and the importer preview all call these, so a
// holding, an issued total or a fully diluted total is computed in exactly one place.
//
// Order: operations take effect by effective date, then by legal sequence number. "On a date"
// includes every operation effective that day. "Before / after operation N" cuts the same order
// just before or just after N.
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
}
export interface LedgerOperation {
  id: string;
  operation_number: number | null;
  kind: OperationKind;
  status: "pending" | "posted" | "withdrawn";
  effective_date: string;
  posted_at: string | null;
  security_class_id: string | null;
  ratio_numerator: number | null;
  ratio_denominator: number | null;
  rounding: Rounding | null;
  nominal_value_after: number | null;
  corrects_operation_id: string | null;
}
export interface LedgerLine {
  operation_id: string;
  line_no: number;
  account_id: string;
  security_class_id: string;
  quantity: number;
  pool_id: string | null;
  pool_effect: "grant" | "return" | "forfeit" | "exercise" | null;
}
export interface LedgerPool {
  id: string;
  name: string;
  security_class_id: string;
}
export interface LedgerAuthorization {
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
}

/** Where to cut the history: on a date (inclusive), or around one operation. */
export type Cut = { asOf: string } | { before: string } | { after: string };

/** q x num / den with the rounding the database applies (register_round). */
export function applyRatio(q: number, num: number, den: number, mode: Rounding | null = "down"): number {
  const sign = q < 0 ? -1 : 1;
  const exact = (Math.abs(q) * num) / den;
  const r = mode === "up" ? Math.ceil(exact - 1e-9) : mode === "nearest" ? Math.floor(exact + 0.5 + 1e-9) : Math.floor(exact + 1e-9);
  return sign * r;
}

const orderKey = (o: LedgerOperation) => `${o.effective_date}#${String(o.operation_number ?? 0).padStart(10, "0")}`;

/** Posted operations in register order (effective date, then number). */
export function postedInOrder(ops: LedgerOperation[]): LedgerOperation[] {
  return ops.filter((o) => o.status === "posted").sort((a, b) => (orderKey(a) < orderKey(b) ? -1 : orderKey(a) > orderKey(b) ? 1 : 0));
}

/** The posted operations a cut includes. */
export function operationsUpTo(data: Pick<LedgerData, "operations">, cut: Cut): LedgerOperation[] {
  const posted = postedInOrder(data.operations);
  if ("asOf" in cut) return posted.filter((o) => o.effective_date <= cut.asOf);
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
  return op.effective_date;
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
  const date = cutDate(data, cut);
  const ops = operationsUpTo(data, cut);
  const included = new Set(ops.map((o) => o.id));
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
    const moves = ops.map((o) => {
      const own = data.lines.filter((l) => l.operation_id === o.id && l.pool_id === p.id);
      const q = (effect: LedgerLine["pool_effect"]) => Math.abs(own.filter((l) => l.pool_effect === effect).reduce((s, l) => s + l.quantity, 0));
      return { date: o.effective_date, granted: q("grant"), returned: q("return") };
    });
    const { lapsed, available } = allocatePool(auths, moves, date);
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

const isOpen = (a: LedgerAuthorization, d: string) => a.authorized_on <= d && (!a.expires_on || a.expires_on >= d);
const byExpiry = (a: LedgerAuthorization, b: LedgerAuthorization) =>
  (a.expires_on ?? "9999-12-31").localeCompare(b.expires_on ?? "9999-12-31") || a.authorized_on.localeCompare(b.authorized_on);

/**
 * Splits a pool's ungranted rights between still available and lapsed, replaying its grants and
 * returns in date order. A grant draws on the authorizations open on its date (authorized, and not
 * past their expires_on), the one expiring first first; rights returned go back to the open
 * authorization expiring last, or lapse when none is open. On the date: what expired
 * authorizations left ungranted has lapsed, what open ones have left is available. The database
 * applies the same rule and refuses a grant no open authorization covers (register_assert_pool).
 */
export function allocatePool(
  auths: LedgerAuthorization[],
  moves: { date: string; granted: number; returned: number }[],
  date: string
): { lapsed: number; available: number } {
  const left = new Map(auths.map((a) => [a, a.quantity]));
  for (const m of moves) {
    let back = m.returned;
    for (const a of auths.filter((x) => isOpen(x, m.date)).sort(byExpiry).reverse()) {
      const take = Math.min(back, a.quantity - left.get(a)!);
      left.set(a, left.get(a)! + take);
      back -= take;
    }
    let need = m.granted;
    for (const a of auths.filter((x) => isOpen(x, m.date)).sort(byExpiry)) {
      const take = Math.min(need, left.get(a)!);
      left.set(a, left.get(a)! - take);
      need -= take;
    }
  }
  let lapsed = 0;
  let available = 0;
  for (const a of auths) {
    if (isOpen(a, date)) available += left.get(a)!;
    else lapsed += left.get(a)!;
  }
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
  const asShares = (c: LedgerClass, q: number) =>
    c.category === "share" ? q : c.exercise_ratio_numerator && c.exercise_ratio_denominator ? applyRatio(q, c.exercise_ratio_numerator, c.exercise_ratio_denominator, "down") : null;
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
