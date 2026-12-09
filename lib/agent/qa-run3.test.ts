import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanyFacts } from "@/lib/company-facts";
import type { DbAllocation } from "@/lib/database.types";
import { grantRow } from "@/lib/test/allocation-fixture";
import type { AgentIdentity } from "./auth";

// QA run 3 on the agent tools: pool and holder figures (#37), vesting reporting, bounds (R2-1,
// R2-2, R2-6), normalisation (R2-7), leaver warning (R2-8), BSA rule (R2-5), archived documents
// (#8), document titles. One in-memory database answers both the agent tools and the admin route,
// so "UI pool == MCP pool" is checked on the same rows.

const COMPANY = "aaaa0000-0000-4000-8000-00000000000a";
const ALICE = "22222222-2222-4222-8222-222222222222";
const TOMAS = "33333333-3333-4333-8333-333333333333";

type Row = Record<string, unknown>;
const { db } = vi.hoisted(() => ({
  db: {
    tables: {} as Record<string, Row[]>,
    facts: null as unknown as CompanyFacts,
    ops: [] as { table: string; method: string; args: unknown[] }[],
    inserted: [] as { table: string; row: Row }[],
  },
}));

function fakeClient() {
  return {
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let insertRow: Row | null = null;
      let lim: number | null = null;
      const q: Record<string, unknown> = {};
      const rec = (method: string, args: unknown[]) => db.ops.push({ table, method, args });
      for (const m of ["select", "order", "update", "or", "gt", "lt", "neq"]) q[m] = (...a: unknown[]) => (rec(m, a), q);
      q.eq = (k: string, v: unknown) => (rec("eq", [k, v]), filters.push((r) => (k.includes("->>") ? true : r[k] === v)), q);
      q.is = (k: string, v: unknown) => (rec("is", [k, v]), filters.push((r) => (r[k] ?? null) === v), q);
      q.in = (k: string, v: unknown[]) => (rec("in", [k, v]), filters.push((r) => v.includes(r[k])), q);
      q.ilike = (k: string, v: string) => (rec("ilike", [k, v]), filters.push((r) => String(r[k]).toLowerCase() === v.replace(/\\/g, "").toLowerCase()), q);
      q.limit = (n: number) => ((lim = n), q);
      q.insert = (row: Row) => {
        insertRow = row;
        db.inserted.push({ table, row });
        return q;
      };
      const rows = () => {
        if (insertRow) return [{ id: "new-id", ...insertRow }];
        const all = (db.tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
        return lim === null ? all : all.slice(0, lim);
      };
      q.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      q.single = q.maybeSingle;
      q.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows(), error: null, count: rows().length }).then(ok, ko);
      return q;
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fakeClient() }));
vi.mock("@/lib/company-facts.server", () => ({ getCompanyFacts: async () => db.facts }));
vi.mock("@/lib/tenant", () => ({
  isHostedMode: () => true,
  requireCompany: async () => ({
    ctx: { companyId: COMPANY, role: "owner", user: { id: "u-owner" }, actor: "admin:owner@acme.test", db: { companyId: COMPANY, ...fakeClient(), rpc: async () => ({ data: false, error: null }) } },
  }),
}));
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true, rateLimitCheck: async () => "allowed", clientIp: () => "1.2.3.4" }));

import { runTool } from "./tools";
import { previewTool } from "./approvals";
import { poolUsage } from "@/lib/company-facts-pool";
import { defaultCompanyFacts } from "@/lib/default-facts";
import * as allocationsRoute from "@/app/api/admin/allocations/route";
import * as membersRoute from "@/app/api/admin/members/route";

function agent(scopes: ("read" | "write")[] = ["read", "write"]): AgentIdentity {
  return { id: "t1", companyId: COMPANY, name: "qa", scopes, mode: "approval", actor: "agent:qa", via: "mcp:QA", clientName: "QA" };
}

const member = (user_id: string, email: string, full_name: string) => ({ id: `m-${user_id}`, user_id, email, full_name, role: "holder", company_id: COMPANY });

beforeEach(() => {
  db.ops = [];
  db.inserted = [];
  db.facts = {
    ...defaultCompanyFacts(),
    esopPoolShares: 10_000,
    fullyDilutedShares: 100_000,
    provenance: {
      esop_pool_shares: { effectiveDate: "2025-01-01", sourceDocument: "AGE", createdBy: "admin:a" },
      fully_diluted_shares: { effectiveDate: "2025-01-01", sourceDocument: "register", createdBy: "admin:a" },
    },
  };
  db.tables = {
    company_members: [member(ALICE, "alice@acme.test", "Alice Martin"), member(TOMAS, "tomas@acme.test", "Tomás Ruiz")],
    allocations: [
      // Alice: no terms of her own, no recorded default -> vesting not recorded.
      grantRow({ id: "a1", user_id: ALICE, shares: 3500, grant_date: "2025-01-01", vesting_start_date: "2025-01-01" }),
      // Tomás: 4y / 1y cliff, left before the cliff -> all 6,000 forfeited, back in the pool.
      grantRow({
        id: "t1",
        user_id: TOMAS,
        shares: 6000,
        grant_date: "2025-01-01",
        vesting_start_date: "2025-01-01",
        cliff_months: 12,
        vesting_months: 48,
        vesting_yearly_pct: [],
        termination_date: "2025-06-01",
      }),
    ] as unknown as Row[],
    documents: [
      { id: "d1", title: "Board minutes", file_name: "pv.pdf", folder: "meetings", superseded_at: null, archived_at: null, created_at: "2026-01-02", company_id: COMPANY },
      { id: "d2", title: "Old board minutes", file_name: "pv-old.pdf", folder: "meetings", superseded_at: null, archived_at: "2026-02-01T00:00:00Z", created_at: "2026-01-01", company_id: COMPANY },
    ],
    pending_changes: [],
  };
});

type CapTable = {
  totals: Record<string, number | null>;
  holders: { email: string; total_shares: number; vested_shares: number | null; grants: { vestedShares: number | null; vesting: string | null }[] }[];
  warnings: string[];
  company_facts: { default_vesting: { recorded: boolean } };
};

describe("#37 pool and holder figures", () => {
  it("MCP pool == UI pool on the same rows (6,500 left, not 500)", async () => {
    const ui = (await (await allocationsRoute.GET()).json()) as { pool: ReturnType<typeof poolUsage> };
    const cap = (await runTool("get_cap_table", {}, { agent: agent() })) as CapTable;
    expect(ui.pool.available).toBe(6500);
    expect(cap.totals.pool_remaining).toBe(ui.pool.available);
    expect(cap.totals.pool_used).toBe(ui.pool.used);
    expect(cap.totals.esop_pool_shares).toBe(ui.pool.poolSize);
    expect(cap.totals.forfeited_shares).toBe(ui.pool.forfeited);
    expect(cap.totals.granted_shares).toBe(9500);
    expect(cap.totals.active_granted_shares).toBe(3500);
    // REST mirror runs the same runTool: same numbers.
  });

  it("list_holders and get_holder agree for a leaver (Tomás: 0 held, 6,000 forfeited)", async () => {
    const list = (await runTool("list_holders", {}, { agent: agent() })) as Record<string, unknown>[];
    const tomasRow = list.find((h) => h.email === "tomas@acme.test")!;
    const tomas = (await runTool("get_holder", { email: "tomas@acme.test" }, { agent: agent() })) as Record<string, unknown>;
    expect(tomasRow).toMatchObject({ active_shares: 0, granted_shares: 6000, forfeited_shares: 6000, remaining_shares: 0, vested_shares: 0 });
    for (const k of ["granted_shares", "vested_shares", "exercised_shares", "forfeited_shares", "remaining_shares"]) expect(tomas[k]).toBe(tomasRow[k]);
    expect(tomas.total_shares).toBe(tomasRow.active_shares);
  });

  it("never reports a vested number when the vesting is not recorded", async () => {
    const alice = (await runTool("get_holder", { email: "alice@acme.test" }, { agent: agent() })) as {
      vested_shares: number | null;
      vested_pct: number | null;
      vesting_note: string;
      grants: { vestedShares: number | null; vesting: unknown }[];
    };
    expect(alice.vested_shares).toBeNull();
    expect(alice.vested_pct).toBeNull();
    expect(alice.vesting_note).toBe("Vesting not recorded on 1 grant(s)");
    expect(alice.grants[0]).toMatchObject({ vestedShares: null, vesting: { recorded: false, label: "Vesting not recorded" }, cliffDate: null });
    const list = (await runTool("list_holders", {}, { agent: agent() })) as Record<string, unknown>[];
    expect(list.find((h) => h.email === "alice@acme.test")).toMatchObject({ vested_shares: null, active_shares: 3500 });
    const cap = (await runTool("get_cap_table", {}, { agent: agent() })) as CapTable;
    expect(cap.totals.grants_without_vesting).toBe(1);
    expect(cap.warnings.join("\n")).toMatch(/1 grant\(s\) have no vesting recorded/);
    expect(cap.company_facts.default_vesting).toMatchObject({ recorded: false });
  });

  it("get_company_facts never presents the code fallback vesting as recorded", async () => {
    const f = (await runTool("get_company_facts", {}, { agent: agent() })) as { defaultVesting: unknown; default_vesting: { recorded: boolean; source: string } };
    expect(f.defaultVesting).toBeNull();
    expect(f.default_vesting.recorded).toBe(false);
    expect(f.default_vesting.source).toMatch(/^not recorded: no default_vesting fact/);
  });
});

const baseGrant = {
  email: "alice@acme.test",
  shares: 100,
  equity_type: "BSPCE",
  grant_date: "2025-03-01",
  strike_price: 1,
  vesting_template: "standard_4y_1y_cliff",
  source_document: "grant letter",
  reason: "QA run 3",
};
const preview = (tool: string, args: Record<string, unknown>) => previewTool(tool, args, { agent: agent() });

describe("create_grant / import_grant validation", () => {
  it("R2-1: 9007199254740993 and 2147483648 shares are refused with a clear message", async () => {
    await expect(preview("create_grant", { ...baseGrant, shares: JSON.parse("9007199254740993") })).rejects.toThrow("shares is too large: at most 2,147,483,647");
    await expect(preview("create_grant", { ...baseGrant, shares: 2147483648 })).rejects.toThrow("shares is too large: at most 2,147,483,647");
    await expect(preview("import_grant", { ...baseGrant, full_name: "New", email: "new@acme.test", shares: 2147483648 })).rejects.toThrow(/too large/);
  });

  it("R2-1: warns when a grant exceeds the pool left or the fully diluted count", async () => {
    const p = await preview("create_grant", { ...baseGrant, shares: 200_000 });
    expect(p.warnings).toEqual(
      expect.arrayContaining([expect.stringMatching(/more than the pool has left \(6,500\)/), expect.stringMatching(/fully diluted share count \(100,000\)/)])
    );
  });

  it("R2-6: date 0001-01-01, 1200-month vesting and strike 1e12 are refused", async () => {
    await expect(preview("create_grant", { ...baseGrant, grant_date: "0001-01-01" })).rejects.toThrow(/between 1900-01-01 and 2100-12-31/);
    const { vesting_template: _t, ...noTemplate } = baseGrant;
    void _t;
    await expect(preview("create_grant", { ...noTemplate, cliff_months: 12, vesting_months: 1200 })).rejects.toThrow("vesting_months is too large: at most 120");
    await expect(preview("create_grant", { ...baseGrant, strike_price: 1e12 })).rejects.toThrow(/strike_price is too large/);
  });

  it("vesting: required, templates stored explicitly, never a silent default", async () => {
    const { vesting_template: _t, ...noVesting } = baseGrant;
    void _t;
    await expect(preview("create_grant", noVesting)).rejects.toThrow(/Vesting is required/);
    const p = await preview("create_grant", { ...baseGrant, vesting_template: "backloaded_4y_10_20_30_40" });
    expect(p.after).toMatchObject({ cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [10, 20, 30, 40] });
    expect(p.summary).toMatch(/vesting: 4 years, 1-year cliff, 10\/20\/30\/40%/);
    const none = await preview("create_grant", { ...baseGrant, vesting_template: "no_vesting" });
    expect(none.after).toMatchObject({ cliff_months: 0, vesting_months: 0, vesting_yearly_pct: [] });
  });

  it("R2-5: a BSA needs subscription_price; 0 only when given", async () => {
    await expect(preview("create_grant", { ...baseGrant, equity_type: "BSA" })).rejects.toThrow(/subscription_price is required for a BSA/);
    const p = await preview("create_grant", { ...baseGrant, equity_type: "BSA", subscription_price: 0 });
    expect(p.after).toMatchObject({ subscription_price: 0 });
  });

  it("R2-8: a new grant to a holder who left is flagged in the warnings and the draft summary", async () => {
    const p = await preview("create_grant", { ...baseGrant, email: "tomas@acme.test" });
    expect(p.warnings?.join()).toMatch(/This holder left the company on 2025-06-01/);
    expect(p.summary).toMatch(/\(warning: this holder left on 2025-06-01\)$/);
    const i = await preview("import_grant", { ...baseGrant, email: "tomas@acme.test", full_name: "Tomás Ruiz", allow_duplicate: true });
    expect(i.summary).toMatch(/warning: this holder left on 2025-06-01/);
    const ok = await preview("create_grant", baseGrant);
    expect(ok.summary).not.toMatch(/warning/);
  });

  it("R2-7: names are normalised (HTML, RTL override, zero-width)", async () => {
    const p = await preview("import_grant", {
      ...baseGrant,
      email: "eve@acme.test",
      full_name: "<b>Eve</b>‮ Mar​tin",
      grant_reference: "BSPCE​ 2026-1",
    });
    expect((p.after as { holder: { full_name: string }; grant: { grant_reference: string } }).holder.full_name).toBe("Eve Martin");
    expect((p.after as { grant: { grant_reference: string } }).grant.grant_reference).toBe("BSPCE 2026-1");
    const u = await preview("upsert_holder", { email: "alice@acme.test", full_name: "Alice⁦ <i>Martin</i>", reason: "rename" });
    expect(u.summary).toBe("No change needed");
  });
});

describe("set_company_fact bounds (R2-2)", () => {
  const fact = (key: string, value: unknown) => preview("set_company_fact", { key, value, effective_date: "2026-01-01", source_document: "register", reason: "QA" });
  it("refuses fully_diluted_shares 1e20, a huge valuation and a 1200-month default vesting", async () => {
    await expect(fact("fully_diluted_shares", 1e20)).rejects.toThrow("fully_diluted_shares is too large: at most 2,147,483,647");
    await expect(fact("valuation", 1e14)).rejects.toThrow(/valuation is too large/);
    await expect(fact("default_vesting", { cliffMonths: 12, totalMonths: 1200, yearlyPercentages: [] })).rejects.toThrow(/between 0 and 120/);
    await expect(fact("fully_diluted_shares", 100_000)).resolves.toMatchObject({ entity: "company_facts" });
  });

  it("update_grant and record_exercise use the same share bounds", async () => {
    db.tables.allocations.push(grantRow({ id: "11111111-1111-4111-8111-111111111111", user_id: ALICE }) as unknown as Row);
    await expect(preview("update_grant", { grant_id: "11111111-1111-4111-8111-111111111111", changes: { shares: 2147483648 }, source_document: "x doc", reason: "r" })).rejects.toThrow(
      /too large/
    );
    await expect(
      preview("record_exercise", { grant_id: "11111111-1111-4111-8111-111111111111", exercised_shares: 2147483648, exercise_date: "2025-01-01", source_document: "x doc", reason: "r" })
    ).rejects.toThrow(/too large/);
  });
});

describe("vesting not recorded: nothing is computed from a made-up schedule", () => {
  it("record_exercise and set_pending_exercise say the vested check could not be made", async () => {
    // Alice's grant a1 has no terms and the company no recorded default.
    db.tables.allocations.push(grantRow({ id: "55555555-5555-4555-8555-555555555555", user_id: ALICE, shares: 1000 }) as unknown as Row);
    const id = "55555555-5555-4555-8555-555555555555";
    const ex = await preview("record_exercise", { grant_id: id, exercised_shares: 900, exercise_date: "2025-02-01", source_document: "form", reason: "r" });
    expect(ex.warnings).toEqual([expect.stringMatching(/^Vesting not recorded for this grant/)]);
    const pend = await preview("set_pending_exercise", { grant_id: id, pending_shares: 900, source_document: "form", reason: "r" });
    expect(pend.warnings).toEqual([expect.stringMatching(/^Vesting not recorded for this grant/)]);
  });
});

describe("#8 archived documents", () => {
  it("search_documents excludes archived documents unless include_archived", async () => {
    const plain = (await runTool("search_documents", {}, { agent: agent(["read"]) })) as { id: string }[];
    expect(plain.map((d) => d.id)).toEqual(["d1"]);
    const all = (await runTool("search_documents", { include_archived: true }, { agent: agent(["read"]) })) as { id: string; archived_at: string | null }[];
    expect(all.map((d) => d.id)).toEqual(["d1", "d2"]);
    expect(all[1].archived_at).toBe("2026-02-01T00:00:00Z");
    const byText = (await runTool("search_documents", { query: "board" }, { agent: agent(["read"]) })) as { id: string }[];
    expect(byText.map((d) => d.id)).toEqual(["d1"]);
  });
});

describe("attach_document title", () => {
  it("a path-like title is never stored as a path; the default title is the cleaned file name", async () => {
    const p = await previewTool(
      "attach_document",
      { document_id: "44444444-4444-4444-8444-444444444444", file_name: "../../etc/passwd.pdf", title: "../../etc/passwd.pdf", folder: "other", staged_path: `${COMPANY}/other/44444444-4444-4444-8444-444444444444.pdf`, sha256: "ab", reason: "QA" },
      { agent: agent() }
    );
    expect((p.after as { title: string; file_name: string }).title).toBe("passwd.pdf");
    expect((p.after as { file_name: string }).file_name).toBe("passwd.pdf");
    const d = await previewTool(
      "attach_document",
      { document_id: "44444444-4444-4444-8444-444444444444", file_name: "../../etc/passwd.pdf", folder: "other", staged_path: `${COMPANY}/other/44444444-4444-4444-8444-444444444444.pdf`, sha256: "ab", reason: "QA" },
      { agent: agent() }
    );
    expect((d.after as { title: string }).title).toBe("passwd.pdf");
  });
});

describe("what already worked still works", () => {
  it("a read token cannot write; the company never comes from arguments", async () => {
    await expect(runTool("create_grant", baseGrant, { agent: agent(["read"]) })).rejects.toThrow(/lacks the 'write' scope/);
    await expect(runTool("get_cap_table", { company_id: "other" }, { agent: agent() })).rejects.toThrow(/Unknown argument/);
  });

  it("approval mode is the default: a write becomes a draft", async () => {
    db.tables.pending_changes = [];
    const r = (await runTool("create_grant", baseGrant, { agent: agent() })) as { status: string };
    expect(r.status).toBe("pending_approval");
    expect(db.inserted.some((i) => i.table === "allocations")).toBe(false);
    expect(db.inserted.some((i) => i.table === "pending_changes")).toBe(true);
  });

  it("rows passed to the pool are the same the admin route reads", () => {
    const rows = db.tables.allocations as unknown as DbAllocation[];
    expect(poolUsage(rows, db.facts).available).toBe(6500);
  });
});

describe("admin routes use the same bounds (R2-1, R2-6)", () => {
  const post = (body: unknown) => new Request("http://x/api/admin", { method: "POST", body: JSON.stringify(body) });
  it("Add allocation: 2147483648 / 9007199254740993 / '12abc' shares and year 0001 are a clear 400", async () => {
    const base = { userId: ALICE, grantDate: "2025-01-01", equityType: "BSPCE", strikePrice: 1 };
    for (const shares of [2147483648, "9007199254740993", "12abc"]) {
      const r = await allocationsRoute.POST(post({ ...base, shares }));
      expect(r.status).toBe(400);
      expect((await r.json()).error).toMatch(/too large: at most 2,147,483,647|whole number/);
    }
    const old = await allocationsRoute.POST(post({ ...base, shares: 10, grantDate: "0001-01-01" }));
    expect(old.status).toBe(400);
    expect((await old.json()).error).toMatch(/between 1900-01-01 and 2100-12-31/);
    expect(db.inserted.filter((i) => i.table === "allocations")).toHaveLength(0);
  });

  it("Add member: oversized shares refused before any login is created", async () => {
    const r = await membersRoute.POST(post({ fullName: "<b>Zoe</b>", email: "zoe@acme.test", shares: 2147483648, vestingStartDate: "2025-01-01" }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("Shares is too large: at most 2,147,483,647");
    expect(db.inserted).toHaveLength(0);
  });
});
