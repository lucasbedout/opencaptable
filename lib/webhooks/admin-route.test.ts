import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { memoryDb } from "@/lib/test/memory-db";

// /api/admin/webhooks with the session guard replaced by a fake and an in-memory company db.
// Authorization matrix: owners and admins (MFA verified) manage; an admin without MFA and holders
// get 403; another company's ids are 404. Secrets are returned once and never listed or audited.

const ACME = "aaaa0000-0000-4000-8000-00000000000a";
const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";
type Row = Record<string, unknown>;

const { box } = vi.hoisted(() => ({
  box: {
    role: "owner" as "owner" | "admin" | "holder",
    mfaRequired: false,
    tables: {} as Record<string, Row[]>,
    db: null as unknown,
    resolveTo: "93.184.216.34",
    tested: [] as string[],
  },
}));

vi.mock("@/lib/tenant", () => ({
  requireCompany: async (opts: { admin?: boolean; owner?: boolean } = {}) => {
    const adminRole = box.role === "owner" || box.role === "admin";
    if ((opts.admin || opts.owner) && (!adminRole || (opts.owner && box.role !== "owner")))
      return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    if ((opts.admin || opts.owner) && box.mfaRequired) return { response: NextResponse.json({ error: "mfa_required" }, { status: 403 }) };
    return { ctx: { companyId: ACME, role: box.role, user: { id: "u" }, actor: `admin:${box.role}@acme.test`, db: box.db } };
  },
}));
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));
vi.mock("@/lib/secrets.server", () => ({
  secretsConfigured: () => true,
  encryptSecret: (plain: string, aad: string) => `enc(${aad}):${plain.slice(-6).split("").reverse().join("")}`,
  decryptSecret: () => "whsec_x",
}));
vi.mock("@/lib/webhooks/ssrf.server", async (orig) => {
  const actual = await orig<typeof import("./ssrf.server")>();
  return {
    ...actual,
    resolveSafe: (host: string, hosted: boolean) =>
      actual.resolveSafe(host, hosted, async () => [{ address: box.resolveTo, family: box.resolveTo.includes(":") ? 6 : 4 }]),
  };
});
vi.mock("@/lib/webhooks/deliver.server", async (orig) => {
  const actual = await orig<typeof import("./deliver.server")>();
  return {
    ...actual,
    sendTestEvent: async (_db: unknown, id: string) => {
      box.tested.push(id);
      return { id: "d", status: "delivered", statusCode: 200, error: null };
    },
    attemptDelivery: async (_db: unknown, id: string) => ({ id, status: "delivered", statusCode: 200, error: null }),
  };
});

const { GET, POST } = await import("@/app/api/admin/webhooks/route");

const post = (body: unknown) =>
  POST(new Request("http://localhost/api/admin/webhooks", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }));
const create = (extra: Row = {}) => post({ action: "create", url: "https://hooks.example.com/oct", events: ["grant.created", "member.added"], ...extra });

beforeEach(() => {
  box.role = "owner";
  box.mfaRequired = false;
  box.resolveTo = "93.184.216.34";
  box.tested = [];
  box.tables = {
    webhook_endpoints: [
      { id: "11111111-1111-4111-8111-111111111111", company_id: GLOBEX, url: "https://globex.example.com", events: ["grant.created"], active: true, secret_ciphertext: "GLOBEX-CIPHER", failure_count: 0, created_at: "2026-01-01" },
    ],
    webhook_deliveries: [
      { id: "22222222-2222-4222-8222-222222222222", company_id: GLOBEX, endpoint_id: "11111111-1111-4111-8111-111111111111", status: "failed", attempts: 6 },
    ],
    equity_audit_log: [],
  };
  box.db = memoryDb(ACME, box.tables);
  process.env.HOSTED_MODE = "true";
});

describe("authorization matrix", () => {
  for (const role of ["owner", "admin"] as const) {
    it(`${role} with MFA can list and create`, async () => {
      box.role = role;
      expect((await GET()).status).toBe(200);
      expect((await create()).status).toBe(200);
    });
  }
  it("an admin without a verified authenticator gets 403 mfa_required", async () => {
    box.role = "admin";
    box.mfaRequired = true;
    expect((await GET()).status).toBe(403);
    const r = await create();
    expect(r.status).toBe(403);
    expect(await r.text()).toContain("mfa_required");
  });
  it("a holder gets 403 on every action", async () => {
    box.role = "holder";
    expect((await GET()).status).toBe(403);
    for (const action of ["create", "test", "disable", "enable", "rotate", "retry"]) expect((await post({ action, id: "x" })).status).toBe(403);
    expect(box.tables.webhook_endpoints).toHaveLength(1);
  });
  it("another company's endpoint and delivery are 404 and stay untouched", async () => {
    const globexId = "11111111-1111-4111-8111-111111111111";
    for (const action of ["test", "disable", "enable", "rotate"]) expect((await post({ action, id: globexId })).status).toBe(404);
    expect((await post({ action: "retry", deliveryId: "22222222-2222-4222-8222-222222222222" })).status).toBe(404);
    expect(box.tables.webhook_endpoints[0]).toMatchObject({ active: true, secret_ciphertext: "GLOBEX-CIPHER" });
    expect(box.tables.webhook_deliveries[0]).toMatchObject({ status: "failed", attempts: 6 });
    expect(box.tested).toEqual([]);
  });
  it("GET lists nothing of another company and never a secret", async () => {
    await create();
    const body = await (await GET()).text();
    expect(body).not.toContain("globex");
    expect(body).not.toContain("secret_ciphertext");
    expect(body).not.toContain("enc(");
    expect(JSON.parse(body).endpoints).toHaveLength(1);
  });
});

describe("create", () => {
  it("returns a whsec_ secret once, stores it encrypted and bound to the endpoint, audits without it", async () => {
    const d = await (await create({ description: "Payroll sync" })).json();
    expect(d.secret).toMatch(/^whsec_/);
    expect(JSON.stringify(d.endpoint)).not.toContain(d.secret);
    const row = box.tables.webhook_endpoints.find((r) => r.company_id === ACME)!;
    expect(row.secret_ciphertext).toBe(`enc(webhook:${ACME}:${row.id}):${d.secret.slice(-6).split("").reverse().join("")}`);
    expect(row).toMatchObject({ url: "https://hooks.example.com/oct", events: ["grant.created", "member.added"], description: "Payroll sync" });
    expect(box.tables.equity_audit_log).toHaveLength(1);
    expect(box.tables.equity_audit_log[0]).toMatchObject({ entity: "webhook_endpoints", action: "INSERT", actor: "admin:owner@acme.test" });
    expect(JSON.stringify(box.tables.equity_audit_log)).not.toContain(d.secret);
  });
  it("hosted: refuses http, private literals and names that resolve to private addresses", async () => {
    expect((await create({ url: "http://hooks.example.com" })).status).toBe(400);
    expect((await create({ url: "https://169.254.169.254/latest" })).status).toBe(400);
    box.resolveTo = "10.0.0.7";
    expect((await create()).status).toBe(400);
    expect(box.tables.webhook_endpoints.filter((r) => r.company_id === ACME)).toHaveLength(0);
  });
  it("refuses unknown events and an empty list", async () => {
    expect((await create({ events: ["grant.deleted"] })).status).toBe(400);
    expect((await create({ events: [] })).status).toBe(400);
  });
  it("caps the number of endpoints per company", async () => {
    for (let i = 0; i < 10; i++) expect((await create()).status).toBe(200);
    expect((await create()).status).toBe(409);
  });
});

describe("manage", () => {
  const acmeEndpoint = async () => (await (await create()).json()).endpoint.id as string;
  it("disable, enable and rotate are audited; rotate returns a new secret once", async () => {
    const id = await acmeEndpoint();
    expect((await post({ action: "disable", id })).status).toBe(200);
    expect(box.tables.webhook_endpoints.find((r) => r.id === id)).toMatchObject({ active: false });
    expect((await post({ action: "test", id })).status).toBe(409);
    expect((await post({ action: "enable", id })).status).toBe(200);
    expect(box.tables.webhook_endpoints.find((r) => r.id === id)).toMatchObject({ active: true, failure_count: 0, disabled_at: null });
    const before = box.tables.webhook_endpoints.find((r) => r.id === id)!.secret_ciphertext;
    const { secret } = await (await post({ action: "rotate", id })).json();
    expect(secret).toMatch(/^whsec_/);
    expect(box.tables.webhook_endpoints.find((r) => r.id === id)!.secret_ciphertext).not.toBe(before);
    const reasons = box.tables.equity_audit_log.map((e) => e.reason);
    expect(reasons).toEqual([
      "Added the webhook https://hooks.example.com/oct",
      "Disabled the webhook https://hooks.example.com/oct",
      "Enabled the webhook https://hooks.example.com/oct",
      "Rotated the signing secret of the webhook https://hooks.example.com/oct",
    ]);
    expect(JSON.stringify(box.tables.equity_audit_log)).not.toContain(secret);
  });
  it("send test event goes to the company's own endpoint", async () => {
    const id = await acmeEndpoint();
    const r = await post({ action: "test", id });
    expect(r.status).toBe(200);
    expect(box.tested).toEqual([id]);
  });
  it("retry resets a failed delivery of this company", async () => {
    const id = await acmeEndpoint();
    box.tables.webhook_deliveries.push({ id: "33333333-3333-4333-8333-333333333333", company_id: ACME, endpoint_id: id, status: "failed", attempts: 6 });
    const r = await post({ action: "retry", deliveryId: "33333333-3333-4333-8333-333333333333" });
    expect(r.status).toBe(200);
    expect(box.tables.webhook_deliveries.at(-1)).toMatchObject({ status: "pending", attempts: 0 });
  });
  it("bad input is 400", async () => {
    expect((await post({ action: "disable" })).status).toBe(400);
    expect((await post({ action: "nope", id: "33333333-3333-4333-8333-333333333333" })).status).toBe(404);
    expect((await POST(new Request("http://localhost/x", { method: "POST", body: "{" }))).status).toBe(400);
  });
});
