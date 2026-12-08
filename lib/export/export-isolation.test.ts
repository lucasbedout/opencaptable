import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import type { AgentIdentity } from "@/lib/agent/auth";

// The CSV export routes and the export_cap_table tool against an in-memory database that holds two
// companies and honours the filters it is given. The real tenantDb sits in between, as in
// production: an admin of company A, or a token of company A, must only ever get A's rows, a
// holder gets 403, and every export lands in the audit log of the caller's company.

const A = "aaaa0000-0000-4000-8000-00000000000a";
const B = "bbbb0000-0000-4000-8000-00000000000b";

type Row = Record<string, unknown>;
const { db } = vi.hoisted(() => ({
  db: {
    tables: {} as Record<string, Row[]>,
    failInsert: false,
    session: { company: "", role: "owner" as "owner" | "admin" | "holder", mfaRequired: false },
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let insert: Row | Row[] | null = null;
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.order = () => chain;
      chain.limit = () => chain;
      chain.eq = (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return chain;
      };
      chain.is = (col: string, val: unknown) => {
        filters.push((r) => (r[col] ?? null) === val);
        return chain;
      };
      chain.insert = (values: Row | Row[]) => {
        insert = values;
        return chain;
      };
      const run = () => {
        if (insert) {
          if (db.failInsert) return { data: null, error: { message: "boom" } };
          db.tables[table] = [...(db.tables[table] ?? []), ...(Array.isArray(insert) ? insert : [insert])];
          return { data: null, error: null };
        }
        return { data: (db.tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null };
      };
      chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject);
      return chain;
    },
  }),
}));

vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return { getCompanyFacts: async () => defaultCompanyFacts() };
});
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));

vi.mock("@/lib/tenant", async () => {
  const { tenantDb } = await import("@/lib/tenant-db");
  return {
    requireCompany: async (opts: { admin?: boolean } = {}) => {
      const s = db.session;
      if (!s.company) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
      const adminRole = s.role === "owner" || s.role === "admin";
      if (opts.admin && !adminRole) return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
      if (opts.admin && s.mfaRequired) return { response: NextResponse.json({ error: "mfa_required" }, { status: 403 }) };
      return {
        ctx: {
          companyId: s.company,
          company: { id: s.company, short_name: s.company === A ? "acme" : "globex" },
          role: s.role,
          user: { id: `user-${s.company}` },
          actor: `admin:owner@${s.company === A ? "acme" : "globex"}.test`,
          db: tenantDb(s.company),
        },
      };
    },
  };
});

import { GET as capTableCsv } from "@/app/api/admin/export/cap-table.csv/route";
import { GET as holdersCsv } from "@/app/api/admin/export/holders.csv/route";
import { runTool, TOOLS } from "@/lib/agent/tools";

function seed() {
  const grant = (company: string, id: string, user: string, ref: string, shares: number) => ({
    id,
    company_id: company,
    user_id: user,
    grant_date: "2024-01-01",
    vesting_start_date: "2024-01-01",
    shares,
    equity_type: "BSPCE",
    strike_price: 1,
    subscription_price: 0,
    status: "signed",
    grant_reference: ref,
    cliff_months: 12,
    vesting_months: 48,
    vesting_yearly_pct: null,
    termination_date: null,
    cancelled_at: null,
    exercised_shares: 0,
    lapsed_shares: 0,
    pending_exercise_shares: 0,
  });
  db.tables = {
    allocations: [grant(A, "ga1", "ua1", "ACME-1", 1000), grant(A, "ga2", "ub1", "ACME-ZOE", 50), grant(B, "gb1", "ub2", "GLOBEX-1", 7777), grant(B, "gb2", "ub1", "GLOBEX-ZOE", 60)],
    company_members: [
      { company_id: A, user_id: "ua1", email: "bruno@acme.test", full_name: "Bruno Acme", role: "holder" },
      { company_id: A, user_id: "ub1", email: "zoe@both.test", full_name: "Zoe Both", role: "holder" },
      { company_id: B, user_id: "ub2", email: "helene@globex.test", full_name: "Helene Globex", role: "holder" },
      { company_id: B, user_id: "ub1", email: "zoe@both.test", full_name: "Zoe at Globex", role: "admin" },
    ],
    equity_audit_log: [],
  };
}

const GLOBEX_MARKERS = ["globex", "Globex", "GLOBEX", "7777", B];

function agent(company: string, scopes: ("read" | "write")[] = ["read"]): AgentIdentity {
  return { id: "t1", companyId: company, name: "reader", scopes, mode: "approval", actor: "agent:reader", via: "api", clientName: null };
}

beforeEach(() => {
  seed();
  db.failInsert = false;
  db.session = { company: A, role: "owner", mfaRequired: false };
});

describe("admin CSV export routes", () => {
  for (const [path, handler] of [
    ["cap-table.csv", capTableCsv],
    ["holders.csv", holdersCsv],
  ] as const) {
    it(`${path}: not signed in gets 401`, async () => {
      db.session.company = "";
      expect((await handler()).status).toBe(401);
    });
    it(`${path}: a holder gets 403 and nothing is audited`, async () => {
      db.session.role = "holder";
      const r = await handler();
      expect(r.status).toBe(403);
      expect(db.tables.equity_audit_log).toHaveLength(0);
    });
    it(`${path}: an admin without MFA when required gets 403`, async () => {
      db.session.role = "admin";
      db.session.mfaRequired = true;
      expect((await handler()).status).toBe(403);
    });
    it(`${path}: an admin of company A only ever gets company A rows`, async () => {
      const r = await handler();
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/csv");
      expect(r.headers.get("content-disposition")).toMatch(new RegExp(`attachment; filename="acme-(cap-table|holders)-\\d{4}-\\d{2}-\\d{2}\\.csv"`));
      const bytes = new Uint8Array(await r.arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM for Excel
      const body = new TextDecoder().decode(bytes);
      expect(body).toContain("bruno@acme.test");
      expect(body).toContain("Zoe Both");
      for (const m of GLOBEX_MARKERS) expect(body).not.toContain(m);
    });
    it(`${path}: the export is audited in the caller's company, with the caller`, async () => {
      await handler();
      expect(db.tables.equity_audit_log).toHaveLength(1);
      const e = db.tables.equity_audit_log[0];
      expect(e).toMatchObject({ company_id: A, actor: "admin:owner@acme.test", action: "EXPORT", entity: "exports", via: "admin-ui" });
      expect((e.after as Row).format).toBe("csv");
    });
    it(`${path}: if the audit entry cannot be written, nothing is delivered`, async () => {
      db.failInsert = true;
      const r = await handler();
      expect(r.status).toBe(503);
      expect(r.headers.get("retry-after")).toBe("30");
      expect(await r.text()).not.toContain("bruno@acme.test");
    });
  }

  it("the cap table has one row per active grant of the company", async () => {
    db.tables.allocations.push({ ...db.tables.allocations[0], id: "ga3", cancelled_at: "2025-01-01T00:00:00Z" });
    const body = await (await capTableCsv()).text();
    const lines = body.trimEnd().split("\r\n");
    expect(lines).toHaveLength(3); // header + ACME-1 + ACME-ZOE
    expect(body).toContain("ACME-1");
    expect(body).toContain("ACME-ZOE");
  });

  it("company B's admin gets only company B", async () => {
    db.session.company = B;
    const body = await (await capTableCsv()).text();
    expect(body).toContain("GLOBEX-1");
    for (const m of ["acme", "ACME", "bruno@acme.test"]) expect(body).not.toContain(m);
    expect(db.tables.equity_audit_log[0].company_id).toBe(B);
  });
});

describe("export_cap_table agent tool", () => {
  it("is a read tool in TOOLS, listed once", () => {
    const t = TOOLS.filter((x) => x.name === "export_cap_table");
    expect(t).toHaveLength(1);
    expect(t[0].scope).toBe("read");
  });

  it("a read token gets its own company's CSV, audited with the agent as actor", async () => {
    const r = (await runTool("export_cap_table", { format: "csv" }, { agent: agent(A) })) as { csv: string; row_count: number; filename: string };
    expect(r.row_count).toBe(2);
    expect(r.filename).toMatch(/^cap-table-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(r.csv.charCodeAt(0)).toBe(0xfeff);
    expect(r.csv).toContain("bruno@acme.test");
    for (const m of GLOBEX_MARKERS) expect(r.csv).not.toContain(m);
    expect(db.tables.equity_audit_log).toEqual([expect.objectContaining({ company_id: A, actor: "agent:reader", via: "api", entity: "exports", action: "EXPORT" })]);
  });

  it("json format and the holders view stay in the token's company", async () => {
    const r = (await runTool("export_cap_table", { format: "json", view: "holders" }, { agent: agent(B) })) as { rows: Row[]; view: string };
    expect(r.view).toBe("holders");
    expect(r.rows.map((x) => x.email).sort()).toEqual(["helene@globex.test", "zoe@both.test"]);
    expect(JSON.stringify(r)).not.toContain("acme");
    expect(db.tables.equity_audit_log[0]).toMatchObject({ company_id: B, entity_id: "holders" });
  });

  it("a company id in the arguments is refused", async () => {
    await expect(runTool("export_cap_table", { format: "csv", company_id: B }, { agent: agent(A) })).rejects.toThrow(/Unknown argument/);
    expect(db.tables.equity_audit_log).toHaveLength(0);
  });

  it("bad format or view is invalid_input", async () => {
    await expect(runTool("export_cap_table", { format: "xlsx" }, { agent: agent(A) })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(runTool("export_cap_table", { view: "everything" }, { agent: agent(A) })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("the audit write failing means no data and an unavailable error", async () => {
    db.failInsert = true;
    await expect(runTool("export_cap_table", {}, { agent: agent(A) })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("a read token still cannot call a write tool", async () => {
    await expect(
      runTool("cancel_grant", { grant_id: "00000000-0000-4000-8000-000000000001", source_document: "x", reason: "x" }, { agent: agent(A) })
    ).rejects.toMatchObject({ code: "forbidden" });
  });
});
