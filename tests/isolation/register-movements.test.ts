// Register movements: who reads which operation and line, and that nobody but the server posts.
// Acme / Globex seed personas; every account and class created here is fictional.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACME, GLOBEX, PEOPLE, anonClient, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { actor, db, encInsert } from "./register-helpers";
import { codecFrom } from "@/lib/field-codec.server";

const tag = randomUUID().slice(0, 6);
const ids = { bruno: "", chloe: "", zoe: "", globexHelene: "", ao: "", globexAo: "", issue: "", transfer: "", pendingExercise: "", bspce: "" };
const c = {} as Record<"anon" | "bruno" | "chloe" | "zoe" | "acmeAdmin" | "acmeAdminNoMfa" | "helene" | "globexAdmin", SupabaseClient>;
const cookies = {} as Record<"bruno" | "zoe" | "acmeAdmin" | "globexAdmin", string>;

async function linked(company: string, userId: string, name: string) {
  const svc = serviceClient();
  const { data } = await svc.from("shareholder_accounts").select("id").eq("company_id", company).eq("user_id", userId).maybeSingle();
  if (data) return data.id as string;
  return encInsert(company, "shareholder_accounts", { kind: "individual", display_name: name, user_id: userId, created_by: "test" });
}

beforeAll(async () => {
  const { createClass } = await import("@/lib/register/setup.server");
  const { postOperation } = await import("@/lib/register/ledger.server");
  ids.bruno = await linked(ACME, PEOPLE.bruno.id, "Bruno Petit");
  ids.chloe = await linked(ACME, PEOPLE.chloe.id, "Chloé Durand");
  ids.zoe = await linked(ACME, PEOPLE.zoe.id, "Zoé Morel");
  ids.globexHelene = await linked(GLOBEX, PEOPLE.helene.id, "Hélène Roux");
  const acme = await db(ACME);
  const globex = await db(GLOBEX);
  ids.ao = (await createClass(acme, { code: `MV-AO-${tag}`, name: "AO (test)", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01" }, actor)).id;
  ids.bspce = (await createClass(acme, { code: `MV-B-${tag}`, name: "BSPCE (test)", kind: "bspce", underlying_class_id: ids.ao, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, created_on: "2024-01-01" }, actor)).id;
  ids.globexAo = (await createClass(globex, { code: `MV-AO-${tag}`, name: "AO (test)", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01" }, actor)).id;
  ids.issue = (await postOperation(acme, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: ids.bruno, security_class_id: ids.ao, quantity: 100 }, { account_id: ids.zoe, security_class_id: ids.bspce, quantity: 3 }] }, actor)).id;
  ids.transfer = (await postOperation(acme, { kind: "transfer", effective_date: "2024-03-01", from_account_id: ids.bruno, to_account_id: ids.chloe, security_class_id: ids.ao, quantity: 30 }, actor)).id;
  ids.pendingExercise = (await postOperation(acme, { kind: "exercise", effective_date: "2024-04-01", from_class_id: ids.bspce, to_class_id: ids.ao, holders: [{ account_id: ids.zoe, quantity: 1 }], pending: true }, actor)).id;
  await postOperation(globex, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: ids.globexHelene, security_class_id: ids.globexAo, quantity: 7 }] }, actor);

  c.anon = anonClient();
  const s = await Promise.all([
    signIn(PEOPLE.bruno.email), signIn(PEOPLE.chloe.email), signIn(PEOPLE.zoe.email), signIn(PEOPLE.alice.email, { mfa: true }),
    signIn(PEOPLE.alice.email), signIn(PEOPLE.helene.email), signIn(PEOPLE.gaston.email, { mfa: true }),
  ]);
  [c.bruno, c.chloe, c.zoe, c.acmeAdmin, c.acmeAdminNoMfa, c.helene, c.globexAdmin] = s.map((x) => x.client);
  cookies.bruno = await sessionCookie(s[0], ACME);
  cookies.zoe = await sessionCookie(s[2], GLOBEX);
  cookies.acmeAdmin = await sessionCookie(s[3], ACME);
  cookies.globexAdmin = await sessionCookie(s[6], GLOBEX);
});

/** A session's read of an operation's lines, decrypted as the app does (codecFrom). */
const lines = async (client: SupabaseClient, opId: string) => {
  const { data } = await codecFrom(client, ACME).from("register_lines").select("account_id, quantity").eq("operation_id", opId);
  return ((data ?? []) as { account_id: string; quantity: number }[]).map((l) => [l.account_id, Number(l.quantity)]);
};

describe("RLS: operations and lines", () => {
  it("a party reads their own side of a transfer, not the counterparty's", async () => {
    expect(await lines(c.bruno, ids.transfer)).toEqual([[ids.bruno, -30]]);
    expect(await lines(c.chloe, ids.transfer)).toEqual([[ids.chloe, 30]]);
    const { data: op } = await c.chloe.from("register_operations").select("id, operation_number").eq("id", ids.transfer);
    expect(op).toHaveLength(1);
  });
  it("a holder does not see an operation they are not party to", async () => {
    const { data } = await c.chloe.from("register_operations").select("id").eq("id", ids.issue);
    expect(data).toEqual([]);
    expect(await lines(c.chloe, ids.issue)).toEqual([]);
  });
  it("an admin reads every side; without the TOTP step, nothing", async () => {
    expect((await lines(c.acmeAdmin, ids.transfer)).length).toBe(2);
    expect(await lines(c.acmeAdminNoMfa, ids.transfer)).toEqual([]);
  });
  it("another company's holder, admin and anon read nothing", async () => {
    for (const client of [c.helene, c.globexAdmin]) {
      const { data } = await client.from("register_operations").select("id").in("id", [ids.issue, ids.transfer, ids.pendingExercise]);
      expect(data).toEqual([]);
      expect(await lines(client, ids.transfer)).toEqual([]);
    }
    const { data } = await c.anon.from("register_lines").select("id");
    expect(data ?? []).toEqual([]);
  });
  it("no session can post, complete, update or delete", async () => {
    for (const client of [c.acmeAdmin, c.bruno, c.anon]) {
      const rpc = await client.rpc("register_post_operation", { p_company: ACME, p_version: null, p_op: { id: randomUUID(), kind: "issuance" }, p_lines: [] });
      expect(rpc.error).not.toBeNull();
      const done = await client.rpc("register_complete_exercise", { p_company: ACME, p_version: null, p_operation: ids.pendingExercise, p_approved_by: "x", p_effective_date: null, p_inscription_date: "2024-04-01" });
      expect(done.error).not.toBeNull();
      const auth = await client.rpc("register_add_authorization", { p_company: ACME, p_version: null, p_row: {} });
      expect(auth.error).not.toBeNull();
      const ins = await client.from("register_lines").insert({ id: randomUUID(), company_id: ACME, operation_id: ids.issue, line_no: 99, account_id: ids.bruno, security_class_id: ids.ao, quantity: "1" });
      expect(ins.error).not.toBeNull();
      const del = await client.from("register_operations").delete().eq("id", ids.issue).select("id");
      expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
    }
  });
  it("even the service role cannot rewrite or delete a posted operation or a line", async () => {
    const svc = serviceClient();
    expect((await svc.from("register_operations").update({ effective_date: "2020-01-01" }).eq("id", ids.issue)).error?.message).toMatch(/register functions/);
    expect((await svc.from("register_operations").delete().eq("id", ids.issue)).error?.message).toMatch(/never deleted/);
    expect((await svc.from("register_lines").update({ quantity: "1" }).eq("operation_id", ids.issue)).error).not.toBeNull();
    // A direct insert, outside the writer (no lock, no version, no number), is refused too.
    const direct = await svc.from("register_operations").insert({ id: randomUUID(), company_id: ACME, kind: "issuance", effective_date: "2024-01-01", status: "pending", approved_by: "x", created_by: "x" });
    expect(direct.error?.message).toMatch(/register functions/);
  });
  it("a line cannot point at another company's account or class", async () => {
    const globex = await db(GLOBEX);
    const { postOperation } = await import("@/lib/register/ledger.server");
    await expect(
      postOperation(globex, { kind: "issuance", effective_date: "2024-05-01", lines: [{ account_id: ids.bruno, security_class_id: ids.globexAo, quantity: 1 }] }, actor)
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      postOperation(globex, { kind: "issuance", effective_date: "2024-05-01", lines: [{ account_id: ids.globexHelene, security_class_id: ids.ao, quantity: 1 }] }, actor)
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("API", () => {
  it("a holder's register shows their holdings on a date, in the active company only", async () => {
    // Posted today, effective in 2024: by effective date on 2024-12-31 (decision 6).
    const r = await appFetch("/api/register/me?date=2024-12-31&basis=effective", { cookie: cookies.bruno });
    expect(r.status).toBe(200);
    const body = await r.json();
    // Earlier runs leave holdings in their own classes: look at this run's classes only.
    const mine = (h: { security_class_id: string }[]) => h.filter((x) => [ids.ao, ids.bspce].includes(x.security_class_id));
    expect(mine(body.holdings)).toEqual([{ account_id: ids.bruno, security_class_id: ids.ao, quantity: 70 }]);
    expect(body.holdings.every((h: { account_id: string }) => h.account_id === ids.bruno)).toBe(true);
    expect(JSON.stringify(body)).not.toContain(ids.chloe);
    // Zoé belongs to both companies; her account is in Acme: with Globex active she sees nothing.
    const z = await (await appFetch("/api/register/me?date=2024-12-31&basis=effective", { cookie: cookies.zoe })).json();
    expect(z.accounts).toEqual([]);
    // By inscription date (the default), nothing was inscribed yet on 2024-12-31.
    const byInscription = await (await appFetch("/api/register/me?date=2024-12-31", { cookie: cookies.bruno })).json();
    expect(byInscription.holdings.filter((h: { security_class_id: string }) => h.security_class_id === ids.ao)).toEqual([]);
  });
  it("a pending exercise does not show in the holder's holdings", async () => {
    const zoeAcme = await sessionCookie(await signIn(PEOPLE.zoe.email), ACME);
    const z = await (await appFetch("/api/register/me?date=2024-12-31&basis=effective", { cookie: zoeAcme })).json();
    expect(z.holdings.filter((x: { security_class_id: string }) => [ids.ao, ids.bspce].includes(x.security_class_id))).toEqual([
      { account_id: ids.zoe, security_class_id: ids.bspce, quantity: 3 },
    ]);
  });
  it("admin routes refuse holders and stay within the admin's company", async () => {
    expect((await appFetch("/api/admin/register/operations", { cookie: cookies.bruno })).status).toBe(403);
    expect((await appFetch("/api/admin/register/cap-table", { cookie: cookies.bruno })).status).toBe(403);
    const g = await (await appFetch("/api/admin/register/cap-table?date=2024-12-31", { cookie: cookies.globexAdmin })).json();
    expect(JSON.stringify(g)).not.toContain(ids.bruno);
    const steal = await appFetch("/api/admin/register/operations", {
      method: "POST",
      cookie: cookies.globexAdmin,
      body: JSON.stringify({ action: "complete_exercise", id: ids.pendingExercise }),
    });
    expect(steal.status).toBe(404);
    const cut = await appFetch(`/api/admin/register/cap-table?after=${ids.transfer}`, { cookie: cookies.globexAdmin });
    expect(cut.status).toBe(404);
  });
  it("an admin records an operation through the API, as its approver", async () => {
    const r = await appFetch("/api/admin/register/operations", {
      method: "POST",
      cookie: cookies.acmeAdmin,
      body: JSON.stringify({ action: "post", operation: { kind: "transfer", effective_date: "2024-06-01", from_account_id: ids.chloe, to_account_id: ids.bruno, security_class_id: ids.ao, quantity: 5 } }),
    });
    // Effective in 2024, inscribed today: a backdated entry needs its reason (decision 6).
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("backdated_needs_reason");
    const withReason = await appFetch("/api/admin/register/operations", {
      method: "POST",
      cookie: cookies.acmeAdmin,
      body: JSON.stringify({ action: "post", reason: "Transfer order of 2024-06-01 (fictional)", operation: { kind: "transfer", effective_date: "2024-06-01", from_account_id: ids.chloe, to_account_id: ids.bruno, security_class_id: ids.ao, quantity: 5 } }),
    });
    expect(withReason.status).toBe(200);
    const { result } = await withReason.json();
    const { data } = await serviceClient().from("register_operations").select("approved_by, created_by, changed_via").eq("id", result.id).single();
    expect(data).toEqual({ approved_by: "admin:alice@acme.test", created_by: "admin:alice@acme.test", changed_via: "admin-ui" });
    const tooMuch = await appFetch("/api/admin/register/operations", {
      method: "POST",
      cookie: cookies.acmeAdmin,
      body: JSON.stringify({ action: "post", reason: "fictional", operation: { kind: "transfer", effective_date: "2024-06-02", from_account_id: ids.chloe, to_account_id: ids.bruno, security_class_id: ids.ao, quantity: 1000 } }),
    });
    expect(tooMuch.status).toBe(409);
    const body = await tooMuch.json();
    expect(body.code).toBe("negative_balance");
    // The admin who asked sees the details; nothing of it is stored.
    expect(body.error).toMatch(/negative balance: account \d+ would hold -\d+/);
  });
});
