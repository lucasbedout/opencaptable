import { describe, expect, it } from "vitest";
import { readWorkbook } from "./workbook.server";
import { stageSheets } from "./stage";
import { buildPlan, validResolution, type ExistingRegister, type Resolution } from "./plan";
import { classifyMovement, parseRatio } from "./normalize";
import { guessRole, guessColumns } from "./layout";
import { syntheticWorkbook, type SyntheticOptions } from "./synthetic-workbook";

const empty = (): ExistingRegister => ({
  accounts: [],
  classes: [],
  pools: [],
  authorization_sources: [],
  operation_sources: [],
  ledger: { classes: [], operations: [], lines: [], pools: [], authorizations: [] },
});

async function plan(o: SyntheticOptions = {}, resolutions: Record<string, Resolution> = {}, existing = empty()) {
  const sheets = await readWorkbook("synthetic.xlsx", await syntheticWorkbook(o));
  const staged = stageSheets(0, sheets);
  return { staged, plan: buildPlan({ source: "equify", files: ["synthetic.xlsx"], rows: staged.rows, resolutions, existing }) };
}

describe("layout and cells", () => {
  it("finds each sheet's role and columns from the assumed headers", async () => {
    const { staged } = await plan();
    expect(Object.fromEntries(staged.sheets.map((s) => [s.name, s.mapping.role]))).toEqual({
      Actionnaires: "accounts",
      Titres: "classes",
      Plans: "pools",
      Mouvements: "movements",
      "Table de capitalisation": "cap_table",
    });
    expect(staged.sheets.every((s) => s.missing.length === 0)).toBe(true);
    // The title line above the header is skipped, and row numbers are the sheet's own.
    const holders = staged.sheets.find((s) => s.name === "Actionnaires")!;
    expect(holders.header_row).toBe(3);
    expect(staged.rows.filter((r) => r.role === "accounts").map((r) => r.row)).toEqual([4, 5]);
  });
  it("matches headers exactly, never by substring", () => {
    expect(guessColumns("movements", ["Date de valeur estimée", "Quantité"])).toEqual({ quantity: 1 });
    expect(guessRole("Feuil1", ["Foo", "Bar"])).toBe("ignore");
    expect(guessRole("Feuil1", ["Date", "Type de mouvement", "Titre", "Quantité"])).toBe("movements");
  });
  it("reads movement types and ratios, refusing anything unclear", () => {
    expect(classifyMovement("Souscription")).toBe("issuance");
    expect(classifyMovement("Cession de titres")).toBe("transfer");
    expect(classifyMovement("Augmentation de capital par conversion")).toBe("conversion");
    expect(classifyMovement("Division du nominal")).toBe("split");
    expect(classifyMovement("Caducité")).toBe("cancellation");
    expect(classifyMovement("Nantissement")).toBeNull();
    expect(classifyMovement("Cession puis annulation")).toBeNull();
    expect(parseRatio("2:1")).toEqual({ num: 2, den: 1 });
    expect(parseRatio("1 pour 10")).toEqual({ num: 1, den: 10 });
    expect(parseRatio("x2")).toEqual({ num: 2, den: 1 });
    expect(parseRatio("deux")).toBeNull();
  });
});

describe("plan", () => {
  it("the acceptance scenario: 2 accounts, 4 classes, 1 pool, 4 operations, 230 issued, 250 fully diluted, no difference", async () => {
    const { plan: p } = await plan();
    expect(p.problems).toEqual([]);
    expect(p.blocking).toBe(0);
    expect([p.accounts.length, p.classes.length, p.pools.length, p.authorizations.length, p.operations.length]).toEqual([2, 4, 1, 1, 4]);
    expect(p.operations.map((o) => o.op.kind)).toEqual(["issuance", "issuance", "split", "conversion"]);
    expect(p.operations[3].op).toMatchObject({ ratio_numerator: 30, ratio_denominator: 1, rounding: "down" });
    expect(p.operations[0].op.source_document).toBe("equify no. 1 · synthetic.xlsx › Mouvements › row 2 · document: PV AGE 01/02/2024 (fictif)");
    expect(p.preview).toMatchObject({ date: "2024-05-01", issued_shares: 230, fully_diluted: 250 });
    expect(p.differences).toEqual([]);
    expect(p.accounts[0].data).toMatchObject({ kind: "individual", first_name: "Ana", last_name: "Fictive", nationality: "FR", birth_date: "1990-05-17" });
    expect(p.accounts[1].data).toMatchObject({ kind: "legal_entity", legal_name: "Fonds Imaginaire SAS" });
  });

  it("an unknown instrument is held for review, and posts nothing until a kind is chosen", async () => {
    const { plan: p } = await plan({ unknownInstrument: true });
    const pb = p.problems.find((x) => x.kind === "unknown_instrument")!;
    expect(pb).toMatchObject({ key: "instrument:OC-24", blocking: true, rows: [{ sheet: "Titres", row: 6 }] });
    expect(p.classes.map((c) => c.data.code)).not.toContain("OC-24");
    const { plan: q } = await plan({ unknownInstrument: true }, { "instrument:OC-24": { action: "kind", kind: "bsa" } });
    expect(q.blocking).toBe(0);
    expect(q.classes.find((c) => c.data.code === "OC-24")?.data.kind).toBe("bsa");
    // A decision outside the offered choices does not count.
    const { plan: r } = await plan({ unknownInstrument: true }, { "instrument:OC-24": { action: "use", id: "00000000-0000-4000-8000-000000000000" } });
    expect(r.blocking).toBe(1);
  });

  it("a namesake is ambiguous until the admin says same person or a new account", async () => {
    const { plan: p } = await plan({ namesake: true });
    expect(p.problems.filter((x) => x.kind === "ambiguous_account").map((x) => x.key).sort()).toEqual(["account:equify:holder:H-001", "account:equify:holder:H-003"]);
    const { plan: q } = await plan(
      { namesake: true },
      { "account:equify:holder:H-001": { action: "create" }, "account:equify:holder:H-003": { action: "use", id: "@a:equify:holder:H-001" } }
    );
    expect(q.blocking).toBe(0);
    expect(q.accounts.map((a) => a.source_id)).toEqual(["equify:holder:H-001", "equify:holder:H-002"]);
  });

  it("an incomplete movement and an unknown holder are listed with their rows; excluding them shows the differences", async () => {
    const { plan: p } = await plan({
      extraMovements: [
        ["MV-5", 5, "01/06/2024", "Cession", "H-001", null, "AO", 10, null, null, null, null, 2, null, null],
        ["MV-6", 6, "02/06/2024", "Cession", "H-001", "Inconnu Fictif", "AO", 5, null, null, null, null, 2, null, null],
      ],
    });
    expect(p.problems.find((x) => x.kind === "incomplete_movement")).toMatchObject({ key: "row:0:Mouvements:6", rows: [{ row: 6 }], options: ["exclude"] });
    expect(p.problems.find((x) => x.kind === "unknown_holder")).toMatchObject({ key: "holder:inconnu fictif", rows: [{ row: 7 }] });
    const { plan: q } = await plan(
      { extraMovements: [["MV-6", 6, "02/06/2024", "Cession", "H-001", "Inconnu Fictif", "AO", 5, null, null, null, null, 2, null, null]] },
      { "holder:inconnu fictif": { action: "use", id: "@a:equify:holder:H-002" } }
    );
    // H-002 now holds 5 AO that the source's cap table does not show: a difference by holder and by class.
    expect(q.differences).toEqual([
      { scope: "holder", account: "@a:equify:holder:H-001", account_label: "Ana Fictive", class_code: "AO", declared: 200, computed: 195 },
      { scope: "holder", account: "@a:equify:holder:H-002", account_label: "Fonds Imaginaire SAS", class_code: "AO", declared: 0, computed: 5 },
    ]);
    expect(q.problems.find((x) => x.key === "differences")?.blocking).toBe(true);
    const { plan: r } = await plan(
      { extraMovements: [["MV-6", 6, "02/06/2024", "Cession", "H-001", "Inconnu Fictif", "AO", 5, null, null, null, null, 2, null, null]] },
      { "holder:inconnu fictif": { action: "use", id: "@a:equify:holder:H-002" }, differences: { action: "accept", reason: "cession after the export date (fictional)" } }
    );
    expect(r.blocking).toBe(0);
  });

  it("a movement that would leave a holder negative on its date blocks", async () => {
    const { plan: p } = await plan({ extraMovements: [["MV-7", 7, "15/01/2024", "Cession", "H-001", "H-002", "AO", 1, null, null, null, null, null, null, null]] });
    expect(p.problems.find((x) => x.kind === "negative_balance")).toMatchObject({ key: "op:equify:op:MV-7", blocking: true });
  });

  it("differences by pool: the source's available figure against the register's", async () => {
    const { plan: p } = await plan({ extraMovements: [["MV-8", 8, "01/06/2024", "Attribution", null, "H-001", "BSPCE-24", 4, null, null, null, null, null, "Plan BSPCE 2024", null]] });
    expect(p.differences).toContainEqual({ scope: "pool", pool: "Plan BSPCE 2024", measure: "available", declared: 20, computed: 16 });
  });

  it("an import already in the register adds nothing the second time", async () => {
    const first = (await plan()).plan;
    const existing = empty();
    existing.accounts = first.accounts.map((a, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, display_name: first.labels[a.ref], source_id: a.source_id, archived_at: null }));
    existing.operation_sources = first.operations.map((o) => o.source_id);
    existing.classes = first.classes.map((c, i) => ({
      id: `00000000-0000-4000-8000-0000000001${i}0`,
      code: String(c.data.code),
      name: String(c.data.name),
      kind: c.data.kind as never,
      category: "share",
      nominal_value: null,
      currency: "EUR",
      underlying_class_id: null,
      exercise_ratio_numerator: null,
      exercise_ratio_denominator: null,
      characteristics: null,
      created_on: "2024-01-01",
      retired_on: null,
      source_id: c.source_id,
    }));
    existing.pools = [{ id: "00000000-0000-4000-8000-000000000900", name: "Plan BSPCE 2024", security_class_id: existing.classes[3].id, source_id: "equify:pool:plan bspce 2024", returns_lapsed: true }];
    existing.authorization_sources = first.authorizations.map((a) => a.source_id);
    const { plan: again } = await plan({}, {}, existing);
    expect([again.accounts.length, again.classes.length, again.pools.length, again.authorizations.length, again.operations.length]).toEqual([0, 0, 0, 0, 0]);
    expect(again.already).toEqual({ accounts: 2, classes: 4, pools: 0, authorizations: 1, operations: 4 });
  });

  it("without source ids, ids are derived from the row's content (stable across exports)", async () => {
    const a = (await plan({ withoutIds: true })).plan.operations.map((o) => o.source_id);
    const b = (await plan({ withoutIds: true })).plan.operations.map((o) => o.source_id);
    expect(a).toEqual(b);
    expect(a[0]).toMatch(/^equify:op:row-[0-9a-f]{16}$/);
  });

  it("decisions are checked for shape", () => {
    expect(validResolution({ action: "exclude" })).toBe(true);
    expect(validResolution({ action: "exclude", id: "x" })).toBe(false);
    expect(validResolution({ action: "kind", kind: "bsa_air" })).toBe(true);
    expect(validResolution({ action: "kind", kind: "bond" })).toBe(false);
    expect(validResolution({ action: "accept", reason: "" })).toBe(false);
  });
});
