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

// ---------------------------------------------------------------------------------------------
// The shareholder register (ADR-0007): after normal app writes (admin API: accounts, classes, a
// pool, manual operations, a split, an exercise; MCP: an Equify-style import), every register
// table holds no plaintext quantity, price, name or address; holders read only their allowed
// fields; concurrent postings keep gapless numbers.
// ---------------------------------------------------------------------------------------------
const R = {
  ISSUED: 48_271,
  RIGHTS: 1_237,
  PRICE: 7.3123,
  NOMINAL: 0.0417,
  NAME: "Zéphyrin Quaglia",
  ADDRESS: "17 impasse Xylophone",
  CLASS: `ZQ-${randomUUID().slice(0, 4)}`,
  POOL: `Plan Xylophone ${randomUUID().slice(0, 4)}`,
};
const REG_NUMBERS = [R.ISSUED, R.RIGHTS, R.PRICE, R.NOMINAL, R.ISSUED * 3, R.RIGHTS * 3].map(String);
/** A raw dump with ciphertexts, hashes, ids and timestamps removed: what is left is what the operator reads. */
const readable = (v: unknown) =>
  JSON.stringify(v)
    .replace(/enc:v1:[A-Za-z0-9+/=.]+/g, "<enc>")
    .replace(/[0-9a-f]{64}/g, "<hash>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/\d{4}-\d{2}-\d{2}T[0-9:.+]+/g, "<ts>");
const REGISTER_TABLES = [
  "shareholder_accounts", "security_classes", "security_class_terms", "share_pools", "pool_authorizations", "register_operations",
  "register_lines", "register_import_batches", "register_import_files", "register_import_rows", "register_grant_links",
] as const;

d("Field encryption: the share register", () => {
  const reg = { holder: "", account: "", ao: "", bspce: "", pool: "", imported: "", cookieHolder: "" };
  const post = async (operation: Record<string, unknown>, reason = "Recorded from the signed minutes (fictional)") => {
    const r = await appFetch("/api/admin/register/operations", { cookie: admin, method: "POST", body: JSON.stringify({ action: "post", operation, reason }) });
    const body = await r.json();
    if (r.status !== 200) throw new Error(`post ${operation.kind}: ${r.status} ${JSON.stringify(body)}`);
    return body.result as { id: string; operation_number: number };
  };
  const setup = async (action: string, payload: Record<string, unknown>) => {
    const r = await appFetch("/api/admin/register/setup", { cookie: admin, method: "POST", body: JSON.stringify({ action, ...payload }) });
    const body = await r.json();
    if (r.status !== 200) throw new Error(`${action}: ${r.status} ${JSON.stringify(body)}`);
    return body;
  };

  beforeAll(async () => {
    if (!admin) admin = await sessionCookie(await signIn(PEOPLE.alice.email, { mfa: true }), ACME);
    const today = new Date().toISOString().slice(0, 10);
    // Bruno's linked account (other suites may have made one): his identity is set on a new one.
    const { data: linked } = await serviceClient().from("shareholder_accounts").select("id").eq("company_id", ACME).eq("user_id", PEOPLE.bruno.id).maybeSingle();
    reg.holder =
      linked?.id ??
      (await setup("create_account", { account: { kind: "individual", first_name: "Bruno", last_name: "Petit", user_id: PEOPLE.bruno.id } })).account.id;
    reg.account = (await setup("create_account", { account: { kind: "individual", first_name: "Zéphyrin", last_name: "Quaglia", address: R.ADDRESS, birth_date: "1977-07-07", email: "zq@fictional.test" } })).account.id;
    reg.ao = (await setup("create_class", { securityClass: { code: R.CLASS, name: "Actions Xylophone", kind: "ordinary_share", nominal_value: R.NOMINAL, created_on: "2024-01-01" } })).securityClass.id;
    reg.bspce = (await setup("create_class", { securityClass: { code: `${R.CLASS}-B`, name: "BSPCE Xylophone", kind: "bspce", underlying_class_id: reg.ao, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, exercise_price: R.PRICE, created_on: "2024-01-01" } })).securityClass.id;
    reg.pool = (await setup("create_pool", { pool: { name: R.POOL, security_class_id: reg.bspce } })).pool.id;
    await setup("authorize_pool", { authorization: { pool_id: reg.pool, quantity: R.RIGHTS * 2, authorized_on: "2024-01-01", resolution: "AGE Xylophone (fictional)" } });
    await post({ kind: "issuance", effective_date: today, unit_price: R.PRICE, description: `Souscription ${R.NAME}`, lines: [{ account_id: reg.account, security_class_id: reg.ao, quantity: R.ISSUED }, { account_id: reg.holder, security_class_id: reg.ao, quantity: 11 }] });
    await post({ kind: "issuance", effective_date: today, lines: [{ account_id: reg.account, security_class_id: reg.bspce, quantity: R.RIGHTS, pool_id: reg.pool }] });
    await post({ kind: "split", effective_date: today, security_class_id: reg.ao, ratio_numerator: 3, ratio_denominator: 1, nominal_value_after: R.NOMINAL / 3 });
    // After the 3:1 split each BSPCE gives 3 shares (decision 3): the exercise uses those terms.
    await post({ kind: "exercise", effective_date: today, from_class_id: reg.bspce, to_class_id: reg.ao, holders: [{ account_id: reg.account, quantity: R.RIGHTS, pool_id: reg.pool }] });
    // An import, by an agent, in a company of its own.
    const { newCompany } = await import("./register-helpers");
    reg.imported = await newCompany("Encrypted Import SAS");
    const token = "eqa_" + randomBytes(32).toString("base64url");
    await serviceClient().from("agent_tokens").insert({ company_id: reg.imported, name: `enc-reg-${randomUUID().slice(0, 6)}`, token_hash: createHash("sha256").update(token).digest("hex"), scopes: ["read", "write"], mode: "live" });
    const { syntheticPayload } = await import("@/lib/register/import/synthetic-payload");
    const payload = syntheticPayload({ label: `enc ${randomUUID()}` });
    payload.accounts = payload.accounts!.map((a) => (a.source_id === "H-001" ? { ...a, first_name: "Zéphyrin", last_name: "Quaglia", address: R.ADDRESS } : a));
    const imp = await mcp(token, "import_register", { ...payload, reason: "Migration from Equify (fictional)" });
    expect(imp.published).toBe(true);
    reg.cookieHolder = await sessionCookie(await signIn(PEOPLE.bruno.email), ACME);
  }, 120_000);

  it("every register table holds ciphertext only: no quantity, price, name or address", async () => {
    let seen = 0;
    for (const t of REGISTER_TABLES) {
      const { data, error } = await serviceClient().from(t).select("*").in("company_id", [ACME, reg.imported]);
      expect(error, t).toBeNull();
      seen += data!.length;
      const s = readable(data);
      for (const n of REG_NUMBERS) expect(s, `${t}: plaintext ${n}`).not.toMatch(new RegExp(`(^|[^0-9.])${n.replace(".", "\\.")}([^0-9]|$)`));
      for (const w of [R.NAME, "Zéphyrin", "Quaglia", R.ADDRESS, "Xylophone", R.CLASS, "Ana", "Fictive", "Imaginaire"]) expect(s, `${t}: ${w}`).not.toContain(w);
    }
    expect(seen).toBeGreaterThan(20);
    const { data: lines } = await serviceClient().from("register_lines").select("quantity, pool_effect").eq("company_id", ACME).limit(50);
    for (const l of lines!) enc(l.quantity);
    const { data: ops } = await serviceClient().from("register_operations").select("*").eq("company_id", reg.imported);
    for (const o of ops!) {
      enc(o.source_id);
      expect(o.operation_number).toBeGreaterThan(0);
      expect(o.effective_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(o.inscription_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const { data: acct } = await serviceClient().from("shareholder_accounts").select("*").eq("id", reg.account).single();
    for (const c of ["display_name", "first_name", "last_name", "birth_date", "address", "email"]) enc(acct![c]);
    expect(acct!.account_number).toBeGreaterThan(0);
  });

  it("audit copies of register rows are ciphertext; staged import rows are gone after the publish", async () => {
    const { data } = await serviceClient().from("equity_audit_log").select("before, after, reason, source_document").in("entity", [...REGISTER_TABLES]).eq("company_id", ACME).order("created_at", { ascending: false }).limit(200);
    expect(data!.length).toBeGreaterThan(5);
    const s = readable(data);
    for (const w of [R.NAME, R.ADDRESS, "Xylophone", String(R.ISSUED)]) expect(s).not.toContain(w);
    const { count } = await serviceClient().from("register_import_rows").select("id", { count: "exact", head: true }).eq("company_id", reg.imported);
    expect(count).toBe(0);
  });

  it("the app reads every figure back (admin)", async () => {
    const t = await (await appFetch("/api/admin/register/cap-table", { cookie: admin })).json();
    const mine = t.capTable.holdings.find((h: { account_id: string; security_class_id: string }) => h.account_id === reg.account && h.security_class_id === reg.ao);
    expect(mine.quantity).toBe(R.ISSUED * 3 + R.RIGHTS * 3);
    expect(t.accounts.find((a: { id: string }) => a.id === reg.account).display_name).toBe(R.NAME);
    const ops = await (await appFetch("/api/admin/register/operations", { cookie: admin })).json();
    expect(JSON.stringify(ops)).toContain(`Souscription ${R.NAME}`);
  });

  it("a holder reads their own account and lines, decrypted, and only the allowed fields", async () => {
    const r = await appFetch(`/api/register/me?date=${new Date().toISOString().slice(0, 10)}`, { cookie: reg.cookieHolder });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.holdings).toEqual(expect.arrayContaining([{ account_id: reg.holder, security_class_id: reg.ao, quantity: 33 }]));
    const s = JSON.stringify(body);
    for (const w of [R.NAME, "Souscription", String(R.PRICE), "approved_by", "description", "unit_price", "source_id", R.CLASS]) expect(s, w).not.toContain(w);
    for (const o of body.operations) expect(Object.keys(o).sort()).toEqual(["effective_date", "id", "inscription_date", "kind", "lines", "operation_number"]);
    expect(body.classes.find((c: { id: string }) => c.id === reg.ao)).toEqual({ id: reg.ao, name: "Actions Xylophone", kind: "ordinary_share", category: "share" });
    // The session itself cannot select the other columns.
    const { client } = await signIn(PEOPLE.bruno.email);
    for (const col of ["description", "unit_price", "source_id", "approved_by", "ratio_numerator"])
      expect((await client.from("register_operations").select(col).limit(1)).error, col).not.toBeNull();
    expect((await client.from("register_lines").select("pool_id").limit(1)).error).not.toBeNull();
  });

  it("two concurrent postings keep gapless numbers", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const [a, b] = await Promise.all([
      post({ kind: "issuance", effective_date: today, lines: [{ account_id: reg.holder, security_class_id: reg.ao, quantity: 1 }] }),
      post({ kind: "issuance", effective_date: today, lines: [{ account_id: reg.holder, security_class_id: reg.ao, quantity: 2 }] }),
    ]);
    expect(Math.abs(a.operation_number - b.operation_number)).toBe(1);
    const { data } = await serviceClient().from("register_operations").select("operation_number").eq("company_id", ACME).eq("status", "posted").order("operation_number");
    const n = data!.map((x) => x.operation_number as number);
    expect(n).toEqual(Array.from({ length: n.length }, (_, i) => i + 1));
  });
});
