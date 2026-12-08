// Field encryption (docs/encryption.md): after normal app writes (admin UI routes, MCP tools in live
// and approval mode, document uploads), the operator's view (service-role client: what the Supabase
// dashboard, the SQL editor and a dump show) holds no plaintext share count, price, valuation or
// document title, only enc:v1 ciphertext; files in Storage are ciphertext too. The app still reads
// every figure back exactly. Needs the app on OCT_TEST_APP_URL with DATA_ENCRYPTION_KEY set.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ACME, PEOPLE, anonClient, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";

const ON = process.env.OCT_TEST_ENCRYPTION !== "off";
const d = ON ? describe : describe.skip;

// Distinctive figures: none of them may appear in any raw row.
const SHARES = 731_957;
const STRIKE = 3.1415;
const EXERCISED = 64_591;
const DRAFT_SHARES = 482_917;
const VALUATION = 987_654_321;
const ADMIN_SHARES = 615_243;
const DOC_TITLE = "Series A term sheet 7654321 EUR";
const UI_TITLE = "Board minutes 5551234 BSPCE";
const SECRET_LINE = "fictitious-pdf-body-8642097531";
const PDF = new TextEncoder().encode(`%PDF-1.4\n% ${SECRET_LINE}\n`);
const NUMBERS = [SHARES, STRIKE, EXERCISED, DRAFT_SHARES, VALUATION, ADMIN_SHARES].map(String);

const HOLDER = `enc-${randomUUID().slice(0, 8)}@acme.test`;
let holderId = "";
let live = "";
let approval = "";
let admin = "";
const ids = { grant: "", adminGrant: "", change: "", fact: "", doc: "", uiDoc: "", uiPath: "" };

async function makeToken(mode: "approval" | "live") {
  const token = "eqa_" + randomBytes(32).toString("base64url");
  const { error } = await serviceClient()
    .from("agent_tokens")
    .insert({ company_id: ACME, name: `enc-${randomUUID().slice(0, 8)}`, token_hash: createHash("sha256").update(token).digest("hex"), scopes: ["read", "write"], mode });
  if (error) throw error;
  return token;
}

let rpc = 1;
async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await appFetch("/api/mcp", {
    bearer: token,
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await r.json();
  const text: string = body.result?.content?.[0]?.text ?? JSON.stringify(body);
  if (body.result?.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

const raw = (v: unknown) => JSON.stringify(v);
const noFigures = (v: unknown) => {
  const s = raw(v);
  for (const n of NUMBERS) expect(s, `plaintext ${n} in ${s.slice(0, 200)}`).not.toContain(n);
  for (const t of [DOC_TITLE, UI_TITLE, "7654321", "5551234"]) expect(s).not.toContain(t);
};
const enc = (v: unknown) => expect(String(v)).toMatch(/^enc:v1:[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);

d("Field encryption: the operator only sees ciphertext", () => {
  beforeAll(async () => {
    live = await makeToken("live");
    approval = await makeToken("approval");
    admin = await sessionCookie(await signIn(PEOPLE.alice.email, { mfa: true }), ACME);
    // An active webhook endpoint, so grant / document / draft events land in the outbox.
    const ep = await serviceClient()
      .from("webhook_endpoints")
      .insert({ company_id: ACME, url: "https://hooks.acme.test/enc", events: ["grant.created", "document.uploaded", "change.drafted"], secret_ciphertext: "enc-test", created_by: "test:isolation" })
      .select("id")
      .single();
    if (ep.error) throw ep.error;

    // A holder of its own, so the other suites' expectations on the seed people do not move.
    const h = await mcp(live, "upsert_holder", { email: HOLDER, full_name: "Enc Holder", source_document: "Offer letter", reason: "New hire" });
    holderId = h.holder.id;
    const g = await mcp(live, "create_grant", {
      email: HOLDER, shares: SHARES, equity_type: "BSPCE", grant_date: "2025-09-01", strike_price: STRIKE,
      vesting_template: "standard_4y_1y_cliff", source_document: "Grant letter 731957", reason: `Grant of ${SHARES} BSPCE`, allow_duplicate: true,
    });
    ids.grant = g.grant?.id ?? g.id;
    await mcp(live, "record_exercise", { grant_id: ids.grant, exercised_shares: EXERCISED, exercise_date: "2026-10-01", source_document: "Exercise form", reason: `Exercise of ${EXERCISED}` });
    const f = await mcp(live, "set_company_fact", { key: "valuation", value: VALUATION, effective_date: "2026-11-01", source_document: "Board minutes", reason: `Valuation ${VALUATION}` });
    ids.fact = f.fact?.id ?? f.id ?? "";
    const p = await mcp(approval, "create_grant", {
      email: HOLDER, shares: DRAFT_SHARES, equity_type: "SO", grant_date: "2025-10-01", strike_price: STRIKE,
      vesting_template: "standard_4y_1y_cliff", source_document: "Draft letter", reason: `Draft of ${DRAFT_SHARES}`, allow_duplicate: true,
    });
    ids.change = p.change_id ?? p.id;
    const doc = await mcp(live, "attach_document", { file_name: "term-sheet.pdf", title: DOC_TITLE, content_base64: Buffer.from(PDF).toString("base64"), folder: "fundraising", reason: "Term sheet" });
    ids.doc = doc.document?.id ?? doc.document_id ?? doc.id;

    // Admin UI: a grant, and a browser upload (signed upload URL, then finalize).
    const ar = await appFetch("/api/admin/allocations", {
      cookie: admin, method: "POST",
      body: JSON.stringify({ userId: holderId, grantDate: "2025-11-01", shares: ADMIN_SHARES, equityType: "BSPCE", strikePrice: STRIKE, vesting: { template: "standard_4y_1y_cliff" } }),
    });
    expect(ar.status).toBe(200);
    ids.adminGrant = (await ar.json()).allocation.id;
    const prep = await (await appFetch("/api/admin/documents", { cookie: admin, method: "POST", body: JSON.stringify({ action: "prepare", folder: "meetings", fileName: "minutes.pdf" }) })).json();
    const up = await anonClient().storage.from("equity-documents").uploadToSignedUrl(prep.path, prep.token, new Blob([PDF], { type: "application/pdf" }), { contentType: "application/pdf" });
    expect(up.error).toBeNull();
    const fin = await appFetch("/api/admin/documents", { cookie: admin, method: "POST", body: JSON.stringify({ action: "finalize", path: prep.path, folder: "meetings", fileName: "minutes.pdf", title: UI_TITLE }) });
    expect(fin.status).toBe(200);
    const finBody = await fin.json();
    ids.uiDoc = finBody.document?.id ?? finBody.id;
    ids.uiPath = prep.path;
  }, 120_000);

  it("allocations: share counts, prices, exercises and reasons are ciphertext", async () => {
    const { data } = await serviceClient().from("allocations").select("*").in("id", [ids.grant, ids.adminGrant]);
    expect(data).toHaveLength(2);
    for (const r of data!) {
      for (const c of ["shares", "strike_price", "exercised_shares", "lapsed_shares", "pending_exercise_shares", "change_reason"]) enc(r[c]);
      if (r.source_document !== null) enc(r.source_document);
      noFigures(r);
    }
    const g = data!.find((r) => r.id === ids.grant)!;
    enc(g.exercise_price);
  });

  it("company_facts: the value and its note are ciphertext", async () => {
    const { data } = await serviceClient().from("company_facts").select("*").eq("company_id", ACME).eq("key", "valuation").order("created_at", { ascending: false }).limit(1).single();
    enc(data!.value);
    noFigures(data);
  });

  it("pending_changes: the draft's args, summary and preview are ciphertext", async () => {
    const { data } = await serviceClient().from("pending_changes").select("*").eq("id", ids.change).single();
    enc(data!.args);
    enc(data!.summary);
    enc(data!.preview);
    enc(data!.reason);
    noFigures(data);
  });

  it("equity_audit_log: before / after copies, reasons and sources are ciphertext", async () => {
    const { data } = await serviceClient().from("equity_audit_log").select("*").in("entity_id", [ids.grant, ids.adminGrant, ids.doc, ids.uiDoc]);
    expect(data!.length).toBeGreaterThanOrEqual(5);
    noFigures(data);
    const insert = data!.find((r) => r.entity_id === ids.grant && r.action === "INSERT")!;
    enc((insert.after as Record<string, unknown>).shares);
    enc(insert.reason);
    enc(insert.source_document);
  });

  it("documents: titles and file names are ciphertext", async () => {
    const { data } = await serviceClient().from("documents").select("*").in("id", [ids.doc, ids.uiDoc]);
    expect(data).toHaveLength(2);
    for (const r of data!) {
      enc(r.title);
      enc(r.file_name);
    }
    noFigures(data);
  });

  it("webhook outbox: no share count, title or summary in plaintext", async () => {
    const { data } = await serviceClient().from("webhook_deliveries").select("payload").eq("company_id", ACME).order("created_at", { ascending: false }).limit(20);
    expect(data!.length).toBeGreaterThanOrEqual(3);
    noFigures(data);
  });

  it("Storage objects (an agent upload and a browser upload) are ciphertext", async () => {
    const { data: docs } = await serviceClient().from("documents").select("storage_path").in("id", [ids.doc, ids.uiDoc]);
    for (const { storage_path } of docs!) {
      const { data: blob } = await serviceClient().storage.from("equity-documents").download(storage_path);
      const bytes = Buffer.from(await blob!.arrayBuffer());
      expect(bytes.subarray(0, 8).toString("latin1")).toBe("OCTENC1\0");
      expect(bytes.includes(Buffer.from(SECRET_LINE))).toBe(false);
      expect(bytes.includes(Buffer.from("%PDF"))).toBe(false);
    }
  });

  it("the app reads every figure back", async () => {
    const r = await appFetch("/api/admin/allocations", { cookie: admin });
    const body = await r.json();
    const all = JSON.stringify(body);
    expect(all).toContain(String(SHARES));
    expect(all).toContain(String(ADMIN_SHARES));
    const holder = await mcp(live, "get_holder", { email: HOLDER });
    const grant = (holder.grants as Record<string, unknown>[]).find((x) => x.id === ids.grant)!;
    expect(grant).toMatchObject({ shares: SHARES, strikePrice: STRIKE, exercisedShares: EXERCISED });
    const facts = await mcp(live, "get_company_facts", {});
    expect(JSON.stringify(facts)).toContain(String(VALUATION));
    const drafts = await (await appFetch("/api/admin/changes?status=pending", { cookie: admin })).json();
    expect(JSON.stringify(drafts)).toContain(DRAFT_SHARES.toLocaleString("en-US"));
    const activity = await (await appFetch("/api/admin/activity", { cookie: admin })).text();
    expect(activity).not.toContain("enc:v1:");
    const search = await mcp(live, "search_documents", { query: "7654321" });
    expect(JSON.stringify(search)).toContain(DOC_TITLE);
  });

  it("downloads are byte-identical after decryption (session route and the agent link)", async () => {
    for (const id of [ids.doc, ids.uiDoc]) {
      const r = await appFetch(`/api/documents/${id}`, { cookie: admin });
      expect(r.status).toBe(200);
      expect(Buffer.from(await r.arrayBuffer()).equals(Buffer.from(PDF))).toBe(true);
    }
    const doc = await mcp(live, "get_document", { document_id: ids.doc });
    const url = new URL(doc.download_url);
    expect(url.pathname).toBe(`/api/documents/${ids.doc}/download`);
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).equals(Buffer.from(PDF))).toBe(true);
    // A tampered or cross-company link is a 404.
    const bad = new URL(url);
    bad.searchParams.set("c", "bbbb0000-0000-4000-8000-00000000000b");
    expect((await fetch(bad)).status).toBe(404);
  });

  it("applying a draft writes the encrypted grant; history and the decision stay readable", async () => {
    const r = await appFetch("/api/admin/changes", { cookie: admin, method: "POST", body: JSON.stringify({ id: ids.change, action: "apply" }) });
    expect(r.status).toBe(200);
    const { data: change } = await serviceClient().from("pending_changes").select("status, result").eq("id", ids.change).single();
    expect(change!.status).toBe("applied");
    enc(change!.result);
    noFigures(change);
    const holder = await mcp(live, "get_holder", { email: HOLDER });
    expect((holder.grants as { shares: number }[]).some((g) => g.shares === DRAFT_SHARES)).toBe(true);
    const history = await (await appFetch("/api/admin/changes?status=history", { cookie: admin })).text();
    expect(history).toContain(DRAFT_SHARES.toLocaleString("en-US"));
    expect(history).not.toContain("enc:v1:");
    const { data: rows } = await serviceClient().from("allocations").select("*").eq("user_id", holderId);
    noFigures(rows);
  });

  it("pages render without ciphertext (admin and employee dashboard)", async () => {
    for (const path of ["/admin", "/dashboard"]) {
      const r = await appFetch(path, { cookie: admin });
      expect(r.status).toBe(200);
      expect(await r.text()).not.toContain("enc:v1:");
    }
    const holder = await sessionCookie(await signIn(PEOPLE.bruno.email), ACME);
    const r = await appFetch("/dashboard", { cookie: holder });
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain("enc:v1:");
    const mine = await (await appFetch("/api/allocations", { cookie: holder })).text();
    expect(mine).not.toContain("enc:v1:");
    expect(mine).toContain('"shares":1200');
  });

  it("the encrypt-existing route needs CRON_SECRET", async () => {
    expect((await appFetch("/api/ops/encrypt-existing", { method: "POST" })).status).toBe(401);
    expect((await appFetch("/api/ops/encrypt-existing", { method: "POST", bearer: "wrong" })).status).toBe(401);
  });
});
