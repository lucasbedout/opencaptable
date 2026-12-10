import { describe, expect, it } from "vitest";
import type { CapTable, ClassTotal } from "./ledger";
import { AVAILABLE_ROW_ID, capTableView } from "./cap-table-view";

// A fictional company: ordinary and preferred shares, BSPCE at 1 for 1 with 500 still in the pool,
// and a BSA AIR whose share count is only known at conversion.
const cls = (id: string, category: "share" | "right", quantity: number, holders: number, as_shares: number | null): ClassTotal => ({
  security_class_id: id, code: id, name: id, kind: category === "share" ? "ordinary_share" : "bspce", category, quantity, holders, nominal_value: null, retired: false, as_shares,
});
const table: CapTable = {
  date: "2026-01-01",
  through_operation: 4,
  classes: [cls("ORD", "share", 8000, 2, 8000), cls("PREF", "share", 1000, 1, 1000), cls("BSPCE", "right", 500, 2, 500), cls("AIR", "right", 1, 1, null), cls("OLD", "share", 0, 0, 0)],
  holdings: [
    { account_id: "a", security_class_id: "ORD", quantity: 3000 },
    { account_id: "b", security_class_id: "ORD", quantity: 5000 },
    { account_id: "v", security_class_id: "PREF", quantity: 1000 },
    { account_id: "e", security_class_id: "BSPCE", quantity: 400 },
    { account_id: "b", security_class_id: "BSPCE", quantity: 100 },
    { account_id: "v", security_class_id: "AIR", quantity: 1 },
  ],
  pools: [{ pool_id: "p", name: "Plan", security_class_id: "BSPCE", authorized: 1000, granted: 500, returned: 0, forfeited: 0, exercised: 0, outstanding: 500, lapsed: 0, available: 500 }],
  issued_shares: 9000,
  share_capital: 0,
  fully_diluted: 10000,
  undetermined: [{ security_class_id: "AIR", code: "AIR", quantity: 1 }],
};

describe("capTableView", () => {
  it("fully diluted: shares then rights, parts add up to the total", () => {
    const v = capTableView(table, "fully_diluted");
    expect(v.total).toBe(10000);
    expect(v.holders).toBe(4);
    expect(v.groups.map((g) => [g.category, g.shares, g.part])).toEqual([["share", 9000, 0.9], ["right", 1000, 0.1]]);
    expect(v.groups.flatMap((g) => g.rows.map((r) => r.id))).toEqual(["ORD", "PREF", "BSPCE", "AIR", AVAILABLE_ROW_ID]);
    expect(v.groups.flatMap((g) => g.rows).reduce((s, r) => s + (r.part ?? 0), 0)).toBeCloseTo(1);
  });

  it("lists a class's holders largest first, each with its part of the total", () => {
    const ord = capTableView(table, "fully_diluted").groups[0].rows[0];
    expect(ord.holdings).toEqual([{ account_id: "b", quantity: 5000, part: 0.5 }, { account_id: "a", quantity: 3000, part: 0.3 }]);
  });

  it("rights still in the pool get a row of their own, with no holder", () => {
    const row = capTableView(table, "fully_diluted").groups[1].rows.at(-1)!;
    expect(row).toMatchObject({ id: AVAILABLE_ROW_ID, holders: null, quantity: 500, shares: 500, part: 0.05, holdings: [] });
  });

  it("a right converted at an unknown ratio shows its quantity and no part", () => {
    const air = capTableView(table, "fully_diluted").groups[1].rows.find((r) => r.id === "AIR")!;
    expect(air).toMatchObject({ quantity: 1, shares: null, part: null });
    expect(air.holdings[0].part).toBeNull();
  });

  it("issued: share classes only, over issued shares", () => {
    const v = capTableView(table, "issued");
    expect(v.total).toBe(9000);
    expect(v.holders).toBe(3);
    expect(v.groups).toHaveLength(1);
    expect(v.groups[0].rows.map((r) => r.id)).toEqual(["ORD", "PREF"]);
    expect(v.groups[0].part).toBe(1);
  });

  it("an empty register has no group", () => {
    const v = capTableView({ ...table, classes: [], holdings: [], pools: [], issued_shares: 0, fully_diluted: 0, undetermined: [] }, "fully_diluted");
    expect(v).toEqual({ total: 0, holders: 0, groups: [] });
  });
});
