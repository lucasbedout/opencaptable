// Register reports, evidence and valuations on the local stack. Who downloads which report, that a
// holder's statement shows only their own account, that evidence can only point inside its company
// and at an unaltered file, that a tampered file is found, and that valuations are append-only.
// Acme / Globex seed personas; every account, class and document created here is fictional.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pdfText } from "@/lib/import/pdf.server";
import { ACME, GLOBEX, PEOPLE, anonClient, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { actor, db, encInsert, newCompany, scenarioSetup } from "./register-helpers";

const tag = randomUUID().slice(0, 6);
const ids = { bruno: "", chloe: "", ao: "", issue: "", transfer: "", doc: "", globexDoc: "", globexAo: "", globexOp: "", evidence: "" };
const c = {} as Record<"anon" | "bruno" | "acmeAdmin" | "acmeAdminNoMfa" | "globexAdmin", SupabaseClient>;
const cookies = {} as Record<"bruno" | "acmeAdmin" | "acmeAdminNoMfa" | "globexAdmin", string>;

/** A minimal, valid PDF with fictional text (the type check reads the %PDF header). */
const fakePdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);

async function linked(company: string, userId: string, name: string) {
  const svc = serviceClient();
  const { data } = await svc.from("shareholder_accounts").select("id").eq("company_id", company).eq("user_id", userId).maybeSingle();
  if (data) return data.id as string;
  return encInsert(company, "shareholder_accounts", { kind: "individual", display_name: name, user_id: userId, created_by: "test" });
}

/** PDF text with wrapped cells joined back (a cell wraps at word boundaries). */
const pdfFlat = async (r: Response) => (await pdfText(new Uint8Array(await r.arrayBuffer()))).text.replace(/\s+/g, " ");

const download = (path: string, cookie?: string) => appFetch(path, { cookie });

beforeAll(async () => {
  const { createClass } = await import("@/lib/register/setup.server");
  const { postOperation } = await import("@/lib/register/ledger.server");
  const { storeDocument } = await import("@/lib/documents.server");
  ids.bruno = await linked(ACME, PEOPLE.bruno.id, "Bruno Petit");
  ids.chloe = await linked(ACME, PEOPLE.chloe.id, "Chloé Durand");
  const helene = await linked(GLOBEX, PEOPLE.helene.id, "Hélène Roux");
  const acme = await db(ACME);
  const globex = await db(GLOBEX);
  ids.ao = (await createClass(acme, { code: `RP-AO-${tag}`, name: "AO (test)", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01" }, actor)).id;
  ids.globexAo = (await createClass(globex, { code: `RP-AO-${tag}`, name: "AO (test)", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01" }, actor)).id;
  ids.issue = (await postOperation(acme, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: ids.bruno, security_class_id: ids.ao, quantity: 100 }] }, actor)).id;
  ids.transfer = (
    await postOperation(acme, { kind: "transfer", effective_date: "2024-03-01", from_account_id: ids.bruno, to_account_id: ids.chloe, security_class_id: ids.ao, quantity: 30, description: `Cession à Chloé Durand ${tag}` }, actor)
  ).id;
  ids.globexOp = (await postOperation(globex, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: helene, security_class_id: ids.globexAo, quantity: 7 }] }, actor)).id;
  ids.doc = (await storeDocument(acme, { bytes: fakePdf(`PV fictif ${tag}`), fileName: "pv-fictif.pdf", title: `PV fictif ${tag}`, folder: "register", createdBy: actor.actor, via: "test" })).id;
  ids.globexDoc = (await storeDocument(globex, { bytes: fakePdf(`Globex fictif ${tag}`), fileName: "globex-fictif.pdf", folder: "register", createdBy: actor.actor, via: "test" })).id;

  c.anon = anonClient();
  const s = await Promise.all([signIn(PEOPLE.bruno.email), signIn(PEOPLE.alice.email, { mfa: true }), signIn(PEOPLE.gaston.email, { mfa: true })]);
  [c.bruno, c.acmeAdmin, c.globexAdmin] = s.map((x) => x.client);
  cookies.bruno = await sessionCookie(s[0], ACME);
  cookies.acmeAdmin = await sessionCookie(s[1], ACME);
  cookies.globexAdmin = await sessionCookie(s[2], GLOBEX);
  // The same admin without the second factor (aal1), signed in on its own.
  const noMfa = await signIn(PEOPLE.alice.email);
  c.acmeAdminNoMfa = noMfa.client;
  cookies.acmeAdminNoMfa = await sessionCookie(noMfa, ACME);
});

describe("admin report downloads", () => {
  it("serves the cap table, the register of movements and a statement as Excel and PDF", async () => {
    for (const q of ["type=cap_table&date=2024-12-31", "type=journal", `type=statement&account=${ids.bruno}&date=2024-12-31`]) {
      for (const f of ["xlsx", "pdf"]) {
        const r = await download(`/api/admin/register/reports?${q}&format=${f}`, cookies.acmeAdmin);
        expect(r.status, `${q} ${f}`).toBe(200);
        expect(r.headers.get("content-type")).toContain(f === "pdf" ? "application/pdf" : "spreadsheetml");
        expect(r.headers.get("cache-control")).toContain("no-store");
        // The file name never carries a holder's name.
        expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="[a-z0-9._-]+"$/);
      }
    }
  });

  it("puts the operations of the company, and only those, in the register", async () => {
    const r = await download(`/api/admin/register/reports?type=journal&format=pdf`, cookies.acmeAdmin);
    const text = await pdfFlat(r);
    expect(text).toContain(`RP-AO-${tag}`);
    expect(text).toContain(`Cession à Chloé Durand ${tag}`);
    expect(text).toContain("Acme SAS");
    expect(text).not.toContain("Globex");
    expect(text).not.toContain("Hélène");
  });

  it("refuses another company's account, holders, admins without MFA and anonymous callers", async () => {
    expect((await download(`/api/admin/register/reports?type=statement&account=${ids.bruno}&date=2024-12-31&format=pdf`, cookies.globexAdmin)).status).toBe(404);
    const globex = await download(`/api/admin/register/reports?type=journal&format=pdf`, cookies.globexAdmin);
    expect(globex.status).toBe(200);
    expect(await pdfFlat(globex)).not.toContain(`Cession à Chloé Durand ${tag}`);
    expect((await download(`/api/admin/register/reports?type=cap_table&format=pdf`, cookies.bruno)).status).toBe(403);
    expect((await download(`/api/admin/register/reports?type=cap_table&format=pdf`, cookies.acmeAdminNoMfa)).status).toBe(403);
    expect((await download(`/api/admin/register/reports?type=cap_table&format=pdf`)).status).toBe(401);
  });

  it("rejects malformed parameters", async () => {
    expect((await download(`/api/admin/register/reports?type=cap_table&format=doc`, cookies.acmeAdmin)).status).toBe(400);
    expect((await download(`/api/admin/register/reports?type=nope&format=pdf`, cookies.acmeAdmin)).status).toBe(400);
    expect((await download(`/api/admin/register/reports?type=journal&from=yesterday&format=pdf`, cookies.acmeAdmin)).status).toBe(400);
  });
});

describe("holder statement", () => {
  it("gives a holder their own account, without the counterparty or company totals, with class names only", async () => {
    // Inscribed today, effective in 2024: by effective date.
    const r = await download(`/api/register/me/statement?format=pdf&date=2024-12-31&basis=effective`, cookies.bruno);
    expect(r.status).toBe(200);
    const text = await pdfFlat(r);
    expect(text).toContain("Bruno");
    expect(text).toContain("AO (test)");
    // Decision 7: no class code, description, price or approver for a holder.
    expect(text).not.toContain(`RP-AO-${tag}`);
    expect(text).not.toContain(actor.actor);
    expect(text).not.toContain("Chloé");
    expect(text).not.toContain("Titres émis");
    expect(text).not.toContain("Globex");
  });

  it("refuses another holder's account and anonymous callers", async () => {
    expect((await download(`/api/register/me/statement?format=pdf&date=2024-12-31&account=${ids.chloe}`, cookies.bruno)).status).toBe(404);
    expect((await download(`/api/register/me/statement?format=pdf&date=2024-12-31`)).status).toBe(401);
  });
});

describe("evidence", () => {
  it("links a stored, unaltered document to an operation through the admin API", async () => {
    const r = await appFetch("/api/admin/register/evidence", {
      method: "POST",
      cookie: cookies.acmeAdmin,
      body: JSON.stringify({ action: "link", entity: "operation", entity_id: ids.issue, document_id: ids.doc, role: "signed_original", signed_on: "2024-02-01", signers: "Bruno Petit", signature_method: "electronic_advanced", signature_reference: `env-${tag}` }),
    });
    expect(r.status).toBe(200);
    ids.evidence = (await r.json()).evidence.id;
    const pdf = await download(`/api/admin/register/reports?type=journal&format=pdf`, cookies.acmeAdmin);
    expect(await pdfFlat(pdf)).toContain(`PV fictif ${tag}`);
  });

  it("refuses a link from another company's admin, a holder, or to another company's document", async () => {
    const body = JSON.stringify({ action: "link", entity: "operation", entity_id: ids.issue, document_id: ids.doc, role: "minutes" });
    expect((await appFetch("/api/admin/register/evidence", { method: "POST", cookie: cookies.globexAdmin, body })).status).toBe(404);
    expect((await appFetch("/api/admin/register/evidence", { method: "POST", cookie: cookies.bruno, body })).status).toBe(403);
    const crossDoc = JSON.stringify({ action: "link", entity: "operation", entity_id: ids.issue, document_id: ids.globexDoc, role: "minutes" });
    expect((await appFetch("/api/admin/register/evidence", { method: "POST", cookie: cookies.acmeAdmin, body: crossDoc })).status).toBe(404);
    const remove = JSON.stringify({ action: "remove", id: ids.evidence, reason: "test" });
    expect((await appFetch("/api/admin/register/evidence", { method: "POST", cookie: cookies.globexAdmin, body: remove })).status).toBe(404);
  });

  it("the database refuses a link to another company's record or document, a wrong hash, an edit or a delete", async () => {
    const svc = serviceClient();
    const { data: doc } = await svc.from("documents").select("sha256").eq("id", ids.doc).single();
    const base = { id: randomUUID(), company_id: ACME, entity: "operation", entity_id: ids.issue, document_id: ids.doc, role: "supporting", sha256_at_link: doc!.sha256, created_by: "test" };
    expect((await svc.from("register_evidence").insert({ ...base, entity_id: ids.globexOp })).error?.message).toContain("is not in this company");
    expect((await svc.from("register_evidence").insert({ ...base, document_id: ids.globexDoc })).error).not.toBeNull();
    expect((await svc.from("register_evidence").insert({ ...base, sha256_at_link: "0".repeat(64) })).error?.message).toContain("recorded hash");
    expect((await svc.from("register_evidence").update({ role: "minutes" }).eq("id", ids.evidence)).error?.message).toContain("never changes");
    expect((await svc.from("register_evidence").delete().eq("id", ids.evidence)).error).not.toBeNull();
  });

  it("RLS: admins with MFA read their company's evidence; holders, other companies and anon read none", async () => {
    const read = async (cl: SupabaseClient) => ((await cl.from("register_evidence").select("id").eq("id", ids.evidence)).data ?? []).length;
    expect(await read(c.acmeAdmin)).toBe(1);
    expect(await read(c.acmeAdminNoMfa)).toBe(0);
    expect(await read(c.bruno)).toBe(0);
    expect(await read(c.globexAdmin)).toBe(0);
    expect(await read(c.anon)).toBe(0);
    for (const cl of [c.acmeAdmin, c.bruno]) expect((await cl.from("register_evidence").update({ removed_at: new Date().toISOString(), removed_by: "x" }).eq("id", ids.evidence).select("id")).data ?? []).toEqual([]);
  });

  it("removal is recorded, not deleted", async () => {
    const r = await appFetch("/api/admin/register/evidence", { method: "POST", cookie: cookies.acmeAdmin, body: JSON.stringify({ action: "remove", id: ids.evidence, reason: "linked to the wrong operation (test)" }) });
    expect(r.status).toBe(200);
    const { data } = await serviceClient().from("register_evidence").select("removed_at, removed_by").eq("id", ids.evidence).single();
    expect(data!.removed_at).not.toBeNull();
  });
});

describe("tampered files", () => {
  // A fresh company: a tampered file must not linger in the seed companies' checks.
  let company: string;
  let doc: { id: string; storage_path: string };
  beforeAll(async () => {
    company = await newCompany("Evidence Check SAS");
    const { storeDocument } = await import("@/lib/documents.server");
    const stored = await storeDocument(await db(company), { bytes: fakePdf(`original ${tag}`), fileName: "original-fictif.pdf", folder: "register", createdBy: actor.actor, via: "test" });
    doc = { id: stored.id, storage_path: stored.storage_path };
  });

  it("finds every document intact, then the one whose stored bytes were replaced", async () => {
    const { linkEvidence, verifyEvidence } = await import("@/lib/register/reports.server");
    const { d, holderA, ao } = await scenarioSetup(company);
    const { postOperation } = await import("@/lib/register/ledger.server");
    const op = await postOperation(d, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: holderA.id, security_class_id: ao.id, quantity: 100 }] }, actor);
    await linkEvidence(d, { entity: "operation", entity_id: op.id, document_id: doc.id, role: "signed_original" }, actor);
    expect(await verifyEvidence(d)).toEqual({ checked: 1, ok: 1, mismatched: [] });

    // Someone with storage access overwrites the object in place.
    const { error } = await serviceClient().storage.from("equity-documents").upload(doc.storage_path, fakePdf(`altered ${tag}`), { upsert: true, contentType: "application/pdf" });
    expect(error).toBeNull();
    const v = await verifyEvidence(d);
    expect(v.checked).toBe(1);
    expect(v.ok).toBe(0);
    expect(v.mismatched[0].document_id).toBe(doc.id);
    expect(v.mismatched[0].actual).not.toBe(v.mismatched[0].recorded);

    // And the altered file cannot be linked as evidence again.
    await expect(linkEvidence(d, { entity: "account", entity_id: holderA.id, document_id: doc.id, role: "supporting" }, actor)).rejects.toMatchObject({ status: 409 });
  });

  it("counts a missing file as a mismatch", async () => {
    const { verifyEvidence } = await import("@/lib/register/reports.server");
    await serviceClient().storage.from("equity-documents").remove([doc.storage_path]);
    const v = await verifyEvidence(await db(company));
    expect(v.mismatched[0].actual).toBeNull();
  });
});

describe("valuations", () => {
  let company: string;
  let cls: string;
  beforeAll(async () => {
    company = await newCompany("Valuation SAS");
    cls = (await scenarioSetup(company)).ao.id;
  });

  it("are append-only: a correction replaces, once", async () => {
    const { addValuation, listValuations } = await import("@/lib/register/reports.server");
    const d = await db(company);
    const v1 = await addValuation(d, { security_class_id: cls, valued_on: "2024-06-30", price_per_unit: 1.5, method: "board_decision", basis: "CA du 30/06/2024 (fictif)" }, actor);
    const v2 = await addValuation(d, { security_class_id: cls, valued_on: "2024-06-30", price_per_unit: 1.6, method: "board_decision", replaces_id: v1.id }, actor);
    await expect(addValuation(d, { security_class_id: cls, valued_on: "2024-06-30", price_per_unit: 1.7, method: "board_decision", replaces_id: v1.id }, actor)).rejects.toMatchObject({ status: 409 });
    const list = await listValuations(d);
    expect(list.map((v) => [v.id, v.replaced])).toEqual([[v1.id, true], [v2.id, false]]);
    const svc = serviceClient();
    expect((await svc.from("register_valuations").update({ price_per_unit: "9" }).eq("id", v1.id)).error).not.toBeNull();
    expect((await svc.from("register_valuations").delete().eq("id", v1.id)).error).not.toBeNull();
  });

  it("refuse another company's class, and are not readable outside the company's admins", async () => {
    const { addValuation } = await import("@/lib/register/reports.server");
    await expect(addValuation(await db(ACME), { security_class_id: cls, valued_on: "2024-06-30", price_per_unit: 1, method: "other" }, actor)).rejects.toMatchObject({ status: 404 });
    for (const cl of [c.acmeAdmin, c.globexAdmin, c.bruno, c.anon]) expect(((await cl.from("register_valuations").select("id").eq("company_id", company)).data ?? []).length).toBe(0);
  });
});
