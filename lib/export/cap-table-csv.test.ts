import { describe, expect, it } from "vitest";
import type { DbAllocation } from "@/lib/database.types";
import { defaultCompanyFacts } from "@/lib/default-facts";
import { grantPosition } from "@/lib/allocations";
import { BOM, CAP_TABLE_COLUMNS, HOLDER_COLUMNS, capTableRows, csvCell, exportFilename, holderRows, rowsToCsv, toCsv } from "./cap-table-csv";

const NOW = new Date(Date.UTC(2026, 5, 1));
const facts = defaultCompanyFacts();

function grant(o: Partial<DbAllocation> = {}): DbAllocation {
  return {
    id: "g1",
    company_id: "c1",
    user_id: "u1",
    grant_date: "2023-01-01",
    vesting_start_date: "2023-01-01",
    signature_date: null,
    shares: 4800,
    equity_type: "BSPCE",
    strike_price: 1.5,
    subscription_price: 0,
    status: "signed",
    grant_reference: "BSPCE-1",
    cliff_months: 12,
    vesting_months: 48,
    vesting_yearly_pct: null,
    termination_date: null,
    cancelled_at: null,
    source_document: null,
    change_reason: null,
    verified_at: null,
    updated_by: null,
    created_at: "2023-01-02T00:00:00Z",
    updated_at: "2023-01-02T00:00:00Z",
    approved_by: null,
    changed_via: null,
    document_id: null,
    exercised_shares: 0,
    exercise_date: null,
    exercise_price: null,
    lapsed_shares: 0,
    lapsed_date: null,
    pending_exercise_shares: 0,
    pending_exercise_date: null,
    pending_exercise_note: null,
    ...o,
  } as DbAllocation;
}

const members = [
  { user_id: "u1", email: "ana@acme.test", full_name: "Ana Diaz", role: "holder" as const },
  { user_id: "u2", email: "bob@acme.test", full_name: "Bob Ray", role: "admin" as const },
  { user_id: "u3", email: "cy@acme.test", full_name: null, role: "holder" as const },
];

describe("csvCell: RFC 4180 and formula injection", () => {
  it("leaves plain values alone", () => {
    expect(csvCell("Ana")).toBe("Ana");
    expect(csvCell(1200)).toBe("1200");
    expect(csvCell(0.25)).toBe("0.25");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(Number.NaN)).toBe("");
  });
  it("quotes commas, quotes, line breaks and edge spaces, doubling inner quotes", () => {
    expect(csvCell("Diaz, Ana")).toBe('"Diaz, Ana"');
    expect(csvCell('Ana "AD" Diaz')).toBe('"Ana ""AD"" Diaz"');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell("a\r\nb")).toBe('"a\r\nb"');
    expect(csvCell(" padded ")).toBe('" padded "');
  });
  it("prefixes text that a spreadsheet would run as a formula", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    expect(csvCell("\r=1")).toBe("\"'\r=1\"");
  });
  it("does not touch negative numbers or text with = inside", () => {
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell("a=b")).toBe("a=b");
  });
});

describe("toCsv", () => {
  it("starts with a BOM, ends every line with CRLF", () => {
    const csv = toCsv(["A", "B"], [["x", 1], ["y,z", null]]);
    expect(csv.startsWith(BOM)).toBe(true);
    expect(csv.slice(1)).toBe('A,B\r\nx,1\r\n"y,z",\r\n');
  });
});

describe("exportFilename", () => {
  it("builds <short-name>-cap-table-YYYY-MM-DD.csv from a clean slug", () => {
    expect(exportFilename("acme", "cap_table", "2026-12-07")).toBe("acme-cap-table-2026-12-07.csv");
    expect(exportFilename("Société Générale!", "holders", "2026-12-07")).toBe("societe-generale-holders-2026-12-07.csv");
    expect(exportFilename('../../etc/"x"', "cap_table", "2026-12-07")).toBe("etc-x-cap-table-2026-12-07.csv");
    expect(exportFilename(null, "cap_table", "2026-12-07")).toBe("cap-table-2026-12-07.csv");
  });
});

describe("capTableRows: one row per active grant, admin table figures", () => {
  const grants = [
    grant(),
    grant({ id: "g2", user_id: "u2", equity_type: "BSA", subscription_price: 0.1, grant_reference: null, cliff_months: null, vesting_months: null, termination_date: "2025-01-01", lapsed_shares: 100 }),
    grant({ id: "g3", user_id: "u1", cancelled_at: "2024-01-01T00:00:00Z" }),
    grant({ id: "g4", user_id: "u1", grant_date: "2024-06-01", vesting_start_date: null, exercised_shares: 600, vesting_yearly_pct: [10, 20, 30, 40] }),
  ];
  const rows = capTableRows(grants, members, facts, NOW);

  it("skips cancelled grants and sorts by holder then grant date", () => {
    expect(rows.map((r) => r.email)).toEqual(["ana@acme.test", "ana@acme.test", "bob@acme.test"]);
    expect(rows.map((r) => r.grant_date)).toEqual(["2023-01-01", "2024-06-01", "2023-01-01"]);
  });

  it("uses grantPosition for vested, exercised, forfeited/lapsed and remaining", () => {
    for (const r of rows) {
      const g = grants.find((x) => x.grant_date === r.grant_date && members.find((m) => m.user_id === x.user_id)?.email === r.email && !x.cancelled_at)!;
      const p = grantPosition(g, facts, NOW);
      expect(r.vested_today).toBe(p.vested);
      expect(r.exercised).toBe(p.exercised);
      expect(r.forfeited_or_lapsed).toBe(p.forfeited + p.lapsed);
      expect(r.remaining).toBe(p.remaining);
    }
  });

  it("records the grant's own terms, never invented ones", () => {
    const bob = rows.find((r) => r.email === "bob@acme.test")!;
    expect(bob.cliff_months).toBeNull();
    expect(bob.vesting_months).toBeNull();
    expect(bob.subscription_price).toBe(0.1);
    expect(bob.departure_date).toBe("2025-01-01");
    expect(bob.grant_reference).toBe("");
    const ana2 = rows[1];
    expect(ana2.vesting_start).toBe("2024-06-01");
    expect(ana2.yearly_pct).toBe("10/20/30/40");
    expect(rows[0].subscription_price).toBeNull();
  });

  it("CSV has the requested columns in order", () => {
    const csv = rowsToCsv(CAP_TABLE_COLUMNS, rows);
    const header = csv.slice(1).split("\r\n")[0];
    expect(header).toBe(
      "Holder name,Email,Type,Grant reference,Shares,Grant date,Vesting start,Cliff months,Vesting months,Yearly %,Strike price,Subscription price (BSA),Vested today,Vesting,Exercised,Forfeited or lapsed,Remaining,Status,Departure date"
    );
    expect(csv.slice(1).trimEnd().split("\r\n")).toHaveLength(1 + rows.length);
  });

  it("a hostile holder name cannot become a formula", () => {
    const csv = rowsToCsv(CAP_TABLE_COLUMNS, capTableRows([grant()], [{ ...members[0], full_name: "=cmd|' /C calc'!A0" }], facts, NOW));
    expect(csv).toContain("'=cmd|' /C calc'!A0");
    expect(csv).not.toMatch(/(^|,)=cmd/m);
  });
});

describe("holderRows", () => {
  it("one row per member with the sums of their active grants", () => {
    const grants = [grant(), grant({ id: "g4", grant_date: "2024-06-01", shares: 1000 }), grant({ id: "g3", cancelled_at: "2024-01-01T00:00:00Z" })];
    const rows = holderRows(grants, members, facts, NOW);
    expect(rows.map((r) => r.email)).toEqual(["ana@acme.test", "bob@acme.test", "cy@acme.test"]);
    const ana = rows[0];
    const p1 = grantPosition(grants[0], facts, NOW);
    const p2 = grantPosition(grants[1], facts, NOW);
    expect(ana.active_grants).toBe(2);
    expect(ana.granted).toBe(5800);
    expect(ana.vested_today).toBe(p1.vested === null || p2.vested === null ? null : p1.vested + p2.vested);
    expect(ana.remaining).toBe(p1.remaining + p2.remaining);
    expect(rows[1].active_grants).toBe(0);
    expect(rows[1].role).toBe("admin");
    const header = rowsToCsv(HOLDER_COLUMNS, rows).slice(1).split("\r\n")[0];
    expect(header).toBe("Holder name,Email,Role,Active grants,Granted,Vested today,Exercised,Forfeited or lapsed,Remaining,Departure date,Departure status");
  });

  it("departure is set only when every active grant has a date", () => {
    const rows = holderRows([grant({ termination_date: "2025-03-01" })], members.slice(0, 1), facts, NOW);
    expect(rows[0].departure_date).toBe("2025-03-01");
    expect(rows[0].departure_status).toBe("left");
  });
});

describe("audit entry and Activity sentence for an export", async () => {
  const { exportAuditRow } = await import("./cap-table.server");
  const { describeChange } = await import("@/lib/activity");
  it("records who, which export, format and rows, and reads as a sentence", () => {
    const row = exportAuditRow({ kind: "cap_table", format: "csv", rows: 12, asOf: "2026-12-07" }, "admin:alice@acme.test", "admin-ui");
    expect(row).toMatchObject({ actor: "admin:alice@acme.test", action: "EXPORT", entity: "exports", entity_id: "cap_table", via: "admin-ui" });
    expect(row.reason).toBe("Exported the cap table (CSV, 12 rows)");
    const sentence = describeChange({ id: 1, created_at: "2026-12-07T10:00:00Z", approved_by: null, ...row }, {});
    expect(sentence).toBe("exported the cap table (CSV, 12 rows)");
    const holders = exportAuditRow({ kind: "holders", format: "json", rows: 3, asOf: "2026-12-07" }, "agent:bot", "api");
    expect(describeChange({ id: 2, created_at: "2026-12-07T10:00:00Z", approved_by: null, ...holders }, {})).toBe(
      "exported the holders summary (JSON, 3 rows)"
    );
  });
});
