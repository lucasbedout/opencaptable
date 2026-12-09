import { beforeEach, describe, expect, it, vi } from "vitest";

// Vesting on the admin routes (QA run 3): every new grant states its vesting through a template,
// an existing grant's vesting is set through the audited PATCH, and the company default vesting is
// a dated, attributed company_facts row. The session guard and company-scoped client are fakes.

type Call = { table: string; op: string; args: unknown[] };
const COMPANY = "aaaa0000-0000-4000-8000-00000000000a";
const { box } = vi.hoisted(() => ({
  box: { calls: [] as Call[], results: {} as Record<string, unknown>, admin: true },
}));

function fakeDb() {
  return {
    companyId: COMPANY,
    // invite_declined_recently: nobody declined.
    rpc: async () => ({ data: false, error: null }),
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const op of ["select", "insert", "update", "eq", "is", "in", "order", "limit"]) {
        b[op] = (...args: unknown[]) => {
          box.calls.push({ table, op, args });
          return b;
        };
      }
      const result = () => (box.results[table] ?? { data: [], error: null }) as { data: unknown };
      b.maybeSingle = async () => {
        const r = result();
        return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data };
      };
      b.single = b.maybeSingle;
      b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject);
      return b;
    },
  };
}

vi.mock("@/lib/tenant", () => ({
  isHostedMode: () => true,
  requireCompany: async () => {
    if (!box.admin) {
      const { NextResponse } = await import("next/server");
      return { response: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
    }
    return {
      ctx: {
        companyId: COMPANY,
        role: "owner",
        user: { id: "u-owner", email: "owner@acme.test" },
        actor: "admin:owner@acme.test",
        db: fakeDb(),
        company: { name: "Acme" },
        membership: { full_name: "Owner" },
      },
    };
  },
}));
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));
vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return { getCompanyFacts: async () => ({ ...defaultCompanyFacts(), strikeTiers: [] }) };
});
vi.mock("@/lib/accounts.server", () => ({
  AccountError: class AccountError extends Error {},
  ensureLogin: async () => ({ userId: "33333333-3333-4333-8333-333333333333" }),
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
}));
vi.mock("@/lib/magic-link.server", () => ({ sendMagicLink: async () => null }));

import * as allocationsRoute from "@/app/api/admin/allocations/route";
import * as membersRoute from "@/app/api/admin/members/route";
import * as defaultVestingRoute from "@/app/api/admin/default-vesting/route";

const HOLDER = "22222222-2222-4222-8222-222222222222";
const GRANT = "44444444-4444-4444-8444-444444444444";
const req = (url: string, method: string, body: unknown) =>
  new Request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const callsOf = (table: string, op: string) =>
  box.calls.filter((c) => c.table === table && c.op === op).map((c) => c.args[0] as Record<string, unknown>);

beforeEach(() => {
  box.calls = [];
  box.admin = true;
  box.results = {
    company_members: { data: [{ user_id: HOLDER }], error: null },
    allocations: { data: [{ id: GRANT }], error: null },
    company_facts: { data: { id: "f1", key: "default_vesting" }, error: null },
  };
});

describe("POST /api/admin/allocations: vesting is required", () => {
  const add = (extra: Record<string, unknown>) =>
    allocationsRoute.POST(
      req("http://x/api/admin/allocations", "POST", { userId: HOLDER, grantDate: "2025-03-01", shares: 100, equityType: "BSPCE", strikePrice: 1, ...extra })
    );

  it("refuses a grant without vesting", async () => {
    const r = await add({});
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/vesting is required/);
    expect(callsOf("allocations", "insert")).toHaveLength(0);
  });

  it("stores the template's terms on the grant", async () => {
    expect((await add({ vesting: { template: "backloaded_4y_10_20_30_40" } })).status).toBe(200);
    expect(callsOf("allocations", "insert")[0]).toMatchObject({ cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [10, 20, 30, 40] });
  });

  it("No vesting is explicit: 0 months, no cliff", async () => {
    expect((await add({ vesting: { template: "no_vesting" } })).status).toBe(200);
    expect(callsOf("allocations", "insert")[0]).toMatchObject({ cliff_months: 0, vesting_months: 0, vesting_yearly_pct: [] });
  });

  it("Custom takes cliff, length and yearly %, and rejects nonsense", async () => {
    expect((await add({ vesting: { template: "custom", cliffMonths: "6", totalMonths: "24", yearlyPercentages: "40/60" } })).status).toBe(200);
    expect(callsOf("allocations", "insert")[0]).toMatchObject({ cliff_months: 6, vesting_months: 24, vesting_yearly_pct: [40, 60] });
    for (const bad of [
      { template: "custom", totalMonths: 1200 },
      { template: "custom", cliffMonths: 24, totalMonths: 12 },
      { template: "custom", totalMonths: 48, yearlyPercentages: "10/20" },
      { template: "four_years" },
    ]) {
      expect((await add({ vesting: bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });
});

describe("PATCH /api/admin/allocations { id, vesting }", () => {
  it("sets the vesting through the same audited update", async () => {
    const r = await allocationsRoute.PATCH(req("http://x/api/admin/allocations", "PATCH", { id: GRANT, vesting: { template: "3y_1y_cliff" } }));
    expect(r.status).toBe(200);
    expect(callsOf("allocations", "update")[0]).toMatchObject({
      cliff_months: 12,
      vesting_months: 36,
      vesting_yearly_pct: [],
      updated_by: "admin:owner@acme.test",
      changed_via: "admin-ui",
      change_reason: "Vesting set to 3y_1y_cliff from admin UI",
    });
    // Pinned to the grant and to active grants only (ctx.db adds the company).
    expect(box.calls.some((c) => c.table === "allocations" && c.op === "eq" && c.args[0] === "id" && c.args[1] === GRANT)).toBe(true);
  });

  it("404 when the grant is not in this company", async () => {
    box.results.allocations = { data: [], error: null };
    const r = await allocationsRoute.PATCH(req("http://x/api/admin/allocations", "PATCH", { id: GRANT, vesting: { template: "no_vesting" } }));
    expect(r.status).toBe(404);
  });

  it("refuses a bad template, keeps the status toggle", async () => {
    expect((await allocationsRoute.PATCH(req("http://x/api/admin/allocations", "PATCH", { id: GRANT, vesting: { template: "x" } }))).status).toBe(400);
    expect((await allocationsRoute.PATCH(req("http://x/api/admin/allocations", "PATCH", { id: GRANT, status: "promised" }))).status).toBe(200);
  });

  it("is admin only", async () => {
    box.admin = false;
    const r = await allocationsRoute.PATCH(req("http://x/api/admin/allocations", "PATCH", { id: GRANT, vesting: { template: "no_vesting" } }));
    expect(r.status).toBe(403);
    expect(callsOf("allocations", "update")).toHaveLength(0);
  });
});

describe("GET /api/admin/allocations reports grants without vesting", () => {
  it("vestedShares null and the count for the banner, never a code default", async () => {
    box.results.allocations = {
      data: [
        { id: "a", user_id: HOLDER, grant_date: "2024-01-01", vesting_start_date: "2024-01-01", shares: 4800, equity_type: "BSPCE", strike_price: 1, status: "signed", cliff_months: null, vesting_months: null, vesting_yearly_pct: null },
        { id: "b", user_id: HOLDER, grant_date: "2024-01-01", vesting_start_date: "2024-01-01", shares: 1000, equity_type: "BSA", strike_price: 1, status: "signed", cliff_months: 0, vesting_months: 0, vesting_yearly_pct: [] },
      ],
      error: null,
    };
    const body = await (await allocationsRoute.GET()).json();
    expect(body.withoutVesting).toBe(1);
    const [a, b] = body.allocations;
    expect(a.vestedShares).toBeNull();
    expect(a.vesting).toEqual({ recorded: false, label: "Vesting not recorded" });
    expect(b.vestedShares).toBe(1000);
    expect(b.vesting).toMatchObject({ recorded: true, source: "grant", totalMonths: 0 });
  });
});

describe("POST /api/admin/members: the first grant needs vesting too", () => {
  const add = (extra: Record<string, unknown>) =>
    membersRoute.POST(
      req("http://x/api/admin/members", "POST", { fullName: "Marie", email: "marie@acme.test", shares: 500, vestingStartDate: "2025-01-01", strikePrice: 1, ...extra })
    );
  beforeEach(() => {
    box.results.company_members = { data: [], error: null };
  });

  it("refuses before creating anything", async () => {
    const r = await add({});
    expect(r.status).toBe(400);
    expect(callsOf("company_members", "insert")).toHaveLength(0);
  });

  it("stores the chosen vesting on the first grant", async () => {
    expect((await add({ vesting: { template: "standard_4y_1y_cliff" } })).status).toBe(200);
    expect(callsOf("allocations", "insert")[0]).toMatchObject({ cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [] });
  });
});

describe("POST /api/admin/default-vesting", () => {
  it("writes a dated, attributed default_vesting fact (audited by the company_facts trigger)", async () => {
    const r = await defaultVestingRoute.POST(req("http://x/api/admin/default-vesting", "POST", { vesting: { template: "backloaded_4y_10_20_30_40" } }));
    expect(r.status).toBe(200);
    const row = callsOf("company_facts", "insert")[0];
    expect(row).toMatchObject({
      key: "default_vesting",
      value: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
      created_by: "admin:owner@acme.test",
      changed_via: "admin-ui",
    });
    expect(row.effective_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(row).not.toHaveProperty("company_id"); // stamped by ctx.db, never from the request
  });

  it("refuses a missing or invalid template and non-admins", async () => {
    expect((await defaultVestingRoute.POST(req("http://x/api/admin/default-vesting", "POST", {}))).status).toBe(400);
    expect((await defaultVestingRoute.POST(req("http://x/api/admin/default-vesting", "POST", { vesting: { template: "custom", totalMonths: -1 } }))).status).toBe(400);
    box.admin = false;
    expect((await defaultVestingRoute.POST(req("http://x/api/admin/default-vesting", "POST", { vesting: { template: "no_vesting" } }))).status).toBe(403);
    expect(callsOf("company_facts", "insert")).toHaveLength(0);
  });

  it("ignores a company id in the body", async () => {
    await defaultVestingRoute.POST(
      req("http://x/api/admin/default-vesting", "POST", { vesting: { template: "no_vesting" }, company_id: "bbbb0000-0000-4000-8000-00000000000b" })
    );
    expect(callsOf("company_facts", "insert")[0]).not.toHaveProperty("company_id");
  });
});
