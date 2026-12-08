import { describe, expect, it } from "vitest";
import { buildPlan, validResolution, type ExistingRegister, type Resolution } from "./plan";
import { classifyMovement, parseRatio } from "./normalize";
import { PAYLOAD_FILE_NAME, RegisterPayload, payloadBytes, payloadRows } from "./payload";
import { syntheticPayload, type SyntheticOptions } from "./synthetic-payload";

const empty = (): ExistingRegister => ({
  accounts: [],
  classes: [],
  pools: [],
  authorization_sources: [],
  operation_sources: [],
  ledger: { classes: [], operations: [], lines: [], pools: [], authorizations: [] },
});

async function plan(o: SyntheticOptions = {}, resolutions: Record<string, Resolution> = {}, existing = empty()) {
  const payload = RegisterPayload.parse(syntheticPayload(o));
  return { plan: buildPlan({ source: payload.source, files: [PAYLOAD_FILE_NAME], rows: payloadRows(payload), resolutions, existing }) };
}

describe("payload", () => {
  it("one staged row per record: sheet = role, row = position", () => {
    const rows = payloadRows(RegisterPayload.parse(syntheticPayload()));
    expect(rows.filter((r) => r.role === "movements").map((r) => [r.sheet, r.row, r.source_id])).toEqual([
      ["movements", 1, "MV-1"],
      ["movements", 2, "MV-2"],
      ["movements", 3, "MV-3"],
      ["movements", 4, "MV-4"],
    ]);
    expect(rows.every((r) => r.file === 0)).toBe(true);
  });
  it("refuses unknown fields, an empty payload, a bad source and malformed decisions", () => {
    const bad = (x: unknown) => RegisterPayload.safeParse(x).success;
    expect(bad({ ...syntheticPayload(), accounts: [{ source_id: "H-9", shoe_size: 42 }] })).toBe(false);
    expect(bad({ source: "demo" })).toBe(false);
    expect(bad({ ...syntheticPayload(), source: "Equify Export" })).toBe(false);
    expect(bad({ ...syntheticPayload(), decisions: { x: { action: "maybe" } } })).toBe(false);
    expect(bad({ ...syntheticPayload(), company_id: "x" })).toBe(false);
  });
  it("the kept bytes do not depend on key order, and leave the decisions out", () => {
    const a = syntheticPayload();
    const b = { ...a, accounts: a.accounts!.map((r) => Object.fromEntries(Object.entries(r).reverse())) };
    expect(payloadBytes(RegisterPayload.parse(b))).toEqual(payloadBytes(RegisterPayload.parse(a)));
    expect(payloadBytes(RegisterPayload.parse({ ...a, decisions: { differences: { action: "accept", reason: "after the export (fictional)" } } }))).toEqual(payloadBytes(RegisterPayload.parse(a)));
  });
  it("reads movement types and ratios, refusing anything unclear", () => {
    expect(classifyMovement("Souscription")).toBe("issuance");
    expect(classifyMovement("issuance")).toBe("issuance");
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
    expect(p.operations[0].op.source_document).toBe("demo no. 1 · register-import.json › movements[0] · document: PV AGE 01/02/2024 (fictif)");
    expect(p.preview).toMatchObject({ date: "2024-05-01", issued_shares: 230, fully_diluted: 250 });
    expect(p.differences).toEqual([]);
    expect(p.accounts[0].data).toMatchObject({ kind: "individual", first_name: "Ana", last_name: "Fictive", nationality: "FR", birth_date: "1990-05-17" });
    expect(p.accounts[1].data).toMatchObject({ kind: "legal_entity", legal_name: "Fonds Imaginaire SAS" });
  });

  it("an unknown instrument is held for review, and posts nothing until a kind is chosen", async () => {
    const { plan: p } = await plan({ unknownInstrument: true });
    const pb = p.problems.find((x) => x.kind === "unknown_instrument")!;
    expect(pb).toMatchObject({ key: "instrument:OC-24", blocking: true, rows: [{ sheet: "classes", row: 5 }] });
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
    expect(p.problems.filter((x) => x.kind === "ambiguous_account").map((x) => x.key).sort()).toEqual(["account:demo:holder:H-001", "account:demo:holder:H-003"]);
    const { plan: q } = await plan(
      { namesake: true },
      { "account:demo:holder:H-001": { action: "create" }, "account:demo:holder:H-003": { action: "use", id: "@a:demo:holder:H-001" } }
    );
    expect(q.blocking).toBe(0);
    expect(q.accounts.map((a) => a.source_id)).toEqual(["demo:holder:H-001", "demo:holder:H-002"]);
  });

  it("an incomplete movement and an unknown holder are listed with their rows; excluding them shows the differences", async () => {
    const { plan: p } = await plan({
      extraMovements: [
        { source_id: "MV-5", number: 5, effective_date: "2024-06-01", type: "Cession", from: "H-001", class: "AO", quantity: 10, unit_price: 2 },
        { source_id: "MV-6", number: 6, effective_date: "2024-06-02", type: "Cession", from: "H-001", to: "Inconnu Fictif", class: "AO", quantity: 5, unit_price: 2 },
      ],
    });
    expect(p.problems.find((x) => x.kind === "incomplete_movement")).toMatchObject({ key: "row:0:movements:5", rows: [{ row: 5 }], options: ["exclude"] });
    expect(p.problems.find((x) => x.kind === "unknown_holder")).toMatchObject({ key: "holder:inconnu fictif", rows: [{ row: 6 }] });
    const { plan: q } = await plan(
      { extraMovements: [{ source_id: "MV-6", number: 6, effective_date: "2024-06-02", type: "Cession", from: "H-001", to: "Inconnu Fictif", class: "AO", quantity: 5, unit_price: 2 }] },
      { "holder:inconnu fictif": { action: "use", id: "@a:demo:holder:H-002" } }
    );
    // H-002 now holds 5 AO that the source's cap table does not show: a difference by holder and by class.
    expect(q.differences).toEqual([
      { scope: "holder", account: "@a:demo:holder:H-001", account_label: "Ana Fictive", class_code: "AO", declared: 200, computed: 195 },
      { scope: "holder", account: "@a:demo:holder:H-002", account_label: "Fonds Imaginaire SAS", class_code: "AO", declared: 0, computed: 5 },
    ]);
    expect(q.problems.find((x) => x.key === "differences")?.blocking).toBe(true);
    const { plan: r } = await plan(
      { extraMovements: [{ source_id: "MV-6", number: 6, effective_date: "2024-06-02", type: "Cession", from: "H-001", to: "Inconnu Fictif", class: "AO", quantity: 5, unit_price: 2 }] },
      { "holder:inconnu fictif": { action: "use", id: "@a:demo:holder:H-002" }, differences: { action: "accept", reason: "cession after the export date (fictional)" } }
    );
    expect(r.blocking).toBe(0);
  });

  it("a movement that would leave a holder negative on its date blocks", async () => {
    const { plan: p } = await plan({ extraMovements: [{ source_id: "MV-7", number: 7, effective_date: "2024-01-15", type: "transfer", from: "H-001", to: "H-002", class: "AO", quantity: 1 }] });
    expect(p.problems.find((x) => x.kind === "negative_balance")).toMatchObject({ key: "op:demo:op:MV-7", blocking: true });
  });

  it("differences by pool: the source's available figure against the register's", async () => {
    const { plan: p } = await plan({ extraMovements: [{ source_id: "MV-8", number: 8, effective_date: "2024-06-01", type: "Attribution", to: "H-001", class: "BSPCE-24", quantity: 4, pool: "Plan BSPCE 2024" }] });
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
    existing.pools = [{ id: "00000000-0000-4000-8000-000000000900", name: "Plan BSPCE 2024", security_class_id: existing.classes[3].id, source_id: "demo:pool:plan bspce 2024", returns_lapsed: true }];
    existing.authorization_sources = first.authorizations.map((a) => a.source_id);
    const { plan: again } = await plan({}, {}, existing);
    expect([again.accounts.length, again.classes.length, again.pools.length, again.authorizations.length, again.operations.length]).toEqual([0, 0, 0, 0, 0]);
    expect(again.already).toEqual({ accounts: 2, classes: 4, pools: 0, authorizations: 1, operations: 4 });
  });

  it("without source ids, ids are derived from the record's content (stable across exports)", async () => {
    const a = (await plan({ withoutIds: true })).plan.operations.map((o) => o.source_id);
    const b = (await plan({ withoutIds: true })).plan.operations.map((o) => o.source_id);
    expect(a).toEqual(b);
    expect(a[0]).toMatch(/^demo:op:row-[0-9a-f]{16}$/);
  });

  it("decisions are checked for shape", () => {
    expect(validResolution({ action: "exclude" })).toBe(true);
    expect(validResolution({ action: "exclude", id: "x" })).toBe(false);
    expect(validResolution({ action: "kind", kind: "bsa_air" })).toBe(true);
    expect(validResolution({ action: "kind", kind: "bond" })).toBe(false);
    expect(validResolution({ action: "accept", reason: "" })).toBe(false);
  });
});
