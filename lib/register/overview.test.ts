import { describe, expect, it } from "vitest";
import type { FundingRound } from "@/lib/company-facts";
import type { LedgerData, LedgerLine, LedgerOperation } from "./ledger";
import { companyOverview, roundRows, vestingView, type OverviewAccount } from "./overview";

// A fictional company: two founders, three funds, seven employees with BSPCE, one holder with no group.
const AO = "class-ao";
const BSPCE = "class-bspce";
const AIR = "class-air";
const POOL = "pool-1";

const cls = (id: string, kind: LedgerData["classes"][number]["kind"], extra: Partial<LedgerData["classes"][number]> = {}) => ({
  id, code: id, name: id, kind, category: kind === "ordinary_share" ? ("share" as const) : ("right" as const),
  nominal_value: null, currency: "EUR", underlying_class_id: null, exercise_ratio_numerator: null, exercise_ratio_denominator: null,
  characteristics: null, created_on: "2020-01-01", retired_on: null, ...extra,
});
let n = 0;
const ops: LedgerOperation[] = [];
const lines: LedgerLine[] = [];
type NewLine = Omit<LedgerLine, "operation_id" | "line_no" | "pool_id" | "pool_effect"> & Partial<Pick<LedgerLine, "pool_id" | "pool_effect">>;
function post(kind: LedgerOperation["kind"], date: string, ls: NewLine[], extra: Partial<LedgerOperation> = {}) {
  n += 1;
  const id = `op${n}`;
  ops.push({ id, operation_number: n, kind, status: "posted", effective_date: date, posted_at: date, security_class_id: null, ratio_numerator: null, ratio_denominator: null, rounding: null, nominal_value_after: null, corrects_operation_id: null, ...extra });
  ls.forEach((l, i) => lines.push({ operation_id: id, line_no: i + 1, pool_id: null, pool_effect: null, ...l }));
  return id;
}
const share = (account: string, quantity: number) => ({ account_id: account, security_class_id: AO, quantity });
const grant = (id: string, account: string, quantity: number) => ({ id, account_id: account, security_class_id: BSPCE, quantity, pool_id: POOL, pool_effect: "grant" as const });

post("issuance", "2022-02-01", [share("f1", 60000), share("f2", 40000)], { unit_price: 0.01 });
post("issuance", "2023-03-10", [share("v1", 10000), share("v2", 5000)], { unit_price: 20 });
post("issuance", "2025-01-20", [share("v1", 4000), share("v3", 6000)], { unit_price: 50 });
post("issuance", "2025-02-01", [share("x1", 1000)]); // unpriced: counts nowhere in "raised"
post("issuance", "2024-01-15", [grant("g1", "e1", 3000), grant("g2", "e2", 2000), grant("g3", "e3", 1000)]);
post("issuance", "2024-06-01", [grant("g4", "e4", 500), grant("g5", "e5", 500), grant("g6", "e6", 500), grant("g7", "e7", 500)]);
post("issuance", "2024-03-01", [{ account_id: "v2", security_class_id: AIR, quantity: 1 }]); // BSA AIR: count unknown until conversion
// e3 leaves: 750 of their 1,000 rights go back to the pool.
post("cancellation", "2025-01-15", [{ account_id: "e3", security_class_id: BSPCE, quantity: -750, pool_id: POOL, pool_effect: "forfeit" }]);

const ledger: LedgerData = {
  classes: [cls(AO, "ordinary_share"), cls(BSPCE, "bspce", { underlying_class_id: AO, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1 }), cls(AIR, "bsa_air", { underlying_class_id: AO })],
  operations: ops,
  lines,
  pools: [{ id: POOL, name: "Plan BSPCE (fictional)", security_class_id: BSPCE }],
  authorizations: [{ pool_id: POOL, quantity: 10000, authorized_on: "2024-01-01" }],
};
const accounts: OverviewAccount[] = [
  { id: "f1", display_name: "Founder One", holder_group: "founder" },
  { id: "f2", display_name: "Founder Two", holder_group: "founder" },
  { id: "v1", display_name: "Imaginary Ventures", holder_group: "investor" },
  { id: "v2", display_name: "Pretend Capital", holder_group: "investor" },
  { id: "v3", display_name: "Nowhere Fund", holder_group: "investor" },
  { id: "x1", display_name: "Unsorted Holder", holder_group: null },
  ...["e1", "e2", "e3", "e4", "e5", "e6", "e7"].map((id, i) => ({ id, display_name: `Employee ${i + 1}`, holder_group: "employee" as const })),
];
const rounds: FundingRound[] = [
  { name: "Seed", date: "2023-03", sharePrice: 20, valuation: 2_500_000, description: "" },
  { name: "Pre-seed", date: "2022-02", sharePrice: 0.01, valuation: 0, description: "" },
  { name: "Series A", date: "2025-01-20", sharePrice: 50, valuation: 6_000_000, description: "" },
  { name: "Bridge", date: "2026-05", sharePrice: 60, valuation: 0, description: "" },
];
const vesting = ["g1", "g2", "g3", "g4", "g5", "g6"].map((id) => ({ line_id: id, vesting_start_date: id <= "g3" ? "2024-01-15" : "2024-06-01", cliff_months: 12, total_months: 48 }));
const today = "2026-12-08";
const overview = companyOverview({ ledger, accounts, rounds, vesting, today, valuation: 1 });

describe("companyOverview: figures", () => {
  it("takes fully diluted shares from capTable, counts holders of issued shares, and reads the latest valued round", () => {
    // 126,000 issued + 7,250 outstanding BSPCE + 2,000 never granted from the pool (a forfeit does
    // not go back to it); the BSA AIR is not counted.
    expect(overview.figures).toEqual({ fullyDilutedShares: 135250, shareholders: 6, postMoneyValuation: 6_000_000, totalRaised: 0.01 * 100000 + 20 * 15000 + 50 * 10000 });
  });

  it("falls back to the recorded valuation when no round has one, and leaves unknowns empty", () => {
    const o = companyOverview({ ledger: { ...ledger, operations: [], lines: [] }, accounts, rounds: [], vesting: [], today, valuation: 3_000_000 });
    expect(o.figures).toEqual({ fullyDilutedShares: 10000, shareholders: 0, postMoneyValuation: 3_000_000, totalRaised: null });
    expect(o.vesting).toBeNull();
    expect(o.ownership.issued).toEqual({ total: 0, groups: [], top: [], rest: null });
  });
});

describe("companyOverview: ownership", () => {
  it("fully diluted: shares plus rights per holder, the pool's available rights as its own slice", () => {
    const fd = overview.ownership.fullyDiluted;
    expect(fd.total).toBe(135250);
    expect(fd.groups.map((g) => [g.group, g.shares])).toEqual([["founder", 100000], ["investor", 25000], ["employee", 7250], ["other", 1000], ["pool", 2000]]);
    expect(fd.groups.reduce((s, g) => s + g.pct, 0)).toBeCloseTo(100, 9);
    expect(fd.top.map((h) => [h.name, h.group, h.shares])).toEqual([
      ["Founder One", "founder", 60000],
      ["Founder Two", "founder", 40000],
      ["Imaginary Ventures", "investor", 14000],
      ["Nowhere Fund", "investor", 6000],
      ["Pretend Capital", "investor", 5000],
    ]);
    expect(fd.rest).toEqual({ shares: 1000 + 7250, pct: (100 * 8250) / 135250 });
  });

  it("issued: shares only, no pool, holders without a group in Other", () => {
    const is = overview.ownership.issued;
    expect(is.total).toBe(126000);
    expect(is.groups.map((g) => g.group)).toEqual(["founder", "investor", "other"]);
    expect(is.rest).toEqual({ shares: 1000, pct: (100 * 1000) / 126000 });
  });
});

describe("roundRows", () => {
  const rows = roundRows(rounds, ledger);
  it("orders dated rounds, sums priced issuances per round, and computes the step-up on price", () => {
    expect(rows.map((r) => r.name)).toEqual(["Pre-seed", "Seed", "Series A", "Bridge"]);
    expect(rows[0]).toEqual({ name: "Pre-seed", date: "2022-02", pricePerShare: 0.01, raised: 1000, postMoney: null, stepUp: null });
    expect(rows[1]).toMatchObject({ raised: 300000, postMoney: 2_500_000, stepUp: 2000 });
    expect(rows[2]).toMatchObject({ raised: 500000, stepUp: 2.5 });
    expect(rows[3]).toMatchObject({ raised: null, postMoney: null, stepUp: 1.2 });
  });

  it("counts a corrected issuance with its correction", () => {
    const c: LedgerData = {
      ...ledger,
      operations: [
        { ...ops[1], id: "w", operation_number: 90, corrects_operation_id: null },
        { ...ops[1], id: "fix", operation_number: 91, kind: "correction", unit_price: null, corrects_operation_id: "w" },
      ],
      lines: [
        { operation_id: "w", line_no: 1, account_id: "v1", security_class_id: AO, quantity: 1000, pool_id: null, pool_effect: null },
        { operation_id: "fix", line_no: 1, account_id: "v1", security_class_id: AO, quantity: -1000, pool_id: null, pool_effect: null },
        { operation_id: "fix", line_no: 2, account_id: "v1", security_class_id: AO, quantity: 100, pool_id: null, pool_effect: null },
      ],
    };
    expect(roundRows(rounds, c).find((r) => r.name === "Seed")!.raised).toBe(2000);
  });

  it("keeps the recorded order when a round has no date", () => {
    expect(roundRows([{ ...rounds[0], date: null }, rounds[1]], ledger).map((r) => r.name)).toEqual(["Seed", "Pre-seed"]);
  });
});

describe("vestingView", () => {
  const v = vestingView(ledger, vesting, today)!;
  it("reports granted net of forfeits, vested to date, and grants without terms", () => {
    // Granted: 6,000 + 2,000 - 750 = 7,250. g7 (500) has no terms.
    expect(v.granted).toBe(7250);
    expect(v.grantsWithoutTerms).toBe(1);
    // g1, g2: 34 full months of 48; e3 capped at the 250 they keep; g4-g6: 30 months of 48.
    expect(v.vested).toBe(Math.floor((3000 * 34) / 48) + Math.floor((2000 * 34) / 48) + 250 + 3 * Math.floor((500 * 30) / 48));
  });

  it("is monthly from the first grant to the end of the last schedule, with today splitting vested and scheduled", () => {
    expect(v.points[0]).toEqual({ date: "2024-01-31", granted: 6000, vested: 0, scheduled: null });
    expect(v.points.at(-1)).toMatchObject({ date: "2028-06-30", vested: null, scheduled: 6000 - 750 + 1500 });
    const at = v.points.find((p) => p.date === today)!;
    expect(at).toEqual({ date: today, granted: 7250, vested: v.vested, scheduled: v.vested });
    expect(v.points.filter((p) => p.date < today).every((p) => p.scheduled === null && p.vested !== null)).toBe(true);
    expect(v.points.find((p) => p.date === "2024-12-31")!.vested).toBe(0); // before the cliff
    expect(v.points.find((p) => p.date === "2025-01-31")!.vested).toBe(750 + 500 + 250);
  });

  it("lists each holder with rights today, largest first, with their vesting dates", () => {
    const named = vestingView(ledger, vesting, today, new Map([["e1", "Ada (fictional)"]]))!;
    expect(named.holders.reduce((s, h) => s + h.granted, 0)).toBe(named.granted);
    expect(named.holders.reduce((s, h) => s + h.vested, 0)).toBe(named.vested);
    expect(named.holders.map((h) => h.granted)).toEqual([...named.holders.map((h) => h.granted)].sort((x, y) => y - x));
    expect(named.holders.some((h) => h.name === "Ada (fictional)")).toBe(true);
    expect(named.holders.every((h) => h.granted > 0)).toBe(true);
    const noTerms = named.holders.filter((h) => h.end === null);
    expect(noTerms.every((h) => h.vested === 0 && h.start === null)).toBe(true);
  });

  it("stops vesting on a grant's vesting end date (the holder left), and says so on the holder", () => {
    // e1's grant (g1: 3,000 from 2024-01-15) stops on 2025-07-20: 18 full months of 48, for good.
    const left = vesting.map((t) => (t.line_id === "g1" ? { ...t, vesting_end_date: "2025-07-20" } : t));
    const r = vestingView(ledger, left, today, new Map([["e1", "Ada (fictional)"]]))!;
    const frozen = Math.floor((3000 * 18) / 48);
    expect(r.vested).toBe(v.vested - Math.floor((3000 * 34) / 48) + frozen);
    expect(r.granted).toBe(v.granted); // the unvested rights stay granted until a movement lapses them
    const ada = r.holders.find((h) => h.name === "Ada (fictional)")!;
    expect(ada).toMatchObject({ vested: frozen, end: "2025-07-20", stopped: true });
    expect(r.holders.filter((h) => h.name !== "Ada (fictional)").every((h) => !h.stopped)).toBe(true);
    // Before the end date the curve is the same; after it, e1 adds nothing more, today or scheduled.
    expect(r.points.find((p) => p.date === "2025-06-30")!.vested).toBe(v.points.find((p) => p.date === "2025-06-30")!.vested);
    expect(r.points.at(-1)!.scheduled).toBe(v.points.at(-1)!.scheduled! - 3000 + frozen);
  });

  it("leaves out a grant a correction reversed", () => {
    const l = [...lines.filter((x) => x.id !== "g7"), { operation_id: "op6", line_no: 9, account_id: "e1", security_class_id: BSPCE, quantity: -3000, pool_id: POOL, pool_effect: "grant" as const, reverses_line_id: "g1" }];
    const r = vestingView({ ...ledger, lines: l }, vesting, today)!;
    expect(r.granted).toBe(7250 - 500 - 3000);
    expect(r.grantsWithoutTerms).toBe(0);
  });
});

describe("vestingView: Granted comes from grant lines, never from pool authorizations", () => {
  it("a pool authorized early with a smaller grant later: Granted is 0 until the grant date, then the granted quantity", () => {
    const data: LedgerData = {
      classes: [cls(AO, "ordinary_share"), cls(BSPCE, "bspce", { underlying_class_id: AO, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1 })],
      operations: [{ id: "g", operation_number: 1, kind: "issuance", status: "posted", effective_date: "2024-06-15", posted_at: "2024-06-15", security_class_id: null, ratio_numerator: null, ratio_denominator: null, rounding: null, nominal_value_after: null, corrects_operation_id: null }],
      lines: [{ id: "only", operation_id: "g", line_no: 1, account_id: "e1", security_class_id: BSPCE, quantity: 300, pool_id: POOL, pool_effect: "grant" }],
      pools: [{ id: POOL, name: "Plan (fictional)", security_class_id: BSPCE }],
      authorizations: [{ pool_id: POOL, quantity: 1000, authorized_on: "2024-01-01" }],
    };
    // Vesting counts from January, so the curve starts before the grant.
    const v = vestingView(data, [{ line_id: "only", vesting_start_date: "2024-01-01", cliff_months: 0, total_months: 24 }], "2026-12-08")!;
    expect(v.points[0].date).toBe("2024-01-31");
    expect(v.points.filter((p) => p.date < "2024-06-15").every((p) => p.granted === 0)).toBe(true);
    expect(v.points.filter((p) => p.date >= "2024-06-15").every((p) => p.granted === 300)).toBe(true);
    expect(v.granted).toBe(300);
  });
});
