import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// Admin routes with the session guard and the company-scoped client replaced by fakes. Checks the
// access rules (owner only for archive, holders and admins without MFA get 403) and what the
// routes ask the database (filters, never a delete).

type Call = { table: string; op: string; args: unknown[] };
const { box } = vi.hoisted(() => ({
  box: {
    role: "owner" as "owner" | "admin" | "holder",
    mfaRequired: false,
    calls: [] as Call[],
    results: {} as Record<string, unknown>,
    rejected: [] as unknown[],
  },
}));

function fakeDb() {
  return {
    companyId: "aaaa0000-0000-4000-8000-00000000000a",
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const op of ["select", "insert", "update", "upsert", "delete", "eq", "neq", "is", "not", "in", "gte", "lt", "order", "limit"]) {
        b[op] = (...args: unknown[]) => {
          box.calls.push({ table, op, args });
          return b;
        };
      }
      const result = () => (box.results[table] ?? { data: [], error: null, count: 0 }) as { data: unknown };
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
  requireCompany: async (opts: { admin?: boolean; owner?: boolean } = {}) => {
    const adminRole = box.role === "owner" || box.role === "admin";
    if ((opts.admin || opts.owner) && (!adminRole || (opts.owner && box.role !== "owner")))
      return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    if ((opts.admin || opts.owner) && box.mfaRequired) return { response: NextResponse.json({ error: "mfa_required" }, { status: 403 }) };
    return {
      ctx: {
        companyId: "aaaa0000-0000-4000-8000-00000000000a",
        role: box.role,
        user: { id: "u-owner" },
        actor: "admin:owner@acme.test",
        db: fakeDb(),
      },
    };
  },
}));
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));
vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return { getCompanyFacts: async () => defaultCompanyFacts() };
});
vi.mock("@/lib/agent/approvals", () => ({
  expireOldChanges: async () => {},
  listChanges: async () => [],
  applyChange: async () => ({ status: "applied" }),
  applyBatch: async () => ({ applied: 0, failed: [], total: 0 }),
  rejectChange: async (...args: unknown[]) => {
    box.rejected.push(args);
    return { status: "rejected" };
  },
}));
vi.mock("@/lib/agent/tools", () => ({ ToolError: class ToolError extends Error {} }));
vi.mock("@/lib/documents.server", () => ({
  DocumentError: class DocumentError extends Error {},
  createUploadUrl: async () => ({}),
  finalizeUpload: async () => ({}),
  isFolder: () => true,
}));

import * as documentsRoute from "@/app/api/admin/documents/route";
import * as changesRoute from "@/app/api/admin/changes/route";

const DOC = "33333333-3333-4333-8333-333333333333";
const CHANGE = "55555555-5555-4555-8555-555555555555";
const post = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  box.role = "owner";
  box.mfaRequired = false;
  box.calls = [];
  box.results = {};
  box.rejected = [];
});

describe("document archive", () => {
  it("the owner archives: an update of archived_at / archived_by, never a delete", async () => {
    box.results.documents = { data: [{ id: DOC, archived_at: "2026-12-07T10:00:00Z" }], error: null };
    const r = await documentsRoute.POST(post("http://x/api/admin/documents", { action: "archive", documentId: DOC }));
    expect(r.status).toBe(200);
    const update = box.calls.find((c) => c.table === "documents" && c.op === "update")!;
    expect(update.args[0]).toMatchObject({ archived_by: "admin:owner@acme.test", changed_via: "admin-ui" });
    expect((update.args[0] as { archived_at: string }).archived_at).toBeTruthy();
    expect(box.calls.some((c) => c.op === "delete")).toBe(false);
    expect(box.calls).toContainEqual({ table: "documents", op: "is", args: ["archived_at", null] });
  });

  it("the owner restores", async () => {
    box.results.documents = { data: [{ id: DOC, archived_at: null }], error: null };
    const r = await documentsRoute.POST(post("http://x/api/admin/documents", { action: "unarchive", documentId: DOC }));
    expect(r.status).toBe(200);
    expect(box.calls.find((c) => c.op === "update")!.args[0]).toMatchObject({ archived_at: null });
  });

  it("an admin who is not the owner, a holder, and an admin without MFA get 403", async () => {
    for (const [role, mfa] of [
      ["admin", false],
      ["holder", false],
      ["owner", true],
    ] as const) {
      box.role = role;
      box.mfaRequired = mfa;
      box.calls = [];
      const r = await documentsRoute.POST(post("http://x/api/admin/documents", { action: "archive", documentId: DOC }));
      expect(r.status).toBe(403);
      expect(box.calls.some((c) => c.op === "update")).toBe(false);
    }
  });

  it("nothing to archive is a 404", async () => {
    box.results.documents = { data: [], error: null };
    const r = await documentsRoute.POST(post("http://x/api/admin/documents", { action: "archive", documentId: DOC }));
    expect(r.status).toBe(404);
  });

  it("the default list hides archived documents; ?archived=1 shows them", async () => {
    await documentsRoute.GET(new Request("http://x/api/admin/documents"));
    expect(box.calls).toContainEqual({ table: "documents", op: "is", args: ["archived_at", null] });
    box.calls = [];
    await documentsRoute.GET(new Request("http://x/api/admin/documents?archived=1"));
    expect(box.calls.filter((c) => c.op === "is" && c.args[0] === "archived_at")).toHaveLength(0);
  });

  it("an archived document cannot be linked to a holder", async () => {
    box.results.documents = { data: [{ id: DOC, archived_at: "2026-12-07T10:00:00Z" }], error: null };
    const r = await documentsRoute.POST(
      post("http://x/api/admin/documents", { action: "link", documentId: DOC, profileId: "22222222-2222-4222-8222-222222222222" })
    );
    expect(r.status).toBe(409);
    expect(box.calls.some((c) => c.table === "document_links" && c.op === "insert")).toBe(false);
  });
});

describe("drafted changes", () => {
  it("history lists every decided status, most recently decided first", async () => {
    const r = await changesRoute.GET(new Request("http://x/api/admin/changes?status=history"));
    expect(r.status).toBe(200);
    expect(box.calls).toContainEqual({ table: "pending_changes", op: "in", args: ["status", ["applied", "rejected", "failed", "expired"]] });
    const orders = box.calls.filter((c) => c.table === "pending_changes" && c.op === "order").map((c) => c.args[0]);
    expect(orders).toEqual(["decided_at", "created_at"]);
    const body = await r.json();
    expect(body).toMatchObject({ changes: [], refs: { people: {}, grants: {}, documents: {}, facts: {} }, impacts: {} });
  });

  it("history resolves names and departure impact inside the company", async () => {
    const G = "11111111-1111-4111-8111-111111111111";
    const U = "22222222-2222-4222-8222-222222222222";
    const { grantRow } = await import("@/lib/test/allocation-fixture");
    box.results.pending_changes = {
      data: [
        {
          id: CHANGE,
          tool: "set_termination",
          args: { email: "alice@acme.test", termination_date: "2025-07-01" },
          preview: { before: [{ id: G, termination_date: null }], after: [{ id: G, termination_date: "2025-07-01" }] },
          status: "applied",
        },
      ],
      error: null,
    };
    box.results.company_members = { data: [{ user_id: U, email: "alice@acme.test", full_name: "Alice Martin" }], error: null };
    // The grant as it is now (already terminated); the impact uses the preview's "before" state.
    box.results.allocations = { data: [grantRow({ id: G, user_id: U, termination_date: "2025-07-01", cliff_months: 12, vesting_months: 48, vesting_yearly_pct: [25, 25, 25, 25] })], error: null };
    const body = await (await changesRoute.GET(new Request("http://x/api/admin/changes?status=history"))).json();
    expect(body.refs.grants[G]).toBe("Alice Martin · BSPCE · 4,800 shares");
    expect(body.impacts[CHANGE][0]).toMatchObject({ terminationBefore: null, terminationAfter: "2025-07-01", forfeited: 3000, forfeitedBefore: 0 });
  });

  it("reject needs a reason, and stores it", async () => {
    const r1 = await changesRoute.POST(post("http://x/api/admin/changes", { id: CHANGE, action: "reject" }));
    expect(r1.status).toBe(400);
    const r2 = await changesRoute.POST(post("http://x/api/admin/changes", { id: CHANGE, action: "reject", note: "   " }));
    expect(r2.status).toBe(400);
    expect(box.rejected).toHaveLength(0);
    const r3 = await changesRoute.POST(post("http://x/api/admin/changes", { id: CHANGE, action: "reject", note: "Wrong date" }));
    expect(r3.status).toBe(200);
    expect(box.rejected[0]).toEqual(["aaaa0000-0000-4000-8000-00000000000a", CHANGE, "admin:owner@acme.test", "Wrong date"]);
  });

  it("holders get 403", async () => {
    box.role = "holder";
    expect((await changesRoute.GET(new Request("http://x/api/admin/changes?status=history"))).status).toBe(403);
    expect((await changesRoute.POST(post("http://x/api/admin/changes", { id: CHANGE, action: "apply" }))).status).toBe(403);
  });
});
