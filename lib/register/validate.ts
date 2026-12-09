// The register's rules, in the app (decision 1 of the encryption review). Quantities, ratios and
// prices are encrypted, so the database cannot check them: every rule register_post used to apply
// lives here, in one pure function, run against the ledger as it was at one version. The database
// writers then only lock the company's register, refuse the write if that version is no longer the
// current one (the caller re-reads, validates again and retries), number and insert.
//
//   validatePostings()    one or many operations (a manual posting, an import): each operation's
//                         own rules in order, then ONE pass over the resulting ledger for the rules
//                         that span history (no negative position on any date, pool coverage)
//   validateCompletion()  a pending exercise becoming posted
//   validateAuthorization() a pool authorization or reduction
//   validateRetirement()  retiring a class
//
// Rules (from register_post, register_assert_no_negative, register_assert_pool,
// register_complete_exercise, register_withdraw_exercise, register_import_publish):
//   - dates: an effective date (decision or event) and, once posted, an inscription date (when it is
//     written in the account). effective <= inscription. A live operation whose effective date is
//     earlier than its inscription (backdated) needs a reason; imports and corrections may backdate.
//   - only an exercise can be pending; at least one line; no zero or fractional quantity;
//   - every class exists on the effective date; nothing is credited to a retired class (except by a
//     correction or a split);
//   - issuance only credits; cancellation only debits; a transfer balances per class with both sides;
//   - conversion / exercise: one class debited, another credited; each holder receives
//     round(quantity x ratio) with the operation's rounding; an exercise turns a right into its
//     underlying class, at the right's terms in force on the exercise date (decision 3): another
//     ratio only as an `adjustment` with a reason;
//   - split: no lines given; computed per holder from the balances on its date (account order),
//     quantity x ratio rounded minus quantity; and the rights on that class get new dated terms
//     (ratio x split ratio, price / split ratio): Code de commerce L228-98 and following;
//   - correction: the corrected operation exists and is posted, is corrected once; its lines are
//     reversed (same pool and effect) and the replacement lines added; by default it takes effect
//     on the corrected operation's date;
//   - pool lines: only on an issuance (grant), an exercise (exercise), a cancellation (return, or
//     forfeit when the pool keeps lapsed rights) or a correction's reversal; in the pool's class;
//   - no position negative on ANY date, by inscription date and by effective date (ties in number
//     order), so a backdated entry cannot break history;
//   - a pool never grants more than the authorizations open on the grant's date: replay of every
//     grant and return in date order, an authorization open from authorized_on through expires_on,
//     drawn expiring-first; rights returned go back to the open one expiring last, or lapse.
// Pure: no I/O. Error codes are stable (lib/register/errors.ts maps them to API statuses); messages
// carry details for the admin who made the request and are never stored or logged.
import {
  applyRatio,
  orderKey,
  poolMoves,
  replayPool,
  termsAt,
  type Basis,
  type LedgerAuthorization,
  type LedgerData,
  type LedgerLine,
  type LedgerOperation,
  type LedgerTerms,
  type OperationKind,
  type Rounding,
} from "./ledger";

export type IssueCode =
  | "effective_date_required"
  | "inscription_date_required"
  | "effective_after_inscription"
  | "backdated_needs_reason"
  | "pending_only_exercise"
  | "no_lines"
  | "bad_quantity"
  | "split_has_lines"
  | "split_needs_ratio"
  | "nothing_to_split"
  | "correction_target_missing"
  | "correction_target_not_posted"
  | "correction_twice"
  | "correction_needs_reason"
  | "unknown_class"
  | "unknown_account"
  | "unknown_pool"
  | "class_not_created"
  | "class_retired"
  | "issuance_debits"
  | "cancellation_credits"
  | "transfer_unbalanced"
  | "conversion_classes"
  | "exercise_not_underlying"
  | "ratio_required"
  | "ratio_not_terms"
  | "adjustment_needs_reason"
  | "ratio_mismatch"
  | "pool_effect_kind"
  | "pool_class"
  | "negative_balance"
  | "pool_over_granted"
  | "not_pending"
  | "operation_missing"
  | "retire_before_creation"
  | "retire_has_credits"
  | "authorization_quantity"
  | "authorization_dates";

export interface Issue {
  code: IssueCode;
  message: string;
  /** Index of the operation in the input (validatePostings). */
  index?: number;
  detail?: Record<string, string | number | null>;
}

export interface PostingLineInput {
  account_id: string;
  security_class_id: string;
  quantity: number;
  pool_id?: string | null;
  /** Only on a correction's reversal (computed here). */
  pool_effect?: LedgerLine["pool_effect"];
}

export interface PostingInput {
  op: {
    id: string;
    kind: OperationKind;
    /** Omit on a correction to use the corrected operation's date. */
    effective_date?: string | null;
    /** When it is written in the account: today for a live operation, the source's date for an import. Ignored when pending. */
    inscription_date?: string | null;
    pending?: boolean;
    security_class_id?: string | null;
    ratio_numerator?: number | null;
    ratio_denominator?: number | null;
    rounding?: Rounding | null;
    nominal_value_after?: number | null;
    corrects_operation_id?: string | null;
    adjustment?: boolean;
  };
  lines: PostingLineInput[];
  /** "import": historical entries (may be backdated). "live": recorded now. */
  origin: "live" | "import";
  /** The change reason (needed to backdate a live entry, for an adjustment, for a correction). */
  reason?: string | null;
}

export interface ValidatedPosting {
  op: LedgerOperation & { adjustment: boolean };
  /** Every line to insert, numbered, with its id (a correction's reversal and a split's lines included). */
  lines: (LedgerLine & { id: string })[];
  /** New dated terms (a split of an underlying class). */
  terms: (LedgerTerms & { id: string; change_reason: string })[];
}

export interface ValidationContext {
  /** Today (UTC, YYYY-MM-DD): the latest inscription date a live operation may have. */
  today: string;
  /** Id generator (tests pass a deterministic one). */
  newId?: () => string;
}

/** On failure, `postings` and `ledger` hold what did pass (an import preview shows them). */
export type ValidationResult = { ok: true; postings: ValidatedPosting[]; ledger: LedgerData } | { ok: false; issues: Issue[]; postings: ValidatedPosting[]; ledger: LedgerData };

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const defaultId = () => globalThis.crypto.randomUUID();
const isInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);

/** Mutable view of a ledger while operations are added one by one. */
class State {
  ops: LedgerOperation[];
  lines: LedgerLine[];
  terms: LedgerTerms[];
  classes: Map<string, LedgerData["classes"][number]>;
  pools: Map<string, LedgerData["pools"][number]>;
  accounts: Map<string, number> | null;
  linesByOp = new Map<string, LedgerLine[]>();
  opById = new Map<string, LedgerOperation>();
  corrected = new Set<string>();
  lastNumber = 0;
  constructor(public base: LedgerData) {
    this.ops = [...base.operations];
    this.lines = [...base.lines];
    this.terms = [...(base.terms ?? [])];
    this.classes = new Map(base.classes.map((c) => [c.id, c]));
    this.pools = new Map(base.pools.map((p) => [p.id, p]));
    this.accounts = base.accounts ? new Map(base.accounts.map((a) => [a.id, a.account_number])) : null;
    for (const o of this.ops) this.indexOp(o);
    for (const l of this.lines) this.indexLine(l);
  }
  indexOp(o: LedgerOperation) {
    this.opById.set(o.id, o);
    if (o.corrects_operation_id && o.status !== "withdrawn") this.corrected.add(o.corrects_operation_id);
    if (o.operation_number && o.operation_number > this.lastNumber) this.lastNumber = o.operation_number;
  }
  indexLine(l: LedgerLine) {
    const arr = this.linesByOp.get(l.operation_id);
    if (arr) arr.push(l);
    else this.linesByOp.set(l.operation_id, [l]);
  }
  add(p: ValidatedPosting) {
    this.ops.push(p.op);
    this.indexOp(p.op);
    for (const l of p.lines) {
      this.lines.push(l);
      this.indexLine(l);
    }
    this.terms.push(...p.terms);
  }
  replace(op: LedgerOperation) {
    const i = this.ops.findIndex((o) => o.id === op.id);
    this.ops[i] = op;
    this.opById.set(op.id, op);
    if (op.operation_number && op.operation_number > this.lastNumber) this.lastNumber = op.operation_number;
  }
  data(): LedgerData {
    return { ...this.base, operations: this.ops, lines: this.lines, terms: this.terms };
  }
}

const label = (s: State, classId: string) => s.classes.get(classId)?.code ?? "?";
const acctNo = (s: State, accountId: string) => s.accounts?.get(accountId) ?? "?";

/**
 * One operation's own rules (everything that does not span history), and the lines and terms it
 * writes. Returns issues, or the posting.
 */
function local(s: State, input: PostingInput, ctx: ValidationContext, index: number, completing = false): { issues: Issue[]; posting?: ValidatedPosting } {
  const newId = ctx.newId ?? defaultId;
  const issues: Issue[] = [];
  const fail = (code: IssueCode, message: string, detail?: Issue["detail"]) => issues.push({ code, message, index, ...(detail ? { detail } : {}) });
  const { op } = input;
  const kind = op.kind;
  const pending = !!op.pending && !completing;
  const reason = input.reason?.trim() ? input.reason.trim() : null;

  if (op.pending && kind !== "exercise") fail("pending_only_exercise", "only an exercise can be pending");

  // Correction target first: it gives the default date.
  let orig: LedgerOperation | undefined;
  if (kind === "correction") {
    orig = op.corrects_operation_id ? s.opById.get(op.corrects_operation_id) : undefined;
    if (!orig) fail("correction_target_missing", "the operation to correct is not in this register");
    else if (orig.status !== "posted") fail("correction_target_not_posted", "only a posted operation can be corrected");
    else if (s.corrected.has(orig.id)) fail("correction_twice", `operation ${orig.operation_number} is already corrected`);
    if (!reason) fail("correction_needs_reason", "say what is corrected and why");
  }
  const date = op.effective_date ?? (kind === "correction" ? orig?.effective_date ?? null : null);
  if (!date) {
    fail("effective_date_required", "effective date required");
    return { issues };
  }
  const inscription = pending ? null : op.inscription_date ?? null;
  if (!pending && !inscription) fail("inscription_date_required", "inscription date required");
  if (inscription && date > inscription) fail("effective_after_inscription", `effective date ${date} is after the inscription date ${inscription}`);
  if (inscription && input.origin === "live" && inscription > ctx.today) fail("effective_after_inscription", `inscription date ${inscription} is in the future`);
  if (inscription && input.origin === "live" && kind !== "correction" && !completing && date < inscription && !reason)
    fail("backdated_needs_reason", `effective date ${date} is before the inscription date ${inscription}: give the reason for the backdated entry`);

  // Lines generated here, or given.
  let lines: (LedgerLine & { id: string })[] = [];
  const terms: ValidatedPosting["terms"] = [];
  let num = op.ratio_numerator ?? null;
  let den = op.ratio_denominator ?? null;
  const rounding: Rounding = op.rounding ?? "down";
  const given = input.lines;

  for (const l of given)
    if (!isInt(l.quantity) || l.quantity === 0) {
      fail("bad_quantity", "every quantity is a non-zero whole number");
      return { issues };
    }

  if (kind === "split") {
    if (given.length > 0) fail("split_has_lines", "a split computes its own lines");
    const cls = op.security_class_id ? s.classes.get(op.security_class_id) : undefined;
    if (!cls) fail("unknown_class", "a split needs its class");
    if (!isInt(num) || !isInt(den) || num! <= 0 || den! <= 0) fail("split_needs_ratio", "a split needs a ratio");
    if (issues.length) return { issues };
    // Balances on its date, by effective date (every posted operation effective on or before it).
    const bal = new Map<string, number>();
    for (const o of s.ops) {
      if (o.status !== "posted" || o.effective_date > date) continue;
      for (const l of s.linesByOp.get(o.id) ?? []) if (l.security_class_id === cls!.id) bal.set(l.account_id, (bal.get(l.account_id) ?? 0) + l.quantity);
    }
    const accounts = [...bal.entries()].filter(([, q]) => q !== 0);
    accounts.sort((a, b) => (Number(acctNo(s, a[0])) || 0) - (Number(acctNo(s, b[0])) || 0) || (a[0] < b[0] ? -1 : 1));
    for (const [account_id, q] of accounts) {
      const delta = applyRatio(q, num!, den!, rounding) - q;
      if (delta !== 0) lines.push({ id: newId(), operation_id: op.id, line_no: lines.length + 1, account_id, security_class_id: cls!.id, quantity: delta, pool_id: null, pool_effect: null, reverses_line_id: null });
    }
    if (lines.length === 0) fail("nothing_to_split", `nothing to split: no holder of ${cls!.code} on ${date}`);
    // Rights on this class: new dated terms (parity adjusted, L228-98 and following). Only rights
    // that existed on the split's date: one created later (an import replays the history with every
    // class already there) was issued on the split shares, at its own terms.
    for (const right of s.classes.values()) {
      if (right.category !== "right" || right.underlying_class_id !== cls!.id || right.created_on > date) continue;
      const t = termsAt({ classes: [...s.classes.values()], terms: s.terms }, right.id, date);
      if (!t?.ratio_numerator || !t.ratio_denominator) continue;
      const n = t.ratio_numerator * num!;
      const d = t.ratio_denominator * den!;
      const g = gcd(n, d);
      terms.push({
        id: newId(),
        security_class_id: right.id,
        effective_date: date,
        ratio_numerator: n / g,
        ratio_denominator: d / g,
        exercise_price: t.exercise_price === null ? null : round6((t.exercise_price * den!) / num!),
        source_operation_id: op.id,
        change_reason: `Parity adjusted by the ${num}:${den} split of ${cls!.code} on ${date}`,
      });
    }
  } else if (kind === "correction") {
    if (orig && issues.length === 0) {
      for (const l of s.linesByOp.get(orig.id) ?? [])
        lines.push({ id: newId(), operation_id: op.id, line_no: lines.length + 1, account_id: l.account_id, security_class_id: l.security_class_id, quantity: -l.quantity, pool_id: l.pool_id, pool_effect: l.pool_effect, reverses_line_id: l.id ?? null });
      if ((s.linesByOp.get(orig.id) ?? []).some((l) => !l.id)) fail("correction_target_missing", "the corrected operation's lines were read without their ids");
    }
    for (const l of given) {
      if (l.pool_id) fail("pool_effect_kind", "a correction's replacement lines cannot name a pool: correct the grant with a cancellation");
      lines.push({ id: newId(), operation_id: op.id, line_no: lines.length + 1, account_id: l.account_id, security_class_id: l.security_class_id, quantity: l.quantity, pool_id: null, pool_effect: null, reverses_line_id: null });
    }
  } else {
    lines = given.map((l, i) => ({ id: newId(), operation_id: op.id, line_no: i + 1, account_id: l.account_id, security_class_id: l.security_class_id, quantity: l.quantity, pool_id: l.pool_id ?? null, pool_effect: null, reverses_line_id: null }));
  }
  if (issues.length) return { issues };
  if (lines.length === 0) {
    fail("no_lines", "an operation needs at least one line");
    return { issues };
  }

  // Accounts and classes exist; classes exist on the date; nothing new credited to a retired class.
  for (const l of lines) {
    if (s.accounts && !s.accounts.has(l.account_id)) fail("unknown_account", "an account is not in this register");
    const c = s.classes.get(l.security_class_id);
    if (!c) {
      fail("unknown_class", "a class is not in this register");
      continue;
    }
    if (c.created_on > date) fail("class_not_created", `class ${c.code} does not exist yet on ${date}`, { class_id: c.id });
    if (l.quantity > 0 && c.retired_on && c.retired_on <= date && kind !== "correction" && kind !== "split")
      fail("class_retired", `class ${c.code} is retired since ${c.retired_on}`, { class_id: c.id });
  }
  if (issues.length) return { issues: dedupe(issues) };

  // Kind rules
  if (kind === "issuance") {
    if (lines.some((l) => l.quantity <= 0)) fail("issuance_debits", "an issuance only credits");
  } else if (kind === "cancellation") {
    if (lines.some((l) => l.quantity >= 0)) fail("cancellation_credits", "a cancellation only debits");
  } else if (kind === "transfer") {
    const per = new Map<string, { sum: number; min: number; max: number }>();
    for (const l of lines) {
      const t = per.get(l.security_class_id) ?? { sum: 0, min: Infinity, max: -Infinity };
      t.sum += l.quantity;
      t.min = Math.min(t.min, l.quantity);
      t.max = Math.max(t.max, l.quantity);
      per.set(l.security_class_id, t);
    }
    if ([...per.values()].some((t) => t.sum !== 0 || t.min > 0 || t.max < 0)) fail("transfer_unbalanced", "a transfer debits and credits the same quantity of each class");
  } else if (kind === "conversion" || kind === "exercise") {
    const classes = new Set(lines.map((l) => l.security_class_id));
    const src = lines.find((l) => l.quantity < 0)?.security_class_id;
    const dst = lines.find((l) => l.quantity > 0)?.security_class_id;
    if (!src || !dst || src === dst || classes.size !== 2 || lines.some((l) => (l.security_class_id === src) !== l.quantity < 0)) {
      fail("conversion_classes", `a ${kind} debits one class and credits another`);
      return { issues };
    }
    if (kind === "exercise") {
      const right = s.classes.get(src)!;
      if (right.category !== "right" || right.underlying_class_id !== dst) {
        fail("exercise_not_underlying", "an exercise turns a right into its underlying share class");
        return { issues };
      }
      // The right's terms in force on the exercise date (decision 3).
      const t = termsAt({ classes: [...s.classes.values()], terms: s.terms }, src, date);
      const tn = t?.ratio_numerator ?? null;
      const td = t?.ratio_denominator ?? null;
      if (num === null || den === null) {
        num = tn;
        den = td;
      } else if (tn !== null && td !== null && num * td !== den * tn) {
        if (!op.adjustment)
          fail("ratio_not_terms", `the right's terms on ${date} are ${tn}:${td}, not ${num}:${den}: record it as an adjustment with a reason, or use the terms`, { terms: `${tn}:${td}` });
      }
    }
    if (!isInt(num) || !isInt(den) || num! <= 0 || den! <= 0) {
      fail("ratio_required", `a ${kind} needs its ratio`);
      return { issues };
    }
    const per = new Map<string, { src: number; dst: number }>();
    for (const l of lines) {
      const t = per.get(l.account_id) ?? { src: 0, dst: 0 };
      if (l.quantity < 0) t.src -= l.quantity;
      else t.dst += l.quantity;
      per.set(l.account_id, t);
    }
    for (const [acct, t] of per)
      if (t.dst !== applyRatio(t.src, num!, den!, rounding))
        fail("ratio_mismatch", `account ${acctNo(s, acct)} must receive ${applyRatio(t.src, num!, den!, rounding)} (${t.src} x ${num}/${den}, ${rounding}), not ${t.dst}`);
  }
  if (op.adjustment && kind !== "exercise") fail("ratio_not_terms", "only an exercise can be an adjustment");
  if (op.adjustment && !reason) fail("adjustment_needs_reason", "an adjustment needs a reason");

  // Pool lines: effect from the kind, in the pool's class.
  for (const l of lines) {
    if (!l.pool_id) continue;
    const p = s.pools.get(l.pool_id);
    if (!p) {
      fail("unknown_pool", "a pool is not in this register");
      continue;
    }
    if (l.pool_effect === null) {
      l.pool_effect =
        kind === "issuance" ? "grant" : kind === "exercise" ? "exercise" : kind === "cancellation" ? (p.returns_lapsed === false ? "forfeit" : "return") : null;
      if (l.pool_effect === null) fail("pool_effect_kind", "a pool can only be named on an issuance, an exercise, a cancellation or a correction");
    }
    if (p.security_class_id !== l.security_class_id) fail("pool_class", `a pool line must be in the pool's own class (${label(s, p.security_class_id)})`);
  }
  if (issues.length) return { issues: dedupe(issues) };

  const ledgerOp: ValidatedPosting["op"] = {
    id: op.id,
    operation_number: null,
    kind,
    status: pending ? "pending" : "posted",
    effective_date: date,
    inscription_date: inscription,
    adjustment: !!op.adjustment,
    posted_at: null,
    security_class_id: op.security_class_id ?? null,
    ratio_numerator: num,
    ratio_denominator: den,
    rounding: kind === "split" || kind === "conversion" || kind === "exercise" ? rounding : (op.rounding ?? null),
    nominal_value_after: op.nominal_value_after ?? null,
    corrects_operation_id: kind === "correction" ? op.corrects_operation_id ?? null : null,
  };
  return { issues: [], posting: { op: ledgerOp, lines, terms } };
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.index}|${i.code}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Rules that span history. One pass each: O(n log n) in the number of operations and lines.
// ---------------------------------------------------------------------------

/** First negative position per (account, class) touched by `touched`, in `basis` order. */
function negatives(s: State, touched: Set<string>, basis: Basis) {
  const out: { pair: string; op: LedgerOperation; balance: number }[] = [];
  const bal = new Map<string, number>();
  const bad = new Set<string>();
  for (const o of postedSorted(s, basis)) {
    const delta = new Map<string, number>();
    for (const l of s.linesByOp.get(o.id) ?? []) {
      const k = `${l.account_id}|${l.security_class_id}`;
      if (touched.has(k)) delta.set(k, (delta.get(k) ?? 0) + l.quantity);
    }
    for (const [k, d] of delta) {
      const v = (bal.get(k) ?? 0) + d;
      bal.set(k, v);
      if (v < 0 && !bad.has(k)) {
        bad.add(k);
        out.push({ pair: k, op: o, balance: v });
      }
    }
  }
  return out;
}

const sortedCache = new WeakMap<State, Map<Basis, LedgerOperation[]>>();
function postedSorted(s: State, basis: Basis): LedgerOperation[] {
  let m = sortedCache.get(s);
  if (!m) sortedCache.set(s, (m = new Map()));
  let v = m.get(basis);
  if (!v) {
    v = s.ops
      .filter((o) => o.status === "posted")
      .map((o) => [orderKey(o, basis), o] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([, o]) => o);
    m.set(basis, v);
  }
  return v;
}

function poolIssues(s: State, pools: Set<string>, extraAuths: LedgerAuthorization[] = []): { pool: string; op: LedgerOperation | null; date: string; missing: number }[] {
  const out: { pool: string; op: LedgerOperation | null; date: string; missing: number }[] = [];
  for (const p of pools) {
    const auths = [...s.base.authorizations, ...extraAuths].filter((a) => a.pool_id === p);
    const moves = poolMoves(s.ops, s.linesByOp, p);
    const r = replayPool(auths, moves, "9999-12-31");
    if (r.over) out.push({ pool: p, op: "op" in r.over.move ? r.over.move.op : null, date: r.over.move.date, missing: r.over.missing });
  }
  return out;
}

/** The history-wide checks after adding `fresh` operations (ids). Issues attributed to an input index. */
function historyIssues(s: State, fresh: Map<string, number>, extraAuths: LedgerAuthorization[] = [], extraPools: string[] = []): Issue[] {
  const issues: Issue[] = [];
  const touched = new Set<string>();
  const pools = new Set<string>(extraPools);
  const touchedBy = new Map<string, string[]>(); // pair -> fresh op ids, in input order
  for (const [id] of fresh) {
    const o = s.opById.get(id);
    if (!o || o.status !== "posted") continue;
    for (const l of s.linesByOp.get(id) ?? []) {
      const k = `${l.account_id}|${l.security_class_id}`;
      touched.add(k);
      const arr = touchedBy.get(k);
      if (arr) arr.push(id);
      else touchedBy.set(k, [id]);
      if (l.pool_id) pools.add(l.pool_id);
    }
  }
  const blame = (pair: string | null, at: LedgerOperation): number | undefined => {
    if (fresh.has(at.id)) return fresh.get(at.id);
    const ids = pair ? touchedBy.get(pair) ?? [] : [...fresh.keys()];
    return ids.length ? fresh.get(ids[ids.length - 1]) : undefined;
  };
  const reported = new Set<string>();
  for (const basis of ["effective", "inscription"] as const) {
    for (const n of negatives(s, touched, basis)) {
      if (reported.has(n.pair)) continue;
      reported.add(n.pair);
      const [acct, cls] = n.pair.split("|");
      const d = basis === "effective" ? n.op.effective_date : n.op.inscription_date ?? n.op.effective_date;
      issues.push({
        code: "negative_balance",
        index: blame(n.pair, n.op),
        message: `negative balance: account ${acctNo(s, acct)} would hold ${n.balance} ${label(s, cls)} on ${d} (${basis} date, after operation ${n.op.operation_number ?? "new"})`,
        detail: { account_id: acct, security_class_id: cls, date: d, balance: n.balance, operation_id: n.op.id, basis },
      });
    }
  }
  for (const p of poolIssues(s, pools, extraAuths)) {
    const pool = s.pools.get(p.pool);
    issues.push({
      code: "pool_over_granted",
      index: p.op ? blame(null, p.op) : undefined,
      message: `pool over-granted: ${p.missing} more than the authorizations of ${pool?.name ?? "the pool"} open on ${p.date} allow`,
      detail: { pool_id: p.pool, date: p.date, missing: p.missing, operation_id: p.op?.id ?? null },
    });
  }
  return issues;
}

/**
 * Validate operations in order against a ledger (manual posting: one; import: all of them).
 * Posted operations get provisional numbers after the ledger's last, in input order (the writer
 * gives the same ones). Returns every issue, or the postings to write and the resulting ledger.
 */
export function validatePostings(ledger: LedgerData, inputs: PostingInput[], ctx: ValidationContext): ValidationResult {
  const s = new State(ledger);
  const issues: Issue[] = [];
  const postings: ValidatedPosting[] = [];
  const fresh = new Map<string, number>();
  inputs.forEach((input, i) => {
    const r = local(s, input, ctx, i);
    if (r.issues.length || !r.posting) {
      issues.push(...r.issues);
      return;
    }
    if (r.posting.op.status === "posted") r.posting.op.operation_number = ++s.lastNumber;
    s.add(r.posting);
    postings.push(r.posting);
    fresh.set(r.posting.op.id, i);
  });
  issues.push(...historyIssues(s, fresh));
  return issues.length ? { ok: false, issues, postings, ledger: s.data() } : { ok: true, postings, ledger: s.data() };
}

/** One operation. */
export function validatePosting(ledger: LedgerData, input: PostingInput, ctx: ValidationContext): ValidationResult {
  return validatePostings(ledger, [input], ctx);
}

/** A pending exercise becoming posted (on its own date or a new one), inscribed on `inscriptionDate`. */
export function validateCompletion(
  ledger: LedgerData,
  operationId: string,
  opts: { effectiveDate?: string | null; inscriptionDate: string },
  ctx: ValidationContext
): ValidationResult {
  const s = new State(ledger);
  const op = s.opById.get(operationId);
  if (!op) return { ok: false, issues: [{ code: "operation_missing", message: "exercise not found" }], postings: [], ledger };
  if (op.status !== "pending") return { ok: false, issues: [{ code: "not_pending", message: `this exercise is already ${op.status}` }], postings: [], ledger };
  const lines = s.linesByOp.get(op.id) ?? [];
  const r = local(
    s,
    {
      op: { ...op, effective_date: opts.effectiveDate ?? op.effective_date, inscription_date: opts.inscriptionDate, pending: false },
      lines: lines.map((l) => ({ account_id: l.account_id, security_class_id: l.security_class_id, quantity: l.quantity, pool_id: l.pool_id })),
      origin: "live",
    },
    ctx,
    0,
    true
  );
  if (r.issues.length || !r.posting) return { ok: false, issues: r.issues, postings: [], ledger };
  const posted: LedgerOperation = { ...op, ...r.posting.op, status: "posted", operation_number: s.lastNumber + 1 };
  s.replace(posted);
  const issues = historyIssues(s, new Map([[op.id, 0]]));
  const postings = [{ op: { ...posted, adjustment: !!op.adjustment }, lines: [], terms: [] }];
  return issues.length ? { ok: false, issues, postings, ledger: s.data() } : { ok: true, postings, ledger: s.data() };
}

/** A pool authorization (or a reduction, negative): the pool must stay covered on every date. */
export function validateAuthorization(ledger: LedgerData, auth: LedgerAuthorization): { ok: true } | { ok: false; issues: Issue[] } {
  const issues: Issue[] = [];
  if (!ledger.pools.some((p) => p.id === auth.pool_id)) issues.push({ code: "unknown_pool", message: "the pool is not in this register" });
  if (!isInt(auth.quantity) || auth.quantity === 0) issues.push({ code: "authorization_quantity", message: "a whole number, not 0" });
  if (auth.expires_on && auth.expires_on < auth.authorized_on) issues.push({ code: "authorization_dates", message: "expires before it is authorized" });
  if (issues.length) return { ok: false, issues };
  const s = new State(ledger);
  const pool = poolIssues(s, new Set([auth.pool_id]), [auth]);
  for (const p of pool)
    issues.push({
      code: "pool_over_granted",
      message: `pool over-granted: with this authorization, ${p.missing} more than the authorizations open on ${p.date} allow`,
      detail: { pool_id: p.pool, date: p.date, missing: p.missing },
    });
  return issues.length ? { ok: false, issues } : { ok: true };
}

/** Retiring a class on a date: nothing credited to it on or after that date (but by a correction or a split). */
export function validateRetirement(ledger: LedgerData, classId: string, retiredOn: string | null): { ok: true } | { ok: false; issues: Issue[] } {
  const c = ledger.classes.find((x) => x.id === classId);
  if (!c) return { ok: false, issues: [{ code: "unknown_class", message: "class not found" }] };
  if (retiredOn === null) return { ok: true };
  if (retiredOn < c.created_on) return { ok: false, issues: [{ code: "retire_before_creation", message: "before the creation date" }] };
  const posted = new Map(ledger.operations.filter((o) => o.status !== "withdrawn").map((o) => [o.id, o]));
  const late = ledger.lines.find((l) => {
    const o = posted.get(l.operation_id);
    return o && l.security_class_id === classId && l.quantity > 0 && o.effective_date >= retiredOn && o.kind !== "correction" && o.kind !== "split";
  });
  if (late) {
    const o = posted.get(late.operation_id)!;
    return { ok: false, issues: [{ code: "retire_has_credits", message: `operation ${o.operation_number ?? "(pending)"} credits ${c.code} on ${o.effective_date}, on or after ${retiredOn}` }] };
  }
  return { ok: true };
}

/** Issues as one message for the admin who asked (never stored or logged). */
export function issuesMessage(issues: Issue[]): string {
  return issues
    .slice(0, 10)
    .map((i) => i.message)
    .join("; ");
}
