import { describe, expect, it } from "vitest";
import { holderEquity, type HolderEquityInput } from "./holder-equity";
import type { LedgerData, LedgerLine, LedgerOperation } from "./ledger";

// Fictional: one plan of 1:1 rights at 2.00, one ordinary share class.
const cls = (id: string, kind: LedgerData["classes"][number]["kind"], extra: object = {}) => ({
  id, code: id, name: id, kind, category: kind === "ordinary_share" ? ("share" as const) : ("right" as const), nominal_value: null, currency: "EUR", underlying_class_id: null,
  exercise_ratio_numerator: null, exercise_ratio_denominator: null, characteristics: null, created_on: "2020-01-01", retired_on: null, ...extra,
});
const op = (id: string, n: number, date: string, extra: Partial<LedgerOperation> = {}): LedgerOperation => ({
  id, operation_number: n, kind: "issuance", status: "posted", effective_date: date, inscription_date: date, posted_at: date, security_class_id: null, ratio_numerator: null, ratio_denominator: null,
  rounding: null, nominal_value_after: null, corrects_operation_id: null, ...extra,
});
const line = (id: string, operation_id: string, quantity: number, pool_effect: LedgerLine["pool_effect"] = "grant", extra: Partial<LedgerLine> = {}): LedgerLine => ({
  id, operation_id, line_no: 1, account_id: "ines", security_class_id: "right", quantity, pool_id: "plan", pool_effect, ...extra,
});
const terms = (line_id: string, start: string, extra = {}) => ({ line_id, vesting_start_date: start, cliff_months: 18, total_months: 48, vesting_end_date: null, ...extra });
const run = (operations: LedgerOperation[], lines: LedgerLine[], extra: Partial<HolderEquityInput> = {}) =>
  holderEquity({
    ledger: {
      classes: [cls("share", "ordinary_share"), cls("right", "bspce", { underlying_class_id: "share", exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, exercise_price: 2 })],
      pools: [{ id: "plan", name: "Plan 2024", security_class_id: "right" }],
      operations, lines, terms: [],
    },
    accountId: "ines", vesting: [], signed: [], today: "2026-01-15", sharePrice: 10, ...extra,
  });

describe("holderEquity", () => {
  const ops = [op("o1", 1, "2024-01-15")];
  const grant = [line("g1", "o1", 4800)];
  const vesting = [terms("g1", "2024-01-15")];

  it("vests monthly after the cliff and finds the next date", () => {
    const e = run(ops, grant, { vesting });
    expect(e).toMatchObject({ granted: 4800, held: 4800, vested: 2400, next: { date: "2026-02-15", quantity: 100 } });
    expect(e.gain).toEqual({ value: 2400 * 8, sharePrice: 10 });
    expect(e.grants[0].vesting).toMatchObject({ firstVesting: "2025-07-15", fullyVested: "2028-01-15", stoppedOn: null });
  });

  it("vests everything due at the cliff in one step", () => {
    const e = run(ops, grant, { vesting, today: "2025-07-14" });
    expect(e.vested).toBe(0);
    expect(e.next).toEqual({ date: "2025-07-15", quantity: 1800 });
    expect(e.curve.find((p) => p.date === "2025-07-15")?.vested).toBe(1800);
    expect(e.curve.at(-1)).toEqual({ date: "2028-01-15", vested: 4800 });
  });

  it("counts a grant with no signed document, as pending signature", () => {
    expect(run(ops, grant, { vesting })).toMatchObject({ held: 4800, pendingSignature: 4800, grants: [{ signed: false, signedOn: null }] });
    const signed = run(ops, grant, { vesting, signed: [{ line_id: "g1", id: "doc", title: "Letter", signed_on: "2024-02-01" }] });
    expect(signed).toMatchObject({ held: 4800, pendingSignature: 0, grants: [{ signed: true, signedOn: "2024-02-01", documents: [{ id: "doc", title: "Letter" }] }] });
  });

  it("invents no schedule and no gain when they are not recorded", () => {
    expect(run(ops, grant)).toMatchObject({ vested: 0, next: null, curve: [], grants: [{ vesting: null, vested: null }] });
    expect(run(ops, grant, { vesting, sharePrice: null }).gain).toBeNull();
  });

  it("keeps a leaver's vested rights and drops the rest", () => {
    const e = run([...ops, op("o2", 2, "2025-10-15", { kind: "cancellation" })], [...grant, line("f1", "o2", -2700, "forfeit")], { vesting: [terms("g1", "2024-01-15", { vesting_end_date: "2025-10-15" })] });
    expect(e).toMatchObject({ granted: 2100, held: 2100, vested: 2100, pendingSignature: 2100, next: null, movements: [{ kind: "forfeit", quantity: -2700 }] });
    expect(e.curve.at(-1)?.vested).toBe(2100);
  });

  it("shows nothing vested or to sign on a grant given back in full, with no vesting end recorded", () => {
    const e = run([...ops, op("o2", 2, "2025-10-15", { kind: "cancellation" })], [...grant, line("f1", "o2", -4800, "return")], { vesting });
    expect(e).toMatchObject({ held: 0, vested: 0, pendingSignature: 0, next: null, grants: [{ quantity: 4800, vested: 0, returned: true }] });
    expect(run(ops, grant, { vesting }).grants[0].returned).toBe(false);
  });

  it("takes exercised rights out of held and out of the gain, not out of vested", () => {
    const e = run([...ops, op("o2", 2, "2025-12-01", { kind: "exercise" })], [...grant, line("x1", "o2", -400, "exercise"), line("s1", "o2", 400, null, { security_class_id: "share", pool_id: null })], { vesting });
    expect(e).toMatchObject({ granted: 4800, held: 4400, exercised: 400, vested: 2400, shares: [{ name: "share", quantity: 400 }] });
    expect(e.gain?.value).toBe(2000 * 8);
  });

  it("leaves out a corrected grant, a pending operation, a future grant and other holders", () => {
    const e = run(
      [...ops, op("o2", 2, "2024-01-15", { kind: "correction", corrects_operation_id: "o1" }), op("o3", 3, "2024-03-01", { status: "pending", posted_at: null }), op("o4", 4, "2026-06-01")],
      [...grant, line("r1", "o2", -4800, "grant", { reverses_line_id: "g1" }), line("g2", "o2", 480), line("g3", "o3", 7), line("g4", "o4", 9), line("g5", "o1", 11, "grant", { account_id: "marek" })],
      { vesting: [...vesting, terms("g2", "2024-01-15")] }
    );
    expect(e.grants.map((g) => g.lineId)).toEqual(["g2"]);
    expect(e).toMatchObject({ granted: 480, held: 480, vested: 240 });
  });
});
