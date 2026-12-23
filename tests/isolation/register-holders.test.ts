// Holders' equity: grants recorded by an admin, their signed documents, and who may see them.
// The signed document of a grant opens for that grant's holder and nobody else; everything filed on
// the account stays with the admins; a person sees an account only once an admin linked it.
// Fictional companies, holders and documents.
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { ANON_KEY, PASSWORD, SUPABASE_URL, appFetch, serviceClient, sessionCookie, signIn, type Session } from "./helpers";
import { actor, db, newCompany } from "./register-helpers";

const URL_HOLDERS = "/api/admin/register/holders";
const WHO = ["alice", "bruno", "chloe", "gaston"] as const;
type Who = (typeof WHO)[number];
const today = new Date().toISOString().slice(0, 10);

describe("holders' equity", () => {
  let company: string;
  let other: string;
  // People of this file only: a membership added to the seeded ones would break the other suites.
  const person = {} as Record<Who, { id: string; email: string }>;
  const s = {} as Record<Who, Session>;
  const cookie = {} as Record<Who, string>;
  const account = { bruno: "", chloe: "" };
  let pool = "";
  const line = { bruno: "", chloe: "" };
  const doc = { signed: "", filed: "" };

  const post = async (who: keyof typeof cookie, path: string, body: Record<string, unknown>) => {
    const r = await appFetch(path, { cookie: cookie[who], method: "POST", body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const upload = async (title: string, accountId: string): Promise<string> => {
    const prep = await post("alice", "/api/admin/documents", { action: "prepare", folder: "grant_letters", fileName: `${title}.pdf` });
    expect(prep.status).toBe(200);
    const pdf = Buffer.from(`%PDF-1.4\n% ${title} ${randomUUID()} (fictional)\n%%EOF\n`);
    const storage = createClient(SUPABASE_URL, ANON_KEY).storage.from("equity-documents");
    const { error } = await storage.uploadToSignedUrl(prep.body.path, prep.body.token, pdf, { contentType: "application/pdf" });
    if (error) throw error;
    const done = await post("alice", "/api/admin/documents", { action: "finalize", path: prep.body.path, folder: "grant_letters", fileName: `${title}.pdf`, title, link: { shareholderAccountId: accountId } });
    expect(done.status).toBe(200);
    return done.body.document.id;
  };
  const grant = (x: Record<string, unknown> = {}) => ({
    action: "grant", requestId: randomUUID(), accountId: account.bruno, poolId: pool, quantity: 480, grantedOn: "2024-02-01", vestingStart: "2024-02-01", cliffMonths: 18, totalMonths: 48,
    reason: "Recorded from the letter (fictional)", ...x,
  });
  const opens = async (who: keyof typeof cookie, id: string) => {
    const status = (await appFetch(`/api/documents/${id}`, { cookie: cookie[who] })).status;
    return status >= 200 && status < 400;
  };
  const dashboard = async (who: keyof typeof cookie) => (await appFetch("/dashboard", { cookie: cookie[who] })).text();

  beforeAll(async () => {
    const { createAccount, createClass, createPool, addAuthorization } = await import("@/lib/register/setup.server");
    [company, other] = await Promise.all([newCompany("Northwind"), newCompany("Contoso")]);
    const svc = serviceClient();
    for (const who of WHO) {
      const email = `holders-${who}-${randomUUID().slice(0, 8)}@fictional.test`;
      const { data: u, error } = await svc.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (error) throw error;
      person[who] = { id: u.user.id, email };
      const p = await svc.from("profiles").insert({ id: u.user.id, email, full_name: null });
      if (p.error) throw p.error;
      const m = await svc.from("company_members").insert({ company_id: who === "gaston" ? other : company, user_id: u.user.id, email, role: who === "alice" || who === "gaston" ? "owner" : "holder", status: "active" });
      if (m.error) throw m.error;
    }
    const d = await db(company);
    account.bruno = (await createAccount(d, { kind: "individual", first_name: "Bruno", last_name: "Fictive" }, actor)).id;
    account.chloe = (await createAccount(d, { kind: "individual", first_name: "Chloe", last_name: "Fictive" }, actor)).id;
    const share = await createClass(d, { code: "AO", name: "Ordinary", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01" }, actor);
    const right = await createClass(d, { code: "B24", name: "BSPCE 2024", kind: "bspce", underlying_class_id: share.id, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, exercise_price: 2, created_on: "2024-01-01" }, actor);
    pool = (await createPool(d, { name: "Northwind plan", security_class_id: right.id }, actor)).id;
    await addAuthorization(d, { pool_id: pool, quantity: 1000, authorized_on: "2024-01-15" }, actor);
    for (const who of WHO) {
      s[who] = await signIn(person[who].email);
      cookie[who] = await sessionCookie(s[who], who === "gaston" ? other : company);
    }
  });

  it("only an admin of the company records a grant", async () => {
    expect((await post("bruno", URL_HOLDERS, grant())).status).toBe(403);
    expect((await post("gaston", URL_HOLDERS, grant())).status).toBe(404);
    expect((await serviceClient().from("register_lines").select("id").eq("company_id", company)).data).toEqual([]);
  });

  it("records a grant with its terms, once per request", async () => {
    const body = grant();
    const first = await post("alice", URL_HOLDERS, body);
    expect(first).toMatchObject({ status: 200 });
    line.bruno = first.body.lineId;
    expect((await post("alice", URL_HOLDERS, body)).body.lineId).toBe(line.bruno);
    line.chloe = (await post("alice", URL_HOLDERS, grant({ accountId: account.chloe, quantity: 333 }))).body.lineId;
    const svc = serviceClient();
    expect((await svc.from("register_lines").select("id").eq("company_id", company)).data).toHaveLength(2);
    expect((await svc.from("register_grant_vesting").select("cliff_months, total_months").eq("line_id", line.bruno)).data).toEqual([{ cliff_months: 18, total_months: 48 }]);
  });

  it("refuses a past date without a reason, more than the plan has, and a cliff longer than the vesting", async () => {
    expect((await post("alice", URL_HOLDERS, grant({ quantity: 1, reason: undefined }))).status).toBe(409);
    expect((await post("alice", URL_HOLDERS, grant({ quantity: 5000 }))).status).toBe(409);
    expect((await post("alice", URL_HOLDERS, grant({ quantity: 1, cliffMonths: 60 }))).status).toBe(400);
  });

  it("an account shows nothing to anyone until an admin links it", async () => {
    expect(await dashboard("bruno")).not.toContain("Northwind plan");
    const link = (who: "bruno" | "chloe") => post("alice", "/api/admin/register/setup", { action: "update_account", id: account[who], patch: { user_id: person[who].id } });
    expect((await link("bruno")).status).toBe(200);
    expect((await link("chloe")).status).toBe(200);
    const page = await dashboard("bruno");
    expect(page).toContain("My equity");
    expect(page).toContain("Pending signature");
    // Not one row of the other holder: neither the line nor the account.
    expect(page).toContain(line.bruno);
    expect(page).not.toContain(line.chloe);
    expect(page).not.toContain(account.chloe);
  });

  it("the signed document opens for the grant's holder only; what is filed on the account does not", async () => {
    doc.signed = await upload("Signed letter Bruno", account.bruno);
    doc.filed = await upload("Internal note Bruno", account.bruno);
    expect(await opens("bruno", doc.signed)).toBe(false);
    expect((await post("bruno", URL_HOLDERS, { action: "sign", lineId: line.bruno, documentId: doc.signed, signedOn: today })).status).toBe(403);
    expect((await post("alice", URL_HOLDERS, { action: "sign", lineId: line.bruno, documentId: doc.signed, signedOn: today })).status).toBe(200);
    expect(await opens("bruno", doc.signed)).toBe(true);
    expect(await opens("bruno", doc.filed)).toBe(false);
    expect(await opens("chloe", doc.signed)).toBe(false);
    expect(await opens("gaston", doc.signed)).toBe(false);
    const page = await dashboard("bruno");
    expect(page).toContain("Signed letter Bruno");
    expect(page).not.toContain("Internal note Bruno");
    expect(await dashboard("chloe")).not.toContain("Signed letter Bruno");
    // The link itself stays with the admins.
    expect((await s.bruno.client.from("register_evidence").select("id")).data).toEqual([]);
  });

  it("only a grant line of the same company takes a signed document", async () => {
    expect((await post("alice", URL_HOLDERS, { action: "sign", lineId: randomUUID(), documentId: doc.signed, signedOn: today })).status).toBeGreaterThanOrEqual(400);
    expect((await post("gaston", URL_HOLDERS, { action: "sign", lineId: line.bruno, documentId: doc.signed, signedOn: today })).status).toBeGreaterThanOrEqual(400);
  });

  it("another role on the grant, a removed link, an unlinked account or an archived document closes it", async () => {
    const svc = serviceClient();
    const { data: d } = await svc.from("documents").select("sha256").eq("id", doc.filed).single();
    const { linkEvidence, removeEvidence } = await import("@/lib/register/reports.server");
    const tenant = await db(company);
    await linkEvidence(tenant, { entity: "grant", entity_id: line.bruno, document_id: doc.filed, role: "supporting" }, actor);
    expect(d!.sha256).toHaveLength(64);
    expect(await opens("bruno", doc.filed)).toBe(false);

    const setUser = (user_id: string | null) => post("alice", "/api/admin/register/setup", { action: "update_account", id: account.bruno, patch: { user_id } });
    await setUser(null);
    expect(await opens("bruno", doc.signed)).toBe(false);
    await setUser(person.bruno.id);
    expect(await opens("bruno", doc.signed)).toBe(true);

    expect((await post("alice", "/api/admin/documents", { action: "archive", documentId: doc.signed })).status).toBe(200);
    expect(await opens("bruno", doc.signed)).toBe(false);
    expect(await dashboard("bruno")).toContain("Pending signature");
    expect((await post("alice", "/api/admin/documents", { action: "unarchive", documentId: doc.signed })).status).toBe(200);
    expect(await opens("bruno", doc.signed)).toBe(true);

    const { data: link } = await svc.from("register_evidence").select("id").eq("document_id", doc.signed).eq("entity", "grant").single();
    await removeEvidence(tenant, link!.id, actor);
    expect(await opens("bruno", doc.signed)).toBe(false);
  });

  it("the holders pages open for admins of the company only", async () => {
    for (const path of ["/admin/holders", "/admin/holders/access", `/admin/holders/${account.bruno}`]) {
      const admin = await appFetch(path, { cookie: cookie.alice });
      expect(admin.status, path).toBe(200);
      expect(await admin.text()).toContain("Bruno Fictive");
      expect(await (await appFetch(path, { cookie: cookie.bruno })).text()).not.toContain("Chloe Fictive");
      expect(await (await appFetch(path, { cookie: cookie.gaston })).text()).not.toContain("Bruno Fictive");
    }
    const holder = await appFetch("/admin/holders", { cookie: cookie.bruno });
    expect(holder.status).toBe(307);
  });
});
