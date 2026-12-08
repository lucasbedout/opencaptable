// OCF export / import: schema validity (against the vendored OCF 1.2.0 schemas), vesting conversion,
// the package reader's guards, company isolation of the builder, and a full round trip.
// Fictitious data only (Acme SAS).
import { describe, expect, it } from "vitest";
import Ajv from "ajv";
import JSZip from "jszip";
import { createHash } from "node:crypto";
import bundle from "./vendor/ocf-schemas-1.2.0.json";
import { defaultCompanyFacts } from "@/lib/default-facts";
import { calculateVestedPercentage } from "@/lib/calculations";
import type { CompanyFacts, VestingTerms } from "@/lib/company-facts";
import type { DbAllocation } from "@/lib/database.types";
import { grantRow } from "@/lib/test/allocation-fixture";
import { buildOcfExport, grantVestingTerms, MANIFEST_FILE, serialize, type OcfExportInput } from "./export";
import { readOcfPackage, zipOcf } from "./package";
import { ocfToRows } from "./import";
import { ocfToTerms, termsToOcf, ocfCurve } from "./vesting";
import type { OcfObject } from "./types";

const PFX = "https://schema.opencaptablecoalition.com/v/1.2.0/";
const ajv = new Ajv({ allErrors: true, schemaId: "$id", logger: false });
for (const s of (bundle as { schemas: object[] }).schemas) ajv.addSchema(s);
const FILE_SCHEMA: Record<string, string> = {
  OCF_MANIFEST_FILE: "files/OCFManifestFile.schema.json",
  OCF_STAKEHOLDERS_FILE: "files/StakeholdersFile.schema.json",
  OCF_STOCK_CLASSES_FILE: "files/StockClassesFile.schema.json",
  OCF_STOCK_PLANS_FILE: "files/StockPlansFile.schema.json",
  OCF_VESTING_TERMS_FILE: "files/VestingTermsFile.schema.json",
  OCF_VALUATIONS_FILE: "files/ValuationsFile.schema.json",
  OCF_TRANSACTIONS_FILE: "files/TransactionsFile.schema.json",
  OCF_STOCK_LEGEND_TEMPLATES_FILE: "files/StockLegendTemplatesFile.schema.json",
};
function validate(content: unknown): string[] {
  const type = (content as { file_type: string }).file_type;
  const ok = ajv.validate(PFX + FILE_SCHEMA[type], content);
  return ok ? [] : (ajv.errors ?? []).map((e) => `${type} ${e.dataPath} ${e.message}`);
}

const ACME = "aaaa0000-0000-4000-8000-00000000000a";
const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";
const ALICE = "11111111-1111-4111-8111-111111111111";
const BRUNO = "22222222-2222-4222-8222-222222222222";
const CHLOE = "33333333-3333-4333-8333-333333333333";
const IGOR = "77777777-7777-4777-8777-777777777777";
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

function facts(over: Partial<CompanyFacts> = {}): CompanyFacts {
  return {
    ...defaultCompanyFacts(),
    sharePrice: 12.5,
    fmvPerShare: 3.2,
    valuation: 50_000_000,
    fullyDilutedShares: 4_000_000,
    esopPoolShares: 400_000,
    defaultVesting: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
    source: "database",
    provenance: {
      default_vesting: { effectiveDate: "2024-01-01", sourceDocument: "board", createdBy: "admin:a@acme.test" },
      fmv_per_share: { effectiveDate: "2025-06-30", sourceDocument: "409a", createdBy: "admin:a@acme.test" },
    },
    ...over,
  };
}

/** Acme's grants, plus one Globex row that must never leak into Acme's export. */
function acmeGrants(): DbAllocation[] {
  return [
    // Own terms: 48 months, 12-month cliff, linear.
    grantRow({ id: id(1), user_id: BRUNO, equity_type: "BSPCE", shares: 4800, grant_date: "2024-03-01", vesting_start_date: "2024-02-15", strike_price: 1.5, cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [], grant_reference: "BSPCE-2024-1" }),
    // No own terms: the company default (10/20/30/40).
    grantRow({ id: id(2), user_id: CHLOE, equity_type: "SO", shares: 1000, grant_date: "2024-06-10", vesting_start_date: null, strike_price: 2 }),
    // BSA with a subscription price per warrant, 24 months linear, no cliff.
    grantRow({ id: id(3), user_id: ALICE, equity_type: "BSA", shares: 300, grant_date: "2025-01-20", vesting_start_date: null, strike_price: 3.2, subscription_price: 0.32, cliff_months: 0, vesting_months: 24, vesting_yearly_pct: [] }),
    // Promised, 36 months, 12-month cliff, exercise + lapse after leaving.
    grantRow({ id: id(4), user_id: BRUNO, equity_type: "BSPCE", status: "promised", shares: 1200, grant_date: "2023-01-01", vesting_start_date: null, strike_price: 1, cliff_months: 12, vesting_months: 36, vesting_yearly_pct: [], exercised_shares: 400, exercise_date: "2025-02-01", exercise_price: 1, lapsed_shares: 500, lapsed_date: "2025-05-01", termination_date: "2025-02-01" }),
    // Cancelled (a duplicate): exported as issuance + cancellation, never re-imported.
    grantRow({ id: id(5), user_id: CHLOE, equity_type: "SO", shares: 1000, grant_date: "2024-06-10", strike_price: 2, cancelled_at: "2024-07-01T10:00:00Z", change_reason: "Duplicate" }),
    // Globex row (wrong company): must be ignored.
    grantRow({ id: "bbbbbbbb-0000-4000-8000-000000000001", company_id: GLOBEX, user_id: IGOR, equity_type: "SO", shares: 777, strike_price: 9 }),
  ];
}

function input(over: Partial<OcfExportInput> = {}): OcfExportInput {
  return {
    company: { id: ACME, name: "Acme SAS", short_name: "Acme", currency: "EUR", country: "FR", createdAt: "2026-01-05T09:00:00Z" },
    members: [
      { user_id: ALICE, email: "alice@acme.test", full_name: "Alice Martin" },
      { user_id: BRUNO, email: "bruno@acme.test", full_name: "Bruno Petit" },
      { user_id: CHLOE, email: "chloe@acme.test", full_name: "Chloé Durand" },
    ],
    allocations: acmeGrants(),
    facts: facts(),
    asOf: "2026-12-07",
    generatedAt: "2026-12-07T12:00:00.000Z",
    ...over,
  };
}

describe("OCF export", () => {
  const out = buildOcfExport(input());

  it("every file validates against the OCF 1.2.0 schemas", () => {
    for (const [name, content] of Object.entries(out.files)) expect(validate(content), name).toEqual([]);
  });

  it("the validator is real: a broken issuance or stakeholder is rejected", () => {
    const tx = structuredClone(out.files["Transactions.ocf.json"]) as { items: Record<string, unknown>[] };
    delete tx.items[0].quantity;
    expect(validate(tx).length).toBeGreaterThan(0);
    const sh = structuredClone(out.files["Stakeholders.ocf.json"]) as { items: Record<string, unknown>[] };
    sh.items[0].stakeholder_type = "ROBOT";
    expect(validate(sh).length).toBeGreaterThan(0);
  });

  it("the manifest lists every file with its md5", () => {
    const m = out.files[MANIFEST_FILE] as Record<string, { filepath: string; md5: string }[]>;
    for (const key of ["stakeholders_files", "transactions_files", "vesting_terms_files", "stock_plans_files", "stock_classes_files", "valuations_files"]) {
      const [ref] = m[key];
      const content = out.files[ref.filepath.replace("./", "")];
      expect(createHash("md5").update(serialize(content)).digest("hex")).toBe(ref.md5);
    }
  });

  it("maps holders, grants, pool, FMV and the exercise / lapse / cancellation history", () => {
    const tx = (out.files["Transactions.ocf.json"] as { items: OcfObject[] }).items;
    const types = tx.map((t) => t.object_type);
    expect(types.filter((t) => t === "TX_EQUITY_COMPENSATION_ISSUANCE")).toHaveLength(4);
    expect(types.filter((t) => t === "TX_WARRANT_ISSUANCE")).toHaveLength(1);
    expect(types).toContain("TX_EQUITY_COMPENSATION_EXERCISE");
    expect(types.filter((t) => t === "TX_EQUITY_COMPENSATION_CANCELLATION")).toHaveLength(2);
    const bsa = tx.find((t) => t.object_type === "TX_WARRANT_ISSUANCE")!;
    expect(bsa.purchase_price).toEqual({ amount: "96", currency: "EUR" });
    expect(bsa.exercise_price).toEqual({ amount: "3.2", currency: "EUR" });
    expect((out.files["StockPlans.ocf.json"] as { items: OcfObject[] }).items[0].initial_shares_reserved).toBe("400000");
    expect((out.files["Valuations.ocf.json"] as { items: OcfObject[] }).items[0]).toMatchObject({ valuation_type: "409A", effective_date: "2025-06-30" });
    const holders = (out.files["Stakeholders.ocf.json"] as { items: OcfObject[] }).items;
    expect(holders.map((h) => (h.contact_info as { emails: { email_address: string }[] }).emails[0].email_address).sort()).toEqual(["alice@acme.test", "bruno@acme.test", "chloe@acme.test"]);
    expect(out.counts).toEqual({ stakeholders: 3, issuances: 5, exercises: 1, cancellations: 2 });
  });

  it("never contains another company's rows", () => {
    const text = JSON.stringify(out.files);
    expect(text).not.toContain(GLOBEX);
    expect(text).not.toContain(IGOR);
    expect(text).not.toContain("777");
    // A member list from elsewhere does not add a stakeholder either.
    const leaky = buildOcfExport(input({ members: [...input().members, { user_id: IGOR, email: "igor@globex.test", full_name: "Igor" }] }));
    expect(JSON.stringify(leaky.files)).not.toContain("igor@globex.test");
  });

  it("a grant with no terms and no recorded company default says 'Vesting not recorded', no schedule is invented", () => {
    const f = facts({ provenance: {} });
    const g = grantRow({ id: id(9), user_id: CHLOE });
    expect(grantVestingTerms(g, f)).toBeNull();
    const o = buildOcfExport(input({ facts: f, allocations: [g] }));
    const iss = (o.files["Transactions.ocf.json"] as { items: OcfObject[] }).items[0];
    expect(iss.vesting_terms_id).toBeUndefined();
    expect(iss.comments).toContain("Vesting not recorded in Open Cap Table.");
    expect((o.files["VestingTerms.ocf.json"] as { items: unknown[] }).items).toHaveLength(0);
    for (const c of Object.values(o.files)) expect(validate(c)).toEqual([]);
  });

  it("an empty company still exports a valid package; an unknown country becomes ZZ", () => {
    const o = buildOcfExport(input({ allocations: [], facts: defaultCompanyFacts(), company: { id: ACME, name: "Acme SAS", currency: "EUR", country: null, createdAt: null } }));
    for (const c of Object.values(o.files)) expect(validate(c)).toEqual([]);
    expect((o.files[MANIFEST_FILE] as { issuer: { country_of_formation: string } }).issuer.country_of_formation).toBe("ZZ");
  });
});

describe("vesting terms <-> OCF vesting conditions", () => {
  const cases: VestingTerms[] = [
    { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] },
    { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [25, 25, 25, 25] },
    { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
    { cliffMonths: 12, totalMonths: 36, yearlyPercentages: [] },
    { cliffMonths: 0, totalMonths: 24, yearlyPercentages: [] },
    { cliffMonths: 6, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
    { cliffMonths: 18, totalMonths: 48, yearlyPercentages: [33.33, 33.33, 16.67, 16.67] },
    { cliffMonths: 12, totalMonths: 12, yearlyPercentages: [] },
  ];
  const curve = (t: VestingTerms) => Array.from({ length: t.totalMonths + 1 }, (_, m) => calculateVestedPercentage(m, t));

  for (const t of cases) {
    it(`${t.cliffMonths}/${t.totalMonths} [${t.yearlyPercentages.join(",")}]: valid OCF, read back exactly`, () => {
      const vt = termsToOcf(t);
      expect(validate({ file_type: "OCF_VESTING_TERMS_FILE", items: [vt] })).toEqual([]);
      expect(ocfToTerms(vt)).toEqual({ terms: t });
    });
    it(`${t.cliffMonths}/${t.totalMonths} [${t.yearlyPercentages.join(",")}]: without our marker, the same vesting curve`, () => {
      const r = ocfToTerms({ ...termsToOcf(t), comments: [] });
      expect("terms" in r).toBe(true);
      const got = curve((r as { terms: VestingTerms }).terms);
      curve(t).forEach((v, i) => expect(got[i]).toBeCloseTo(v, 2));
    });
  }

  it("reads the OCF sample '4 years, 1-year cliff, monthly' as 48 months, 12-month cliff, linear", () => {
    const sample = {
      id: "4yr-1yr-cliff-schedule",
      object_type: "VESTING_TERMS",
      vesting_conditions: [
        { id: "vesting-start", quantity: "0", trigger: { type: "VESTING_START_DATE" }, next_condition_ids: ["cliff"] },
        { id: "cliff", portion: { numerator: "12", denominator: "48" }, trigger: { type: "VESTING_SCHEDULE_RELATIVE", period: { length: 12, type: "MONTHS", occurrences: 1, day_of_month: "VESTING_START_DAY_OR_LAST_DAY_OF_MONTH" }, relative_to_condition_id: "vesting-start" }, next_condition_ids: ["monthly"] },
        { id: "monthly", portion: { numerator: "1", denominator: "48" }, trigger: { type: "VESTING_SCHEDULE_RELATIVE", period: { length: 1, type: "MONTHS", occurrences: 36, day_of_month: "VESTING_START_DAY_OR_LAST_DAY_OF_MONTH" }, relative_to_condition_id: "cliff" }, next_condition_ids: [] },
      ],
    };
    expect(ocfToTerms(sample)).toEqual({ terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] } });
  });

  it("refuses what it cannot represent, with a reason (never a guessed schedule)", () => {
    const base = termsToOcf({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] });
    const conds = base.vesting_conditions as Record<string, unknown>[];
    const withTrigger = (trigger: unknown) => ({ ...base, comments: [], vesting_conditions: [conds[0], { ...conds[1], trigger }, conds[2]] });
    expect(ocfToTerms(withTrigger({ type: "VESTING_SCHEDULE_ABSOLUTE", date: "2025-01-01" }))).toHaveProperty("problem");
    expect(ocfToTerms(withTrigger({ type: "VESTING_EVENT" }))).toHaveProperty("problem");
    expect(ocfToTerms(withTrigger({ type: "VESTING_SCHEDULE_RELATIVE", period: { length: 365, type: "DAYS", occurrences: 1 }, relative_to_condition_id: "vesting-start" }))).toHaveProperty("problem");
    // Quarterly steps are not monthly accrual.
    const quarterly = {
      ...base,
      comments: [],
      vesting_conditions: [
        { ...conds[0], next_condition_ids: ["q"] },
        { id: "q", portion: { numerator: "1", denominator: "16" }, trigger: { type: "VESTING_SCHEDULE_RELATIVE", period: { length: 3, type: "MONTHS", occurrences: 16, day_of_month: "01" }, relative_to_condition_id: "vesting-start" }, next_condition_ids: [] },
      ],
    };
    expect(ocfToTerms(quarterly)).toHaveProperty("problem");
    // Portions that do not add up to 100%.
    const short = { ...base, comments: [], vesting_conditions: [conds[0], conds[1], { ...conds[2], next_condition_ids: [] }].map((c, i) => (i === 2 ? { ...c, trigger: { ...(c.trigger as object), period: { length: 1, type: "MONTHS", occurrences: 10, day_of_month: "01" } } } : c)) };
    expect(ocfToTerms(short)).toHaveProperty("problem");
    // A stale marker is ignored when the conditions say otherwise.
    const lying = { ...termsToOcf({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] }), comments: termsToOcf({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] }).comments };
    expect(ocfToTerms(lying)).toEqual({ terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] } });
    expect("curve" in ocfCurve(base)).toBe(true);
  });
});

describe("package reader", () => {
  it("reads a zip whose manifest sits in a folder", async () => {
    const out = buildOcfExport(input());
    const zip = new JSZip();
    for (const [n, c] of Object.entries(out.files)) zip.file(`export/${n}`, serialize(c));
    const { pkg, warnings } = await readOcfPackage("acme.zip", await zip.generateAsync({ type: "uint8array" }));
    expect(warnings).toEqual([]);
    expect(pkg.objects.transactions_files.length).toBeGreaterThan(5);
  });

  it("refuses a path that leaves the zip, a non-OCF JSON, and a manifest .json that needs other files", async () => {
    const out = buildOcfExport(input());
    const m = structuredClone(out.files[MANIFEST_FILE]) as Record<string, { filepath: string; md5: string }[]>;
    m.stakeholders_files = [{ filepath: "../../etc/passwd", md5: "0".repeat(32) }];
    const zip = new JSZip();
    zip.file(MANIFEST_FILE, serialize(m));
    await expect(readOcfPackage("x.zip", await zip.generateAsync({ type: "uint8array" }))).rejects.toThrow(/not in the zip/);
    await expect(readOcfPackage("x.json", new TextEncoder().encode('{"hello":1}'))).rejects.toThrow(/not an OCF manifest/);
    await expect(readOcfPackage("x.json", new TextEncoder().encode(serialize(out.files[MANIFEST_FILE])))).rejects.toThrow(/upload the whole package/);
    await expect(readOcfPackage("x.zip", new TextEncoder().encode("not a zip"))).rejects.toThrow(/not a zip/);
  });

  it("warns when a file was changed after export (md5)", async () => {
    const out = buildOcfExport(input());
    const files = { ...out.files, "Stakeholders.ocf.json": { file_type: "OCF_STAKEHOLDERS_FILE", items: [] } };
    const { warnings } = await readOcfPackage("x.zip", await zipOcf(files));
    expect(warnings.join(" ")).toMatch(/md5 does not match/);
  });
});

describe("round trip: export Acme, import into an empty company", () => {
  it("every active grant comes back as a row with the same holder, type, shares, dates, strike and vesting", async () => {
    const src = input();
    const { pkg, warnings } = await readOcfPackage("acme.zip", await zipOcf(buildOcfExport(src).files));
    expect(warnings).toEqual([]);
    const r = ocfToRows(pkg, { currency: "EUR", companyName: "Empty Co" });
    const active = src.allocations.filter((a) => a.company_id === ACME && !a.cancelled_at);
    expect(r.rows).toHaveLength(active.length);
    const email = new Map(src.members.map((m) => [m.user_id, m.email]));
    const name = new Map(src.members.map((m) => [m.user_id, m.full_name]));
    for (const [i, g] of [...active].sort((a, b) => a.grant_date.localeCompare(b.grant_date)).entries()) {
      const row = r.rows[i];
      const t = grantVestingTerms(g, src.facts)!;
      expect(row.problems).toEqual([]);
      expect(row).toMatchObject({
        email: email.get(g.user_id),
        full_name: name.get(g.user_id),
        equity_type: g.equity_type,
        shares: g.shares,
        grant_date: g.grant_date,
        vesting_start_date: g.vesting_start_date,
        strike_price: g.strike_price,
        status: g.status,
        grant_reference: g.grant_reference,
        cliff_months: t.cliffMonths,
        vesting_months: t.totalMonths,
        yearly_percentages: t.yearlyPercentages,
      });
      if (g.equity_type === "BSA") expect(row.subscription_price).toBe(g.subscription_price);
    }
    // History that is not a grant is listed, never dropped silently.
    const all = r.warnings.join("\n");
    expect(all).toMatch(/cancelled in the package, not imported/);
    expect(all).toMatch(/400 exercised/);
    expect(all).toMatch(/500 cancelled or lapsed/);
    expect(all).toMatch(/left on 2025-02-01/);
    expect(all).toMatch(/Stock plan "Employee equity pool"/);
    expect(all).toMatch(/Valuation of 3.2 EUR/);
    expect(all).toMatch(/importing into "Empty Co"/);
  });

  it("an unknown transaction, a foreign currency and an unsupported award are reported", async () => {
    const out = buildOcfExport(input({ allocations: [acmeGrants()[1]] }));
    const tx = out.files["Transactions.ocf.json"] as { items: OcfObject[] };
    tx.items.push({ id: "conv-1", object_type: "TX_CONVERTIBLE_ISSUANCE", security_id: "c1" });
    tx.items.push({ ...tx.items[0], id: "rsu", security_id: "rsu-1", compensation_type: "RSU", comments: [], custom_id: "RSU-1" });
    tx.items.push({ ...tx.items[0], id: "usd", security_id: "usd-1", exercise_price: { amount: "2", currency: "USD" }, comments: [], custom_id: "USD-1" });
    const { pkg } = await readOcfPackage("x.zip", await zipOcf(out.files));
    const r = ocfToRows(pkg, { currency: "EUR" });
    expect(r.warnings.join(" ")).toMatch(/1 TX_CONVERTIBLE_ISSUANCE: not imported/);
    expect(r.rows.find((x) => x.grant_reference === "RSU-1")!.problems.join(" ")).toMatch(/RSU awards are not supported/);
    expect(r.rows.find((x) => x.grant_reference === "USD-1")!.problems.join(" ")).toMatch(/in USD, the company uses EUR/);
    // Plain OCF options (no Open Cap Table marker) follow the admin's choice.
    expect(ocfToRows(pkg, { currency: "EUR", optionType: "BSPCE" }).rows.find((x) => x.grant_reference === "USD-1")!.equity_type).toBe("BSPCE");
  });
});
