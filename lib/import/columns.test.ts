import { describe, expect, it } from "vitest";
import { computeTotals, guessMapping, isTotalRow, normalizeRow, parseDate, parseEquityType, parseNumber, type ImportField } from "./columns";

describe("guessMapping", () => {
  it("maps English and French headers", () => {
    const m = guessMapping(["Nom", "E-mail", "Nombre de BSPCE", "Date d'attribution", "Prix d'exercice", "Type", "Plan"]);
    expect(m.full_name).toBe(0);
    expect(m.email).toBe(1);
    expect(m.shares).toBe(2);
    expect(m.grant_date).toBe(3);
    expect(m.strike_price).toBe(4);
    expect(m.equity_type).toBe(5);
    expect(m.grant_reference).toBe(6);
  });
  it("prefers the vesting start column over a plain date for vesting, and leaves unknowns at -1", () => {
    const m = guessMapping(["Holder", "Email", "Shares", "Grant date", "Vesting start", "Comment"]);
    expect(m.grant_date).toBe(3);
    expect(m.vesting_start_date).toBe(4);
    expect(m.cliff_months).toBe(-1);
  });
});

describe("values", () => {
  it("reads numbers written the French or English way", () => {
    expect(parseNumber("1 200", { integer: true })).toBe(1200);
    expect(parseNumber("1,200", { integer: true })).toBe(1200);
    expect(parseNumber("1.200", { integer: true })).toBe(1200);
    expect(parseNumber("0,25")).toBe(0.25);
    expect(parseNumber("12,50 €")).toBe(12.5);
    expect(parseNumber("abc")).toBeNull();
  });
  it("reads ISO, day-first and Excel serial dates, and refuses impossible ones", () => {
    expect(parseDate("2025-03-01")).toBe("2025-03-01");
    expect(parseDate("15/09/2025")).toBe("2025-09-15");
    expect(parseDate(45717)).toBe("2025-03-01");
    expect(parseDate(new Date(Date.UTC(2025, 0, 2)))).toBe("2025-01-02");
    expect(parseDate("31/02/2025")).toBeNull();
  });
  it("recognizes equity types", () => {
    expect(parseEquityType("BSPCE 2025", null)).toBe("BSPCE");
    expect(parseEquityType("bsa", null)).toBe("BSA");
    expect(parseEquityType("Stock options", null)).toBe("SO");
    expect(parseEquityType("", "BSPCE")).toBe("BSPCE");
    expect(parseEquityType("RSU", null)).toBeNull();
  });
});

describe("rows and totals", () => {
  const row = (line: number, v: Partial<Record<ImportField, unknown>>) => normalizeRow(line, (f) => v[f], { equityType: "BSPCE" });
  it("lists the problems of a bad row", () => {
    const r = row(2, { email: "nope", shares: "-3" });
    expect(r.problems).toEqual(expect.arrayContaining(["email \"nope\" is not valid", "name missing", "shares must be a whole number above 0", "grant date missing or unreadable"]));
  });
  it("sums valid rows only and checks the declared total", () => {
    const rows = [
      row(2, { email: "alice@acme.test", full_name: "Alice Martin", shares: 1000, grant_date: "2025-01-01" }),
      row(3, { email: "bruno@acme.test", full_name: "Bruno Petit", shares: "200", grant_date: "2025-01-01", equity_type: "BSA" }),
      row(4, { email: "", full_name: "Nobody", shares: 5, grant_date: "2025-01-01" }),
    ];
    const t = computeTotals(rows, 1200);
    expect(t).toMatchObject({ rows: 3, valid: 2, shares: 1200, holders: 2, matches: true, byType: { BSPCE: 1000, BSA: 200, SO: 0 } });
    expect(computeTotals(rows, 1300).matches).toBe(false);
    expect(computeTotals(rows, null).matches).toBeNull();
  });
  it("spots a Total line", () => {
    expect(isTotalRow(["Total", "", 1200])).toBe(true);
    expect(isTotalRow(["Alice", "alice@acme.test", 1200])).toBe(false);
  });
});
