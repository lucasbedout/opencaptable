import { describe, expect, it } from "vitest";
import { computeTotals, createLabel, draftOutcome, guessMapping, isTotalRow, normalizeRow, parseDate, parseEquityType, parseNumber, parseVestingSchedule, type ImportField } from "./columns";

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

describe("parseVestingSchedule", () => {
  it("reads the usual ways to write a yearly table", () => {
    for (const v of ["10/20/30/40", "10,20,30,40", "10%-20%-30%-40%", "10 - 20 - 30 - 40", "10; 20; 30; 40", "10 20 30 40", [10, 20, 30, 40]])
      expect(parseVestingSchedule(v, 48)).toEqual({ value: [10, 20, 30, 40] });
    expect(parseVestingSchedule("12,5/37,5/50", 36)).toEqual({ value: [12.5, 37.5, 50] });
  });
  it("names: back-loaded and linear", () => {
    expect(parseVestingSchedule("Back-loaded", null)).toEqual({ value: [10, 20, 30, 40] });
    expect(parseVestingSchedule("backloaded", 48)).toEqual({ value: [10, 20, 30, 40] });
    expect(parseVestingSchedule("linear", 24)).toEqual({ value: [] });
    expect(parseVestingSchedule([], 24)).toEqual({ value: [] });
    expect(parseVestingSchedule("back-loaded", 36).problem).toMatch(/48 months/);
  });
  it("empty means the company default; nonsense and bad sums are problems", () => {
    expect(parseVestingSchedule("", 48)).toEqual({ value: null });
    expect(parseVestingSchedule(null, 48)).toEqual({ value: null });
    expect(parseVestingSchedule("soon", 48).problem).toMatch(/unreadable/);
    expect(parseVestingSchedule("10/20/30", 36).problem).toMatch(/adds up to 60%/);
  });
  it("is guessed from its header and carried on the row", () => {
    const m = guessMapping(["Name", "Email", "Shares", "Grant date", "Vesting schedule"]);
    expect(m.vesting_schedule).toBe(4);
    const r = normalizeRow(2, (f) => ({ email: "a@b.co", full_name: "A", shares: 3000, equity_type: "BSPCE", grant_date: "2025-01-01", vesting_schedule: "10/20/30/40" } as Record<string, unknown>)[f as string], { equityType: null });
    expect(r.yearly_percentages).toEqual([10, 20, 30, 40]);
    expect(r.problems).toEqual([]);
  });
});

describe("preview and result copy (QA #3, #18)", () => {
  it("the create button says how many rows are left out", () => {
    expect(createLabel({ valid: 9, rows: 9 })).toBe("Create 9 drafts");
    expect(createLabel({ valid: 8, rows: 9 })).toBe("Create 8 drafts (1 row with problems left out)");
    expect(createLabel({ valid: 1, rows: 3 })).toBe("Create 1 draft (2 rows with problems left out)");
    expect(createLabel(undefined)).toBe("Create 0 drafts");
    expect(createLabel({ valid: 0, rows: 3, alreadyDrafted: 3 })).toBe("Create 0 drafts (3 already drafted)");
    expect(createLabel({ valid: 1, rows: 4, alreadyDrafted: 2 })).toBe("Create 1 draft (2 already drafted, 1 row with problems left out)");
  });
  it("the result says N of M created and why the rest failed", () => {
    expect(draftOutcome({ drafted: [1, 2], skipped: [] })).toBe("2 of 2 rows created as drafts in the approval inbox, linked to your file.");
    expect(draftOutcome({ drafted: Array(8).fill(0), skipped: [{ line: 9, problems: ["vesting terms: bad"] }] })).toBe(
      "8 of 9 rows created as drafts in the approval inbox, linked to your file. 1 failed: line 9: vesting terms: bad."
    );
  });
  it("totals report the figure they were checked against", () => {
    const rows = [normalizeRow(2, (f) => ({ email: "a@b.co", full_name: "A", shares: 10, equity_type: "SO", grant_date: "2025-01-01" } as Record<string, unknown>)[f as string], { equityType: null })];
    expect(computeTotals(rows, 12)).toMatchObject({ target: 12, matches: false });
    expect(computeTotals(rows, 12, 10)).toMatchObject({ target: 10, matches: true });
    expect(computeTotals(rows, null)).toMatchObject({ target: null, matches: null });
  });
});
