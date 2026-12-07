// Register import on the local database, with SYNTHETIC workbooks only (lib/register/import/
// synthetic-workbook.ts): stage, review, publish whole or not at all, retries, duplicates, a failure
// midway, expiry, and who can see staged data.
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { capTable, holdingOf, holdings } from "@/lib/register/ledger";
import { loadLedger } from "@/lib/register/ledger.server";
import { syntheticWorkbook } from "@/lib/register/import/synthetic-workbook";
import { ACME, GLOBEX, PEOPLE, anonClient, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { actor, db, newCompany } from "./register-helpers";

const imp = () => import("@/lib/register/import/import.server");
const file = async (o: Parameters<typeof syntheticWorkbook>[0] = {}, name = "export-fictif.xlsx") => ({ name, bytes: await syntheticWorkbook(o) });

async function count(company: string, table: string) {
  const { count: n } = await serviceClient().from(table).select("id", { count: "exact", head: true }).eq("company_id", company);
  return n ?? 0;
}

describe("acceptance through the importer", () => {
  let company: string;
  let batch: string;
  // The exact bytes staged first (exceljs stamps the time into a workbook, so a rebuilt one differs).
  let first: { name: string; bytes: Uint8Array };
  beforeAll(async () => {
    company = await newCompany("Import Acceptance SAS");
    first = await file();
  });

  it("stages a synthetic export with every row's file, sheet and row", async () => {
    const { stageBatch, reviewBatch } = await imp();
    const d = await db(company);
    batch = (await stageBatch(d, { files: [first] }, actor)).batch_id;
    const r = await reviewBatch(d, batch);
    expect(r.plan!.problems).toEqual([]);
    expect(r.plan!.operations.map((o) => o.op.source_document)).toEqual([
      "equify no. 1 · export-fictif.xlsx › Mouvements › row 2 · document: PV AGE 01/02/2024 (fictif)",
      "equify no. 2 · export-fictif.xlsx › Mouvements › row 3 · document: Contrat BSA AIR (fictif)",
      "equify no. 3 · export-fictif.xlsx › Mouvements › row 4 · document: PV AGE 01/04/2024 (fictif)",
      "equify no. 4 · export-fictif.xlsx › Mouvements › row 5 · document: PV conversion (fictif)",
    ]);
    // Nothing is in the register until it is published.
    expect(await count(company, "shareholder_accounts")).toBe(0);
    expect(await count(company, "register_operations")).toBe(0);
  });

  it("publishes everything at once: numbers 1-4, each holder right before and after each event, 230 / 250", async () => {
    const { publishBatch } = await imp();
    const d = await db(company);
    const res = await publishBatch(d, batch, actor);
    expect(res).toMatchObject({ created: { accounts: 2, classes: 4, pools: 1, authorizations: 1, operations: 4, operations_already_posted: 0 }, first_operation: 1, last_operation: 4, duplicate: false });
    const data = await loadLedger(d);
    const { data: ops } = await serviceClient().from("register_operations").select("id, operation_number, source_id").eq("company_id", company).order("operation_number");
    const { data: accts } = await serviceClient().from("shareholder_accounts").select("id, source_id, display_name").eq("company_id", company);
    const { data: cls } = await serviceClient().from("security_classes").select("id, code").eq("company_id", company);
    const A = accts!.find((x) => x.source_id === "equify:holder:H-001")!.id;
    const B = accts!.find((x) => x.source_id === "equify:holder:H-002")!.id;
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
    expect([t.issued_shares, t.fully_diluted]).toEqual([230, 250]);
    expect(t.classes.find((x) => x.code === "AO")?.nominal_value).toBe(0.5);
  });

  it("keeps the original as an admin-only document whose hash matches the staged file", async () => {
    const { data: f } = await serviceClient().from("register_import_files").select("sha256, document_id").eq("batch_id", batch).single();
    const { data: doc } = await serviceClient().from("documents").select("sha256, folder").eq("id", f!.document_id).single();
    expect(doc).toEqual({ sha256: f!.sha256, folder: "import_source" });
  });

  it("refuses the same file again", async () => {
    const { stageBatch } = await imp();
    await expect(stageBatch(await db(company), { files: [{ ...first, name: "renamed.xlsx" }] }, actor)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already in import batch/) });
  });

  it("another export of the same history adds nothing: same balances, numbers and hashes", async () => {
    const { stageBatch, reviewBatch, publishBatch } = await imp();
    const d = await db(company);
    const before = capTable(await loadLedger(d), { asOf: "2024-12-31" });
    const again = (await stageBatch(d, { files: [await file({ note: "second export (fictional)" }, "export-fictif-2.xlsx")] }, actor)).batch_id;
    const r = await reviewBatch(d, again);
    expect(r.plan!.already).toEqual({ accounts: 2, classes: 4, pools: 0, authorizations: 1, operations: 4 });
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
    const { stageBatch, reviewBatch, publishPayload, publishBatch } = await imp();
    const d = await db(company);
    const batch = (await stageBatch(d, { files: [await file()] }, actor)).batch_id;
    const r = await reviewBatch(d, batch);
    const payload = publishPayload(r.batch, r.plan!, ["export-fictif.xlsx"]);
    // A fifth movement the database refuses (more shares than the holder has), after four good ones.
    const ao = payload.classes.find((c) => c.data.code === "AO")!.ref;
    payload.operations.push({
      source_id: "equify:op:BAD",
      where: "export-fictif.xlsx › Mouvements › row 99",
      op: { kind: "transfer", effective_date: "2024-06-01", source_id: "equify:op:BAD" },
      lines: [
        { account_id: "@a:equify:holder:H-002", security_class_id: ao, quantity: -1000 },
        { account_id: "@a:equify:holder:H-001", security_class_id: ao, quantity: 1000 },
      ],
    });
    const { error } = await d.rpc("register_import_publish", { p_batch: batch, p_plan: payload, p_actor: actor.actor, p_via: "test" });
    expect(error?.message).toMatch(/movement equify:op:BAD \(export-fictif\.xlsx › Mouvements › row 99\): negative balance/);
    for (const t of ["shareholder_accounts", "security_classes", "share_pools", "pool_authorizations", "register_operations", "register_lines"]) expect(await count(company, t)).toBe(0);
    const { data: b } = await serviceClient().from("register_import_batches").select("status").eq("id", batch).single();
    expect(b!.status).toBe("staged");
    // The real publish afterwards starts at number 1.
    const res = await publishBatch(d, batch, actor);
    expect([res.first_operation, res.last_operation]).toEqual([1, 4]);
  });

  it("a plan built before the last decision is refused", async () => {
    const company = await newCompany("Import Stale SAS");
    const { stageBatch, reviewBatch, publishPayload, decide } = await imp();
    const d = await db(company);
    const batch = (await stageBatch(d, { files: [await file()] }, actor)).batch_id;
    const r = await reviewBatch(d, batch);
    await decide(d, batch, "row:0:Mouvements:999", { action: "exclude" }, actor);
    const { error } = await d.rpc("register_import_publish", { p_batch: batch, p_plan: publishPayload(r.batch, r.plan!, ["x"]), p_actor: actor.actor, p_via: "test" });
    expect(error?.message).toMatch(/changed since this review/);
    expect(await count(company, "register_operations")).toBe(0);
  });

  it("concurrent publishes of one batch post once; the second gets the first's result", async () => {
    const company = await newCompany("Import Concurrent SAS");
    const { stageBatch, publishBatch } = await imp();
    const d = await db(company);
    const batch = (await stageBatch(d, { files: [await file()] }, actor)).batch_id;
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
    const { stageBatch, publishBatch, decide } = await imp();
    const d = await db(company);
    const batch = (await stageBatch(d, { files: [await file({ unknownInstrument: true })] }, actor)).batch_id;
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
    const { stageBatch } = await imp();
    batch = (await stageBatch(await db(company), { files: [await file()] }, actor)).batch_id;
  });

  it("the staging copy is encrypted with a key of this company", async () => {
    const { data: f } = await serviceClient().from("register_import_files").select("staging_path, file_index").eq("batch_id", batch).single();
    const { data: blob } = await serviceClient().storage.from("register-import-staging").download(f!.staging_path!);
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    expect(Buffer.from(bytes.subarray(0, 4)).toString()).toBe("OCT1"); // not a readable xlsx (PK..)
    const { decryptBytes } = await import("@/lib/secrets.server");
    const aad = `register-import:${batch}:${f!.file_index}`;
    expect(Buffer.from(decryptBytes(bytes, company, "register-import-staging", aad).subarray(0, 2)).toString()).toBe("PK");
    expect(() => decryptBytes(bytes, GLOBEX, "register-import-staging", aad)).toThrow();
  });

  it("staged rows never change, except to be purged", async () => {
    const { error } = await serviceClient().from("register_import_rows").update({ data: { display_name: "x" } }).eq("batch_id", batch);
    expect(error?.message).toMatch(/never changes/);
    const del = await serviceClient().from("register_import_rows").delete().eq("batch_id", batch);
    expect(del.error).not.toBeNull();
  });

  it("past expiry, the encrypted copy is removed and the rows emptied; the references stay", async () => {
    const { purgeExpiredStaging } = await imp();
    const svc = serviceClient();
    await svc.from("register_import_batches").update({ staging_expires_at: "2020-01-01T00:00:00Z" }).eq("id", batch);
    const { data: f } = await svc.from("register_import_files").select("staging_path").eq("batch_id", batch).single();
    await purgeExpiredStaging(await db(company));
    const dl = await svc.storage.from("register-import-staging").download(f!.staging_path!);
    expect(dl.error).not.toBeNull();
    const { data: rows } = await svc.from("register_import_rows").select("sheet, row_number, data, purged_at").eq("batch_id", batch).limit(3);
    expect(rows!.every((r) => JSON.stringify(r.data) === "{}" && r.purged_at && r.row_number > 0)).toBe(true);
    const { data: b } = await svc.from("register_import_batches").select("status, purged_at").eq("id", batch).single();
    expect(b).toMatchObject({ status: "abandoned" });
    expect(b!.purged_at).not.toBeNull();
  });
});

describe("who sees an import", () => {
  const c = {} as Record<"bruno" | "acmeAdmin" | "acmeAdminNoMfa" | "globexAdmin" | "anon", SupabaseClient>;
  const cookies = {} as Record<"bruno" | "acmeAdmin" | "globexAdmin", string>;
  let batch: string;
  beforeAll(async () => {
    const s = await Promise.all([signIn(PEOPLE.bruno.email), signIn(PEOPLE.alice.email, { mfa: true }), signIn(PEOPLE.alice.email), signIn(PEOPLE.gaston.email, { mfa: true })]);
    [c.bruno, c.acmeAdmin, c.acmeAdminNoMfa, c.globexAdmin] = s.map((x) => x.client);
    c.anon = anonClient();
    cookies.bruno = await sessionCookie(s[0], ACME);
    cookies.acmeAdmin = await sessionCookie(s[1], ACME);
    cookies.globexAdmin = await sessionCookie(s[3], GLOBEX);
    // Staged through the app, as an Acme admin would (the app's own encryption key).
    const form = new FormData();
    form.set("action", "stage");
    form.append("files", new Blob([new Uint8Array(await syntheticWorkbook({ note: `api ${Date.now()}` }))]), "export-fictif-api.xlsx");
    const r = await appFetch("/api/admin/register/import", { method: "POST", cookie: cookies.acmeAdmin, body: form });
    expect(r.status).toBe(200);
    batch = (await r.json()).batch_id;
  });

  it("an Acme admin reviews it through the API; Globex's admin and a holder cannot", async () => {
    const own = await appFetch(`/api/admin/register/import?batch=${batch}`, { cookie: cookies.acmeAdmin });
    expect(own.status).toBe(200);
    expect((await own.json()).review.plan.operations.length).toBeGreaterThan(0);
    expect((await appFetch(`/api/admin/register/import?batch=${batch}`, { cookie: cookies.globexAdmin })).status).toBe(404);
    expect((await appFetch(`/api/admin/register/import?batch=${batch}`, { cookie: cookies.bruno })).status).toBe(403);
    const pub = await appFetch("/api/admin/register/import", { method: "POST", cookie: cookies.globexAdmin, body: JSON.stringify({ action: "publish", batch }) });
    expect(pub.status).toBe(404);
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
    const ins = await c.acmeAdmin.from("register_import_batches").insert({ company_id: ACME, created_by: "x" });
    expect(ins.error).not.toBeNull();
    const rpc = await c.acmeAdmin.rpc("register_import_publish", { p_company: ACME, p_batch: batch, p_plan: {}, p_actor: "x", p_via: "x" });
    expect(rpc.error).not.toBeNull();
  });

  it("the staging bucket is not readable by any session", async () => {
    const { data: f } = await serviceClient().from("register_import_files").select("staging_path").eq("batch_id", batch).single();
    for (const client of [c.acmeAdmin, c.anon]) {
      const { data } = await client.storage.from("register-import-staging").download(f!.staging_path!);
      expect(data).toBeNull();
    }
  });

  it("abandoning releases the file for a new upload", async () => {
    const r = await appFetch("/api/admin/register/import", { method: "POST", cookie: cookies.acmeAdmin, body: JSON.stringify({ action: "abandon", batch }) });
    expect(r.status).toBe(200);
    const { data } = await serviceClient().from("register_import_files").select("released_at").eq("batch_id", batch).single();
    expect(data!.released_at).not.toBeNull();
  });
});
