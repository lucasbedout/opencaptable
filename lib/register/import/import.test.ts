import { describe, expect, it } from "vitest";
import { buildPlan, validResolution, type ExistingRegister, type Plan, type Resolution } from "./plan";
import { classifyMovement, parseRatio } from "./normalize";
import { PAYLOAD_FILE_NAME, RegisterPayload, payloadBytes, payloadRows } from "./payload";
import { syntheticPayload, type SyntheticOptions } from "./synthetic-payload";

const empty = (): ExistingRegister => ({
  accounts: [],
  classes: [],
  pools: [],
  authorizations: [],
  operations: [],
  ledger: { classes: [], operations: [], lines: [], pools: [], authorizations: [], accounts: [] },
});

async function plan(o: SyntheticOptions = {}, resolutions: Record<string, Resolution> = {}, existing = empty()) {
  const payload = RegisterPayload.parse(syntheticPayload(o));
  return { plan: buildPlan({ source: payload.source, files: [PAYLOAD_FILE_NAME], rows: payloadRows(payload), resolutions, existing, today: "2026-12-08" }) };
}

/** The register as it would be after publishing `p` (refs stand for ids): what a second import is compared with. */
function asExisting(p: Plan): ExistingRegister {
  return remap(asExistingRefs(p));
}
/** Refs ("@a:...", "@id:3") -> fixed UUID-shaped ids, as the database would give them. */
const ids = new Map<string, string>();
const idOf = (ref: string) => {
  if (!ids.has(ref)) ids.set(ref, `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, "0")}`);
  return ids.get(ref)!;
};
function remap<T>(x: T): T {
  return JSON.parse(JSON.stringify(x), (_k, v) => (typeof v === "string" && /^@[a-z]+:/.test(v) ? idOf(v) : v));
}
function asExistingRefs(p: Plan): ExistingRegister {
  const unit = new Map(p.operations.map((o) => [o.ref, (o.op.unit_price as number | undefined) ?? null]));
  return {
    accounts: p.accounts.map((a) => ({ id: a.ref, source_id: a.source_id, archived_at: null, ...(a.data as Record<string, never>), display_name: String(a.data.display_name) })),
    classes: p.ledger.classes.map((c) => {
      const pc = p.classes.find((x) => x.ref === c.id)!;
      return { ...c, source_id: pc.source_id, expires_on: (pc.data.expires_on as string | null) ?? null };
    }),
    pools: p.pools.map((x) => ({ id: x.ref, name: x.data.name, security_class_id: x.data.security_class_id, source_id: x.source_id, returns_lapsed: x.data.returns_lapsed })),
    authorizations: p.authorizations.map((a) => ({ id: a.ref, source_id: a.source_id, pool_id: a.data.pool_id, quantity: a.data.quantity, authorized_on: a.data.authorized_on, expires_on: a.data.expires_on, resolution: a.data.resolution })),
    operations: p.operations.map((o) => ({ id: o.ref, source_id: o.source_id, unit_price: unit.get(o.ref) ?? null })),
    ledger: p.ledger,
  };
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
  // 270 fully diluted, not 250: the 2:1 split of AO adjusts the BSPCE's parity (decision 3,
  // L228-98): each of the 20 BSPCE in the pool now gives 2 AO.
  it("the acceptance scenario: 2 accounts, 4 classes, 1 pool, 4 operations, 230 issued, 270 fully diluted (split-adjusted BSPCE), no difference", async () => {
    const { plan: p } = await plan();
    expect(p.problems).toEqual([]);
    expect(p.blocking).toBe(0);
    expect([p.accounts.length, p.classes.length, p.pools.length, p.authorizations.length, p.operations.length]).toEqual([2, 4, 1, 1, 4]);
    expect(p.operations.map((o) => o.op.kind)).toEqual(["issuance", "issuance", "split", "conversion"]);
    expect(p.operations[3].op).toMatchObject({ ratio_numerator: 30, ratio_denominator: 1, rounding: "down" });
    expect(p.operations[0].op.source_document).toBe("demo no. 1 · register-import.json › movements[0] · document: PV AGE 01/02/2024 (fictif)");
    expect(p.preview).toMatchObject({ date: "2024-05-01", issued_shares: 230, fully_diluted: 270 });
    expect(p.postings[2].terms).toEqual([expect.objectContaining({ effective_date: "2024-04-01", ratio_numerator: 2, ratio_denominator: 1 })]);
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

  it("an import already in the register adds nothing the second time (identical records are \"already\")", async () => {
    const first = (await plan()).plan;
    const { plan: again } = await plan({}, {}, asExisting(first));
    expect([again.accounts.length, again.classes.length, again.pools.length, again.authorizations.length, again.operations.length]).toEqual([0, 0, 0, 0, 0]);
    expect(again.already).toEqual({ accounts: 2, classes: 4, pools: 1, authorizations: 1, operations: 4 });
    expect(again.problems.filter((x) => x.kind === "conflict")).toEqual([]);
  });

  it("decision 4: a known source id with different content is a conflict with the field-level difference, never counted as already", async () => {
    const first = (await plan()).plan;
    const existing = asExisting(first);
    const changed = syntheticPayload();
    changed.movements = changed.movements!.map((m) => (m.source_id === "MV-1" ? { ...m, quantity: 120 } : m));
    changed.accounts = changed.accounts!.map((a) => (a.source_id === "H-002" ? { ...a, address: "9 quai Fictif, 33000 Bordeaux" } : a));
    const run = (decisions: Record<string, Resolution>) =>
      buildPlan({ source: "demo", files: [PAYLOAD_FILE_NAME], rows: payloadRows(RegisterPayload.parse(changed)), resolutions: decisions, existing, today: "2026-12-08" });
    const p = run({});
    const op = p.problems.find((x) => x.key === "conflict:demo:op:MV-1")!;
    expect(op).toMatchObject({ kind: "conflict", blocking: true, options: ["keep", "correct"] });
    expect(op.differences).toEqual([{ field: "lines", register: "Ana Fictive AO 100", file: "Ana Fictive AO 120" }]);
    const acct = p.problems.find((x) => x.key === "conflict:demo:holder:H-002")!;
    expect(acct.differences).toEqual([{ field: "address", register: "2 avenue Inventée, 69000 Lyon", file: "9 quai Fictif, 33000 Bordeaux" }]);
    expect(p.already.operations).toBe(3);
    expect(p.already.accounts).toBe(1);

    // Keep: nothing is written for them.
    const kept = run({ "conflict:demo:op:MV-1": { action: "keep" }, "conflict:demo:holder:H-002": { action: "keep" }, differences: { action: "accept", reason: "kept as registered (fictional)" } });
    expect(kept.problems.filter((x) => x.blocking)).toEqual([]);
    expect(kept.operations).toEqual([]);
    expect(kept.account_updates).toEqual([]);
    expect(kept.conflicts).toEqual({ kept: 2, corrected: 0 });

    // Correct: a correction operation (reversal + new lines, on the original's date) and an account update.
    const fixed = run({
      "conflict:demo:op:MV-1": { action: "correct", reason: "the export had the right count (fictional)" },
      "conflict:demo:holder:H-002": { action: "correct", reason: "moved (fictional)" },
      differences: { action: "accept", reason: "after the correction (fictional)" },
    });
    expect(fixed.blocking).toBe(0);
    expect(fixed.operations).toHaveLength(1);
    expect(fixed.operations[0]).toMatchObject({ corrects: idOf("@o:demo:op:MV-1"), source_id: "demo:op:MV-1~v~1", inscription_date: "2026-12-08" });
    const corr = fixed.postings[0];
    expect(corr.op).toMatchObject({ kind: "correction", effective_date: "2024-02-01", inscription_date: "2026-12-08" });
    expect(corr.lines.map((l) => l.quantity)).toEqual([-100, 120]);
    expect(fixed.account_updates).toEqual([expect.objectContaining({ id: idOf("@a:demo:holder:H-002"), data: expect.objectContaining({ address: "9 quai Fictif, 33000 Bordeaux" }) })]);
    // 120 AO from the corrected issue + the split's own +100 (a split is not recomputed by a later
    // correction of an earlier movement: that needs its own correction) + 30 ADP-A.
    expect(fixed.preview?.issued_shares).toBe(250);
  });

  it("decision 4: a corrected movement imported again with the corrected values is \"already\"", async () => {
    const first = (await plan()).plan;
    const changed = syntheticPayload();
    changed.movements = changed.movements!.map((m) => (m.source_id === "MV-1" ? { ...m, quantity: 120 } : m));
    const rows = payloadRows(RegisterPayload.parse(changed));
    const fixed = buildPlan({ source: "demo", files: [PAYLOAD_FILE_NAME], rows, resolutions: { "conflict:demo:op:MV-1": { action: "correct", reason: "fictional" }, differences: { action: "accept", reason: "fictional" } }, existing: asExisting(first), today: "2026-12-08" });
    // The register after the correction, then the same export once more.
    const after = asExisting(first);
    after.ledger = remap(fixed.ledger);
    after.operations = [...after.operations, { id: idOf(fixed.operations[0].ref), source_id: fixed.operations[0].source_id, unit_price: null }];
    const again = buildPlan({ source: "demo", files: [PAYLOAD_FILE_NAME], rows, resolutions: {}, existing: after, today: "2026-12-08" });
    expect(again.problems.filter((x) => x.kind === "conflict")).toEqual([]);
    expect(again.already.operations).toBe(4);
    expect(again.operations).toEqual([]);
  });

  it("decision 6: inscription dates come from the file, else the movement's date, flagged", async () => {
    const payload = syntheticPayload();
    payload.movements = payload.movements!.map((m, i) => (i === 0 ? { ...m, inscription_date: "2024-02-03" } : m));
    const p = buildPlan({ source: "demo", files: [PAYLOAD_FILE_NAME], rows: payloadRows(RegisterPayload.parse(payload)), resolutions: {}, existing: empty(), today: "2026-12-08" });
    expect(p.operations.map((o) => [o.inscription_date, o.inscription_inferred])).toEqual([
      ["2024-02-03", false],
      ["2024-03-01", true],
      ["2024-04-01", true],
      ["2024-05-01", true],
    ]);
    expect(p.postings[0].op).toMatchObject({ effective_date: "2024-02-01", inscription_date: "2024-02-03" });
    expect(p.notices.some((n) => /no inscription date/.test(n.message))).toBe(true);
    // An inscription before the movement's own date is refused on the row.
    const bad = syntheticPayload();
    bad.movements = bad.movements!.map((m, i) => (i === 0 ? { ...m, inscription_date: "2024-01-15" } : m));
    const q = buildPlan({ source: "demo", files: [PAYLOAD_FILE_NAME], rows: payloadRows(RegisterPayload.parse(bad)), resolutions: {}, existing: empty(), today: "2026-12-08" });
    expect(q.problems.find((x) => x.key === "row:0:movements:1")?.message).toMatch(/before the movement's date/);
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
    expect(validResolution({ action: "keep" })).toBe(true);
    expect(validResolution({ action: "correct" })).toBe(false);
    expect(validResolution({ action: "correct", reason: "new count (fictional)" })).toBe(true);
  });
});
