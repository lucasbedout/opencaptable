import { describe, expect, it } from "vitest";
import type { LedgerClass, LedgerData, LedgerLine, LedgerOperation } from "./ledger";
import { planDetail, planRows } from "./plans";

// Fictional register: one BSPCE plan and one stock option plan.
const AO = "ao";
const BSPCE = "bspce";
const SO = "so";
const P1 = "pool-bspce";
const P2 = "pool-so";
const cls = (id: string, kind: LedgerClass["kind"], extra: Partial<LedgerClass> = {}): LedgerClass => ({
  id, code: id.toUpperCase(), name: `${id} (fictional)`, kind, category: kind === "ordinary_share" ? "share" : "right", nominal_value: 0.01, currency: "EUR",
  underlying_class_id: null, exercise_ratio_numerator: null, exercise_ratio_denominator: null, characteristics: null, created_on: "2020-01-01", retired_on: null, ...extra,
});
const op = (id: string, n: number, kind: LedgerOperation["kind"], date: string): LedgerOperation => ({
  id, operation_number: n, kind, status: "posted", effective_date: date, posted_at: date, security_class_id: null, ratio_numerator: null, ratio_denominator: null, rounding: null, nominal_value_after: null, corrects_operation_id: null,
});
const line = (id: string, operation: string, account: string, quantity: number, effect: LedgerLine["pool_effect"], pool = P1, klass = BSPCE): LedgerLine => ({
  id, operation_id: operation, line_no: 1, account_id: account, security_class_id: klass, quantity, pool_id: pool, pool_effect: effect,
});

const ledger: LedgerData = {
  classes: [
    cls(AO, "ordinary_share"),
    cls(BSPCE, "bspce", { underlying_class_id: AO, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, exercise_price: 12.5 }),
    cls(SO, "stock_option", { underlying_class_id: AO, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1 }),
  ],
  operations: [op("o1", 1, "issuance", "2024-01-15"), op("o2", 2, "issuance", "2024-06-01"), op("o3", 3, "cancellation", "2025-03-01"), op("o4", 4, "issuance", "2027-01-01")],
  lines: [
    line("g1", "o1", "ada", 4800, "grant"),
    line("g2", "o1", "bob", 1200, "grant"),
    line("g3", "o2", "ada", 480, "grant"),
    line("r1", "o3", "bob", -1200, "return"),
    line("g4", "o4", "cy", 100, "grant"), // after today: not counted yet
  ],
  pools: [
    { id: P1, name: "BSPCE plan (fictional)", security_class_id: BSPCE },
    { id: P2, name: "US option plan (fictional)", security_class_id: SO },
  ],
  authorizations: [
    { pool_id: P1, quantity: 8000, authorized_on: "2024-01-01" },
    { pool_id: P2, quantity: 20000, authorized_on: "2025-06-01" },
  ],
};
const today = "2026-01-20";
const accounts = [
  { id: "ada", account_number: 1, display_name: "Ada (fictional)" },
  { id: "bob", account_number: 2, display_name: "Bob (fictional)" },
];
const vesting = [
  { line_id: "g1", vesting_start_date: "2024-01-15", cliff_months: 12, total_months: 48 },
  { line_id: "g2", vesting_start_date: "2024-01-15", cliff_months: 12, total_months: 48 },
];
const documents = [
  { id: "d1", title: "Grant contract Ada (fictional)", date: "2024-01-16T10:00:00Z" },
  { id: "d2", title: "Subscription form Ada (fictional)", date: "2024-02-01T10:00:00Z" },
  { id: "d3", title: "Board decision (fictional)", date: "2024-01-10T10:00:00Z" },
];

describe("planRows", () => {
  it("lists every pool with its instrument and where the rights went, the largest authorization first", () => {
    expect(planRows(ledger, today)).toEqual([
      { id: P2, name: "US option plan (fictional)", kind: "stock_option", authorizedOn: "2025-06-01", authorized: 20000, granted: 0, exercised: 0, cancelled: 0, outstanding: 0, holders: 0, available: 20000, expired: 0, exercisePrice: null },
      { id: P1, name: "BSPCE plan (fictional)", kind: "bspce", authorizedOn: "2024-01-01", authorized: 8000, granted: 6480, exercised: 0, cancelled: 1200, outstanding: 5280, holders: 1, available: 2720, expired: 0, exercisePrice: 12.5 },
    ]);
  });

  it("is empty for a register without a pool", () => {
    expect(planRows({ ...ledger, pools: [], authorizations: [] }, today)).toEqual([]);
  });
});

describe("planDetail", () => {
  const detail = planDetail({
    ledger, poolId: P1, today, accounts, vesting, documents,
    accountDocuments: [
      { account_id: "ada", document_id: "d1" },
      { account_id: "ada", document_id: "d2" },
      { account_id: "ada", document_id: "d2" }, // linked twice: listed once
      { account_id: "ada", document_id: "archived" }, // not among the documents that can be shown
      { account_id: "zed", document_id: "d3" }, // another holder, not in this plan
    ],
    operationDocuments: [
      { operation_id: "o1", document_id: "d3" },
      { operation_id: "other", document_id: "d1" },
    ],
  })!;

  it("puts holders with rights first, each with their movements in date order", () => {
    expect(detail.plan).toMatchObject({ id: P1, outstanding: 5280, holders: 1 });
    expect(detail.className).toBe("bspce (fictional)");
    expect(detail.holders.map((h) => [h.name, h.accountNumber, h.granted, h.held])).toEqual([
      ["Ada (fictional)", 1, 5280, 5280],
      ["Bob (fictional)", 2, 1200, 0],
    ]);
    expect(detail.holders[1].movements).toEqual([
      { date: "2024-01-15", operationNumber: 1, kind: "grant", quantity: 1200, vesting: { start: "2024-01-15", cliffMonths: 12, totalMonths: 48, end: null } },
      { date: "2025-03-01", operationNumber: 3, kind: "return", quantity: -1200, vesting: null },
    ]);
    expect(detail.holders.some((h) => h.accountId === "cy")).toBe(false); // granted after today
  });

  it("gives vested only when every grant of the holder has terms, and never above what they hold", () => {
    // Ada's second grant has no terms: unknown. Bob vested 24 months of 48 but holds nothing.
    expect(detail.holders[0].vested).toBeNull();
    expect(detail.holders[1].vested).toBe(0);
    const withTerms = planDetail({ ledger, poolId: P1, today, accounts, vesting: [...vesting, { line_id: "g3", vesting_start_date: "2024-06-01", cliff_months: 0, total_months: 48, vesting_end_date: "2024-12-15" }], documents: [], accountDocuments: [], operationDocuments: [] })!;
    // g1: 24 full months of 48. g3: stopped on 2024-12-15, 6 months of 48.
    expect(withTerms.holders[0].vested).toBe(2400 + 60);
    expect(withTerms.holders[0].movements[1].vesting).toMatchObject({ end: "2024-12-15" });
  });

  it("lists a holder's account documents once, newest first, and the plan's operation evidence", () => {
    expect(detail.holders[0].documents.map((d) => d.id)).toEqual(["d2", "d1"]);
    expect(detail.holders[1].documents).toEqual([]);
    expect(detail.documents.map((d) => d.id)).toEqual(["d3"]);
  });

  it("is null for a pool the register does not have", () => {
    expect(planDetail({ ledger, poolId: "nope", today, accounts, vesting, documents, accountDocuments: [], operationDocuments: [] })).toBeNull();
  });
});
