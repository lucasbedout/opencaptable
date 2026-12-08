import { describe, expect, it } from "vitest";
import { applyRatio, capTable, holdingOf, holdings, poolStatus, type LedgerData, type LedgerOperation } from "./ledger";
import { buildOperation, OperationInput } from "./operations";

// Fictional holders and classes.
const A = "a0000000-0000-4000-8000-00000000000a"; // individual
const B = "b0000000-0000-4000-8000-00000000000b"; // legal entity
const AO = "c0000000-0000-4000-8000-000000000001";
const P2 = "c0000000-0000-4000-8000-000000000002";
const AIR = "c0000000-0000-4000-8000-000000000003";
const BSPCE = "c0000000-0000-4000-8000-000000000004";
const POOL = "d0000000-0000-4000-8000-000000000001";

const cls = (id: string, code: string, kind: LedgerData["classes"][number]["kind"], extra: Partial<LedgerData["classes"][number]> = {}) => ({
  id, code, name: code, kind, category: ["ordinary_share", "preference_share", "absa_share"].includes(kind) ? ("share" as const) : ("right" as const),
  nominal_value: null, currency: "EUR", underlying_class_id: null, exercise_ratio_numerator: null, exercise_ratio_denominator: null,
  characteristics: null, created_on: "2024-01-01", retired_on: null, ...extra,
});

function op(n: number, kind: LedgerOperation["kind"], date: string, extra: Partial<LedgerOperation> = {}): LedgerOperation {
  return { id: `op${n}`, operation_number: n, kind, status: "posted", effective_date: date, posted_at: date, security_class_id: null, ratio_numerator: null, ratio_denominator: null, rounding: null, nominal_value_after: null, corrects_operation_id: null, ...extra };
}
const line = (opId: string, no: number, account: string, cls: string, quantity: number, pool?: { id: string; effect: "grant" | "return" | "forfeit" | "exercise" }) => ({
  operation_id: opId, line_no: no, account_id: account, security_class_id: cls, quantity, pool_id: pool?.id ?? null, pool_effect: pool?.effect ?? null,
});

/** The acceptance scenario: 100 AO to A, 1 BSA AIR to B, split AO 2:1, BSA AIR -> 30 P2; 20 BSPCE in the pool. */
function scenario(): LedgerData {
  return {
    classes: [
      cls(AO, "AO", "ordinary_share", { nominal_value: 1 }),
      cls(P2, "P2", "preference_share", { nominal_value: 1 }),
      cls(AIR, "AIR", "bsa_air", { underlying_class_id: P2 }),
      cls(BSPCE, "BSPCE", "bspce", { underlying_class_id: AO, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1 }),
    ],
    operations: [
      op(1, "issuance", "2024-02-01"),
      op(2, "issuance", "2024-03-01"),
      op(3, "split", "2024-04-01", { security_class_id: AO, ratio_numerator: 2, ratio_denominator: 1, nominal_value_after: 0.5 }),
      op(4, "conversion", "2024-05-01", { ratio_numerator: 30, ratio_denominator: 1 }),
    ],
    lines: [line("op1", 1, A, AO, 100), line("op2", 1, B, AIR, 1), line("op3", 1, A, AO, 100), line("op4", 1, B, AIR, -1), line("op4", 2, B, P2, 30)],
    pools: [{ id: POOL, name: "Plan BSPCE", security_class_id: BSPCE }],
    authorizations: [{ pool_id: POOL, quantity: 20, authorized_on: "2024-01-15" }],
  };
}

describe("capTable: acceptance scenario", () => {
  const data = scenario();
  it("ends with 200 ordinary, 30 second-class, 230 issued, 250 fully diluted", () => {
    const t = capTable(data, { asOf: "2024-12-31" });
    expect(t.classes.find((c) => c.code === "AO")!.quantity).toBe(200);
    expect(t.classes.find((c) => c.code === "P2")!.quantity).toBe(30);
    expect(t.issued_shares).toBe(230);
    expect(t.fully_diluted).toBe(250);
    expect(t.undetermined).toEqual([]);
    expect(t.classes.find((c) => c.code === "AO")!.nominal_value).toBe(0.5);
    expect(t.through_operation).toBe(4);
  });

  it("shows each holder immediately before and after each event", () => {
    const at = (cut: Parameters<typeof holdings>[1]) => {
      const h = holdings(data, cut);
      return { A_AO: holdingOf(h, A, AO), B_AIR: holdingOf(h, B, AIR), B_P2: holdingOf(h, B, P2) };
    };
    expect(at({ before: "op1" })).toEqual({ A_AO: 0, B_AIR: 0, B_P2: 0 });
    expect(at({ after: "op1" })).toEqual({ A_AO: 100, B_AIR: 0, B_P2: 0 });
    expect(at({ before: "op2" })).toEqual({ A_AO: 100, B_AIR: 0, B_P2: 0 });
    expect(at({ after: "op2" })).toEqual({ A_AO: 100, B_AIR: 1, B_P2: 0 });
    expect(at({ before: "op3" })).toEqual({ A_AO: 100, B_AIR: 1, B_P2: 0 });
    expect(at({ after: "op3" })).toEqual({ A_AO: 200, B_AIR: 1, B_P2: 0 });
    expect(at({ before: "op4" })).toEqual({ A_AO: 200, B_AIR: 1, B_P2: 0 });
    expect(at({ after: "op4" })).toEqual({ A_AO: 200, B_AIR: 0, B_P2: 30 });
  });

  it("keeps the BSA AIR out of fully diluted while its share count is unknown, and says so", () => {
    const t = capTable(data, { before: "op4" });
    expect(t.issued_shares).toBe(200);
    expect(t.fully_diluted).toBe(220);
    expect(t.undetermined).toEqual([{ security_class_id: AIR, code: "AIR", quantity: 1 }]);
  });

  it("dates matter: nothing before the first issue, the pool only once authorized", () => {
    expect(capTable(data, { asOf: "2024-01-10" }).fully_diluted).toBe(0);
    expect(capTable(data, { asOf: "2024-01-20" }).fully_diluted).toBe(20);
    expect(capTable(data, { asOf: "2024-03-31" }).classes.find((c) => c.code === "AO")!.nominal_value).toBe(1);
  });
});

describe("pools", () => {
  it("tracks authorized, granted, exercised, returned and available", () => {
    const data = scenario();
    data.operations.push(op(5, "issuance", "2024-06-01"), op(6, "exercise", "2024-07-01", { ratio_numerator: 1, ratio_denominator: 1 }), op(7, "cancellation", "2024-08-01"));
    data.lines.push(
      line("op5", 1, A, BSPCE, 12, { id: POOL, effect: "grant" }),
      line("op6", 1, A, BSPCE, -5, { id: POOL, effect: "exercise" }),
      line("op6", 2, A, AO, 5),
      line("op7", 1, A, BSPCE, -3, { id: POOL, effect: "return" })
    );
    const [p] = poolStatus(data, { asOf: "2024-12-31" });
    expect(p).toMatchObject({ authorized: 20, granted: 12, exercised: 5, returned: 3, outstanding: 4, available: 11 });
    const t = capTable(data, { asOf: "2024-12-31" });
    // 205 AO + 30 P2 issued; 4 BSPCE outstanding + 11 available
    expect(t.issued_shares).toBe(235);
    expect(t.fully_diluted).toBe(235 + 4 + 11);
  });

  it("an authorization that expired unused stops counting as available or fully diluted", () => {
    const data = scenario();
    data.authorizations[0].expires_on = "2024-06-30";
    expect(poolStatus(data, { asOf: "2024-06-30" })[0]).toMatchObject({ authorized: 20, lapsed: 0, available: 20 });
    expect(poolStatus(data, { asOf: "2024-07-01" })[0]).toMatchObject({ authorized: 20, granted: 0, lapsed: 20, available: 0 });
    expect(capTable(data, { asOf: "2024-06-30" }).fully_diluted).toBe(250);
    expect(capTable(data, { asOf: "2024-07-01" }).fully_diluted).toBe(230);
  });

  it("grants made before an authorization expired use it up; later authorizations stay whole", () => {
    const data = scenario();
    data.authorizations[0].expires_on = "2024-06-30";
    data.authorizations.push({ pool_id: POOL, quantity: 10, authorized_on: "2024-09-01", expires_on: null });
    data.operations.push(op(5, "issuance", "2024-06-01"));
    data.lines.push(line("op5", 1, A, BSPCE, 12, { id: POOL, effect: "grant" }));
    // 20 expired, 12 granted from it: 8 lapse; the 10 authorized later are all available.
    expect(poolStatus(data, { asOf: "2024-12-31" })[0]).toMatchObject({ authorized: 30, granted: 12, outstanding: 12, lapsed: 8, available: 10 });
    expect(capTable(data, { asOf: "2024-12-31" }).fully_diluted).toBe(230 + 12 + 10);
    // Fully used before it expired: nothing lapses.
    data.lines.push(line("op5", 2, A, BSPCE, 8, { id: POOL, effect: "grant" }));
    expect(poolStatus(data, { asOf: "2024-12-31" })[0]).toMatchObject({ granted: 20, lapsed: 0, available: 10 });
  });

  it("a grant after an authorization expired draws only on the ones still open", () => {
    const data = scenario();
    data.authorizations[0].expires_on = "2024-06-30";
    data.authorizations.push({ pool_id: POOL, quantity: 10, authorized_on: "2024-09-01", expires_on: null });
    data.operations.push(op(5, "issuance", "2024-10-01"));
    data.lines.push(line("op5", 1, A, BSPCE, 5, { id: POOL, effect: "grant" }));
    // The 20 expired unused; the 5 granted in October come out of the 10 authorized in September.
    expect(poolStatus(data, { asOf: "2024-12-31" })[0]).toMatchObject({ authorized: 30, granted: 5, lapsed: 20, available: 5 });
    expect(capTable(data, { asOf: "2024-12-31" }).fully_diluted).toBe(230 + 5 + 5);
  });

  it("rights returned go back to an open authorization, and lapse when none is open", () => {
    const data = scenario();
    data.authorizations[0].expires_on = "2024-06-30";
    data.operations.push(op(5, "issuance", "2024-06-01"), op(6, "cancellation", "2024-08-01"));
    data.lines.push(line("op5", 1, A, BSPCE, 12, { id: POOL, effect: "grant" }), line("op6", 1, A, BSPCE, -4, { id: POOL, effect: "return" }));
    expect(poolStatus(data, { asOf: "2024-06-15" })[0]).toMatchObject({ lapsed: 0, available: 8 });
    // Returned in August, after the only authorization expired: the 4 rights lapse with the 8 never granted.
    expect(poolStatus(data, { asOf: "2024-12-31" })[0]).toMatchObject({ granted: 12, returned: 4, outstanding: 8, lapsed: 8, available: 0 });
  });

  it("a pending exercise changes nothing until it is posted", () => {
    const data = scenario();
    data.operations.push(op(5, "issuance", "2024-06-01"), { ...op(0, "exercise", "2024-07-01"), id: "pending", operation_number: null, status: "pending" });
    data.lines.push(line("op5", 1, A, BSPCE, 10, { id: POOL, effect: "grant" }), line("pending", 1, A, BSPCE, -10, { id: POOL, effect: "exercise" }), line("pending", 2, A, AO, 10));
    const t = capTable(data, { asOf: "2024-12-31" });
    expect(t.issued_shares).toBe(230);
    expect(t.fully_diluted).toBe(250);
    expect(poolStatus(data, { asOf: "2024-12-31" })[0]).toMatchObject({ granted: 10, exercised: 0, outstanding: 10, available: 10 });
  });
});

describe("corrections and order", () => {
  it("a correction effective on the original date rewrites history on every date", () => {
    const data = scenario();
    // Op 5 corrects op 1 (should have been 90 shares), entered later but effective 2024-02-01.
    data.operations.push(op(5, "correction", "2024-02-01", { corrects_operation_id: "op1" }));
    data.lines.push(line("op5", 1, A, AO, -100), line("op5", 2, A, AO, 90));
    expect(holdingOf(holdings(data, { asOf: "2024-03-01" }), A, AO)).toBe(90);
    // The split on 2024-04-01 is recorded as +100 in this simplified data set; the database recomputes
    // splits from balances, which is why corrections before a split are refused if they would not fit.
    expect(holdingOf(holdings(data, { after: "op1" }), A, AO)).toBe(100);
    expect(holdingOf(holdings(data, { after: "op5" }), A, AO)).toBe(90);
  });
});

describe("applyRatio", () => {
  it("rounds like the database", () => {
    expect(applyRatio(7, 1, 2, "down")).toBe(3);
    expect(applyRatio(7, 1, 2, "up")).toBe(4);
    expect(applyRatio(7, 1, 2, "nearest")).toBe(4);
    expect(applyRatio(5, 1, 3, "nearest")).toBe(2);
    expect(applyRatio(1, 30, 1, "down")).toBe(30);
    expect(applyRatio(-7, 1, 2, "down")).toBe(-3);
  });
});

describe("buildOperation", () => {
  const parse = (v: unknown) => OperationInput.parse(v);
  it("a transfer debits one account and credits the other", () => {
    expect(buildOperation(parse({ kind: "transfer", effective_date: "2024-06-01", from_account_id: A, to_account_id: B, security_class_id: AO, quantity: 40 })).lines).toEqual([
      { account_id: A, security_class_id: AO, quantity: -40 },
      { account_id: B, security_class_id: AO, quantity: 40 },
    ]);
  });
  it("a conversion records the ratio and rounding and computes each holder's new shares", () => {
    const p = buildOperation(parse({ kind: "conversion", effective_date: "2024-05-01", from_class_id: AIR, to_class_id: P2, ratio_numerator: 30, ratio_denominator: 1, holders: [{ account_id: B, quantity: 1 }] }));
    expect(p.op).toMatchObject({ ratio_numerator: 30, ratio_denominator: 1, rounding: "down" });
    expect(p.lines).toEqual([
      { account_id: B, security_class_id: AIR, quantity: -1 },
      { account_id: B, security_class_id: P2, quantity: 30 },
    ]);
  });
  it("an exercise uses the right's own ratio unless one is given, and can be pending", () => {
    const p = buildOperation(parse({ kind: "exercise", effective_date: "2024-07-01", from_class_id: BSPCE, to_class_id: AO, holders: [{ account_id: A, quantity: 5, pool_id: POOL }], pending: true }), { numerator: 1, denominator: 1 });
    expect(p.op).toMatchObject({ pending: true, ratio_numerator: 1 });
    expect(p.lines[0]).toEqual({ account_id: A, security_class_id: BSPCE, quantity: -5, pool_id: POOL });
    expect(() => buildOperation(parse({ kind: "exercise", effective_date: "2024-07-01", from_class_id: AIR, to_class_id: P2, holders: [{ account_id: B, quantity: 1 }] }), null)).toThrow(/ratio/);
  });
  it("a split sends no lines (the database computes them from balances)", () => {
    expect(buildOperation(parse({ kind: "split", effective_date: "2024-04-01", security_class_id: AO, ratio_numerator: 2, ratio_denominator: 1 })).lines).toEqual([]);
  });
  it("a correction needs a reason and links the original", () => {
    expect(OperationInput.safeParse({ kind: "correction", corrects_operation_id: A }).success).toBe(false);
    const p = buildOperation(parse({ kind: "correction", corrects_operation_id: A, description: "typo in quantity" }));
    expect(p.op).toMatchObject({ kind: "correction", corrects_operation_id: A, effective_date: undefined });
  });
  it("refuses unknown fields and zero quantities", () => {
    expect(OperationInput.safeParse({ kind: "issuance", effective_date: "2024-01-01", lines: [{ account_id: A, security_class_id: AO, quantity: 0 }] }).success).toBe(false);
    expect(OperationInput.safeParse({ kind: "issuance", effective_date: "2024-01-01", lines: [], company_id: A }).success).toBe(false);
  });
});
