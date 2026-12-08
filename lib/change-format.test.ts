import { describe, expect, it } from "vitest";
import { collectRefIds, formatChange, formatValue, type ChangeRefs, type ValueFormat } from "./change-format";

// Fictitious data only (Acme SAS).
const U = "22222222-2222-4222-8222-222222222222";
const G = "11111111-1111-4111-8111-111111111111";
const D = "33333333-3333-4333-8333-333333333333";
const F = "44444444-4444-4444-8444-444444444444";
const refs: ChangeRefs = {
  people: { [U]: "Alice Martin" },
  grants: { [G]: "Alice Martin: 4,800 BSPCE" },
  documents: { [D]: "Grant letter Alice" },
  facts: { [F]: "Price per share, effective Mar 1, 2026" },
};
const fmt: ValueFormat = {
  money: (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: "EUR", maximumFractionDigits: 4 }).format(n),
  num: (n) => new Intl.NumberFormat("en-US").format(n),
  date: (d) => d.slice(0, 10),
};

const allText = (rows: { label: string; before: string | null; after: string | null }[]) =>
  rows.map((r) => `${r.label}|${r.before}|${r.after}`).join("\n");

describe("formatValue", () => {
  it("names instead of ids, separators, currency", () => {
    expect(formatValue("user_id", U, refs, fmt)).toBe("Alice Martin");
    expect(formatValue("allocation_id", G, refs, fmt)).toBe("Alice Martin: 4,800 BSPCE");
    expect(formatValue("document_id", D, refs, fmt)).toBe("Grant letter Alice");
    expect(formatValue("shares", 1000000, refs, fmt)).toBe("1,000,000");
    expect(formatValue("strike_price", 2.5, refs, fmt)).toBe("€2.50");
    expect(formatValue("vesting_yearly_pct", [25, 25, 25, 25], refs, fmt)).toBe("25 / 25 / 25 / 25%");
    expect(formatValue("cliff_months", 12, refs, fmt)).toBe("12 months");
    expect(formatValue("termination_date", null, refs, fmt)).toBe("none");
    // An id nobody resolved never shows as a full UUID.
    expect(formatValue("user_id", "99999999-9999-4999-8999-999999999999", refs, fmt)).toBe("unknown person #99999999");
  });
});

describe("formatChange", () => {
  it("set_company_fact: money and strike tiers as a table", () => {
    const out = formatChange(
      {
        tool: "set_company_fact",
        args: { key: "valuation", value: 2500000 },
        preview: { before: { value: 1000000, effective_date: "2025-01-01" }, after: { value: 2500000, effective_date: "2026-03-01" } },
      },
      refs,
      fmt
    );
    expect(out.rows[0]).toEqual({ label: "Valuation", before: "€1,000,000.00", after: "€2,500,000.00", changed: true });
    expect(out.rows[1]).toMatchObject({ label: "Effective date", before: "2025-01-01", after: "2026-03-01" });

    const tiers = [
      { beforeDate: "2025-06-01", strikePrice: 1.5, roundName: "Seed" },
      { beforeDate: null, strikePrice: 2.5, roundName: "Series A" },
    ];
    const t = formatChange({ tool: "set_company_fact", args: { key: "strike_tiers" }, preview: { before: null, after: { value: tiers, effective_date: "2026-03-01" } } }, refs, fmt);
    expect(t.tiers).toEqual({ before: null, after: tiers });
    expect(t.rows[0]).toMatchObject({ label: "Strike tiers", before: "not recorded", after: "2 tiers (table below)" });
  });

  it("import_grant: holder and grant fields, no raw JSON", () => {
    const out = formatChange(
      {
        tool: "import_grant",
        preview: {
          before: null,
          after: {
            holder: { email: "alice@acme.test", full_name: "Alice Martin", new: true },
            grant: { shares: 1000000, equity_type: "BSPCE", grant_date: "2026-03-01", strike_price: 2.5, updated_by: "agent:x", change_reason: "r", document_id: D },
          },
        },
      },
      refs,
      fmt
    );
    const text = allText(out.rows);
    expect(text).toContain("Holder|null|Alice Martin <alice@acme.test> (new holder)");
    expect(text).toContain("Shares|null|1,000,000");
    expect(text).toContain("Strike price|null|€2.50");
    expect(text).toContain("Document|null|Grant letter Alice");
    expect(text).not.toContain("updated_by");
    expect(text).not.toContain("{");
  });

  it("link_document: document title and target name", () => {
    const out = formatChange({ tool: "link_document", preview: { before: null, after: { document_id: D, profile_id: U } } }, refs, fmt);
    expect(out.rows).toEqual([
      { label: "Document", before: null, after: "Grant letter Alice", changed: true },
      { label: "Linked to", before: null, after: "Alice Martin", changed: true },
    ]);
  });

  it("set_termination: date, leaver type and effect on unvested, per grant", () => {
    const out = formatChange(
      {
        tool: "set_termination",
        args: { termination_date: "2025-07-01" },
        preview: { before: [{ id: G, termination_date: null }], after: [{ id: G, termination_date: "2025-07-01" }] },
        impact: [
          { grantId: G, shares: 4800, terminationBefore: null, terminationAfter: "2025-07-01", vestedAtTermination: 1800, forfeited: 3000, forfeitedBefore: 0, vestingRecorded: true },
        ],
      },
      refs,
      fmt
    );
    const text = allText(out.rows);
    expect(text).toContain("Departure date|none|2025-07-01");
    expect(text).toContain("Leaver type|not recorded|not recorded");
    expect(text).toContain("Alice Martin: 4,800 BSPCE: unvested forfeited|0|3,000 of 4,800");
    expect(text).toContain("Alice Martin: 4,800 BSPCE: vested at departure|null|1,800");
    expect(text).toContain("Total unvested forfeited (back to the pool)|0|3,000");
  });

  it("set_termination on a grant without recorded vesting: forfeiture cannot be computed", () => {
    const out = formatChange(
      {
        tool: "set_termination",
        args: { termination_date: "2025-07-01" },
        preview: {},
        impact: [
          { grantId: G, shares: 4800, terminationBefore: null, terminationAfter: "2025-07-01", vestedAtTermination: null, forfeited: null, forfeitedBefore: 0, vestingRecorded: false },
        ],
      },
      refs,
      fmt
    );
    const text = allText(out.rows);
    expect(text).toContain("Alice Martin: 4,800 BSPCE: unvested forfeited|0|cannot be computed: vesting not recorded");
    expect(text).toContain("Alice Martin: 4,800 BSPCE: vested at departure|null|cannot be computed: vesting not recorded");
    expect(text).toContain("Total unvested forfeited (back to the pool)|0|cannot be computed: vesting not recorded");
  });

  it("set_termination without impact still shows Before / After per grant", () => {
    const out = formatChange(
      { tool: "set_termination", args: { termination_date: "2025-07-01" }, preview: { before: [{ id: G, termination_date: null }] } },
      refs,
      fmt
    );
    expect(allText(out.rows)).toContain("Alice Martin: 4,800 BSPCE: departure date|none|2025-07-01");
  });

  it("generic update: field by field with labels", () => {
    const out = formatChange(
      { tool: "update_grant", preview: { before: { shares: 1000, grant_date: "2025-01-01" }, after: { shares: 1200, grant_date: "2025-01-01" } } },
      refs,
      fmt
    );
    expect(out.rows).toEqual([
      { label: "Shares", before: "1,000", after: "1,200", changed: true },
      { label: "Grant date", before: "2025-01-01", after: "2025-01-01", changed: false },
    ]);
  });
});

describe("collectRefIds", () => {
  it("finds every id a change mentions, by kind", () => {
    const ids = collectRefIds([
      { tool: "create_grant", preview: { after: { user_id: U, document_id: D } } },
      { tool: "set_termination", preview: { before: [{ id: G, termination_date: null }] } },
      { tool: "link_document", preview: { after: { document_id: D, company_fact_id: F } } },
      { tool: "update_grant", target_entity: "allocations", target_id: G, preview: {} },
      { tool: "x", preview: { after: { user_id: "not-a-uuid" } } },
    ]);
    expect(ids).toEqual({ people: [U], grants: [G], documents: [D], facts: [F], other: [] });
  });
});
