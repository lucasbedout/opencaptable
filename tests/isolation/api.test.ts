// App-level isolation: every API route and every MCP / REST agent tool, called as each persona
// against the running app (OCT_TEST_APP_URL, default http://localhost:3000, HOSTED_MODE=true).
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { ACME, GLOBEX, GRANTS, PEOPLE, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { buildFixtures } from "./fixtures";

type Persona = "anon" | "acmeHolder" | "acmeAdmin" | "acmeAdminNoMfa" | "globexHolder" | "globexAdmin" | "zoeBoth" | "chloe";
const cookies = {} as Record<Persona, string>;
const tokens = { acme: "", globex: "", acmeLive: "", globexLive: "", revoked: "", acmeRead: "", globexRead: "" };
const ids = { globexWebhook: "", globexDelivery: "", globexToken: "", acmeToken: "", acmeChange: "", globexChange: "", acmeDoc: "", globexDoc: "", acmeBrunoDoc: "" };

const PDF = new TextEncoder().encode("%PDF-1.4\n% fictitious\n");

async function makeToken(company: string, mode: "approval" | "live", revoked = false, scopes: string[] = ["read", "write"]) {
  const token = "eqa_" + randomBytes(32).toString("base64url");
  const { data, error } = await serviceClient()
    .from("agent_tokens")
    .insert({
      company_id: company,
      name: `iso-${randomUUID().slice(0, 8)}`,
      token_hash: createHash("sha256").update(token).digest("hex"),
      scopes,
      mode,
      revoked_at: revoked ? new Date().toISOString() : null,
    })
    .select("id")
    .single();
  if (error) throw error;
  return { token, id: data.id as string };
}

async function makeDoc(company: string, title: string, grant: string | null) {
  const svc = serviceClient();
  const path = `${company}/grant_letters/${randomUUID()}/doc.pdf`;
  await svc.storage.from("equity-documents").upload(path, PDF, { contentType: "application/pdf" });
  const { data, error } = await svc
    .from("documents")
    .insert({ company_id: company, folder: "grant_letters", title, file_name: "doc.pdf", storage_path: path, mime_type: "application/pdf", size_bytes: PDF.byteLength, sha256: randomUUID().replace(/-/g, "").repeat(2), created_by: "test:isolation" })
    .select("id")
    .single();
  if (error) throw error;
  if (grant) await svc.from("document_links").insert({ company_id: company, document_id: data.id, allocation_id: grant, created_by: "test:isolation" });
  return data.id as string;
}

async function makeChange(company: string) {
  const { data, error } = await serviceClient()
    .from("pending_changes")
    .insert({ company_id: company, tool: "cancel_grant", args: { grant_id: company === ACME ? GRANTS.acmeChloe : GRANTS.globexIgor, source_document: "x", reason: "x" }, summary: `iso draft ${company}`, preview: {}, proposed_by: "agent:test" })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

beforeAll(async () => {
  const a = await makeToken(ACME, "approval");
  const g = await makeToken(GLOBEX, "approval");
  tokens.acme = a.token;
  tokens.globex = g.token;
  ids.acmeToken = a.id;
  ids.globexToken = g.id;
  tokens.acmeLive = (await makeToken(ACME, "live")).token;
  tokens.globexLive = (await makeToken(GLOBEX, "live")).token;
  tokens.revoked = (await makeToken(ACME, "live", true)).token;
  tokens.acmeRead = (await makeToken(ACME, "live", false, ["read"])).token;
  tokens.globexRead = (await makeToken(GLOBEX, "live", false, ["read"])).token;
  ids.acmeChange = await makeChange(ACME);
  ids.globexChange = await makeChange(GLOBEX);
  ids.acmeDoc = await makeDoc(ACME, "Acme minutes (iso)", null);
  ids.acmeBrunoDoc = await makeDoc(ACME, "Acme Bruno letter (iso)", GRANTS.acmeBruno);
  ids.globexDoc = await makeDoc(GLOBEX, "Globex Helene letter (iso)", GRANTS.globexHelene);
  {
    const svc = serviceClient();
    const ep = await svc
      .from("webhook_endpoints")
      .insert({ company_id: GLOBEX, url: "https://hooks.globex.test/oct", events: ["grant.created"], secret_ciphertext: "iso-cipher", created_by: "test:isolation" })
      .select("id")
      .single();
    if (ep.error) throw ep.error;
    ids.globexWebhook = ep.data.id;
    const dl = await svc
      .from("webhook_deliveries")
      .insert({ company_id: GLOBEX, endpoint_id: ep.data.id, event_id: `evt_${randomUUID()}`, event_type: "grant.created", payload: { id: "evt_iso" }, status: "failed", attempts: 6 })
      .select("id")
      .single();
    if (dl.error) throw dl.error;
    ids.globexDelivery = dl.data.id;
  }

  cookies.anon = "";
  cookies.acmeHolder = await sessionCookie(await signIn(PEOPLE.bruno.email));
  cookies.chloe = await sessionCookie(await signIn(PEOPLE.chloe.email));
  cookies.acmeAdmin = await sessionCookie(await signIn(PEOPLE.alice.email, { mfa: true }));
  cookies.acmeAdminNoMfa = await sessionCookie(await signIn(PEOPLE.alice.email));
  cookies.globexHolder = await sessionCookie(await signIn(PEOPLE.helene.email));
  cookies.globexAdmin = await sessionCookie(await signIn(PEOPLE.gaston.email, { mfa: true }));
  cookies.zoeBoth = await sessionCookie(await signIn(PEOPLE.zoe.email));
}, 120_000);

const json = async (r: Response) => (await r.text()) || "";
const GLOBEX_MARKERS = [GLOBEX, PEOPLE.helene.email, PEOPLE.igor.email, PEOPLE.gaston.email, GRANTS.globexHelene, GRANTS.globexIgor, "Globex"];
const ACME_MARKERS = [ACME, PEOPLE.bruno.email, PEOPLE.alice.email, PEOPLE.chloe.email, GRANTS.acmeBruno, "Acme"];

const ADMIN_READS = [
  "/api/admin/members",
  "/api/admin/allocations",
  "/api/admin/documents",
  "/api/admin/activity",
  "/api/admin/changes?status=pending",
  "/api/admin/agents",
  // CSV exports: holders 403, admins only ever get their own company's rows.
  "/api/admin/export/cap-table.csv",
  "/api/admin/export/holders.csv",
  // Webhooks: endpoints and deliveries of the admin's own company only.
  "/api/admin/webhooks",
];

describe("Admin API reads", () => {
  for (const path of ADMIN_READS) {
    it(`anon gets 401 on ${path}`, async () => {
      expect((await appFetch(path)).status).toBe(401);
    });
    for (const p of ["acmeHolder", "globexHolder", "zoeBoth"] as Persona[]) {
      it(`${p} (holder) gets 403 on ${path}`, async () => {
        expect((await appFetch(path, { cookie: cookies[p] })).status).toBe(403);
      });
    }
    it(`an admin without a verified authenticator gets 403 mfa_required on ${path}`, async () => {
      const r = await appFetch(path, { cookie: cookies.acmeAdminNoMfa });
      expect(r.status).toBe(403);
      expect(await json(r)).toContain("mfa_required");
    });
    it(`Acme admin on ${path}: 200, nothing of Globex`, async () => {
      const r = await appFetch(path, { cookie: cookies.acmeAdmin });
      expect(r.status).toBe(200);
      const body = await json(r);
      for (const m of GLOBEX_MARKERS) expect(body).not.toContain(m);
    });
    it(`Globex admin on ${path}: 200, nothing of Acme`, async () => {
      const r = await appFetch(path, { cookie: cookies.globexAdmin });
      expect(r.status).toBe(200);
      const body = await json(r);
      for (const m of ACME_MARKERS) expect(body).not.toContain(m);
    });
    it(`Acme admin with a forged active-company cookie (Globex) on ${path}: still nothing of Globex`, async () => {
      const r = await appFetch(path, { cookie: `${cookies.acmeAdmin}; oct_company=${GLOBEX}` });
      expect(r.status).toBe(200);
      const body = await json(r);
      for (const m of GLOBEX_MARKERS) expect(body).not.toContain(m);
    });
  }
});

// OCF export (zip): the markers are checked on the unzipped JSON, not on compressed bytes.
describe("OCF export", () => {
  const path = "/api/admin/export/ocf";
  const unzipped = async (r: Response) => {
    const zip = await JSZip.loadAsync(new Uint8Array(await r.arrayBuffer()));
    return (await Promise.all(Object.values(zip.files).map((f) => f.async("string")))).join("\n");
  };
  it("anon gets 401", async () => expect((await appFetch(path)).status).toBe(401));
  for (const p of ["acmeHolder", "globexHolder", "zoeBoth"] as Persona[]) {
    it(`${p} (holder) gets 403`, async () => expect((await appFetch(path, { cookie: cookies[p] })).status).toBe(403));
  }
  it("an admin without a verified authenticator gets 403", async () => expect((await appFetch(path, { cookie: cookies.acmeAdminNoMfa })).status).toBe(403));
  it("Acme admin: Acme's package, nothing of Globex (even with a forged active-company cookie)", async () => {
    for (const cookie of [cookies.acmeAdmin, `${cookies.acmeAdmin}; oct_company=${GLOBEX}`]) {
      const r = await appFetch(path, { cookie });
      expect(r.status).toBe(200);
      const body = await unzipped(r);
      expect(body).toContain(PEOPLE.bruno.email);
      for (const m of GLOBEX_MARKERS) expect(body).not.toContain(m);
    }
  });
  it("Globex admin: nothing of Acme", async () => {
    const r = await appFetch(path, { cookie: cookies.globexAdmin });
    expect(r.status).toBe(200);
    const body = await unzipped(r);
    for (const m of ACME_MARKERS) expect(body).not.toContain(m);
  });
  it("an OCF staging handle of another company is a 404 at the draft step", async () => {
    const r = await appFetch("/api/onboarding/import", {
      method: "POST",
      cookie: cookies.acmeAdmin,
      body: JSON.stringify({ action: "draft", staging: `${"0".repeat(64)}.ocf.zip`, fileName: "x.zip" }),
    });
    expect(r.status).toBe(404);
  });
});

describe("Admin API writes aimed at the other company", () => {
  const attempts: [string, string, () => RequestInit][] = [
    ["PATCH grant status", "/api/admin/allocations", () => ({ method: "PATCH", body: JSON.stringify({ id: GRANTS.globexHelene, status: "promised" }) })],
    ["cancel grant", `/api/admin/allocations?id=${GRANTS.globexHelene}`, () => ({ method: "DELETE" })],
    ["add grant to their holder", "/api/admin/allocations", () => ({ method: "POST", body: JSON.stringify({ userId: PEOPLE.helene.id, grantDate: "2025-01-01", shares: 5, equityType: "SO", strikePrice: 1, vesting: { template: "standard_4y_1y_cliff" } }) })],
    ["set vesting on their grant", "/api/admin/allocations", () => ({ method: "PATCH", body: JSON.stringify({ id: GRANTS.globexHelene, vesting: { template: "no_vesting" } }) })],
    ["promote their holder", "/api/admin/members", () => ({ method: "PATCH", body: JSON.stringify({ memberId: PEOPLE.igor.id, role: "admin" }) })],
    ["remove their holder", `/api/admin/members?id=${PEOPLE.igor.id}`, () => ({ method: "DELETE" })],
    ["apply their drafted change", "/api/admin/changes", () => ({ method: "POST", body: JSON.stringify({ id: ids.globexChange, action: "apply" }) })],
    ["reject their drafted change", "/api/admin/changes", () => ({ method: "POST", body: JSON.stringify({ id: ids.globexChange, action: "reject" }) })],
    ["link their document to my grant", "/api/admin/documents", () => ({ method: "POST", body: JSON.stringify({ action: "link", documentId: ids.globexDoc, allocationId: GRANTS.acmeBruno }) })],
    ["link my document to their grant", "/api/admin/documents", () => ({ method: "POST", body: JSON.stringify({ action: "link", documentId: ids.acmeDoc, allocationId: GRANTS.globexHelene }) })],
    ["finalize an upload in their prefix", "/api/admin/documents", () => ({ method: "POST", body: JSON.stringify({ action: "finalize", folder: "grant_letters", fileName: "x.pdf", path: `${GLOBEX}/grant_letters/${randomUUID()}/x.pdf` }) })],
    ["revoke their agent token", "/api/admin/agents", () => ({ method: "POST", body: JSON.stringify({ action: "revoke", id: ids.globexToken }) })],
    ["switch their token to live", "/api/admin/agents", () => ({ method: "POST", body: JSON.stringify({ action: "mode", id: ids.globexToken, mode: "live" }) })],
    ["disable their webhook", "/api/admin/webhooks", () => ({ method: "POST", body: JSON.stringify({ action: "disable", id: ids.globexWebhook }) })],
    ["rotate their webhook secret", "/api/admin/webhooks", () => ({ method: "POST", body: JSON.stringify({ action: "rotate", id: ids.globexWebhook }) })],
    ["send a test event to their webhook", "/api/admin/webhooks", () => ({ method: "POST", body: JSON.stringify({ action: "test", id: ids.globexWebhook }) })],
    ["retry their webhook delivery", "/api/admin/webhooks", () => ({ method: "POST", body: JSON.stringify({ action: "retry", deliveryId: ids.globexDelivery }) })],
  ];
  for (const [label, path, init] of attempts) {
    it(`Acme admin cannot ${label}`, async () => {
      const r = await appFetch(path, { cookie: cookies.acmeAdmin, ...init() });
      expect([400, 403, 404, 409, 500]).toContain(r.status);
      expect(r.status).not.toBe(200);
    });
  }
  it("Globex data is unchanged afterwards", async () => {
    const svc = serviceClient();
    const { data: grant } = await svc.from("allocations").select("status, cancelled_at, vesting_months").eq("id", GRANTS.globexHelene).single();
    expect(grant).toMatchObject({ status: "signed", cancelled_at: null });
    expect(grant?.vesting_months).not.toBe(0);
    const { data: igor } = await svc.from("company_members").select("role").eq("company_id", GLOBEX).eq("user_id", PEOPLE.igor.id).single();
    expect(igor?.role).toBe("holder");
    const { data: change } = await svc.from("pending_changes").select("status, decided_by").eq("id", ids.globexChange).single();
    expect(change).toEqual({ status: "pending", decided_by: null });
    const { data: token } = await svc.from("agent_tokens").select("mode, revoked_at").eq("id", ids.globexToken).single();
    expect(token).toEqual({ mode: "approval", revoked_at: null });
    const { data: hook } = await svc.from("webhook_endpoints").select("active, secret_ciphertext").eq("id", ids.globexWebhook).single();
    expect(hook).toEqual({ active: true, secret_ciphertext: "iso-cipher" });
    const { data: delivery } = await svc.from("webhook_deliveries").select("status, attempts").eq("id", ids.globexDelivery).single();
    expect(delivery).toEqual({ status: "failed", attempts: 6 });
    const { count } = await svc.from("allocations").select("id", { count: "exact", head: true }).eq("user_id", PEOPLE.helene.id).eq("company_id", ACME);
    expect(count).toBe(0);
    const { count: links } = await svc.from("document_links").select("id", { count: "exact", head: true }).eq("document_id", ids.globexDoc).eq("company_id", ACME);
    expect(links).toBe(0);
  });
  it("Acme admin cannot make Globex the active company", async () => {
    const r = await appFetch("/api/company/switch", { cookie: cookies.acmeAdmin, method: "POST", body: JSON.stringify({ companyId: GLOBEX }) });
    expect(r.status).toBe(404);
  });
  it("Acme admin cannot invite into Globex (invites land in the caller's company)", async () => {
    const email = `iso-${randomUUID().slice(0, 8)}@acme.test`;
    const r = await appFetch("/api/admin/members", { cookie: `${cookies.acmeAdmin}; oct_company=${GLOBEX}`, method: "POST", body: JSON.stringify({ action: "invite", email, role: "holder", company_id: GLOBEX }) });
    expect(r.status).toBe(200);
    const { data } = await serviceClient().from("company_members").select("company_id").eq("email", email);
    expect(data?.map((d) => d.company_id)).toEqual([ACME]);
  });
});

describe("Company default vesting (POST /api/admin/default-vesting)", () => {
  const body = JSON.stringify({ vesting: { template: "3y_1y_cliff" }, company_id: GLOBEX });
  it("anon gets 401, holders 403, an admin without a verified authenticator 403", async () => {
    expect((await appFetch("/api/admin/default-vesting", { method: "POST", body })).status).toBe(401);
    for (const p of ["acmeHolder", "globexHolder"] as const) {
      expect((await appFetch("/api/admin/default-vesting", { cookie: cookies[p], method: "POST", body })).status).toBe(403);
    }
    expect((await appFetch("/api/admin/default-vesting", { cookie: cookies.acmeAdminNoMfa, method: "POST", body })).status).toBe(403);
  });
  it("an Acme admin's default lands in Acme only, even with a Globex cookie and company_id", async () => {
    const svc = serviceClient();
    const before = await svc.from("company_facts").select("id", { count: "exact", head: true }).eq("company_id", GLOBEX).eq("key", "default_vesting");
    const r = await appFetch("/api/admin/default-vesting", { cookie: `${cookies.acmeAdmin}; oct_company=${GLOBEX}`, method: "POST", body });
    expect(r.status).toBe(200);
    const after = await svc.from("company_facts").select("id", { count: "exact", head: true }).eq("company_id", GLOBEX).eq("key", "default_vesting");
    expect(after.count).toBe(before.count);
    const fact = (await r.json()).fact;
    const { data } = await svc.from("company_facts").select("company_id, value, changed_via").eq("id", fact.id).single();
    // The value is encrypted at rest (the operator sees ciphertext); the app answered the plaintext.
    expect(data).toMatchObject({ company_id: ACME, changed_via: "admin-ui" });
    if (process.env.OCT_TEST_ENCRYPTION !== "off") expect(String(data?.value)).toMatch(/^enc:v1:/);
    else expect(data?.value).toMatchObject({ totalMonths: 36 });
  });
});

describe("Holder APIs and documents", () => {
  it("a holder sees only their own grants", async () => {
    const r = await appFetch("/api/allocations", { cookie: cookies.acmeHolder });
    const { allocations } = await r.json();
    expect(allocations.map((a: { id: string }) => a.id)).toEqual([GRANTS.acmeBruno]);
  });
  it("a person in both companies sees only the active company's grant", async () => {
    const acme = await (await appFetch("/api/allocations", { cookie: `${cookies.zoeBoth}; oct_company=${ACME}` })).json();
    const globex = await (await appFetch("/api/allocations", { cookie: `${cookies.zoeBoth}; oct_company=${GLOBEX}` })).json();
    expect(acme.allocations.map((a: { id: string }) => a.id)).toEqual([GRANTS.acmeZoe]);
    expect(globex.allocations.map((a: { id: string }) => a.id)).toEqual([GRANTS.globexZoe]);
  });
  it("a cookie naming a company the holder is not in is ignored", async () => {
    const r = await (await appFetch("/api/allocations", { cookie: `${cookies.acmeHolder}; oct_company=${GLOBEX}` })).json();
    expect(r.allocations.map((a: { id: string }) => a.id)).toEqual([GRANTS.acmeBruno]);
  });
  const DOCS: [Persona, () => string, boolean][] = [
    ["acmeHolder", () => ids.acmeBrunoDoc, true],
    ["chloe", () => ids.acmeBrunoDoc, false],
    ["acmeHolder", () => ids.acmeDoc, false],
    ["acmeHolder", () => ids.globexDoc, false],
    ["acmeAdmin", () => ids.acmeDoc, true],
    ["acmeAdmin", () => ids.globexDoc, false],
    ["acmeAdminNoMfa", () => ids.acmeDoc, false],
    ["globexAdmin", () => ids.acmeBrunoDoc, false],
    ["globexHolder", () => ids.globexDoc, true],
    ["zoeBoth", () => ids.globexDoc, false],
    ["anon", () => ids.acmeBrunoDoc, false],
  ];
  for (const [p, doc, allowed] of DOCS) {
    it(`${p} ${allowed ? "can" : "cannot"} download document ${allowed ? "they may read" : "of someone else"}`, async () => {
      const r = await appFetch(`/api/documents/${doc()}`, { cookie: cookies[p] });
      if (allowed) {
        // Files are encrypted at rest: the app streams the decrypted bytes (no raw Storage URL).
        expect(r.status).toBe(200);
        expect(Buffer.from(await r.arrayBuffer()).equals(Buffer.from(PDF))).toBe(true);
        expect(r.headers.get("location")).toBeNull();
      } else expect([401, 404]).toContain(r.status);
    });
  }
  it("guessing a document id returns 404", async () => {
    expect((await appFetch(`/api/documents/${randomUUID()}`, { cookie: cookies.acmeAdmin })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
// Agents: MCP (/api/mcp) and the REST mirror (/api/agent/<tool>)
// ---------------------------------------------------------------------------------------------
let rpcId = 1;
async function mcp(token: string, name: string, args: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const r = await appFetch("/api/mcp", {
    bearer: token,
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await r.json();
  const text: string = body.result?.content?.[0]?.text ?? JSON.stringify(body);
  return { status: r.status, isError: body.result?.isError === true, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

describe("Agent tokens are scoped to their company", () => {
  const READS: [string, Record<string, unknown>][] = [
    ["get_cap_table", { include_cancelled: true }],
    ["list_holders", {}],
    ["get_company_facts", { include_history: true }],
    ["get_audit_log", { limit: 500 }],
    ["search_documents", { include_superseded: true, limit: 200 }],
    ["list_pending_changes", { status: "pending" }],
    ["list_pending_changes", { status: "history" }],
    ["export_cap_table", { format: "csv" }],
    ["export_cap_table", { format: "json", view: "holders" }],
    ["list_webhooks", {}],
    ["export_ocf", {}],
  ];
  for (const [tool, args] of READS) {
    it(`Acme token ${tool}: nothing of Globex`, async () => {
      const r = await mcp(tokens.acme, tool, args);
      expect(r.isError).toBe(false);
      for (const m of GLOBEX_MARKERS) expect(r.text).not.toContain(m);
    });
    it(`Globex token ${tool}: nothing of Acme`, async () => {
      const r = await mcp(tokens.globex, tool, args);
      expect(r.isError).toBe(false);
      for (const m of ACME_MARKERS) expect(r.text).not.toContain(m);
    });
  }

  const CROSS: [string, () => Record<string, unknown>][] = [
    ["get_holder", () => ({ email: PEOPLE.igor.email })],
    ["get_document", () => ({ document_id: ids.globexDoc })],
    ["get_change", () => ({ change_id: ids.globexChange })],
    ["update_grant", () => ({ grant_id: GRANTS.globexHelene, changes: { shares: 1 }, source_document: "iso test", reason: "iso test" })],
    ["cancel_grant", () => ({ grant_id: GRANTS.globexHelene, source_document: "iso test", reason: "iso test" })],
    ["record_exercise", () => ({ grant_id: GRANTS.globexHelene, exercised_shares: 1, exercise_date: "2025-12-01", source_document: "iso test", reason: "iso test" })],
    ["set_pending_exercise", () => ({ grant_id: GRANTS.globexHelene, pending_shares: 1, source_document: "iso test", reason: "iso test" })],
    ["set_termination", () => ({ email: PEOPLE.igor.email, termination_date: "2025-12-01", source_document: "iso test", reason: "iso test" })],
    ["create_grant", () => ({ email: PEOPLE.igor.email, shares: 1, equity_type: "SO", grant_date: "2025-01-01", vesting_template: "standard_4y_1y_cliff", strike_price: 7, source_document: "iso test", reason: "iso test" })],
    ["link_document", () => ({ document_id: ids.globexDoc, grant_id: GRANTS.acmeBruno, reason: "iso test" })],
    ["link_document", () => ({ document_id: ids.acmeDoc, grant_id: GRANTS.globexHelene, reason: "iso test" })],
    ["create_grant", () => ({ email: PEOPLE.bruno.email, shares: 3, equity_type: "BSPCE", grant_date: "2025-01-01", vesting_template: "standard_4y_1y_cliff", strike_price: 10, document_id: ids.globexDoc, reason: "iso test", allow_duplicate: true })],
  ];
  for (const [tool, args] of CROSS) {
    for (const [label, token] of [["approval", () => tokens.acme], ["live", () => tokens.acmeLive]] as const) {
      it(`Acme ${label} token: ${tool} on Globex ids fails`, async () => {
        const r = await mcp(token(), tool, args());
        expect(r.isError).toBe(true);
        expect(r.text).toMatch(/not_found|not found|No holder/i);
        for (const m of [PEOPLE.helene.email, "Hélène", "Globex"]) expect(r.text).not.toContain(m);
      });
    }
  }

  it("search_documents by a Globex grant id finds nothing", async () => {
    const r = await mcp(tokens.acme, "search_documents", { grant_id: GRANTS.globexHelene });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual([]);
  });

  it("search_documents with include_archived still only sees the token's company", async () => {
    const r = await mcp(tokens.acme, "search_documents", { include_archived: true, include_superseded: true, limit: 200 });
    expect(r.isError).toBe(false);
    expect((r.json as { id: string }[]).map((d) => d.id)).not.toContain(ids.globexDoc);
  });

  it("a company id in tool arguments is refused", async () => {
    for (const token of [tokens.acme, tokens.acmeLive]) {
      const r = await mcp(token, "get_cap_table", { company_id: GLOBEX });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/Unknown argument/);
    }
  });

  it("a company id smuggled in headers is ignored: the draft lands in the token's company", async () => {
    const email = `iso-${randomUUID().slice(0, 8)}@acme.test`;
    const r = await mcp(
      tokens.acme,
      "import_grant",
      { email, full_name: "Iso Person", shares: 10, equity_type: "BSPCE", grant_date: "2025-02-01", vesting_template: "standard_4y_1y_cliff", strike_price: 10, source_document: "iso test", reason: "iso test" },
      { "x-company-id": GLOBEX, "x-company": GLOBEX }
    );
    expect(r.isError).toBe(false);
    expect(r.json.status).toBe("pending_approval");
    const { data } = await serviceClient().from("pending_changes").select("company_id").eq("id", r.json.change_id).single();
    expect(data?.company_id).toBe(ACME);
  });

  it("import_grant is always drafted, even for a live token", async () => {
    const r = await mcp(tokens.acmeLive, "import_grant", { email: `iso-${randomUUID().slice(0, 8)}@acme.test`, full_name: "Iso Live", shares: 11, equity_type: "BSPCE", grant_date: "2025-02-01", vesting_template: "standard_4y_1y_cliff", strike_price: 10, source_document: "iso test", reason: "iso test" });
    expect(r.json.status).toBe("pending_approval");
  });

  it("adding a person who also belongs to Globex reveals nothing of Globex, and Acme cannot change their login", async () => {
    // A fresh person who only belongs to Globex, known there as "Globex Secret Name".
    const svc = serviceClient();
    const email = `iso-shared-${randomUUID().slice(0, 8)}@globex.test`;
    const { data: created } = await svc.auth.admin.createUser({ email, email_confirm: true });
    const userId = created.user!.id;
    await svc.from("profiles").insert({ id: userId, email, full_name: null });
    await svc.from("company_members").insert({ company_id: GLOBEX, user_id: userId, role: "holder", email, full_name: "Globex Secret Name", status: "active" });

    const add = await mcp(tokens.acmeLive, "upsert_holder", { email, full_name: "Known to Acme", source_document: "iso test", reason: "iso test" });
    expect(add.isError).toBe(false);
    expect(add.text).not.toContain("Globex Secret Name");
    expect(add.text).not.toContain(GLOBEX);
    const change = await mcp(tokens.acmeLive, "change_holder_email", { email, new_email: `iso-${randomUUID().slice(0, 6)}@acme.test`, source_document: "iso test", reason: "iso test" });
    expect(change.isError).toBe(true);
    expect(change.text).toMatch(/another company/);
    const { data } = await svc.from("company_members").select("full_name, email").eq("company_id", GLOBEX).eq("user_id", userId).single();
    expect(data).toEqual({ full_name: "Globex Secret Name", email });
  });

  it("list_webhooks never returns a signing secret", async () => {
    const r = await mcp(tokens.globex, "list_webhooks", {});
    expect(r.isError).toBe(false);
    expect(r.text).toContain("hooks.globex.test");
    expect(r.text).not.toContain("iso-cipher");
    expect(r.text).not.toContain("secret_ciphertext");
  });
  it("a revoked token and a forged token get 401", async () => {
    expect((await appFetch("/api/mcp", { bearer: tokens.revoked, method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status).toBe(401);
    expect((await appFetch("/api/mcp", { bearer: "eqa_" + "A".repeat(43), method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status).toBe(401);
    expect((await appFetch("/api/agent/get_cap_table", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("a session cookie does not authenticate the agent endpoints", async () => {
    expect((await appFetch("/api/agent/get_cap_table", { cookie: cookies.acmeAdmin, method: "POST", body: "{}" })).status).toBe(401);
  });

  it("import_cap_table: a token's spreadsheet import drafts into its own company only", async () => {
    const tag = randomUUID().slice(0, 6);
    const files = buildFixtures(tag);
    await files.ready;
    const r = await mcp(tokens.globexLive, "import_cap_table", {
      file_name: "cap.xlsx",
      content_base64: readFileSync(files.globexXlsx).toString("base64"),
      default_equity_type: "BSPCE",
      reason: "iso test",
    });
    expect(r.isError).toBe(false);
    expect(r.json.drafted).toHaveLength(3);
    expect(r.json.totals.matches).toBe(true);
    const { data } = await serviceClient().from("pending_changes").select("company_id, status").eq("batch_id", r.json.batchId);
    expect(data?.every((d) => d.company_id === GLOBEX && d.status === "pending")).toBe(true);
    const { data: doc } = await serviceClient().from("documents").select("company_id, storage_path").eq("id", r.json.document_id).single();
    expect(doc?.company_id).toBe(GLOBEX);
    expect(doc?.storage_path.startsWith(`${GLOBEX}/`)).toBe(true);
    // Acme can neither see nor apply that batch.
    const inbox = await (await appFetch("/api/admin/changes?status=pending", { cookie: cookies.acmeAdmin })).text();
    expect(inbox).not.toContain(r.json.batchId);
    const apply = await (await appFetch("/api/admin/changes", { cookie: cookies.acmeAdmin, method: "POST", body: JSON.stringify({ action: "apply_batch", batchId: r.json.batchId }) })).json();
    expect(apply.total).toBe(0);
  });

  it("REST mirror: Acme token cannot read Globex", async () => {
    const r = await appFetch("/api/agent/get_holder", { bearer: tokens.acme, method: "POST", body: JSON.stringify({ email: PEOPLE.helene.email }) });
    expect(r.status).toBe(404);
    const cap = await appFetch("/api/agent/get_cap_table", { bearer: tokens.acme, method: "POST", body: "{}" });
    const text = await cap.text();
    for (const m of GLOBEX_MARKERS) expect(text).not.toContain(m);
  });

  it("the MCP server introduces itself with the token's company only", async () => {
    const r = await appFetch("/api/mcp", { bearer: tokens.globex, method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "iso-test" } } }) });
    const body = JSON.stringify(await r.json());
    expect(body).toContain("Globex");
    expect(body).not.toContain("Acme");
  });
});

describe("Cron cleanup route (N3)", () => {
  // The app under test has no CRON_SECRET (503) or another one (401): never 200 without the secret.
  for (const [p, bearer] of [["anon", undefined], ["acmeAdmin", undefined], ["anon", "not-the-secret"]] as [Persona, string | undefined][]) {
    it(`${p}${bearer ? " with a wrong bearer" : ""} cannot run the staging cleanup`, async () => {
      const r = await appFetch("/api/cron/cleanup-staging", { cookie: cookies[p], bearer });
      expect([401, 503]).toContain(r.status);
      const body = await r.json();
      expect(body).not.toHaveProperty("deleted");
    });
  }
});

describe("Cap table export: read tokens, company scope, audit", () => {
  it("a read-only token can call export_cap_table, for its own company only", async () => {
    const r = await mcp(tokens.acmeRead, "export_cap_table", { format: "csv" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(PEOPLE.bruno.email);
    for (const m of GLOBEX_MARKERS) expect(r.text).not.toContain(m);
    const g = await mcp(tokens.globexRead, "export_cap_table", { format: "json" });
    expect(g.isError).toBe(false);
    for (const m of ACME_MARKERS) expect(g.text).not.toContain(m);
  });

  it("a read-only token cannot write", async () => {
    const r = await mcp(tokens.acmeRead, "cancel_grant", { grant_id: GRANTS.acmeChloe, source_document: "iso test", reason: "iso test" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/forbidden|scope/i);
  });

  it("REST mirror: the export answers with the token's company only", async () => {
    const r = await appFetch("/api/agent/export_cap_table", { bearer: tokens.globexRead, method: "POST", body: JSON.stringify({ format: "csv" }) });
    expect(r.status).toBe(200);
    const text = await r.text();
    for (const m of ACME_MARKERS) expect(text).not.toContain(m);
  });

  it("a company id in the export arguments is refused", async () => {
    const r = await mcp(tokens.acmeRead, "export_cap_table", { company_id: GLOBEX });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Unknown argument/);
  });

  it("every export lands in the exporting company's audit log, never the other's", async () => {
    await appFetch("/api/admin/export/cap-table.csv", { cookie: cookies.acmeAdmin });
    const svc = serviceClient();
    const { data: acme } = await svc.from("equity_audit_log").select("company_id, actor, entity").eq("entity", "exports").eq("company_id", ACME);
    expect((acme ?? []).some((e) => String(e.actor).startsWith("admin:"))).toBe(true);
    const { data: globex } = await svc.from("equity_audit_log").select("actor").eq("entity", "exports").eq("company_id", GLOBEX);
    expect((globex ?? []).some((e) => String(e.actor).includes(PEOPLE.alice.email))).toBe(false);
  });

  it("the OpenAPI document is public and holds no company data", async () => {
    const r = await appFetch("/api/openapi.json");
    expect(r.status).toBe(200);
    const text = await r.text();
    for (const m of [...GLOBEX_MARKERS, ...ACME_MARKERS]) expect(text).not.toContain(m);
  });
});
