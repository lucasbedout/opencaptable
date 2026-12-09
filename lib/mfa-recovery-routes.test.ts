import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// The recovery routes with the session, the tenant client and the recovery store replaced by fakes.
// Checks who may do what (owner-reset matrix, own codes only) and what each route asks for.

const ACME = "aaaa0000-0000-4000-8000-00000000000a";
const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";
const OWNER = "11111111-1111-4111-8111-111111111111";
const BRUNO = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";

const { box } = vi.hoisted(() => ({
  box: {
    role: "owner" as "owner" | "admin" | "holder",
    aal: "aal2" as "aal1" | "aal2",
    requireMfa: true,
    signedIn: true,
    members: [] as { user_id: string; email: string; full_name: string | null; role: string }[],
    companiesOf: {} as Record<string, { companyId: string; role: string }[]>,
    rateOk: true,
    codeOk: true,
    calls: [] as { fn: string; args: unknown[] }[],
    dbCalls: [] as { table: string; op: string; args: unknown[] }[],
  },
}));
const log = (fn: string) => (...args: unknown[]) => {
  box.calls.push({ fn, args });
};

function fakeDb() {
  return {
    companyId: ACME,
    from(table: string) {
      let userId: string | null = null;
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "is"]) {
        b[op] = (...args: unknown[]) => {
          box.dbCalls.push({ table, op, args });
          if (op === "eq" && args[0] === "user_id") userId = args[1] as string;
          return b;
        };
      }
      b.maybeSingle = async () => ({ data: box.members.find((m) => m.user_id === userId) ?? null, error: null });
      return b;
    },
  };
}

vi.mock("@/lib/tenant", () => ({
  getSessionUser: async () => (box.signedIn ? { user: { id: OWNER, email: "owner@acme.test" }, aal: box.aal } : null),
  requireCompany: async (opts: { admin?: boolean; owner?: boolean } = {}) => {
    if (!box.signedIn) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
    const adminRole = box.role === "owner" || box.role === "admin";
    if ((opts.admin || opts.owner) && (!adminRole || (opts.owner && box.role !== "owner")))
      return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    if ((opts.admin || opts.owner) && box.requireMfa && box.aal !== "aal2")
      return { response: NextResponse.json({ error: "mfa_required" }, { status: 403 }) };
    return {
      ctx: {
        companyId: ACME,
        role: box.role,
        aal: box.aal,
        user: { id: OWNER, email: "owner@acme.test" },
        actor: "admin:owner@acme.test",
        memberships: [{ company_id: ACME, role: box.role }],
        db: fakeDb(),
      },
    };
  },
}));
vi.mock("@/lib/rate-limit.server", () => ({
  rateLimit: async (...args: unknown[]) => {
    box.calls.push({ fn: "rateLimit", args });
    return box.rateOk;
  },
  clientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { session_id: "44444444-4444-4444-8444-444444444444" } } }) } }),
}));
vi.mock("@/lib/mfa-recovery.server", () => ({
  RecoveryError: class RecoveryError extends Error {
    status = 500;
  },
  consumeRecoveryCode: async (...args: unknown[]) => {
    box.calls.push({ fn: "consume", args });
    return box.codeOk;
  },
  deleteSecondFactors: async (...args: unknown[]) => {
    box.calls.push({ fn: "deleteFactors", args });
    return 1;
  },
  invalidateRecoveryCodes: log("invalidate"),
  revokeSessions: async (...args: unknown[]) => {
    box.calls.push({ fn: "revoke", args });
    return true;
  },
  loginCompanyRoles: async (userId: string) => box.companiesOf[userId] ?? [],
  auditMfaReset: log("audit"),
}));

const post = (url: string, body: unknown) =>
  new Request(`http://localhost${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const called = (fn: string) => box.calls.filter((c) => c.fn === fn);

beforeEach(() => {
  box.role = "owner";
  box.aal = "aal2";
  box.requireMfa = true;
  box.signedIn = true;
  box.rateOk = true;
  box.codeOk = true;
  box.calls = [];
  box.dbCalls = [];
  box.members = [
    { user_id: OWNER, email: "owner@acme.test", full_name: "Olivia", role: "owner" },
    { user_id: BRUNO, email: "bruno@acme.test", full_name: "Bruno", role: "admin" },
  ];
  box.companiesOf = { [OWNER]: [{ companyId: ACME, role: "owner" }], [BRUNO]: [{ companyId: ACME, role: "admin" }] };
});

describe("POST /api/admin/members/reset-mfa", () => {
  const reset = async (userId: string) => {
    const { POST } = await import("@/app/api/admin/members/reset-mfa/route");
    return POST(post("/api/admin/members/reset-mfa", { userId }));
  };

  it("owner with aal2: resets a member of the same company", async () => {
    const r = await reset(BRUNO);
    expect(r.status).toBe(200);
    expect(called("deleteFactors").map((c) => c.args)).toEqual([[BRUNO]]);
    expect(called("invalidate").map((c) => c.args)).toEqual([[BRUNO]]);
    expect(called("revoke").map((c) => c.args)).toEqual([[BRUNO, null]]);
    const [event, actor, companies] = called("audit")[0].args as [{ kind: string; userId: string }, string, string[]];
    expect(event).toMatchObject({ kind: "owner_reset", userId: BRUNO });
    expect(actor).toBe("admin:owner@acme.test");
    expect(companies).toContain(ACME);
    // The target was looked up through the tenant client.
    expect(box.dbCalls).toContainEqual({ table: "company_members", op: "eq", args: ["user_id", BRUNO] });
  });

  it("owner with aal1 (company requires MFA): 403", async () => {
    box.aal = "aal1";
    expect((await reset(BRUNO)).status).toBe(403);
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("owner with aal1 (company without MFA requirement): still 403", async () => {
    box.aal = "aal1";
    box.requireMfa = false;
    const r = await reset(BRUNO);
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe("mfa_required");
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("admin (not owner): 403", async () => {
    box.role = "admin";
    expect((await reset(BRUNO)).status).toBe(403);
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("holder: 403", async () => {
    box.role = "holder";
    expect((await reset(BRUNO)).status).toBe(403);
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("target in another company only: 404", async () => {
    box.companiesOf[STRANGER] = [{ companyId: GLOBEX, role: "owner" }];
    expect((await reset(STRANGER)).status).toBe(404);
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("self: 400", async () => {
    expect((await reset(OWNER)).status).toBe(400);
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("target who also belongs to a company the caller does not own: 409", async () => {
    box.companiesOf[BRUNO] = [
      { companyId: ACME, role: "admin" },
      { companyId: GLOBEX, role: "owner" },
    ];
    expect((await reset(BRUNO)).status).toBe(409);
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("malformed user id: 400", async () => {
    expect((await reset("not-a-uuid")).status).toBe(400);
  });

  it("signed out: 401", async () => {
    box.signedIn = false;
    expect((await reset(BRUNO)).status).toBe(401);
  });
});

describe("POST /api/mfa/recover", () => {
  const recover = async (body: unknown) => {
    const { POST } = await import("@/app/api/mfa/recover/route");
    return POST(post("/api/mfa/recover", body));
  };

  it("signed out: 401, nothing consumed", async () => {
    box.signedIn = false;
    expect((await recover({ code: "AAAA-AAAA" })).status).toBe(401);
    expect(called("consume")).toHaveLength(0);
  });

  it("rate limited: 429 before any code check", async () => {
    box.rateOk = false;
    expect((await recover({ code: "AAAA-AAAA" })).status).toBe(429);
    expect(called("consume")).toHaveLength(0);
    const buckets = called("rateLimit").map((c) => c.args[0]);
    expect(buckets).toEqual([`mfa-recover:user:${OWNER}`, "mfa-recover:ip:203.0.113.7"]);
  });

  it("wrong or used code: 400, the authenticator stays", async () => {
    box.codeOk = false;
    expect((await recover({ code: "AAAA-AAAA" })).status).toBe(400);
    expect(called("deleteFactors")).toHaveLength(0);
  });

  it("valid code: only the session's own login is reset, other sessions signed out, audit in admin companies", async () => {
    box.companiesOf[OWNER] = [
      { companyId: ACME, role: "owner" },
      { companyId: GLOBEX, role: "holder" },
    ];
    // A userId in the body is ignored: the route only ever acts on the session.
    const r = await recover({ code: "aaaa-aaaa", userId: BRUNO, next: "/admin?tab=people" });
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data.redirect).toBe(`/mfa?next=${encodeURIComponent("/admin?tab=people")}`);
    expect(JSON.stringify(data)).not.toContain("aaaa");
    expect(called("consume").map((c) => c.args)).toEqual([[OWNER, "aaaa-aaaa"]]);
    expect(called("deleteFactors").map((c) => c.args)).toEqual([[OWNER]]);
    expect(called("revoke").map((c) => c.args)).toEqual([[OWNER, "44444444-4444-4444-8444-444444444444"]]);
    const [event, actor, companies] = called("audit")[0].args as [{ kind: string }, string, string[]];
    expect(event.kind).toBe("recovery_code");
    expect(actor).toBe("self:owner@acme.test");
    expect(companies).toEqual([ACME]);
  });

  it("an unsafe next falls back to /admin", async () => {
    const data = await (await recover({ code: "AAAA-AAAA", next: "//evil.example" })).json();
    expect(data.redirect).toBe(`/mfa?next=${encodeURIComponent("/admin")}`);
  });
});

describe("/api/mfa/recovery-codes", () => {
  it("POST needs an aal2 session", async () => {
    box.aal = "aal1";
    const { POST } = await import("@/app/api/mfa/recovery-codes/route");
    expect((await POST()).status).toBe(403);
  });
});
