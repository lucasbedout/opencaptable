import { beforeEach, describe, expect, it, vi } from "vitest";

// QA round 3 on admin routes (fakes as in admin-routes-round2.test.ts): raw database errors are
// logged and never returned (#23), and a company model key must have its provider's shape (R2-17).

type Call = { table: string; op: string; args: unknown[] };
const COMPANY = "aaaa0000-0000-4000-8000-00000000000a";
const { box } = vi.hoisted(() => ({
  box: {
    calls: [] as Call[],
    results: {} as Record<string, unknown>,
    files: new Map<string, Uint8Array>(),
    tiers: false,
    stored: 0,
  },
}));

function fakeDb() {
  return {
    companyId: COMPANY,
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const op of ["select", "insert", "update", "upsert", "delete", "eq", "neq", "is", "not", "in", "gte", "lt", "order", "limit", "range"]) {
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
    storage: {
      path: (rest: string) => `${COMPANY}/${rest}`,
      upload: async (_bucket: string, path: string, body: Uint8Array) => {
        box.files.set(path, body);
        return { data: { path }, error: null };
      },
      download: async (_bucket: string, path: string) => {
        const f = box.files.get(path);
        return f ? { data: new Blob([new Uint8Array(f)]), error: null } : { data: null, error: { message: "Object not found" } };
      },
    },
  };
}

vi.mock("@/lib/tenant", () => ({
  requireCompany: async () => ({
    ctx: { companyId: COMPANY, role: "owner", user: { id: "u-owner" }, actor: "admin:owner@acme.test", db: fakeDb() },
  }),
}));
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));
vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return {
    getCompanyFacts: async () =>
      box.tiers
        ? {
            ...defaultCompanyFacts(),
            strikeTiers: [
              { beforeDate: "2025-06-01", strikePrice: 0.5, roundName: "Seed" },
              { beforeDate: null, strikePrice: 1.2, roundName: "Series A" },
            ],
            provenance: { strike_tiers: { effectiveDate: "2025-01-01", sourceDocument: "board", createdBy: "admin:x" } },
          }
        : defaultCompanyFacts(),
  };
});
vi.mock("@/lib/documents.server", async (orig) => {
  const real = await orig<typeof import("@/lib/documents.server")>();
  return {
    ...real,
    storeDocument: async () => {
      box.stored += 1;
      return { id: "doc-1" };
    },
  };
});
vi.mock("@/lib/agent/approvals", () => ({ MAX_PENDING_WITH_IMPORT: 500, proposeChange: async () => ({}) }));
vi.mock("@/lib/agent/tools", () => ({ ToolError: class ToolError extends Error {} }));
vi.mock("@/lib/secrets.server", () => ({ secretsConfigured: () => true, encryptSecret: () => "cipher" }));

import * as documentsRoute from "@/app/api/admin/documents/route";
import * as llmKeyRoute from "@/app/api/admin/llm-key/route";
import * as membersRoute from "@/app/api/admin/members/route";
import * as activityRoute from "@/app/api/admin/activity/route";

const RAW = { code: "23503", message: 'insert or update on table "document_links" violates foreign key constraint "document_links_company_id_allocation_id_fkey"' };
const DOC = "33333333-3333-4333-8333-333333333333";
const GRANT = "44444444-4444-4444-8444-444444444444";
const post = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  box.calls = [];
  box.results = {};
  box.files = new Map();
  box.tiers = false;
  box.stored = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const leaks = (s: string) => /violates|constraint|document_links|relation|column|syntax/i.test(s);

describe("admin documents never return a raw database error (#23)", () => {
  it("link: a foreign-key failure is a readable 400, the raw text goes to the server log", async () => {
    box.results = { documents: { data: { id: DOC, archived_at: null }, error: null }, document_links: { data: null, error: RAW } };
    const r = await documentsRoute.POST(post("http://x/api/admin/documents", { action: "link", documentId: DOC, allocationId: GRANT }));
    const body = await r.json();
    expect(r.status).toBe(400);
    expect(body.error).toBe("A referenced record does not exist (wrong id?).");
    expect(leaks(JSON.stringify(body))).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });

  it("list: a database failure is a generic 500", async () => {
    box.results = { documents: { data: null, error: { code: "42P01", message: 'relation "documents" does not exist' } } };
    const r = await documentsRoute.GET(new Request("http://x/api/admin/documents"));
    expect(r.status).toBe(500);
    expect(leaks(JSON.stringify(await r.json()))).toBe(false);
  });
});

describe("other admin routes do not leak raw errors either", () => {
  it("activity and members", async () => {
    box.results = { equity_audit_log: { data: null, error: { code: "42703", message: "column x does not exist" } }, company_members: { data: null, error: { code: "42703", message: "column x does not exist" } } };
    for (const r of [await activityRoute.GET(new Request("http://x/api/admin/activity")), await membersRoute.GET()]) {
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(leaks(JSON.stringify(await r.json()))).toBe(false);
    }
  });
});

describe("company model key (R2-17)", () => {
  const save = (provider: string, apiKey: string) => llmKeyRoute.POST(post("http://x/api/admin/llm-key", { provider, apiKey }));

  it("refuses a string that is not a key of that provider, without storing it", async () => {
    for (const [p, k] of [["openai", "x".repeat(40)], ["anthropic", "sk-proj-A1b2C3d4E5f6G7h8I9j0K1l2"], ["gateway", "hello world this is not a key"]]) {
      const r = await save(p, k);
      expect(r.status).toBe(400);
      const body = await r.json();
      expect(body.error).not.toContain(k);
    }
    expect(box.calls.some((c) => c.table === "company_secrets" && c.op === "upsert")).toBe(false);
  });

  it("stores a well-formed key; a database failure is a readable error", async () => {
    const ok = await save("gateway", "vck_A1b2C3d4E5f6G7h8I9j0K1l2");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ provider: "gateway", hint: "...K1l2" });
    box.results = { company_secrets: { data: null, error: { code: "23514", message: 'new row for relation "company_secrets" violates check constraint "provider_check"' } } };
    const bad = await save("anthropic", "sk-ant-api03-A1b2C3d4E5f6G7h8I9j0K1l2");
    expect(bad.status).toBe(400);
    expect(leaks(JSON.stringify(await bad.json()))).toBe(false);
  });
});
