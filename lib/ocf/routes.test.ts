// OCF routes with the session guard and the company-scoped client replaced by an in-memory fake that
// keeps rows per company (like tenantDb, every read only sees the caller's company). Checks: who may
// export, the audit entry, isolation between two companies, and the import drafting every grant of
// an exported package (round trip through the real upload and import routes).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import JSZip from "jszip";
import type { DbAllocation } from "@/lib/database.types";
import { grantRow } from "@/lib/test/allocation-fixture";

const ACME = "aaaa0000-0000-4000-8000-00000000000a";
const EMPTY = "cccc0000-0000-4000-8000-00000000000c";
const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";

const { box } = vi.hoisted(() => ({
  box: {
    role: "owner" as "owner" | "admin" | "holder",
    mfaRequired: false,
    company: "aaaa0000-0000-4000-8000-00000000000a",
    rows: {} as Record<string, Record<string, unknown>[]>,
    storage: new Map<string, Uint8Array>(),
    auditFails: false,
    proposed: [] as { tool: string; args: Record<string, unknown>; companyId: string }[],
    stored: [] as { companyId: string; fileName: string; folder: string; ocf: boolean }[],
  },
}));

function fakeDb(companyId: string) {
  return {
    companyId,
    from(table: string) {
      let insert: Record<string, unknown> | null = null;
      let range: [number, number] | null = null;
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "is", "order", "limit", "neq", "in"]) b[op] = () => b;
      b.range = (f: number, t: number) => ((range = [f, t]), b);
      b.insert = (v: Record<string, unknown>) => ((insert = { ...v, company_id: companyId }), b);
      const result = () => {
        if (insert) {
          if (table === "equity_audit_log" && box.auditFails) return { data: null, error: { message: "down" } };
          (box.rows[table] ??= []).push(insert);
          return { data: insert, error: null };
        }
        const all = (box.rows[table] ?? []).filter((r) => r.company_id === companyId);
        return { data: range ? all.slice(range[0], range[1] + 1) : all, error: null };
      };
      b.maybeSingle = async () => ({ ...result(), data: [result().data].flat()[0] ?? null });
      b.single = b.maybeSingle;
      b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
      return b;
    },
    storage: {
      path: (rest: string) => `${companyId}/${rest}`,
      upload: async (_b: string, path: string, bytes: Uint8Array) => {
        if (!path.startsWith(`${companyId}/`)) throw new Error("outside company");
        box.storage.set(path, bytes);
        return { error: null };
      },
      download: async (_b: string, path: string) => {
        if (!path.startsWith(`${companyId}/`)) throw new Error("outside company");
        const bytes = box.storage.get(path);
        return bytes ? { data: new Blob([Buffer.from(bytes)]), error: null } : { data: null, error: { message: "not found" } };
      },
    },
  };
}

const COMPANIES: Record<string, { id: string; name: string; short_name: string; currency: string; country: string | null }> = {
  [ACME]: { id: ACME, name: "Acme SAS", short_name: "Acme", currency: "EUR", country: "FR" },
  [EMPTY]: { id: EMPTY, name: "Empty Co", short_name: "Empty", currency: "EUR", country: "FR" },
  [GLOBEX]: { id: GLOBEX, name: "Globex", short_name: "Globex", currency: "USD", country: "US" },
};

vi.mock("@/lib/tenant", () => ({
  requireCompany: async (opts: { admin?: boolean } = {}) => {
    const adminRole = box.role === "owner" || box.role === "admin";
    if (opts.admin && !adminRole) return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    if (opts.admin && box.mfaRequired) return { response: NextResponse.json({ error: "mfa_required" }, { status: 403 }) };
    return {
      ctx: {
        companyId: box.company,
        role: box.role,
        adminRole,
        mfaRequired: adminRole && box.mfaRequired,
        mfaEnrolled: true,
        user: { id: "u" },
        actor: "admin:owner@acme.test",
        db: fakeDb(box.company),
      },
    };
  },
  companyById: async (id: string) => COMPANIES[id] ?? null,
  companyCreatedAt: async () => "2026-01-05T09:00:00Z",
}));
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));
vi.mock("@/lib/onboarding-events.server", () => ({ recordOnboardingEvent: async () => {}, companyStepSeen: async () => true }));
vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return {
    getCompanyFacts: async () => ({
      ...defaultCompanyFacts(),
      esopPoolShares: 100000,
      source: "database",
      defaultVesting: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
      provenance: { default_vesting: { effectiveDate: "2024-01-01", sourceDocument: "board", createdBy: "x" } },
    }),
  };
});
vi.mock("@/lib/agent/approvals", () => ({
  MAX_PENDING_WITH_IMPORT: 500,
  proposeChange: async (tool: string, args: Record<string, unknown>, agent: { companyId: string }) => {
    box.proposed.push({ tool, args, companyId: agent.companyId });
    return { status: "pending_approval", change_id: `chg-${box.proposed.length}`, summary: `${tool} ${String(args.email)}` };
  },
}));
vi.mock("@/lib/agent/tools", () => ({ ToolError: class ToolError extends Error {} }));
vi.mock("@/lib/documents.server", async (orig) => {
  const actual = await orig<typeof import("@/lib/documents.server")>();
  return {
    ...actual,
    storeDocument: async (db: { companyId: string }, input: { fileName: string; folder: string; ocfPackage?: boolean; bytes: Uint8Array }) => {
      actual.detectMimeType(input.fileName, input.bytes, { ocfPackage: input.ocfPackage });
      box.stored.push({ companyId: db.companyId, fileName: input.fileName, folder: input.folder, ocf: input.ocfPackage === true });
      return { id: "dddddddd-0000-4000-8000-000000000001", file_name: input.fileName };
    },
  };
});

import * as exportRoute from "@/app/api/admin/export/ocf/route";
import * as uploadRoute from "@/app/api/onboarding/upload/route";
import * as importRoute from "@/app/api/onboarding/import/route";

const BRUNO = "22222222-2222-4222-8222-222222222222";
const CHLOE = "33333333-3333-4333-8333-333333333333";
const IGOR = "77777777-7777-4777-8777-777777777777";
const acmeGrants: DbAllocation[] = [
  grantRow({ id: "aaaaaaaa-0000-4000-8000-000000000001", user_id: BRUNO, shares: 4800, grant_date: "2024-03-01", strike_price: 1.5, cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [] }),
  grantRow({ id: "aaaaaaaa-0000-4000-8000-000000000002", user_id: CHLOE, equity_type: "BSA", shares: 300, grant_date: "2025-01-20", vesting_start_date: null, strike_price: 3.2, subscription_price: 0.5, cliff_months: 0, vesting_months: 24, vesting_yearly_pct: [] }),
  grantRow({ id: "aaaaaaaa-0000-4000-8000-000000000003", user_id: CHLOE, equity_type: "SO", shares: 1000, grant_date: "2024-06-10", vesting_start_date: null, strike_price: 2 }),
];

beforeEach(() => {
  box.role = "owner";
  box.mfaRequired = false;
  box.company = ACME;
  box.storage = new Map();
  box.auditFails = false;
  box.proposed = [];
  box.stored = [];
  box.rows = {
    company_members: [
      { company_id: ACME, user_id: BRUNO, email: "bruno@acme.test", full_name: "Bruno Petit" },
      { company_id: ACME, user_id: CHLOE, email: "chloe@acme.test", full_name: "Chloe Durand" },
      { company_id: GLOBEX, user_id: IGOR, email: "igor@globex.test", full_name: "Igor Globex" },
    ],
    allocations: [...acmeGrants, grantRow({ id: "bbbbbbbb-0000-4000-8000-000000000001", company_id: GLOBEX, user_id: IGOR, shares: 777, strike_price: 9 })],
  };
});

async function unzipText(r: Response): Promise<string> {
  const zip = await JSZip.loadAsync(new Uint8Array(await r.arrayBuffer()));
  const parts = await Promise.all(Object.values(zip.files).map((f) => f.async("string")));
  return parts.join("\n");
}

describe("GET /api/admin/export/ocf", () => {
  it("a holder and an admin without MFA get 403, nothing is audited", async () => {
    for (const [role, mfa] of [["holder", false], ["admin", true]] as const) {
      box.role = role;
      box.mfaRequired = mfa;
      expect((await exportRoute.GET()).status).toBe(403);
    }
    expect(box.rows.equity_audit_log ?? []).toHaveLength(0);
  });

  it("the owner gets a zip of their company only, and the export is audited", async () => {
    const r = await exportRoute.GET();
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toBe("application/zip");
    expect(r.headers.get("Content-Disposition")).toMatch(/attachment; filename="acme-sas-ocf-\d{4}-\d{2}-\d{2}\.zip"/);
    const text = await unzipText(r);
    expect(text).toContain("OCF_MANIFEST_FILE");
    expect(text).toContain("bruno@acme.test");
    for (const m of [GLOBEX, IGOR, "igor@globex.test", "Globex"]) expect(text).not.toContain(m);
    expect(box.rows.equity_audit_log).toEqual([
      expect.objectContaining({ company_id: ACME, action: "EXPORT", entity: "ocf_export", actor: "admin:owner@acme.test", via: "admin-ui" }),
    ]);
  });

  it("Globex's admin gets Globex only", async () => {
    box.company = GLOBEX;
    const text = await unzipText(await exportRoute.GET());
    expect(text).toContain("igor@globex.test");
    for (const m of [ACME, "bruno@acme.test", "chloe@acme.test", "Acme"]) expect(text).not.toContain(m);
  });

  it("no audit entry, no file", async () => {
    box.auditFails = true;
    const r = await exportRoute.GET();
    expect(r.status).toBe(503);
    expect(r.headers.get("Content-Type")).toContain("application/json");
  });
});

const postJson = (body: unknown) =>
  new Request("http://x/api/onboarding/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function uploadZip(bytes: Uint8Array, name = "acme-ocf.zip") {
  const form = new FormData();
  form.append("file", new File([Buffer.from(bytes)], name, { type: "application/zip" }));
  return uploadRoute.POST(new Request("http://x/api/onboarding/upload", { method: "POST", body: form }));
}

describe("OCF import: export Acme, import into an empty company", () => {
  it("every grant becomes an import_grant draft with the same holder, type, shares, dates, strike and vesting", async () => {
    const zip = new Uint8Array(await (await exportRoute.GET()).arrayBuffer());

    box.company = EMPTY;
    const up = await uploadZip(zip);
    expect(up.status).toBe(200);
    const preview = await up.json();
    expect(preview.kind).toBe("ocf");
    expect(preview.staging).toMatch(/^[0-9a-f]{64}\.ocf\.zip$/);
    expect(preview.totals.valid).toBe(3);
    expect(preview.warnings.join(" ")).toMatch(/Stock plan/);
    expect(box.proposed).toHaveLength(0); // the upload drafts nothing

    const r = await importRoute.POST(postJson({ action: "draft", staging: preview.staging, fileName: "acme-ocf.zip" }));
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d.drafted).toHaveLength(3);
    expect(box.proposed.every((p) => p.tool === "import_grant" && p.companyId === EMPTY)).toBe(true);
    expect(box.stored).toEqual([{ companyId: EMPTY, fileName: "acme-ocf.zip", folder: "import_source", ocf: true }]);
    const byRef = (shares: number) => box.proposed.find((p) => p.args.shares === shares)!.args;
    expect(byRef(4800)).toMatchObject({ email: "bruno@acme.test", full_name: "Bruno Petit", equity_type: "BSPCE", grant_date: "2024-03-01", vesting_start_date: "2024-01-01", strike_price: 1.5, cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [], status: "signed" });
    expect(byRef(300)).toMatchObject({ email: "chloe@acme.test", equity_type: "BSA", grant_date: "2025-01-20", strike_price: 3.2, subscription_price: 0.5, cliff_months: 0, vesting_months: 24, vesting_yearly_pct: [] });
    expect(byRef(300).vesting_start_date).toBeUndefined();
    // The company default (10/20/30/40) the SO grant used is written out explicitly.
    expect(byRef(1000)).toMatchObject({ equity_type: "SO", strike_price: 2, cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [10, 20, 30, 40] });
  });

  it("re-importing into the source company flags every grant as a duplicate (nothing drafted)", async () => {
    const zip = new Uint8Array(await (await exportRoute.GET()).arrayBuffer());
    const preview = await (await uploadZip(zip)).json();
    expect(preview.totals.valid).toBe(0);
    expect(preview.rows.every((row: { problems: string[] }) => row.problems.some((p) => /duplicate/.test(p)))).toBe(true);
  });

  it("a totals mismatch blocks drafting unless confirmed", async () => {
    const zip = new Uint8Array(await (await exportRoute.GET()).arrayBuffer());
    box.company = EMPTY;
    const preview = await (await uploadZip(zip)).json();
    const blocked = await importRoute.POST(postJson({ action: "draft", staging: preview.staging, fileName: "a.zip", expectedTotal: 1 }));
    expect(blocked.status).toBe(409);
    expect(box.proposed).toHaveLength(0);
    const ok = await importRoute.POST(postJson({ action: "draft", staging: preview.staging, fileName: "a.zip", expectedTotal: 1, confirmMismatch: true }));
    expect(ok.status).toBe(200);
  });

  it("another company's staging handle is a 404", async () => {
    const zip = new Uint8Array(await (await exportRoute.GET()).arrayBuffer());
    box.company = EMPTY;
    const preview = await (await uploadZip(zip)).json();
    box.company = GLOBEX;
    const r = await importRoute.POST(postJson({ action: "draft", staging: preview.staging, fileName: "a.zip" }));
    expect(r.status).toBe(404);
    expect(box.proposed).toHaveLength(0);
  });

  it("a holder cannot upload; a zip that is not OCF is refused and nothing is staged", async () => {
    box.role = "holder";
    expect((await uploadZip(new Uint8Array([1]))).status).toBe(403);
    box.role = "owner";
    const z = new JSZip();
    z.file("hello.txt", "hi");
    const r = await uploadZip(await z.generateAsync({ type: "uint8array" }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/No OCF manifest/);
    expect(box.storage.size).toBe(0);
  });
});
