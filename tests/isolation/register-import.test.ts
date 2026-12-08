// Register import on the local database, with SYNTHETIC payloads only (lib/register/import/
// synthetic-payload.ts): stage, review, publish whole or not at all, retries, duplicates, a failure
// midway, expiry, who can see staged data, and the agent tools (check_register_import /
// import_register) through the running app.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { capTable, holdingOf, holdings } from "@/lib/register/ledger";
import { loadLedger } from "@/lib/register/ledger.server";
import { RegisterPayload } from "@/lib/register/import/payload";
import { syntheticPayload } from "@/lib/register/import/synthetic-payload";
import { ACME, GLOBEX, PEOPLE, anonClient, appFetch, serviceClient, signIn } from "./helpers";
import { actor, db, newCompany } from "./register-helpers";

const imp = () => import("@/lib/register/import/import.server");
const payload = (o: Parameters<typeof syntheticPayload>[0] = {}) => RegisterPayload.parse(syntheticPayload(o));

async function count(company: string, table: string) {
  const { count: n } = await serviceClient().from(table).select("id", { count: "exact", head: true }).eq("company_id", company);
  return n ?? 0;
}

describe("acceptance through the importer", () => {
  let company: string;
  let batch: string;
  beforeAll(async () => {
    company = await newCompany("Import Acceptance SAS");
  });

  it("stages a synthetic payload with every record's place in it", async () => {
    const { stagePayload, reviewBatch } = await imp();
    const d = await db(company);
    batch = (await stagePayload(d, payload(), actor)).batch_id;
    const r = await reviewBatch(d, batch);
    expect(r.plan!.problems).toEqual([]);
    expect(r.plan!.operations.map((o) => o.op.source_document)).toEqual([
      "demo no. 1 · register-import.json › movements[0] · document: PV AGE 01/02/2024 (fictif)",
      "demo no. 2 · register-import.json › movements[1] · document: Contrat BSA AIR (fictif)",
      "demo no. 3 · register-import.json › movements[2] · document: PV AGE 01/04/2024 (fictif)",
      "demo no. 4 · register-import.json › movements[3] · document: PV conversion (fictif)",
    ]);
    // Nothing is in the register until it is published.
    expect(await count(company, "shareholder_accounts")).toBe(0);
    expect(await count(company, "register_operations")).toBe(0);
  });

  it("publishes everything at once: numbers 1-4, each holder right before and after each event, 230 / 270", async () => {
    const { publishBatch } = await imp();
    const d = await db(company);
    expect(await count(company, "register_import_rows")).toBeGreaterThan(0);
    const res = await publishBatch(d, batch, actor);
    expect(res).toMatchObject({ created: { accounts: 2, classes: 4, pools: 1, authorizations: 1, operations: 4, corrections: 0 }, first_operation: 1, last_operation: 4, duplicate: false });
    // Decision 5: the staged records (personal data) are gone with the publish.
    expect(await count(company, "register_import_rows")).toBe(0);
    const data = await loadLedger(d);
    // Source ids and codes are encrypted: read them through the app's client.
    const { data: ops } = await d.from("register_operations").select("id, operation_number, source_id, inscription_date, inscription_date_inferred").order("operation_number");
    const { data: accts } = await d.from("shareholder_accounts").select("id, source_id, display_name");
    const { data: cls } = await d.from("security_classes").select("id, code");
    // Imported without inscription dates: the movement's date, flagged (decision 6).
    expect(ops!.every((o) => o.inscription_date && o.inscription_date_inferred)).toBe(true);
    const A = accts!.find((x) => x.source_id === "demo:holder:H-001")!.id;
    const B = accts!.find((x) => x.source_id === "demo:holder:H-002")!.id;
    const c = Object.fromEntries(cls!.map((x) => [x.code, x.id]));
    const at = (cut: Parameters<typeof holdings>[1]) => {
      const h = holdings(data, cut);
      return [holdingOf(h, A, c.AO), holdingOf(h, B, c["BSA-AIR-24"]), holdingOf(h, B, c["ADP-A"])];
    };
    const [o1, o2, o3, o4] = ops!.map((o) => o.id);
    expect(ops!.map((o) => o.operation_number)).toEqual([1, 2, 3, 4]);
    expect([at({ before: o1 }), at({ after: o1 })]).toEqual([[0, 0, 0], [100, 0, 0]]);
    expect([at({ before: o2 }), at({ after: o2 })]).toEqual([[100, 0, 0], [100, 1, 0]]);
    expect([at({ before: o3 }), at({ after: o3 })]).toEqual([[100, 1, 0], [200, 1, 0]]);
    expect([at({ before: o4 }), at({ after: o4 })]).toEqual([[200, 1, 0], [200, 0, 30]]);
    const t = capTable(data, { asOf: "2024-12-31" });
    // 270: the 2:1 split adjusted the BSPCE's parity (decision 3).
    expect([t.issued_shares, t.fully_diluted]).toEqual([230, 270]);
    expect(t.classes.find((x) => x.code === "AO")?.nominal_value).toBe(0.5);
  });

  it("keeps the original as an admin-only document whose hash matches the staged file", async () => {
    const { data: f } = await serviceClient().from("register_import_files").select("sha256, document_id").eq("batch_id", batch).single();
    const { data: doc } = await serviceClient().from("documents").select("sha256, folder").eq("id", f!.document_id).single();
    expect(doc).toEqual({ sha256: f!.sha256, folder: "import_source" });
  });

  it("refuses the same payload again, whatever the decisions sent with it", async () => {
    const { stagePayload } = await imp();
    const again = payload({ decisions: { "row:0:movements:9": { action: "exclude" } } });
    await expect(stagePayload(await db(company), again, actor)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already in import batch/) });
  });

  it("another export of the same history adds nothing: same balances, numbers and hashes", async () => {
    const { stagePayload, reviewBatch, publishBatch } = await imp();
    const d = await db(company);
    const before = capTable(await loadLedger(d), { asOf: "2024-12-31" });
    const again = (await stagePayload(d, payload({ label: "second export (fictional)" }), actor)).batch_id;
    const r = await reviewBatch(d, again);
    expect(r.plan!.already).toEqual({ accounts: 2, classes: 4, pools: 1, authorizations: 1, operations: 4 });
    expect(r.plan!.operations).toEqual([]);
    const res = await publishBatch(d, again, actor);
    expect(res.created).toMatchObject({ accounts: 0, classes: 0, operations: 0 });
    const after = capTable(await loadLedger(d), { asOf: "2024-12-31" });
    expect(after).toEqual(before);
    expect(await count(company, "register_operations")).toBe(4);
  });
});

describe("publishing is all or nothing", () => {
  it("a failure midway writes nothing and leaves no gap in the numbers", async () => {
    const company = await newCompany("Import Midway SAS");
    const { stagePayload, reviewBatch, encryptedPlan, publishBatch } = await imp();
    const d = await db(company);
    const batch = (await stagePayload(d, payload(), actor)).batch_id;
    const r = await reviewBatch(d, batch);
    const plan = encryptedPlan(d, r.batch, r.plan!, ["register-import.json"], actor);
    // A fifth operation the database refuses (a line on an account that does not exist), after
    // four good ones: the transaction is rolled back whole.
    const bad = randomUUID();
    plan.operations.push({ ...plan.operations[0], id: bad, source_id: null, source_key: null });
    plan.lines.push({ ...plan.lines[0], id: randomUUID(), operation_id: bad, account_id: randomUUID() });
    const { error } = await d.rpc("register_import_publish", { p_batch: batch, p_version: r.version, p_plan: plan, p_actor: actor.actor, p_via: "test" });
    expect(error?.code).toBe("23503");
    for (const t of ["shareholder_accounts", "security_classes", "share_pools", "pool_authorizations", "register_operations", "register_lines"]) expect(await count(company, t)).toBe(0);
    const { data: b } = await serviceClient().from("register_import_batches").select("status").eq("id", batch).single();
    expect(b!.status).toBe("staged");
    // The real publish afterwards starts at number 1.
    const res = await publishBatch(d, batch, actor);
    expect([res.first_operation, res.last_operation]).toEqual([1, 4]);
  });

  it("a plan built before the last decision is refused, and one built on an older register version too", async () => {
    const company = await newCompany("Import Stale SAS");
    const { stagePayload, reviewBatch, encryptedPlan, decide } = await imp();
    const d = await db(company);
    const batch = (await stagePayload(d, payload(), actor)).batch_id;
    const r = await reviewBatch(d, batch);
    await decide(d, batch, "row:0:movements:999", { action: "exclude" }, actor);
    const { error } = await d.rpc("register_import_publish", { p_batch: batch, p_version: r.version, p_plan: encryptedPlan(d, r.batch, r.plan!, ["x"], actor), p_actor: actor.actor, p_via: "test" });
    expect(error?.message).toMatch(/changed since this review/);
    expect(await count(company, "register_operations")).toBe(0);
    const r2 = await reviewBatch(d, batch);
    const { error: e2 } = await d.rpc("register_import_publish", { p_batch: batch, p_version: r2.version + 1, p_plan: encryptedPlan(d, r2.batch, r2.plan!, ["x"], actor), p_actor: actor.actor, p_via: "test" });
    expect(e2?.code).toBe("OC001");
    expect(await count(company, "register_operations")).toBe(0);
  });

  it("concurrent publishes of one batch post once; the second gets the first's result", async () => {
    const company = await newCompany("Import Concurrent SAS");
    const { stagePayload, publishBatch } = await imp();
    const d = await db(company);
    const batch = (await stagePayload(d, payload(), actor)).batch_id;
    const results = await Promise.all([publishBatch(d, batch, actor), publishBatch(await db(company), batch, actor), publishBatch(await db(company), batch, actor)]);
    expect(results.filter((x) => !x.duplicate)).toHaveLength(1);
    expect(results.every((x) => x.first_operation === 1 && x.last_operation === 4)).toBe(true);
    expect(await count(company, "register_operations")).toBe(4);
    expect(await count(company, "shareholder_accounts")).toBe(2);
    const { data: docs } = await serviceClient().from("register_import_files").select("document_id").eq("batch_id", batch);
    expect(docs!.every((x) => x.document_id)).toBe(true);
    expect(await count(company, "documents")).toBe(1);
  });

  it("open problems block publishing until decided", async () => {
    const company = await newCompany("Import Review SAS");
    const { stagePayload, publishBatch, decide } = await imp();
    const d = await db(company);
    const batch = (await stagePayload(d, payload({ unknownInstrument: true }), actor)).batch_id;
    await expect(publishBatch(d, batch, actor)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/1 problem still needs? a decision/) });
    expect(await count(company, "register_operations")).toBe(0);
    await decide(d, batch, "instrument:OC-24", { action: "kind", kind: "bsa" }, actor);
    const res = await publishBatch(d, batch, actor);
    expect(res.created.classes).toBe(5);
  });
});

describe("staging data: encrypted, expiring, admins only", () => {
  let company: string;
  let batch: string;
  beforeAll(async () => {
    company = await newCompany("Import Staging SAS");
    const { stagePayload } = await imp();
    batch = (await stagePayload(await db(company), payload(), actor)).batch_id;
  });

  it("the staging copy is encrypted with the company's data key (tenantDb.storage), and so are the staged rows", async () => {
    const { data: f } = await serviceClient().from("register_import_files").select("staging_path, file_name").eq("batch_id", batch).single();
    expect(String(f!.file_name)).toMatch(/^enc:v1:/);
    const { data: blob } = await serviceClient().storage.from("register-import-staging").download(f!.staging_path!);
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    expect(Buffer.from(bytes.subarray(0, 7)).toString()).toBe("OCTENC1"); // not readable JSON
    expect(Buffer.from(bytes).toString()).not.toContain("Fictive");
    const mine = await (await db(company)).storage.download("register-import-staging", f!.staging_path!);
    expect(JSON.parse(Buffer.from(await mine.data!.arrayBuffer()).toString()).source).toBe("demo");
    const { decryptBytes } = await import("@/lib/field-crypto.server");
    expect(() => decryptBytes(GLOBEX, bytes, `storage.register-import-staging.${f!.staging_path}`)).toThrow();
    const { data: rows } = await serviceClient().from("register_import_rows").select("source_id, data, issues").eq("batch_id", batch);
    expect(rows!.length).toBeGreaterThan(0);
    for (const r of rows!) for (const v of [r.source_id, r.data, r.issues]) expect(String(v)).toMatch(/^enc:v1:/);
    expect(JSON.stringify(rows)).not.toMatch(/Fictive|H-001|Imaginaire/);
  });

  it("staged rows never change; they are deleted (publish, abandon, expiry)", async () => {
    const { error } = await serviceClient().from("register_import_rows").update({ data: "x" }).eq("batch_id", batch);
    expect(error).not.toBeNull();
  });

  it("past expiry, the staging copy is removed and the rows deleted; the batch keeps its record", async () => {
    const { purgeExpiredStaging } = await imp();
    const svc = serviceClient();
    await svc.from("register_import_batches").update({ staging_expires_at: "2020-01-01T00:00:00Z" }).eq("id", batch);
    const { data: f } = await svc.from("register_import_files").select("staging_path").eq("batch_id", batch).single();
    expect(await purgeExpiredStaging(await db(company))).toEqual({ purged: 1, failed: 0 });
    const dl = await svc.storage.from("register-import-staging").download(f!.staging_path!);
    expect(dl.error).not.toBeNull();
    expect(await count(company, "register_import_rows")).toBe(0);
    const { data: b } = await svc.from("register_import_batches").select("status, purged_at").eq("id", batch).single();
    expect(b).toMatchObject({ status: "abandoned" });
    expect(b!.purged_at).not.toBeNull();
  });
});

describe("who sees an import", () => {
  const c = {} as Record<"bruno" | "acmeAdmin" | "acmeAdminNoMfa" | "globexAdmin" | "anon", SupabaseClient>;
  let batch: string;
  beforeAll(async () => {
    const s = await Promise.all([signIn(PEOPLE.bruno.email), signIn(PEOPLE.alice.email, { mfa: true }), signIn(PEOPLE.alice.email), signIn(PEOPLE.gaston.email, { mfa: true })]);
    [c.bruno, c.acmeAdmin, c.acmeAdminNoMfa, c.globexAdmin] = s.map((x) => x.client);
    c.anon = anonClient();
    // Staged in Acme (never published: Acme's register stays as seeded).
    const { stagePayload } = await imp();
    batch = (await stagePayload(await db(ACME), payload({ label: `rls ${randomUUID()}` }), actor)).batch_id;
  });

  it("RLS: only the company's admins (with the TOTP step) read staged data; no session writes", async () => {
    for (const t of ["register_import_batches", "register_import_files", "register_import_rows"]) {
      const col = t === "register_import_batches" ? "id" : "batch_id";
      const { data: mine } = await c.acmeAdmin.from(t).select("id").eq(col, batch);
      expect((mine ?? []).length).toBeGreaterThan(0);
      for (const other of [c.bruno, c.acmeAdminNoMfa, c.globexAdmin, c.anon]) {
        const { data } = await other.from(t).select("id").eq(col, batch);
        expect(data ?? []).toEqual([]);
      }
    }
    const ins = await c.acmeAdmin.from("register_import_batches").insert({ id: randomUUID(), company_id: ACME, created_by: "x", resolutions: {}, sheets: [] });
    expect(ins.error).not.toBeNull();
    const rpc = await c.acmeAdmin.rpc("register_import_publish", { p_company: ACME, p_batch: batch, p_version: 0, p_plan: {}, p_actor: "x", p_via: "x" });
    expect(rpc.error).not.toBeNull();
  });

  it("the staging bucket is not readable by any session", async () => {
    const { data: f } = await serviceClient().from("register_import_files").select("staging_path").eq("batch_id", batch).single();
    for (const client of [c.acmeAdmin, c.anon]) {
      const { data } = await client.storage.from("register-import-staging").download(f!.staging_path!);
      expect(data).toBeNull();
    }
  });

  it("another company's scoped client cannot see or abandon the batch; abandoning releases the payload", async () => {
    const { abandonBatch, reviewBatch } = await imp();
    await expect(reviewBatch(await db(GLOBEX), batch)).rejects.toMatchObject({ status: 404 });
    await expect(abandonBatch(await db(GLOBEX), batch, actor)).rejects.toMatchObject({ status: 404 });
    await abandonBatch(await db(ACME), batch, actor);
    const { data } = await serviceClient().from("register_import_files").select("released_at").eq("batch_id", batch).single();
    expect(data!.released_at).not.toBeNull();
    // Abandoned: its staged records are deleted at once (they do not wait for the expiry).
    const { count: left } = await serviceClient().from("register_import_rows").select("id", { count: "exact", head: true }).eq("batch_id", batch);
    expect(left).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// The agent tools, through the running app (OCT_TEST_APP_URL): MCP and the REST mirror.
// ---------------------------------------------------------------------------------------------
async function makeToken(company: string, mode: "approval" | "live") {
  const token = "eqa_" + randomBytes(32).toString("base64url");
  const { error } = await serviceClient()
    .from("agent_tokens")
    .insert({ company_id: company, name: `reg-${randomUUID().slice(0, 8)}`, token_hash: createHash("sha256").update(token).digest("hex"), scopes: ["read", "write"], mode });
  if (error) throw error;
  return token;
}

let rpcId = 1;
async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await appFetch("/api/mcp", { bearer: token, method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }) });
  const body = await r.json();
  const text: string = body.result?.content?.[0]?.text ?? JSON.stringify(body);
  return { status: r.status, isError: body.result?.isError === true, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

describe("agent tools: check_register_import and import_register", () => {
  let company: string;
  let other: string;
  const t = { approval: "", live: "", other: "" };
  // A payload unique to this run (its hash would otherwise collide with an earlier run's batch).
  const p = () => syntheticPayload({ label: `agent ${runTag}` });
  const runTag = randomUUID().slice(0, 8);
  beforeAll(async () => {
    [company, other] = [await newCompany("Agent Import SAS"), await newCompany("Agent Other SAS")];
    [t.approval, t.live, t.other] = [await makeToken(company, "approval"), await makeToken(company, "live"), await makeToken(other, "live")];
  });

  it("lists the four register tools", async () => {
    const r = await appFetch("/api/mcp", { bearer: t.approval, method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const names = ((await r.json()).result.tools as { name: string }[]).map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(["get_register", "list_register_operations", "check_register_import", "import_register"]));
  });

  it("check: a dry run that writes nothing, with problems by key and the register after", async () => {
    const ok = await mcp(t.approval, "check_register_import", p());
    expect(ok.isError).toBe(false);
    expect(ok.json).toMatchObject({ ready: true, blocking: 0, to_create: { accounts: 2, classes: 4, pools: 1, operations: 4 }, register_after: { issued_shares: 230, fully_diluted: 270 } });
    expect(ok.json.differences).toEqual([]);
    const bad = await mcp(t.approval, "check_register_import", syntheticPayload({ unknownInstrument: true }));
    expect(bad.json.ready).toBe(false);
    expect(bad.json.problems).toEqual([expect.objectContaining({ key: "instrument:OC-24", blocking: true, records: ["classes[4]"] })]);
    const decided = await mcp(t.approval, "check_register_import", syntheticPayload({ unknownInstrument: true, decisions: { "instrument:OC-24": { action: "kind", kind: "bsa" } } }));
    expect(decided.json.ready).toBe(true);
    for (const table of ["register_import_batches", "shareholder_accounts", "register_operations"]) expect(await count(company, table)).toBe(0);
  });

  it("refuses a malformed payload with the field at fault, and an import with open problems", async () => {
    const r = await mcp(t.live, "check_register_import", { source: "demo", accounts: [{ display_name: "X", shoe_size: 42 }] });
    expect(r.isError).toBe(true);
    expect(r.json.message).toMatch(/^accounts\[0\]: unknown field "shoe_size"/);
    const open = await mcp(t.live, "import_register", { ...syntheticPayload({ unknownInstrument: true }), reason: "iso test" });
    expect(open.isError).toBe(true);
    expect(open.text).toMatch(/instrument:OC-24/);
    expect(await count(company, "register_operations")).toBe(0);
  });

  it("approval mode drafts the import; applying it publishes everything once", async () => {
    const r = await mcp(t.approval, "import_register", { ...p(), reason: "Migration test (fictional)" });
    expect(r.isError).toBe(false);
    expect(r.json.status).toBe("pending_approval");
    expect(await count(company, "register_operations")).toBe(0);
    // The draft's summary is encrypted: read through the app's client.
    const { data: change } = await (await db(company)).from("pending_changes").select("company_id, summary").eq("id", r.json.change_id).single();
    expect(change).toEqual({ company_id: company, summary: "Import into the register (demo): 2 holders, 4 classes, 1 pools, 4 movements, 0 corrections" });
    const { applyChange } = await import("@/lib/agent/approvals");
    const applied = await applyChange(company, r.json.change_id, "admin:register-test@fictional.test");
    expect(applied.status).toBe("applied");
    expect(applied.result).toMatchObject({ published: true, publish: { first_operation: 1, last_operation: 4 } });
    expect(await count(company, "register_operations")).toBe(4);
  });

  it("live mode: the same records again add nothing; a later export adds only what is new", async () => {
    const same = await mcp(t.live, "import_register", { ...p(), reason: "again" });
    expect(same.json).toMatchObject({ published: true, duplicate: true });
    const later = syntheticPayload({
      label: `later ${runTag}`,
      extraMovements: [{ source_id: "MV-5", number: 5, effective_date: "2024-09-01", type: "transfer", from: "H-001", to: "H-002", class: "AO", quantity: 50, unit_price: 2 }],
      capTable: [{ holder: "H-001", class: "AO", quantity: 150 }, { holder: "H-002", class: "AO", quantity: 50 }, { holder: "H-002", class: "ADP-A", quantity: 30 }],
    });
    const r = await mcp(t.live, "import_register", { ...later, reason: "later export" });
    expect(r.isError).toBe(false);
    expect(r.json).toMatchObject({ published: true, to_create: { accounts: 0, operations: 1 }, publish: { first_operation: 5, last_operation: 5 } });
    const reg = await mcp(t.live, "get_register", { as_of: "2024-12-31" });
    expect(reg.json).toMatchObject({ issued_shares: 230, fully_diluted: 270 });
    expect(reg.json.holdings).toEqual(expect.arrayContaining([expect.objectContaining({ source_id: "demo:holder:H-001", class: "AO", quantity: 150 })]));
    const ops = await appFetch("/api/agent/list_register_operations", { bearer: t.live, method: "POST", body: JSON.stringify({ from_number: 4 }) });
    expect(((await ops.json()) as { result: { operations: { number: number }[] } }).result.operations.map((o) => o.number)).toEqual([4, 5]);
  });

  it("another company's token sees none of it and its import lands in its own register", async () => {
    const reg = await mcp(t.other, "get_register", { as_of: "2024-12-31" });
    expect(reg.json).toMatchObject({ issued_shares: 0, holdings: [] });
    expect(reg.text).not.toContain("Fictive");
    expect((await mcp(t.other, "list_register_operations", {})).json.operations).toEqual([]);
    const check = await mcp(t.other, "check_register_import", p());
    expect(check.json.already_in_register).toMatchObject({ accounts: 0, operations: 0 });
    const r = await mcp(t.other, "import_register", { ...p(), reason: "own import" });
    expect(r.json).toMatchObject({ published: true, publish: { first_operation: 1, last_operation: 4 } });
    expect(await count(company, "register_operations")).toBe(5);
    expect(await count(other, "register_operations")).toBe(4);
  });
});
