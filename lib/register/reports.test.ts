import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { pdfText } from "@/lib/import/pdf.server";
import { pdfSafe, reportToPdf, reportToXlsx } from "./export.server";
import type { LedgerData, LedgerOperation } from "./ledger";
import { accountStatement, capTableReport, frDate, identity, movementsRegister, type ReportAccount, type ReportInput } from "./reports";

// Fictional company, holders and documents only.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const AO = "c0000000-0000-4000-8000-000000000001";
const P2 = "c0000000-0000-4000-8000-000000000002";
const AIR = "c0000000-0000-4000-8000-000000000003";
const BSPCE = "c0000000-0000-4000-8000-000000000004";
const POOL = "d0000000-0000-4000-8000-000000000001";
const SHA = "ab".repeat(32);

const cls = (id: string, code: string, kind: LedgerData["classes"][number]["kind"], extra: Partial<LedgerData["classes"][number]> = {}) => ({
  id, code, name: `Classe ${code}`, kind, category: ["ordinary_share", "preference_share", "absa_share"].includes(kind) ? ("share" as const) : ("right" as const),
  nominal_value: null, currency: "EUR", underlying_class_id: null, exercise_ratio_numerator: null, exercise_ratio_denominator: null,
  characteristics: null, created_on: "2024-01-01", retired_on: null, ...extra,
});
const op = (n: number, kind: LedgerOperation["kind"], date: string, extra: Partial<LedgerOperation> = {}): LedgerOperation => ({
  id: `op${n}`, operation_number: n, kind, status: "posted", effective_date: date, posted_at: `${date}T10:00:00Z`, security_class_id: null,
  ratio_numerator: null, ratio_denominator: null, rounding: null, nominal_value_after: null, corrects_operation_id: null, ...extra,
});
const line = (opId: string, no: number, account: string, c: string, quantity: number) => ({ operation_id: opId, line_no: no, account_id: account, security_class_id: c, quantity, pool_id: null, pool_effect: null });

const accounts: ReportAccount[] = [
  { id: A, account_number: 1, kind: "individual", display_name: "Ana Fictive", first_name: "Ana", last_name: "Fictive", birth_date: "1990-05-04", birth_place: "Exempleville", nationality: "française", legal_name: null, legal_form: null, registration_number: null, representative: null, address: "1 rue de l'Exemple, 75000 Paris" },
  { id: B, account_number: 2, kind: "legal_entity", display_name: "Fonds Imaginaire", first_name: null, last_name: null, birth_date: null, birth_place: null, nationality: null, legal_name: "Fonds Imaginaire", legal_form: "SAS", registration_number: "000 000 000 RCS Paris", representative: "Bea Exemple", address: "2 avenue Fictive, 69000 Lyon" },
];

function input(): ReportInput {
  const ledger: LedgerData = {
    classes: [
      cls(AO, "AO", "ordinary_share", { nominal_value: 1 }),
      cls(P2, "P2", "preference_share", { nominal_value: 1, characteristics: "droit de vote double" }),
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
  return {
    company: { name: "Exemple SAS" },
    generated_at: "2025-01-02T09:30:00.000Z",
    generated_by: "admin@example.test",
    ledger,
    accounts,
    classes: ledger.classes.map((c) => ({ id: c.id, code: c.code, name: c.name, kind: c.kind, category: c.category, nominal_value: c.nominal_value, currency: c.currency, characteristics: c.characteristics, created_on: c.created_on, retired_on: c.retired_on })),
    operations: ledger.operations.map((o) => ({
      ...o,
      description: o.operation_number === 1 ? "Souscription au capital" : null,
      unit_price: o.operation_number === 1 ? 1 : null,
      source_document: o.operation_number === 1 ? "PV AGE 2024-02-01" : null,
      evidence_document_id: null,
      approved_by: "admin@example.test",
    })),
    evidence: [{ entity: "operation", entity_id: "op1", role: "signed_original", title: "Bulletin de souscription", sha256: SHA, signed_on: "2024-02-01", signers: "Ana Fictive", signature_method: "electronic_advanced" }],
    documents: [],
  };
}

describe("identity", () => {
  it("gives an individual's birth and domicile and an entity's form, registration and seat", () => {
    expect(identity(accounts[0])).toContain("Ana");
    expect(identity(accounts[0])).toContain("1 rue de l'Exemple");
    expect(identity(accounts[0])).toContain("04/05/1990");
    const e = identity(accounts[1]);
    for (const part of ["Fonds Imaginaire", "SAS", "000 000 000 RCS Paris", "2 avenue Fictive"]) expect(e).toContain(part);
  });
  it("formats dates the French way", () => expect(frDate("2024-04-01")).toBe("01/04/2024"));
});

describe("movementsRegister", () => {
  const r = movementsRegister(input());
  const rows = r.tables[0].rows;
  it("has one row per line, in register order, numbered as posted", () => {
    expect(rows.map((x) => [x[0], x[1]])).toEqual([[1, 1], [2, 1], [3, 1], [4, 1], [4, 2]]);
  });
  it("keeps the nominal value as it was on each operation's date", () => {
    // column 10: nominal; op 1 at 1, the split's own line already at 0.5
    expect(rows[0][10]).toBe(1);
    expect(rows[2][10]).toBe(0.5);
    // rights carry no nominal
    expect(rows[1][10]).toBeNull();
  });
  it("records direction, quantity, parity, evidence and approver", () => {
    expect(rows[3][7]).toBe("Débit");
    expect(rows[3][8]).toBe(1);
    expect(rows[4][7]).toBe("Crédit");
    expect(rows[4][8]).toBe(30);
    expect(rows[2][11]).toBe("2:1");
    expect(String(rows[0][14])).toContain("PV AGE 2024-02-01");
    expect(String(rows[0][14])).toContain("original signé : Bulletin de souscription");
    expect(String(rows[0][14])).toContain(`sha256 ${SHA.slice(0, 16)}`);
    expect(rows[0][15]).toBe("admin@example.test");
    expect(String(rows[4][9])).toContain("droit de vote double");
  });
  it("filters by effective date", () => {
    const part = movementsRegister(input(), { from: "2024-03-01", to: "2024-04-30" });
    expect(part.tables[0].rows.map((x) => x[0])).toEqual([2, 3]);
  });
});

describe("capTableReport: acceptance figures", () => {
  it("shows 200 ordinary, 30 second class, 230 issued, 250 fully diluted and the capital", () => {
    const r = capTableReport(input(), { asOf: "2024-12-31" });
    expect(r.meta.join(" ")).toContain("Titres émis : 230");
    expect(r.meta.join(" ")).toContain("totalement dilué : 250");
    // 200 x 0.5 + 30 x 1
    expect(r.meta.join(" ")).toContain("capital social : 130");
    const classes = r.tables[1].rows;
    expect(classes.find((c) => c[0] === "AO")![3]).toBe(200);
    expect(classes.find((c) => c[0] === "P2")![3]).toBe(30);
    const pool = r.tables[2].rows[0];
    expect(pool[2]).toBe(20); // authorized
    expect(pool[8]).toBe(0); // lapsed (expired authorizations)
    expect(pool[9]).toBe(20); // available
  });
  it("shows the holders before the split", () => {
    const r = capTableReport(input(), { before: "op3" });
    expect(r.tables[0].rows.find((h) => h[0] === 1)![3]).toBe(100);
    expect(r.meta.join(" ")).toContain("Titres émis : 100");
  });
});

describe("accountStatement", () => {
  it("runs a balance per class and lists only this account", () => {
    const r = accountStatement(input(), B, "2024-12-31");
    expect(r.tables[0].rows.map((x) => [x[0], x[4], x[5], x[6], x[7]])).toEqual([
      [2, "AIR", null, 1, 1],
      [4, "AIR", 1, null, 0],
      [4, "P2", null, 30, 30],
    ]);
    expect(r.tables[1].rows.map((x) => [x[0], x[2]])).toEqual([["P2", 30]]);
    expect(JSON.stringify(r)).not.toContain("Ana");
    expect(r.name).toBe("releve-compte-2-2024-12-31");
  });
  it("stops at the date", () => {
    const r = accountStatement(input(), A, "2024-03-31");
    expect(r.tables[1].rows.map((x) => x[2])).toEqual([100]);
  });
});

describe("exports", () => {
  it("writes the same rows to Excel", async () => {
    const r = movementsRegister(input());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await reportToXlsx(r)) as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    let header = 0;
    ws.eachRow((row) => {
      if (row.getCell(1).value === "N° d'ordre") header = row.number;
    });
    expect(header).toBeGreaterThan(0);
    const data = [1, 2, 3, 4, 5].map((k) => ws.getRow(header + k)).map((r) => [r.getCell(1).value, r.getCell(2).value, r.getCell(9).value]);
    expect(data).toEqual([[1, 1, 100], [2, 1, 1], [3, 1, 100], [4, 1, 1], [4, 2, 30]]);
    expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: header });
  });
  it("writes a PDF whose text carries the numbers, identities and hashes", async () => {
    const { text: raw, pages } = await pdfText(await reportToPdf(movementsRegister(input())));
    // Cells wrap at word boundaries: join the lines back before searching.
    const text = raw.replace(/\s+/g, " ");
    expect(pages).toBeGreaterThanOrEqual(1);
    for (const d of ["01/02/2024", "01/03/2024", "01/04/2024", "01/05/2024"]) expect(text).toContain(d);
    for (const s of ["Registre des mouvements de titres", "Exemple SAS", "Fonds Imaginaire", "000 000 000 RCS Paris", SHA.slice(0, 16), "page 1 / "]) expect(text).toContain(s);
  });
  it("paginates long registers and repeats the header", async () => {
    const big = input();
    for (let i = 5; i < 400; i++) {
      big.ledger.operations.push(op(i, "issuance", "2024-06-01"));
      big.ledger.lines.push(line(`op${i}`, 1, A, AO, 1));
      big.operations.push({ ...big.ledger.operations.at(-1)!, description: null, unit_price: null, source_document: null, evidence_document_id: null, approved_by: "admin@example.test" });
    }
    const { text, pages } = await pdfText(await reportToPdf(movementsRegister(big)));
    expect(pages).toBeGreaterThan(3);
    // A short header label that never appears in the rows: once per page.
    expect(text.split(/\bSens\b/).length - 1).toBe(pages);
    // Renders and re-reads a 400-row PDF: CPU-bound, over the 5 s default under a full parallel run.
  }, 20_000);
  it("keeps WinAnsi characters and replaces the rest visibly", () => {
    expect(pdfSafe("Société – 1 000 €")).toBe("Société – 1 000 €");
    expect(pdfSafe("Zoë 李")).toBe("Zoë ?");
  });
});
