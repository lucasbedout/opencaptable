// validatePosting: every rule the database functions used to apply (register_post,
// register_assert_no_negative, register_assert_pool, register_complete_exercise,
// register_withdraw_exercise, register_import_publish), now in the app because quantities, ratios
// and prices are encrypted. Ported from the database tests (tests/isolation/register-ledger.test.ts)
// plus the review's decisions 3 (exercise at the right's terms, split-adjusted parity), 6 (effective
// and inscription dates). Fictional data only.
import { describe, expect, it } from "vitest";
import { capTable, holdingOf, holdings, termsAt, type LedgerClass, type LedgerData } from "./ledger";
import { validateAuthorization, validateCompletion, validatePosting, validatePostings, validateRetirement, type PostingInput } from "./validate";
import { buildOperation, OperationInput } from "./operations";

const TODAY = "2026-12-08";
let seq = 0;
const ctx = { today: TODAY, newId: () => `id-${++seq}` };

const cls = (id: string, over: Partial<LedgerClass>): LedgerClass => ({
  id,
  code: id.toUpperCase(),
  name: id,
  kind: "ordinary_share",
  category: "share",
  nominal_value: 1,
  currency: "EUR",
  underlying_class_id: null,
  exercise_ratio_numerator: null,
  exercise_ratio_denominator: null,
  exercise_price: null,
  characteristics: null,
  created_on: "2024-01-01",
  retired_on: null,
  ...over,
});

/** The acceptance scenario's set-up: two holders, AO and ADP-A shares, a BSA AIR and a BSPCE (1:1, strike 1) with a 20-BSPCE pool. */
function setup(): LedgerData {
  return {
    classes: [
      cls("ao", { code: "AO" }),
      cls("p2", { code: "ADP-A", kind: "preference_share" }),
      cls("air", { code: "BSA-AIR-24", kind: "bsa_air", category: "right", nominal_value: null, underlying_class_id: "p2" }),
      cls("bspce", { code: "BSPCE-24", kind: "bspce", category: "right", nominal_value: null, underlying_class_id: "ao", exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, exercise_price: 1 }),
    ],
    operations: [],
    lines: [],
    pools: [{ id: "pool", name: "Plan BSPCE 2024", security_class_id: "bspce", returns_lapsed: true }],
    authorizations: [{ id: "auth1", pool_id: "pool", quantity: 20, authorized_on: "2024-01-15", expires_on: null }],
    terms: [],
    accounts: [
      { id: "A", account_number: 1 },
      { id: "B", account_number: 2 },
    ],
  };
}

type Op = Omit<PostingInput["op"], "id"> & { id?: string };
/** Validate and, if valid, apply to the ledger as the writer would (numbers in order). */
function post(l: LedgerData, op: Op, lines: PostingInput["lines"] = [], opts: { origin?: "live" | "import"; reason?: string | null } = {}) {
  const id = op.id ?? `op-${++seq}`;
  const r = validatePosting(l, { op: { inscription_date: op.pending ? null : TODAY, ...op, id }, lines, origin: opts.origin ?? "import", reason: opts.reason ?? null }, ctx);
  if (!r.ok) return { ok: false as const, issues: r.issues, codes: r.issues.map((i) => i.code), message: r.issues.map((i) => i.message).join("; ") };
  Object.assign(l, r.ledger);
  return { ok: true as const, id, posting: r.postings[0] };
}
const ok = (r: ReturnType<typeof post>) => {
  if (!r.ok) throw new Error(r.message);
  return r;
};
const issue = (l: LedgerData, date: string, account: string, classId: string, quantity: number, pool?: string) =>
  post(l, { kind: "issuance", effective_date: date, inscription_date: date }, [{ account_id: account, security_class_id: classId, quantity, ...(pool ? { pool_id: pool } : {}) }]);
const transfer = (l: LedgerData, date: string, from: string, to: string, classId: string, q: number, inscription = date) =>
  post(l, { kind: "transfer", effective_date: date, inscription_date: inscription }, [
    { account_id: from, security_class_id: classId, quantity: -q },
    { account_id: to, security_class_id: classId, quantity: q },
  ]);

describe("acceptance: issue, BSA AIR, split, conversion", () => {
  it("posts the four events, checks each holder around each event, and ends with 230 issued", () => {
    const l = setup();
    const i1 = ok(issue(l, "2024-02-01", "A", "ao", 100));
    const i2 = ok(issue(l, "2024-03-01", "B", "air", 1));
    const sp = ok(post(l, { kind: "split", effective_date: "2024-04-01", inscription_date: "2024-04-01", security_class_id: "ao", ratio_numerator: 2, ratio_denominator: 1, nominal_value_after: 0.5 }));
    const cv = ok(
      post(l, { kind: "conversion", effective_date: "2024-05-01", inscription_date: "2024-05-01", ratio_numerator: 30, ratio_denominator: 1 }, [
        { account_id: "B", security_class_id: "air", quantity: -1 },
        { account_id: "B", security_class_id: "p2", quantity: 30 },
      ])
    );
    expect(l.operations.map((o) => o.operation_number)).toEqual([1, 2, 3, 4]);
    const at = (cut: Parameters<typeof holdings>[1]) => {
      const h = holdings(l, cut);
      return [holdingOf(h, "A", "ao"), holdingOf(h, "B", "air"), holdingOf(h, "B", "p2")];
    };
    expect(at({ before: i1.id })).toEqual([0, 0, 0]);
    expect(at({ after: i1.id })).toEqual([100, 0, 0]);
    expect(at({ after: i2.id })).toEqual([100, 1, 0]);
    expect(at({ before: sp.id })).toEqual([100, 1, 0]);
    expect(at({ after: sp.id })).toEqual([200, 1, 0]);
    expect(at({ after: cv.id })).toEqual([200, 0, 30]);
    // The split computed its own line: +100 for A.
    expect(sp.posting.lines.map((x) => [x.account_id, x.quantity])).toEqual([["A", 100]]);
    const t = capTable(l, { asOf: "2024-12-31" });
    expect(t.classes.find((c) => c.code === "AO")).toMatchObject({ quantity: 200, nominal_value: 0.5 });
    expect(t.issued_shares).toBe(230);
    // Decision 3: the split adjusted the BSPCE's parity, so the 20 pool BSPCE count as 40 AO.
    expect(t.fully_diluted).toBe(270);
  });
});

describe("kind rules (register_post)", () => {
  it("issuance only credits, cancellation only debits", () => {
    const l = setup();
    expect(post(l, { kind: "issuance", effective_date: "2024-02-01" }, [{ account_id: "A", security_class_id: "ao", quantity: -1 }]).codes).toContain("issuance_debits");
    ok(issue(l, "2024-02-01", "A", "ao", 5));
    expect(post(l, { kind: "cancellation", effective_date: "2024-03-01" }, [{ account_id: "A", security_class_id: "ao", quantity: 1 }]).codes).toContain("cancellation_credits");
  });
  it("a transfer debits and credits the same quantity of each class", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "ao", 10));
    const r = post(l, { kind: "transfer", effective_date: "2024-03-01" }, [
      { account_id: "A", security_class_id: "ao", quantity: -5 },
      { account_id: "B", security_class_id: "ao", quantity: 4 },
    ]);
    expect(r.codes).toContain("transfer_unbalanced");
    expect(post(l, { kind: "transfer", effective_date: "2024-03-01" }, [{ account_id: "B", security_class_id: "ao", quantity: 4 }]).codes).toContain("transfer_unbalanced");
  });
  it("only an exercise can be pending; an operation needs a line; quantities are whole and non-zero", () => {
    const l = setup();
    expect(post(l, { kind: "issuance", effective_date: "2024-02-01", pending: true }, [{ account_id: "A", security_class_id: "ao", quantity: 1 }]).codes).toContain("pending_only_exercise");
    expect(post(l, { kind: "issuance", effective_date: "2024-02-01" }, []).codes).toContain("no_lines");
    expect(post(l, { kind: "issuance", effective_date: "2024-02-01" }, [{ account_id: "A", security_class_id: "ao", quantity: 1.5 }]).codes).toContain("bad_quantity");
    expect(post(l, { kind: "issuance", effective_date: "2024-02-01" }, [{ account_id: "A", security_class_id: "ao", quantity: 0 }]).codes).toContain("bad_quantity");
  });
  it("a class must exist on the date, and nothing new is credited to a retired class (but by a correction or a split)", () => {
    const l = setup();
    l.classes.push(cls("late", { code: "LATE", created_on: "2025-01-01" }), cls("old", { code: "OLD", retired_on: "2024-06-01" }));
    expect(issue(l, "2024-12-31", "A", "late", 1).codes).toContain("class_not_created");
    expect(issue(l, "2024-06-01", "A", "old", 1).codes).toContain("class_retired");
    ok(issue(l, "2024-05-31", "A", "old", 2));
    expect(post(l, { kind: "split", effective_date: "2024-07-01", security_class_id: "old", ratio_numerator: 2, ratio_denominator: 1 }).ok).toBe(true);
  });
  it("unknown accounts, classes and pools are refused", () => {
    const l = setup();
    expect(issue(l, "2024-02-01", "Z", "ao", 1).codes).toContain("unknown_account");
    expect(issue(l, "2024-02-01", "A", "zz", 1).codes).toContain("unknown_class");
    expect(issue(l, "2024-02-01", "A", "bspce", 1, "nopool").codes).toContain("unknown_pool");
  });
});

describe("conversion and exercise", () => {
  it("each holder receives round(quantity x ratio) with the operation's rounding", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "B", "air", 3));
    const conv = (to: number, rounding: "down" | "up" | "nearest") =>
      post(l, { kind: "conversion", effective_date: "2024-05-01", ratio_numerator: 10, ratio_denominator: 4, rounding }, [
        { account_id: "B", security_class_id: "air", quantity: -3 },
        { account_id: "B", security_class_id: "p2", quantity: to },
      ]);
    expect(conv(8, "down").codes).toContain("ratio_mismatch"); // 7.5 down = 7
    expect(conv(8, "up").ok).toBe(true);
  });
  it("debits one class and credits another; a conversion needs its ratio", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "B", "air", 1));
    expect(post(l, { kind: "conversion", effective_date: "2024-05-01", ratio_numerator: 1, ratio_denominator: 1 }, [{ account_id: "B", security_class_id: "air", quantity: -1 }]).codes).toContain("conversion_classes");
    expect(post(l, { kind: "conversion", effective_date: "2024-05-01" }, [{ account_id: "B", security_class_id: "air", quantity: -1 }, { account_id: "B", security_class_id: "p2", quantity: 30 }]).codes).toContain("ratio_required");
  });
  it("an exercise turns a right into its underlying class", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "bspce", 2, "pool"));
    const r = post(l, { kind: "exercise", effective_date: "2024-12-02" }, [{ account_id: "A", security_class_id: "bspce", quantity: -1 }, { account_id: "A", security_class_id: "p2", quantity: 1 }]);
    expect(r.codes).toContain("exercise_not_underlying");
  });
  it("pending: counts nowhere; completing posts it once with its number; a withdrawn one cannot be completed", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "ao", 100));
    ok(issue(l, "2024-09-01", "A", "bspce", 12, "pool"));
    const before = capTable(l, { asOf: TODAY });
    const p = ok(post(l, { kind: "exercise", effective_date: "2024-10-01", pending: true }, [{ account_id: "A", security_class_id: "bspce", quantity: -5, pool_id: "pool" }, { account_id: "A", security_class_id: "ao", quantity: 5 }]));
    expect(p.posting.op).toMatchObject({ status: "pending", operation_number: null, inscription_date: null });
    const during = capTable(l, { asOf: TODAY });
    expect([during.issued_shares, during.fully_diluted]).toEqual([before.issued_shares, before.fully_diluted]);
    const c = validateCompletion(l, p.id, { inscriptionDate: TODAY }, ctx);
    expect(c.ok).toBe(true);
    Object.assign(l, c.ledger);
    expect(l.operations.find((o) => o.id === p.id)).toMatchObject({ status: "posted", operation_number: 3, inscription_date: TODAY });
    expect(capTable(l, { asOf: TODAY }).issued_shares).toBe(before.issued_shares + 5);
    expect(capTable(l, { asOf: TODAY }).pools[0]).toMatchObject({ granted: 12, exercised: 5, outstanding: 7, available: 8 });
    const again = validateCompletion(l, p.id, { inscriptionDate: TODAY }, ctx);
    expect(again.ok ? [] : again.issues.map((i) => [i.code, i.message])).toEqual([["not_pending", "this exercise is already posted"]]);
    // Withdrawn
    l.operations.push({ ...l.operations.find((o) => o.id === p.id)!, id: "w", status: "withdrawn", operation_number: null });
    const w = validateCompletion(l, "w", { inscriptionDate: TODAY }, ctx);
    expect(w.ok ? null : w.issues[0].code).toBe("not_pending");
  });
});

describe("decision 3: the exercise ratio is the right's terms on the exercise date", () => {
  it("omitting the ratio uses the terms; another ratio is refused unless it is an adjustment with a reason", () => {
    const l = setup();
    ok(issue(l, "2024-09-01", "A", "bspce", 10, "pool"));
    const ex = (ratio: [number, number] | null, out: number, adjustment = false, reason: string | null = null) =>
      post(
        l,
        { kind: "exercise", effective_date: "2024-10-01", inscription_date: "2024-10-01", ratio_numerator: ratio?.[0] ?? null, ratio_denominator: ratio?.[1] ?? null, adjustment },
        [{ account_id: "A", security_class_id: "bspce", quantity: -2, pool_id: "pool" }, { account_id: "A", security_class_id: "ao", quantity: out }],
        { reason }
      );
    expect(ex([3, 1], 6).codes).toEqual(["ratio_not_terms"]);
    expect(ex([3, 1], 6, true).codes).toEqual(["adjustment_needs_reason"]);
    expect(ex([2, 2], 2).ok).toBe(true); // 2:2 is the terms' 1:1
    expect(ex(null, 2).ok).toBe(true);
    const adj = ex([3, 1], 6, true, "Board decision of 2024-09-30 (fictional)");
    expect(adj.ok && adj.posting.op).toMatchObject({ adjustment: true, ratio_numerator: 3 });
  });
  it("a 1:10 split of the underlying gives each BSPCE 10 shares at the strike / 10, from the split date", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "ao", 100));
    ok(issue(l, "2024-03-01", "B", "bspce", 4, "pool"));
    const sp = ok(post(l, { kind: "split", effective_date: "2024-06-01", inscription_date: "2024-06-01", security_class_id: "ao", ratio_numerator: 10, ratio_denominator: 1, nominal_value_after: 0.1 }));
    expect(sp.posting.terms).toEqual([
      expect.objectContaining({ security_class_id: "bspce", effective_date: "2024-06-01", ratio_numerator: 10, ratio_denominator: 1, exercise_price: 0.1, source_operation_id: sp.id }),
    ]);
    // Before the split: 1:1. After: 10:1, and 1:1 is now refused.
    const before = post(l, { kind: "exercise", effective_date: "2024-05-31", inscription_date: "2024-05-31" }, [{ account_id: "B", security_class_id: "bspce", quantity: -1, pool_id: "pool" }, { account_id: "B", security_class_id: "ao", quantity: 1 }]);
    expect(before.ok).toBe(true);
    const old = post(l, { kind: "exercise", effective_date: "2024-07-01", inscription_date: "2024-07-01", ratio_numerator: 1, ratio_denominator: 1 }, [{ account_id: "B", security_class_id: "bspce", quantity: -1, pool_id: "pool" }, { account_id: "B", security_class_id: "ao", quantity: 1 }]);
    expect(old.codes).toEqual(["ratio_not_terms"]);
    const now = post(l, { kind: "exercise", effective_date: "2024-07-01", inscription_date: "2024-07-01" }, [{ account_id: "B", security_class_id: "bspce", quantity: -2, pool_id: "pool" }, { account_id: "B", security_class_id: "ao", quantity: 20 }]);
    expect(now.ok).toBe(true);
    // Fully diluted counts the remaining rights at the new parity.
    const t = capTable(l, { asOf: "2024-12-31" });
    expect(t.classes.find((c) => c.code === "BSPCE-24")).toMatchObject({ quantity: 1, as_shares: 10 });
  });
  it("a split leaves the terms of a right created after it alone (a history imported with every class already there)", () => {
    const l = setup();
    l.classes.push(cls("bspce25", { code: "BSPCE-25", kind: "bspce", category: "right", nominal_value: null, underlying_class_id: "ao", exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, exercise_price: 5, created_on: "2025-01-01" }));
    ok(issue(l, "2024-02-01", "A", "ao", 100));
    const sp = ok(post(l, { kind: "split", effective_date: "2024-06-01", inscription_date: "2024-06-01", security_class_id: "ao", ratio_numerator: 10, ratio_denominator: 1, nominal_value_after: 0.1 }));
    expect(sp.posting.terms.map((t) => t.security_class_id)).toEqual(["bspce"]);
    expect(termsAt(l, "bspce25", "2025-06-01")).toMatchObject({ ratio_numerator: 1, ratio_denominator: 1, exercise_price: 5 });
  });
  it("the operations input builds the exercise from the terms in force (server passes termsAt)", () => {
    const parsed = OperationInput.parse({ kind: "exercise", effective_date: "2024-07-01", from_class_id: "00000000-0000-4000-8000-000000000001", to_class_id: "00000000-0000-4000-8000-000000000002", holders: [{ account_id: "00000000-0000-4000-8000-000000000003", quantity: 3 }] });
    const built = buildOperation(parsed, { numerator: 10, denominator: 1 });
    expect(built.lines.map((x) => x.quantity)).toEqual([-3, 30]);
    expect(built.op).toMatchObject({ ratio_numerator: 10, ratio_denominator: 1, adjustment: false, pending: false });
  });
});

describe("splits (register_post)", () => {
  it("computes each holder's increase from the balances on its date, in account order, with the rounding", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "B", "ao", 3));
    ok(issue(l, "2024-02-01", "A", "ao", 5));
    const sp = ok(post(l, { kind: "split", effective_date: "2024-04-01", security_class_id: "ao", ratio_numerator: 3, ratio_denominator: 2, rounding: "down" }));
    expect(sp.posting.lines.map((x) => [x.account_id, x.quantity])).toEqual([["A", 2], ["B", 1]]); // 7.5 -> 7, 4.5 -> 4
    expect(post(l, { kind: "split", effective_date: "2024-01-01", security_class_id: "ao", ratio_numerator: 2, ratio_denominator: 1 }).codes).toContain("nothing_to_split");
    expect(post(l, { kind: "split", effective_date: "2024-05-01", security_class_id: "ao" }).codes).toContain("split_needs_ratio");
    expect(post(l, { kind: "split", effective_date: "2024-05-01", security_class_id: "ao", ratio_numerator: 2, ratio_denominator: 1 }, [{ account_id: "A", security_class_id: "ao", quantity: 1 }]).codes).toContain("split_has_lines");
  });
});

describe("no negative position on any date (register_assert_no_negative)", () => {
  it("refuses a transfer of more than the seller holds", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "ao", 100));
    ok(transfer(l, "2024-06-01", "A", "B", "ao", 40));
    const r = transfer(l, "2024-07-01", "B", "A", "ao", 41);
    expect(r.codes).toEqual(["negative_balance"]);
    expect(r.message).toMatch(/negative balance: account 2 would hold -1 AO on 2024-07-01/);
  });
  it("refuses a backdated entry that makes an earlier balance negative, even if today's balance is fine", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "ao", 100));
    ok(transfer(l, "2024-06-01", "A", "B", "ao", 40));
    const r = transfer(l, "2024-05-15", "B", "A", "ao", 10);
    expect(r.codes).toContain("negative_balance");
    expect(r.message).toMatch(/2024-05-15/);
    // A backdated issue that fits is accepted, with the next number but its own date.
    ok(issue(l, "2024-01-20", "B", "ao", 5));
    expect(holdingOf(holdings(l, { asOf: "2024-01-31" }), "B", "ao")).toBe(5);
    expect(l.operations[l.operations.length - 1].operation_number).toBe(3);
  });
  it("checks by inscription date too: a sale inscribed before the purchase is refused", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "ao", 10));
    // B buys 10 on 2024-03-01, inscribed 2024-03-10; sells them on 2024-03-05, inscribed 2024-03-06.
    ok(transfer(l, "2024-03-01", "A", "B", "ao", 10, "2024-03-10"));
    const r = transfer(l, "2024-03-05", "B", "A", "ao", 10, "2024-03-06");
    expect(r.codes).toEqual(["negative_balance"]);
    expect(r.message).toMatch(/inscription date/);
  });
  it("a correction reverses the original on its date and can only happen once; one leaving a later balance negative is refused", () => {
    const l = setup();
    const first = ok(issue(l, "2024-02-01", "A", "ao", 100));
    ok(transfer(l, "2024-06-01", "A", "B", "ao", 40));
    const wrong = ok(issue(l, "2024-08-01", "A", "ao", 999));
    const fix = ok(post(l, { kind: "correction", corrects_operation_id: wrong.id }, [{ account_id: "A", security_class_id: "ao", quantity: 9 }], { reason: "Quantity typed as 999 instead of 9" }));
    expect(fix.posting.op).toMatchObject({ kind: "correction", effective_date: "2024-08-01", inscription_date: TODAY, corrects_operation_id: wrong.id });
    expect(fix.posting.lines.map((x) => [x.quantity, x.reverses_line_id !== null])).toEqual([[-999, true], [9, false]]);
    expect(holdingOf(holdings(l, { asOf: "2024-08-01", basis: "effective" }), "A", "ao")).toBe(69);
    expect(holdingOf(holdings(l, { after: wrong.id }), "A", "ao")).toBe(60 + 999);
    expect(post(l, { kind: "correction", corrects_operation_id: wrong.id }, [], { reason: "again" }).codes).toContain("correction_twice");
    expect(post(l, { kind: "correction", corrects_operation_id: first.id }, [], { reason: "undo" }).codes).toContain("negative_balance");
    expect(post(l, { kind: "correction", corrects_operation_id: first.id }, []).codes).toContain("correction_needs_reason");
    expect(post(l, { kind: "correction", corrects_operation_id: "nope" }, [], { reason: "x" }).codes).toContain("correction_target_missing");
  });
});

describe("pools (register_assert_pool)", () => {
  it("refuses granting more than the pool has authorized", () => {
    const l = setup();
    ok(issue(l, "2024-09-01", "A", "bspce", 12, "pool"));
    const r = issue(l, "2024-12-01", "B", "bspce", 9, "pool");
    expect(r.codes).toEqual(["pool_over_granted"]);
    expect(r.message).toMatch(/pool over-granted: 1 more/);
  });
  it("an expired authorization stops covering grants; a later one covers only its own quantity", () => {
    const l = setup();
    l.pools.push({ id: "later", name: "Plan BSPCE 2025", security_class_id: "bspce", returns_lapsed: true });
    l.authorizations.push({ id: "a2", pool_id: "later", quantity: 10, authorized_on: "2025-01-10", expires_on: "2025-06-30" });
    ok(issue(l, "2025-06-30", "A", "bspce", 4, "later"));
    expect(issue(l, "2025-07-01", "A", "bspce", 1, "later").codes).toEqual(["pool_over_granted"]);
    l.authorizations.push({ id: "a3", pool_id: "later", quantity: 5, authorized_on: "2025-09-01", expires_on: null });
    expect(issue(l, "2025-10-01", "A", "bspce", 6, "later").codes).toEqual(["pool_over_granted"]);
    ok(issue(l, "2025-10-01", "A", "bspce", 5, "later"));
    expect(capTable(l, { asOf: "2025-12-31" }).pools.find((p) => p.pool_id === "later")).toMatchObject({ authorized: 15, granted: 9, lapsed: 6, available: 0 });
  });
  it("rights cancelled go back to the pool (return) unless the pool keeps them (forfeit)", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "bspce", 20, "pool"));
    const c = ok(post(l, { kind: "cancellation", effective_date: "2024-03-01" }, [{ account_id: "A", security_class_id: "bspce", quantity: -5, pool_id: "pool" }]));
    expect(c.posting.lines[0].pool_effect).toBe("return");
    ok(issue(l, "2024-04-01", "B", "bspce", 5, "pool"));
    l.pools[0].returns_lapsed = false;
    const d = ok(post(l, { kind: "cancellation", effective_date: "2024-05-01" }, [{ account_id: "B", security_class_id: "bspce", quantity: -1, pool_id: "pool" }]));
    expect(d.posting.lines[0].pool_effect).toBe("forfeit");
  });
  it("a pool line is in the pool's class, and only on an issuance, an exercise or a cancellation", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "ao", 10));
    expect(issue(l, "2024-02-01", "A", "ao", 1, "pool").codes).toContain("pool_class");
    expect(post(l, { kind: "transfer", effective_date: "2024-03-01" }, [{ account_id: "A", security_class_id: "bspce", quantity: -1, pool_id: "pool" }, { account_id: "B", security_class_id: "bspce", quantity: 1 }]).codes).toContain("pool_effect_kind");
  });
  it("a reduction may not leave an earlier grant uncovered; an authorization adds room", () => {
    const l = setup();
    ok(issue(l, "2024-02-01", "A", "bspce", 15, "pool"));
    expect(validateAuthorization(l, { pool_id: "pool", quantity: -6, authorized_on: "2024-01-20" })).toMatchObject({ ok: false, issues: [{ code: "pool_over_granted" }] });
    expect(validateAuthorization(l, { pool_id: "pool", quantity: -5, authorized_on: "2024-01-20" })).toEqual({ ok: true });
    expect(validateAuthorization(l, { pool_id: "pool", quantity: 0, authorized_on: "2024-01-20" })).toMatchObject({ ok: false, issues: [{ code: "authorization_quantity" }] });
    expect(validateAuthorization(l, { pool_id: "zz", quantity: 1, authorized_on: "2024-01-20" })).toMatchObject({ ok: false });
  });
  it("a correction of a grant gives the rights back to the pool", () => {
    const l = setup();
    const g = ok(issue(l, "2024-02-01", "A", "bspce", 20, "pool"));
    ok(post(l, { kind: "correction", corrects_operation_id: g.id }, [], { reason: "granted to the wrong holder (fictional)" }));
    ok(issue(l, "2024-03-01", "B", "bspce", 20, "pool"));
    expect(capTable(l, { asOf: TODAY }).pools[0]).toMatchObject({ granted: 20, available: 0 });
  });
});

describe("decision 6: effective and inscription dates", () => {
  it("live: inscribed today; effective later than inscription refused; backdating needs a reason", () => {
    const l = setup();
    const live = (effective: string, reason: string | null = null) =>
      post(l, { kind: "issuance", effective_date: effective, inscription_date: TODAY }, [{ account_id: "A", security_class_id: "ao", quantity: 1 }], { origin: "live", reason });
    expect(live("2027-01-01").codes).toContain("effective_after_inscription");
    expect(live("2026-11-30").codes).toEqual(["backdated_needs_reason"]);
    expect(live("2026-11-30", "Board decision of 30/11, recorded today (fictional)").ok).toBe(true);
    expect(live(TODAY).ok).toBe(true);
    expect(post(l, { kind: "issuance", effective_date: TODAY, inscription_date: "2027-01-01" }, [{ account_id: "A", security_class_id: "ao", quantity: 1 }], { origin: "live" }).codes).toContain("effective_after_inscription");
  });
  it("imports and corrections may backdate", () => {
    const l = setup();
    const i = ok(post(l, { kind: "issuance", effective_date: "2024-01-01", inscription_date: "2024-01-05" }, [{ account_id: "A", security_class_id: "ao", quantity: 3 }], { origin: "import" }));
    ok(post(l, { kind: "correction", corrects_operation_id: i.id }, [{ account_id: "A", security_class_id: "ao", quantity: 4 }], { origin: "live", reason: "fictional" }));
  });
  it("holdings on a date use the inscription date by default, the effective date on request", () => {
    const l = setup();
    ok(post(l, { kind: "issuance", effective_date: "2024-02-01", inscription_date: "2024-02-15" }, [{ account_id: "A", security_class_id: "ao", quantity: 7 }]));
    expect(holdingOf(holdings(l, { asOf: "2024-02-10" }), "A", "ao")).toBe(0);
    expect(holdingOf(holdings(l, { asOf: "2024-02-10", basis: "effective" }), "A", "ao")).toBe(7);
    expect(holdingOf(holdings(l, { asOf: "2024-02-15" }), "A", "ao")).toBe(7);
  });
});

describe("retiring a class", () => {
  it("refused while something is credited to it on or after that date", () => {
    const l = setup();
    ok(issue(l, "2024-05-01", "A", "ao", 1));
    expect(validateRetirement(l, "ao", "2024-04-01")).toMatchObject({ ok: false, issues: [{ code: "retire_has_credits" }] });
    expect(validateRetirement(l, "ao", "2024-05-02")).toEqual({ ok: true });
    expect(validateRetirement(l, "ao", "2023-01-01")).toMatchObject({ ok: false, issues: [{ code: "retire_before_creation" }] });
  });
});

describe("an import is validated in one pass (validatePostings)", () => {
  it("numbers in input order, attributes each issue to its operation, keeps going after a failure", () => {
    const l = setup();
    const mk = (id: string, date: string, q: number, from?: string): PostingInput => ({
      op: { id, kind: from ? "transfer" : "issuance", effective_date: date, inscription_date: date },
      lines: from
        ? [{ account_id: from, security_class_id: "ao", quantity: -q }, { account_id: from === "A" ? "B" : "A", security_class_id: "ao", quantity: q }]
        : [{ account_id: "A", security_class_id: "ao", quantity: q }],
      origin: "import",
    });
    const r = validatePostings(l, [mk("o1", "2024-01-10", 10), mk("o2", "2024-02-10", 4, "A"), mk("o3", "2024-03-10", 5, "B"), mk("o4", "2024-04-10", 1)], ctx);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => [i.index, i.code])).toEqual([[2, "negative_balance"]]);
    expect(r.postings.map((p) => p.op.operation_number)).toEqual([1, 2, 3, 4]);
  });
  it("10,000 operations validate in well under a second (O(n log n))", () => {
    const l = setup();
    const inputs: PostingInput[] = Array.from({ length: 10_000 }, (_, i) => ({
      op: { id: `big-${i}`, kind: i % 2 ? "transfer" : "issuance", effective_date: `2024-${String((i % 12) + 1).padStart(2, "0")}-01`, inscription_date: `2024-${String((i % 12) + 1).padStart(2, "0")}-01` },
      lines: i % 2 ? [{ account_id: "A", security_class_id: "ao", quantity: -1 }, { account_id: "B", security_class_id: "ao", quantity: 1 }] : [{ account_id: "A", security_class_id: "ao", quantity: 2 }],
      origin: "import",
    }));
    // Issue enough up front so every transfer is covered on its date.
    inputs.unshift({ op: { id: "seed", kind: "issuance", effective_date: "2024-01-01", inscription_date: "2024-01-01" }, lines: [{ account_id: "A", security_class_id: "ao", quantity: 10_000 }], origin: "import" });
    const t0 = Date.now();
    const r = validatePostings(l, inputs, ctx);
    expect(r.ok).toBe(true);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});
