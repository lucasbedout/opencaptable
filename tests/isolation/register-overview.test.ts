// Company overview data: holder groups on accounts and vesting terms of register grants
// (register_grant_vesting). Who reads them, that only the server writes them (through the agent
// tools, with approval and audit), that nothing crosses companies, and that the overview reaches
// admins only. Fictional companies, holders and classes.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACME, PEOPLE, anonClient, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { actor, db, encInsert, newCompany, scenarioSetup } from "./register-helpers";

const tag = randomUUID().slice(0, 6);

async function linked(company: string, userId: string, name: string) {
  const svc = serviceClient();
  const { data } = await svc.from("shareholder_accounts").select("id").eq("company_id", company).eq("user_id", userId).maybeSingle();
  if (data) return data.id as string;
  // Through the codec: the name is an encrypted column and the app gives the row its id.
  return encInsert(company, "shareholder_accounts", { kind: "individual", display_name: name, user_id: userId, created_by: "test" });
}

async function grantLines(company: string, operationId: string) {
  const { data } = await serviceClient().from("register_lines").select("id, account_id, line_no").eq("company_id", company).eq("operation_id", operationId).order("line_no");
  return data ?? [];
}

async function makeToken(company: string, mode: "approval" | "live") {
  const token = "eqa_" + randomBytes(32).toString("base64url");
  const { error } = await serviceClient()
    .from("agent_tokens")
    .insert({ company_id: company, name: `ov-${randomUUID().slice(0, 8)}`, token_hash: createHash("sha256").update(token).digest("hex"), scopes: ["read", "write"], mode });
  if (error) throw error;
  return token;
}

let rpcId = 1;
async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await appFetch("/api/mcp", { bearer: token, method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }) });
  const body = await r.json();
  const text: string = body.result?.content?.[0]?.text ?? JSON.stringify(body);
  return { isError: body.result?.isError === true, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

describe("register_grant_vesting: RLS (Acme / Globex personas)", () => {
  const ids = { bruno: "", chloe: "", brunoLine: "", chloeLine: "", brunoTerms: "", chloeTerms: "" };
  const c = {} as Record<"anon" | "bruno" | "chloe" | "acmeAdmin" | "acmeAdminNoMfa" | "helene" | "globexAdmin", SupabaseClient>;

  beforeAll(async () => {
    const { createClass, createPool, addAuthorization } = await import("@/lib/register/setup.server");
    const { postOperation } = await import("@/lib/register/ledger.server");
    ids.bruno = await linked(ACME, PEOPLE.bruno.id, "Bruno Petit");
    ids.chloe = await linked(ACME, PEOPLE.chloe.id, "Chloé Durand");
    const acme = await db(ACME);
    const ao = await createClass(acme, { code: `OV-AO-${tag}`, name: "AO (test)", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01" }, actor);
    const bspce = await createClass(acme, { code: `OV-B-${tag}`, name: "BSPCE (test)", kind: "bspce", underlying_class_id: ao.id, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, created_on: "2024-01-01" }, actor);
    const pool = await createPool(acme, { name: `Plan OV ${tag}`, security_class_id: bspce.id }, actor);
    await addAuthorization(acme, { pool_id: pool.id, quantity: 100, authorized_on: "2024-01-01" }, actor);
    const op = await postOperation(acme, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: ids.bruno, security_class_id: bspce.id, quantity: 10, pool_id: pool.id }, { account_id: ids.chloe, security_class_id: bspce.id, quantity: 20, pool_id: pool.id }] }, actor);
    const [b, ch] = await grantLines(ACME, op.id);
    [ids.brunoLine, ids.chloeLine] = [b.id, ch.id];
    const terms = (line: string) => ({ line_id: line, vesting_start_date: "2024-02-01", cliff_months: 12, total_months: 48, created_by: "test:isolation" });
    ids.brunoTerms = (await acme.from("register_grant_vesting").insert(terms(ids.brunoLine)).select("id").single()).data!.id;
    ids.chloeTerms = (await acme.from("register_grant_vesting").insert(terms(ids.chloeLine)).select("id").single()).data!.id;

    c.anon = anonClient();
    const s = await Promise.all([
      signIn(PEOPLE.bruno.email), signIn(PEOPLE.chloe.email), signIn(PEOPLE.alice.email, { mfa: true }), signIn(PEOPLE.alice.email), signIn(PEOPLE.helene.email), signIn(PEOPLE.gaston.email, { mfa: true }),
    ]);
    [c.bruno, c.chloe, c.acmeAdmin, c.acmeAdminNoMfa, c.helene, c.globexAdmin] = s.map((x) => x.client);
  });

  const read = async (client: SupabaseClient) => {
    const { data } = await client.from("register_grant_vesting").select("id").in("id", [ids.brunoTerms, ids.chloeTerms]);
    return (data ?? []).map((r) => r.id).sort();
  };

  it("a holder reads the terms of their own grants only", async () => {
    expect(await read(c.bruno)).toEqual([ids.brunoTerms]);
    expect(await read(c.chloe)).toEqual([ids.chloeTerms]);
  });
  it("an admin reads every grant's terms; without the TOTP step, none", async () => {
    expect(await read(c.acmeAdmin)).toEqual([ids.brunoTerms, ids.chloeTerms].sort());
    expect(await read(c.acmeAdminNoMfa)).toEqual([]);
  });
  it("another company's holder, admin and anon read nothing", async () => {
    for (const client of [c.helene, c.globexAdmin, c.anon]) expect(await read(client)).toEqual([]);
  });
  it("no session writes terms or a holder group", async () => {
    const ins = await c.acmeAdmin.from("register_grant_vesting").insert({ company_id: ACME, line_id: ids.brunoLine, vesting_start_date: "2024-01-01", cliff_months: 0, total_months: 12, created_by: "x" });
    expect(ins.error).not.toBeNull();
    await c.acmeAdmin.from("shareholder_accounts").update({ holder_group: "founder" }).eq("id", ids.bruno);
    const { data } = await serviceClient().from("shareholder_accounts").select("holder_group").eq("id", ids.bruno).single();
    expect(data!.holder_group).not.toBe("founder");
  });
});

describe("register_grant_vesting: database rules", () => {
  let a: Awaited<ReturnType<typeof scenarioSetup>>;
  let b: string;
  let grantLine = "";
  let shareLine = "";
  beforeAll(async () => {
    const { postOperation } = await import("@/lib/register/ledger.server");
    a = await scenarioSetup(await newCompany("Overview Rules SAS"));
    b = await newCompany("Overview Other SAS");
    const issue = await postOperation(a.d, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: a.holderA.id, security_class_id: a.ao.id, quantity: 100 }] }, actor);
    const g = await postOperation(a.d, { kind: "issuance", effective_date: "2024-03-01", lines: [{ account_id: a.holderA.id, security_class_id: a.bspce.id, quantity: 8, pool_id: a.pool.id }] }, actor);
    const { data: l1 } = await a.d.from("register_lines").select("id").eq("operation_id", issue.id).single();
    const { data: l2 } = await a.d.from("register_lines").select("id").eq("operation_id", g.id).single();
    shareLine = l1!.id;
    grantLine = l2!.id;
  });
  const terms = (line: string, extra: Record<string, unknown> = {}) => ({ line_id: line, vesting_start_date: "2024-03-01", cliff_months: 12, total_months: 48, created_by: "test:isolation", ...extra });

  it("refuses terms on a line that is not a grant, and terms pointing at another company's grant", async () => {
    expect((await a.d.from("register_grant_vesting").insert(terms(shareLine))).error).toMatchObject({ code: "23514" });
    const other = await db(b);
    // Refused by the trigger (no such grant in this company) before the composite foreign key.
    expect(["23503", "23514"]).toContain((await other.from("register_grant_vesting").insert(terms(grantLine))).error?.code);
  });
  it("keeps one chain per grant: a second first row and a fork are refused; rows never change or go", async () => {
    const first = (await a.d.from("register_grant_vesting").insert(terms(grantLine)).select("id").single()).data!.id;
    expect((await a.d.from("register_grant_vesting").insert(terms(grantLine, { cliff_months: 6 }))).error).toMatchObject({ code: "23505" });
    const second = await a.d.from("register_grant_vesting").insert(terms(grantLine, { replaces_id: first, total_months: 36 })).select("id").single();
    expect(second.error).toBeNull();
    expect((await a.d.from("register_grant_vesting").insert(terms(grantLine, { replaces_id: first }))).error).toMatchObject({ code: "23505" });
    const svc = serviceClient();
    expect((await svc.from("register_grant_vesting").update({ cliff_months: 0 }).eq("id", first)).error).not.toBeNull();
    expect((await svc.from("register_grant_vesting").delete().eq("id", first)).error).not.toBeNull();
    const { data: audit } = await svc.from("equity_audit_log").select("action, actor").eq("entity", "register_grant_vesting").eq("entity_id", second.data!.id);
    expect(audit).toEqual([{ action: "INSERT", actor: "test:isolation" }]);
  });
});

describe("agent tools: set_holder_group and set_grant_vesting", () => {
  let company: string;
  let other: string;
  const t = { approval: "", live: "", other: "" };
  let s: Awaited<ReturnType<typeof scenarioSetup>>;
  let grantOp = 0;
  beforeAll(async () => {
    const { postOperation } = await import("@/lib/register/ledger.server");
    [company, other] = [await newCompany("Overview Agent SAS"), await newCompany("Overview Agent Other SAS")];
    s = await scenarioSetup(company);
    await postOperation(s.d, { kind: "issuance", effective_date: "2024-02-01", unit_price: 1, lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 100 }] }, actor);
    grantOp = (await postOperation(s.d, { kind: "issuance", effective_date: "2024-03-01", lines: [{ account_id: s.holderA.id, security_class_id: s.bspce.id, quantity: 12, pool_id: s.pool.id }, { account_id: s.holderB.id, security_class_id: s.bspce.id, quantity: 4, pool_id: s.pool.id }] }, actor)).operation_number!;
    [t.approval, t.live, t.other] = [await makeToken(company, "approval"), await makeToken(company, "live"), await makeToken(other, "live")];
  });

  it("lists both tools", async () => {
    const r = await appFetch("/api/mcp", { bearer: t.live, method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const names = ((await r.json()).result.tools as { name: string }[]).map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(["set_holder_group", "set_grant_vesting"]));
  });

  it("approval mode drafts a group change; applying it writes it, attributed and audited", async () => {
    const r = await mcp(t.approval, "set_holder_group", { account_number: s.holderA.account_number, group: "founder", reason: "Founder per the bylaws (fictional)" });
    expect(r.json).toMatchObject({ status: "pending_approval" });
    expect((await serviceClient().from("shareholder_accounts").select("holder_group").eq("id", s.holderA.id).single()).data!.holder_group).toBeNull();
    const { applyChange } = await import("@/lib/agent/approvals");
    const applied = await applyChange(company, r.json.change_id, "admin:overview-test@fictional.test");
    expect(applied).toMatchObject({ status: "applied", result: { changed: true, group: "founder" } });
    // Through tenantDb: the reason is ciphertext to the service role.
    const { data: audit } = await (await db(company)).from("equity_audit_log").select("*").eq("entity", "shareholder_accounts").eq("entity_id", s.holderA.id).eq("action", "UPDATE");
    expect(audit).toHaveLength(1);
    expect(audit![0]).toMatchObject({ company_id: company, action: "UPDATE", approved_by: "admin:overview-test@fictional.test", reason: "Founder per the bylaws (fictional)" });
  });

  it("live mode sets a group, refuses an unknown group, and a no-op changes nothing", async () => {
    expect((await mcp(t.live, "set_holder_group", { account_number: s.holderB.account_number, group: "investor", reason: "Fund (fictional)" })).json).toMatchObject({ changed: true, group: "investor" });
    expect((await mcp(t.live, "set_holder_group", { account_number: s.holderB.account_number, group: "investor", reason: "again" })).json).toMatchObject({ changed: false });
    expect((await mcp(t.live, "set_holder_group", { account_number: s.holderB.account_number, group: "advisor", reason: "nope" })).isError).toBe(true);
    const reg = await mcp(t.live, "get_register", { as_of: "2024-12-31", basis: "effective" });
    expect(reg.json.holdings).toEqual(expect.arrayContaining([expect.objectContaining({ account_number: s.holderB.account_number, group: "investor" })]));
  });

  it("records a grant's terms, refuses an ambiguous grant, and replaces terms while keeping the history", async () => {
    const ambiguous = await mcp(t.live, "set_grant_vesting", { operation_number: grantOp, vesting_start_date: "2024-03-01", cliff_months: 12, total_months: 48, reason: "Plan rules (fictional)" });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toMatch(/2 grant lines/);
    const first = await mcp(t.live, "set_grant_vesting", { operation_number: grantOp, account_number: s.holderA.account_number, vesting_start_date: "2024-03-01", cliff_months: 12, total_months: 48, source_document: "Plan BSPCE 2024 rules (fictional)", reason: "Plan rules (fictional)" });
    expect(first.json).toMatchObject({ changed: true, replaced: null });
    const again = await mcp(t.live, "set_grant_vesting", { operation_number: grantOp, account_number: s.holderA.account_number, vesting_start_date: "2024-03-01", cliff_months: 12, total_months: 48, reason: "again" });
    expect(again.json).toMatchObject({ changed: false });
    const bad = await mcp(t.live, "set_grant_vesting", { operation_number: grantOp, account_number: s.holderA.account_number, vesting_start_date: "2024-03-01", cliff_months: 24, total_months: 12, reason: "bad" });
    expect(bad.isError).toBe(true);
    const second = await mcp(t.live, "set_grant_vesting", { operation_number: grantOp, line_no: 1, vesting_start_date: "2024-04-01", cliff_months: 0, total_months: 36, reason: "Amended letter (fictional)" });
    expect(second.json).toMatchObject({ changed: true, replaced: first.json.id });
    const { data: rows } = await serviceClient().from("register_grant_vesting").select("id, company_id, created_by, change_reason").eq("company_id", company);
    expect(rows).toHaveLength(2);
    expect(rows!.every((r) => r.company_id === company && r.created_by.startsWith("agent:"))).toBe(true);
    const list = await mcp(t.live, "list_register_operations", { from_number: grantOp, limit: 1 });
    expect(list.json.operations[0].lines).toEqual([
      expect.objectContaining({ line_no: 1, pool_effect: "grant", vesting: { vesting_start_date: "2024-04-01", cliff_months: 0, total_months: 36 } }),
      expect.objectContaining({ line_no: 2, pool_effect: "grant", vesting: null }),
    ]);
  });

  it("approval mode drafts terms; applying a stale draft fails", async () => {
    const draft = await mcp(t.approval, "set_grant_vesting", { operation_number: grantOp, account_number: s.holderB.account_number, vesting_start_date: "2024-03-01", cliff_months: 12, total_months: 48, reason: "Plan rules (fictional)" });
    expect(draft.json).toMatchObject({ status: "pending_approval" });
    const stale = await mcp(t.approval, "set_grant_vesting", { operation_number: grantOp, account_number: s.holderB.account_number, vesting_start_date: "2024-03-01", cliff_months: 6, total_months: 24, reason: "Other reading (fictional)" });
    const { applyChange } = await import("@/lib/agent/approvals");
    expect(await applyChange(company, draft.json.change_id, "admin:overview-test@fictional.test")).toMatchObject({ status: "applied" });
    expect(await applyChange(company, stale.json.change_id, "admin:overview-test@fictional.test")).toMatchObject({ status: "failed" });
  });

  it("another company's token reaches none of it", async () => {
    const g = await mcp(t.other, "set_holder_group", { account_number: s.holderA.account_number, group: "employee", reason: "cross" });
    expect(g.isError).toBe(true);
    expect(g.text).toMatch(/No such account/);
    const v = await mcp(t.other, "set_grant_vesting", { operation_number: grantOp, vesting_start_date: "2024-03-01", cliff_months: 0, total_months: 12, reason: "cross" });
    expect(v.isError).toBe(true);
    expect(v.text).toMatch(/No posted operation/);
    expect((await serviceClient().from("shareholder_accounts").select("holder_group").eq("id", s.holderA.id).single()).data!.holder_group).toBe("founder");
    expect((await serviceClient().from("register_grant_vesting").select("id").eq("company_id", other)).data).toEqual([]);
  });

  it("the overview is built for an admin only, from the groups and the terms", async () => {
    const { loadCompanyOverview } = await import("@/lib/register/overview.server");
    const d = await db(company);
    expect(await loadCompanyOverview({ isAdmin: false, companyId: company, db: d })).toBeNull();
    // A date after the test's own postings: holdings count from the inscription date (today).
    const o = (await loadCompanyOverview({ isAdmin: true, companyId: company, db: d }, new Date("2031-01-01T12:00:00Z")))!;
    // 100 issued + 16 BSPCE granted + 4 still in the 20-right pool; the BSA AIR class holds nothing.
    expect(o.figures).toMatchObject({ fullyDilutedShares: 120, shareholders: 1 });
    expect(o.ownership.fullyDiluted.groups.map((g) => [g.group, g.shares])).toEqual([["founder", 112], ["investor", 4], ["pool", 4]]);
    expect(o.vesting).toMatchObject({ granted: 16, grantsWithoutTerms: 0 });
    expect(await loadCompanyOverview({ isAdmin: true, companyId: other, db: await db(other) })).toBeNull();
  });
});

describe("the dashboard sends the overview to admins only", () => {
  it("an admin with the TOTP step gets it; a holder gets none of it", async () => {
    const [admin, holder] = await Promise.all([signIn(PEOPLE.alice.email, { mfa: true }), signIn(PEOPLE.bruno.email)]);
    const adminPage = await (await appFetch("/dashboard", { cookie: await sessionCookie(admin, ACME) })).text();
    const holderPage = await (await appFetch("/dashboard", { cookie: await sessionCookie(holder, ACME) })).text();
    // Keys only the overview carries (company facts, which every member gets, have their own).
    for (const key of ["totalRaised", "grantsWithoutTerms", "postMoneyValuation"]) {
      expect(adminPage).toContain(key);
      expect(holderPage).not.toContain(key);
    }
  });
});
