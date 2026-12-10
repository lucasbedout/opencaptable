// The cap table read by class: one row per class with its holders, shares before rights, and
// each line's part of the total. Pure: it only rearranges a CapTable the server already computed.
import type { CapTable } from "./ledger";

export type CapBasis = "fully_diluted" | "issued";

export interface CapHolding {
  account_id: string;
  quantity: number;
  /** Part of the total, 0 to 1; null when the class's share count is only known at conversion. */
  part: number | null;
}

export interface CapRow {
  id: string;
  name: string;
  code: string;
  category: "share" | "right";
  retired: boolean;
  /** Null on the row of rights nobody holds yet (still available in pools). */
  holders: number | null;
  quantity: number;
  /** As shares; null when only known at conversion (left out of the total). */
  shares: number | null;
  part: number | null;
  holdings: CapHolding[];
}

export interface CapGroup {
  category: "share" | "right";
  rows: CapRow[];
  shares: number;
  part: number;
}

export interface CapView {
  total: number;
  holders: number;
  groups: CapGroup[];
}

export const AVAILABLE_ROW_ID = "available";

export function capTableView(table: CapTable, basis: CapBasis): CapView {
  const total = basis === "issued" ? table.issued_shares : table.fully_diluted;
  const part = (shares: number | null) => (shares === null || total === 0 ? null : shares / total);
  const classes = table.classes.filter((c) => c.quantity !== 0 && (basis === "fully_diluted" || c.category === "share"));
  const rows: CapRow[] = classes.map((c) => ({
    id: c.security_class_id,
    name: c.name,
    code: c.code,
    category: c.category,
    retired: c.retired,
    holders: c.holders,
    quantity: c.quantity,
    shares: c.as_shares,
    part: part(c.as_shares),
    holdings: table.holdings
      .filter((h) => h.security_class_id === c.security_class_id && h.quantity !== 0)
      .sort((a, b) => b.quantity - a.quantity)
      .map((h) => ({ account_id: h.account_id, quantity: h.quantity, part: part(c.as_shares === null ? null : (c.as_shares * h.quantity) / c.quantity) })),
  }));

  if (basis === "fully_diluted") {
    // Rights still available in pools count in fully diluted: what the classes do not explain.
    const held = rows.reduce((s, r) => s + (r.shares ?? 0), 0);
    const shares = table.fully_diluted - held;
    if (shares > 0) {
      const counted = new Set(table.classes.filter((c) => c.as_shares !== null).map((c) => c.security_class_id));
      const quantity = table.pools.filter((p) => counted.has(p.security_class_id)).reduce((s, p) => s + p.available, 0);
      rows.push({ id: AVAILABLE_ROW_ID, name: "Available to grant", code: "", category: "right", retired: false, holders: null, quantity, shares, part: part(shares), holdings: [] });
    }
  }

  const shown = new Set(classes.map((c) => c.security_class_id));
  const holders = new Set(table.holdings.filter((h) => h.quantity !== 0 && shown.has(h.security_class_id)).map((h) => h.account_id)).size;
  const groups = (["share", "right"] as const)
    .map((category) => {
      const own = rows.filter((r) => r.category === category);
      const shares = own.reduce((s, r) => s + (r.shares ?? 0), 0);
      return { category, rows: own, shares, part: total === 0 ? 0 : shares / total };
    })
    .filter((g) => g.rows.length > 0);
  return { total, holders, groups };
}
