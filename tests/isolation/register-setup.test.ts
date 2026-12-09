// Shareholder register set-up: accounts, security classes, pools. Proves, against the local stack,
// that holders read only their own account, members read only their company's classes and pools,
// nobody writes with a user session, nothing is deleted, cross-company links are refused, and
// creating an account through the app never creates a login or sends an email.
// Every holder, entity and class here is fictional.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACME, GLOBEX, PEOPLE, anonClient, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { actor, db, encInsert } from "./register-helpers";

const tag = randomUUID().slice(0, 8);
const ids = {
  acmeBrunoAccount: "",
  acmeEntityAccount: "",
  globexHeleneAccount: "",
  acmeClass: "",
  globexClass: "",
  acmeRight: "",
  acmePool: "",
};
type Persona = "anon" | "acmeHolder" | "acmeAdmin" | "acmeAdminNoMfa" | "globexHolder" | "globexAdmin" | "chloe";
const c = {} as Record<Persona, SupabaseClient>;
let acmeAdminCookie = "";
let acmeHolderCookie = "";
let globexAdminCookie = "";

/** A linked account is unique per login and never deleted: reuse it on a re-run. */
async function linkedAccount(company: string, userId: string, name: string) {
  const { data } = await serviceClient().from("shareholder_accounts").select("id").eq("company_id", company).eq("user_id", userId).maybeSingle();
  if (data) return data.id as string;
  return insert("shareholder_accounts", { company_id: company, kind: "individual", display_name: name, user_id: userId, created_by: "test:isolation" });
}

/** Rows are written as the app writes them (encrypted, app ids): see register-helpers. */
async function insert(table: string, row: Record<string, unknown>) {
  return encInsert(row.company_id as string, table, row);
}

beforeAll(async () => {
  ids.acmeBrunoAccount = await linkedAccount(ACME, PEOPLE.bruno.id, "Bruno Petit");
  ids.acmeEntityAccount = await insert("shareholder_accounts", {
    company_id: ACME, kind: "legal_entity", display_name: `Holding Fictive ${tag}`, legal_name: `Holding Fictive ${tag} SAS`, created_by: "test:isolation",
  });
  ids.globexHeleneAccount = await linkedAccount(GLOBEX, PEOPLE.helene.id, "Hélène Roux");
  ids.acmeClass = await insert("security_classes", {
    company_id: ACME, code: `AO-${tag}`, name: "Actions ordinaires (test)", kind: "ordinary_share", nominal_value: 0.01, created_on: "2024-01-01", created_by: "test:isolation",
  });
  ids.globexClass = await insert("security_classes", {
    company_id: GLOBEX, code: `AO-${tag}`, name: "Actions ordinaires (test)", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01", created_by: "test:isolation",
  });
  ids.acmeRight = await insert("security_classes", {
    company_id: ACME, code: `BSPCE-${tag}`, name: "BSPCE (test)", kind: "bspce", underlying_class_id: ids.acmeClass,
    exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, created_on: "2024-01-01", created_by: "test:isolation",
  });
  ids.acmePool = await insert("share_pools", { company_id: ACME, name: `Plan ${tag}`, security_class_id: ids.acmeRight, created_by: "test:isolation" });
  // Authorizations go through the register writer (validated, versioned).
  const { addAuthorization } = await import("@/lib/register/setup.server");
  await addAuthorization(await db(ACME), { pool_id: ids.acmePool, quantity: 20, authorized_on: "2024-01-01" }, actor);

  c.anon = anonClient();
  const [acmeHolder, acmeAdmin, acmeAdminNoMfa, globexHolder, globexAdmin, chloe] = await Promise.all([
    signIn(PEOPLE.bruno.email),
    signIn(PEOPLE.alice.email, { mfa: true }),
    signIn(PEOPLE.alice.email),
    signIn(PEOPLE.helene.email),
    signIn(PEOPLE.gaston.email, { mfa: true }),
    signIn(PEOPLE.chloe.email),
  ]);
  Object.assign(c, {
    acmeHolder: acmeHolder.client, acmeAdmin: acmeAdmin.client, acmeAdminNoMfa: acmeAdminNoMfa.client,
    globexHolder: globexHolder.client, globexAdmin: globexAdmin.client, chloe: chloe.client,
  });
  acmeAdminCookie = await sessionCookie(acmeAdmin, ACME);
  acmeHolderCookie = await sessionCookie(acmeHolder, ACME);
  globexAdminCookie = await sessionCookie(globexAdmin, GLOBEX);
});

const idsOf = async (client: SupabaseClient, table: string) => {
  const { data, error } = await client.from(table).select("id");
  return error ? null : (data ?? []).map((r) => r.id as string);
};

describe("RLS: shareholder accounts", () => {
  it("anon reads nothing", async () => {
    // No grant for anon at all: an error (permission denied) or nothing.
    expect((await idsOf(c.anon, "shareholder_accounts")) ?? []).toEqual([]);
  });
  it("a holder reads only the account linked to their login", async () => {
    expect(await idsOf(c.acmeHolder, "shareholder_accounts")).toEqual([ids.acmeBrunoAccount]);
    // Chloé may have her own linked account (other suites create one): never anyone else's.
    const { data: chloeRows } = await c.chloe.from("shareholder_accounts").select("id, user_id");
    expect((chloeRows ?? []).every((r) => r.user_id === PEOPLE.chloe.id)).toBe(true);
    expect((chloeRows ?? []).map((r) => r.id)).not.toContain(ids.acmeBrunoAccount);
  });
  it("an admin reads their company's accounts, not another company's", async () => {
    const acme = await idsOf(c.acmeAdmin, "shareholder_accounts");
    expect(acme).toEqual(expect.arrayContaining([ids.acmeBrunoAccount, ids.acmeEntityAccount]));
    expect(acme).not.toContain(ids.globexHeleneAccount);
    const globex = await idsOf(c.globexAdmin, "shareholder_accounts");
    expect(globex).toContain(ids.globexHeleneAccount);
    expect(globex).not.toContain(ids.acmeEntityAccount);
  });
  it("an admin without the TOTP step reads like a holder (MFA required)", async () => {
    expect(await idsOf(c.acmeAdminNoMfa, "shareholder_accounts")).toEqual([]);
  });
});

describe("RLS: classes and pools", () => {
  it("members read their own company's class names only; pools and authorizations are admin data", async () => {
    const acme = (await idsOf(c.acmeHolder, "security_classes"))!;
    const globex = (await idsOf(c.globexHolder, "security_classes"))!;
    expect(acme.length).toBeGreaterThan(0);
    expect(acme.some((id) => globex.includes(id))).toBe(false);
    expect(globex).not.toContain(ids.acmeClass);
    expect((await idsOf(c.anon, "security_classes")) ?? []).toEqual([]);
    for (const table of ["share_pools", "pool_authorizations"]) {
      expect((await idsOf(c.acmeHolder, table)) ?? [], table).toEqual([]);
      const admin = (await idsOf(c.acmeAdmin, table))!;
      expect(admin.length, table).toBeGreaterThan(0);
      expect((await idsOf(c.globexAdmin, table))!.some((id) => admin.includes(id)), table).toBe(false);
    }
  });
  it("column grants: a session reads only id, name, kind and category of a class, and the account's number, kind and name", async () => {
    for (const client of [c.acmeHolder, c.acmeAdmin]) {
      expect((await client.from("security_classes").select("id, name, kind, category").limit(1)).error).toBeNull();
      for (const col of ["code", "nominal_value", "exercise_price", "characteristics", "source_id", "*"])
        expect((await client.from("security_classes").select(col).limit(1)).error, col).not.toBeNull();
      expect((await client.from("shareholder_accounts").select("id, account_number, kind, display_name").limit(1)).error).toBeNull();
      for (const col of ["address", "birth_date", "email", "note", "source_id", "*"])
        expect((await client.from("shareholder_accounts").select(col).limit(1)).error, col).not.toBeNull();
    }
  });
  it("what a session reads of a class name or an account name is ciphertext (the app decrypts it)", async () => {
    const { data } = await c.acmeHolder.from("shareholder_accounts").select("display_name").eq("id", ids.acmeBrunoAccount).single();
    expect(String(data!.display_name)).toMatch(/^enc:v1:/);
  });
});

describe("writes", () => {
  it("no user session can insert, update or delete", async () => {
    for (const client of [c.acmeAdmin, c.acmeHolder, c.anon]) {
      const ins = await client.from("shareholder_accounts").insert({ company_id: ACME, kind: "individual", display_name: "x", created_by: "x" });
      expect(ins.error).not.toBeNull();
      const upd = await client.from("security_classes").update({ name: "hacked" }).eq("id", ids.acmeClass).select("id");
      expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
      const del = await client.from("share_pools").delete().eq("id", ids.acmePool).select("id");
      expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
    }
  });
  it("even the service role cannot delete an account or rewrite a pool authorization", async () => {
    const del = await serviceClient().from("shareholder_accounts").delete().eq("id", ids.acmeEntityAccount);
    expect(del.error?.message).toMatch(/never deleted/);
    const upd = await serviceClient().from("pool_authorizations").update({ quantity: "999" }).eq("pool_id", ids.acmePool);
    expect(upd.error).not.toBeNull();
  });
  it("composite keys refuse a link to another company's member, class or pool", async () => {
    const svc = serviceClient();
    const key = () => randomUUID().replace(/-/g, "").repeat(2);
    const crossMember = await svc.from("shareholder_accounts").insert({
      id: randomUUID(), company_id: ACME, kind: "individual", display_name: "x", user_id: PEOPLE.helene.id, created_by: "test",
    });
    expect(crossMember.error?.code).toBe("23503");
    const crossClass = await svc.from("share_pools").insert({ id: randomUUID(), company_id: GLOBEX, name: `x-${tag}`, name_key: key(), security_class_id: ids.acmeRight, created_by: "test" });
    // Refused either by the class guard (the class is not one of GLOBEX's rights: OC400) or the composite key.
    expect(["23503", "OC400"]).toContain(crossClass.error?.code);
    // Authorizations are written only by the register writer, which pins the company.
    const crossPool = await svc.from("pool_authorizations").insert({ id: randomUUID(), company_id: GLOBEX, pool_id: ids.acmePool, quantity: "1", authorized_on: "2024-01-01", created_by: "test" });
    expect(crossPool.error).not.toBeNull();
    const viaWriter = await svc.rpc("register_add_authorization", { p_company: GLOBEX, p_version: null, p_row: { id: randomUUID(), pool_id: ids.acmePool, quantity: "1", authorized_on: "2024-01-01", created_by: "test" } });
    expect(viaWriter.error?.code).toBe("23503");
    const shareAsRight = await svc.from("security_classes").insert({
      id: randomUUID(), company_id: ACME, code: `BAD-${tag}`, code_key: key(), name: "x", kind: "bspce", underlying_class_id: ids.acmeRight, created_on: "2024-01-01", created_by: "test",
    });
    expect(shareAsRight.error?.message).toMatch(/share class/);
  });
  it("account numbers are given in order per company", async () => {
    const first = await insert("shareholder_accounts", { company_id: ACME, kind: "individual", display_name: `Seq A ${tag}`, created_by: "test" });
    const second = await insert("shareholder_accounts", { company_id: ACME, kind: "individual", display_name: `Seq B ${tag}`, created_by: "test" });
    const { data } = await serviceClient().from("shareholder_accounts").select("id, account_number").in("id", [first, second]);
    const [a, b] = [first, second].map((id) => data!.find((r) => r.id === id)!.account_number);
    expect(b).toBe(a + 1);
  });
});

describe("API: /api/admin/register/setup", () => {
  it("holders get 403, and an admin sees only their company", async () => {
    expect((await appFetch("/api/admin/register/setup", { cookie: acmeHolderCookie })).status).toBe(403);
    const r = await appFetch("/api/admin/register/setup", { cookie: globexAdminCookie });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.accounts.map((a: { id: string }) => a.id)).not.toContain(ids.acmeEntityAccount);
    expect(body.classes.map((a: { id: string }) => a.id)).not.toContain(ids.acmeClass);
  });

  it("creating an account with an email creates no login and sends no email", async () => {
    const email = `nobody-${tag}@fictional.test`;
    const mailpit = process.env.MAILPIT_URL ?? process.env.INBUCKET_URL;
    const count = async () => (mailpit ? (await (await fetch(`${mailpit}/api/v1/messages`)).json()).total : 0);
    const before = await count();
    const r = await appFetch("/api/admin/register/setup", {
      method: "POST",
      cookie: acmeAdminCookie,
      body: JSON.stringify({ action: "create_account", account: { kind: "individual", first_name: "Nobody", last_name: tag, email } }),
    });
    expect(r.status).toBe(200);
    const { account } = await r.json();
    expect(account).toMatchObject({ email, user_id: null, company_id: ACME, created_by: expect.stringMatching(/^admin:/) });
    const { data: users } = await serviceClient().auth.admin.listUsers({ perPage: 1000 });
    expect(users.users.some((u) => u.email === email)).toBe(false);
    await new Promise((res) => setTimeout(res, 500));
    expect(await count()).toBe(before);
  });

  it("an admin cannot link an account to another company's member or class", async () => {
    const r = await appFetch("/api/admin/register/setup", {
      method: "POST",
      cookie: acmeAdminCookie,
      body: JSON.stringify({ action: "create_account", account: { kind: "individual", first_name: "X", user_id: PEOPLE.helene.id } }),
    });
    expect(r.status).toBe(404);
    const p = await appFetch("/api/admin/register/setup", {
      method: "POST",
      cookie: globexAdminCookie,
      body: JSON.stringify({ action: "create_pool", pool: { name: `steal-${tag}`, security_class_id: ids.acmeRight } }),
    });
    expect(p.status).toBe(400);
    const u = await appFetch("/api/admin/register/setup", {
      method: "POST",
      cookie: globexAdminCookie,
      body: JSON.stringify({ action: "update_account", id: ids.acmeEntityAccount, patch: { note: "x" } }),
    });
    expect(u.status).toBe(404);
  });
});
