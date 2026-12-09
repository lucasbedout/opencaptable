// Documents linked to a shareholder account, and the admin "documents by person" data: a link never
// reaches another company's account, an account link stays admin-only, and only an admin loads the
// by-person data. Database and library level (no app server needed). Fictional companies only.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentIdentity } from "@/lib/agent/auth";
import { PASSWORD, serviceClient, signIn, type Session } from "./helpers";
import { actor, db, newCompany } from "./register-helpers";

let companyA: string;
let companyB: string;
let docA: string;
let accountA: { id: string; account_number: number };
let accountB2: { id: string; account_number: number };
let holder: Session;

async function insertDocument(company: string, title: string): Promise<string> {
  const { data, error } = await serviceClient()
    .from("documents")
    .insert({
      company_id: company,
      folder: "register",
      title,
      file_name: `${title}.pdf`,
      storage_path: `${company}/register/${randomUUID()}.pdf`,
      mime_type: "application/pdf",
      size_bytes: 100,
      sha256: randomUUID().replace(/-/g, "").repeat(2),
      created_by: actor.actor,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

function agent(companyId: string): AgentIdentity {
  return { id: randomUUID(), companyId, name: "docs-bot", scopes: ["read", "write"], mode: "live", actor: "agent:docs-bot", via: "test", clientName: null };
}

beforeAll(async () => {
  const { createAccount } = await import("@/lib/register/setup.server");
  companyA = await newCompany("Docs Alpha");
  companyB = await newCompany("Docs Beta");

  // A holder login of company A only, attached to its account 1.
  const email = `docs-holder-${randomUUID().slice(0, 8)}@fictional.test`;
  const { data: u, error } = await serviceClient().auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  const p = await serviceClient().from("profiles").insert({ id: u.user.id, email, full_name: null });
  if (p.error) throw p.error;
  const m = await serviceClient().from("company_members").insert({ company_id: companyA, user_id: u.user.id, role: "holder", status: "active", email, full_name: "Iris Fictive" });
  if (m.error) throw m.error;
  holder = await signIn(email);

  accountA = await createAccount(await db(companyA), { kind: "individual", first_name: "Iris", last_name: "Fictive", user_id: u.user.id }, actor);
  // Company B has accounts 1 and 2; company A has no account 2.
  await createAccount(await db(companyB), { kind: "individual", first_name: "Jules", last_name: "Imaginaire" }, actor);
  accountB2 = await createAccount(await db(companyB), { kind: "legal_entity", legal_name: "Beta Fonds Fictif SAS", legal_form: "SAS" }, actor);
  docA = await insertDocument(companyA, "Subscription form (fictional)");
});

describe("linking a document to a shareholder account", () => {
  it("refuses another company's account, through the company-scoped client and the raw database", async () => {
    const scoped = await (await db(companyA)).from("document_links").insert({ document_id: docA, shareholder_account_id: accountB2.id, created_by: actor.actor });
    expect(scoped.error).not.toBeNull();
    const raw = await serviceClient()
      .from("document_links")
      .insert({ company_id: companyA, document_id: docA, shareholder_account_id: accountB2.id, created_by: actor.actor });
    expect(raw.error?.code).toBe("23503");
    const { count } = await serviceClient().from("document_links").select("id", { count: "exact", head: true }).eq("shareholder_account_id", accountB2.id);
    expect(count).toBe(0);
  });

  it("an agent of company A cannot reach company B's account number, and links its own", async () => {
    const { runTool } = await import("@/lib/agent/tools");
    const other = (await runTool("link_document", { document_id: docA, account_number: accountB2.account_number, reason: "iso test" }, { agent: agent(companyA) }).catch(
      (e) => e
    )) as { code: string };
    expect(other.code).toBe("not_found");

    const ok = (await runTool("link_document", { document_id: docA, account_number: accountA.account_number, reason: "iso test" }, { agent: agent(companyA) })) as {
      linked: boolean;
    };
    expect(ok.linked).toBe(true);
    const { data: links } = await serviceClient().from("document_links").select("company_id, shareholder_account_id, created_by").eq("document_id", docA).is("removed_at", null);
    expect(links).toEqual([{ company_id: companyA, shareholder_account_id: accountA.id, created_by: "agent:docs-bot" }]);
    const { data: audit } = await serviceClient()
      .from("equity_audit_log")
      .select("company_id, actor, action")
      .eq("entity", "document_links")
      .eq("company_id", companyA);
    expect(audit).toContainEqual({ company_id: companyA, actor: "agent:docs-bot", action: "INSERT" });

    const found = (await runTool("search_documents", { account_number: accountA.account_number }, { agent: agent(companyA) })) as { id: string }[];
    expect(found.map((d) => d.id)).toEqual([docA]);
    const none = await runTool("search_documents", { account_number: accountB2.account_number }, { agent: agent(companyA) }).catch((e) => e);
    expect((none as { code: string }).code).toBe("not_found");
  });

  it("a link only changes to record its removal", async () => {
    const { data: link } = await serviceClient().from("document_links").select("id").eq("document_id", docA).is("removed_at", null).single();
    const retarget = await serviceClient().from("document_links").update({ shareholder_account_id: accountB2.id }).eq("id", link!.id);
    expect(retarget.error).not.toBeNull();
  });

  it("stays admin-only: the account's own holder reads neither the document nor the link", async () => {
    const { data: own } = await holder.client.from("shareholder_accounts").select("id").eq("id", accountA.id);
    expect(own).toEqual([{ id: accountA.id }]);
    expect((await holder.client.from("documents").select("id").eq("id", docA)).data ?? []).toEqual([]);
    expect((await holder.client.from("document_links").select("id").eq("document_id", docA)).data ?? []).toEqual([]);
  });
});

describe("documents by person", () => {
  it("only an admin loads it", async () => {
    const { loadDocumentsByPerson, loadLinkTargets, NotAdminError } = await import("@/lib/documents-by-person.server");
    const notAdmin = { db: await db(companyA), isAdmin: false };
    await expect(loadDocumentsByPerson(notAdmin)).rejects.toBeInstanceOf(NotAdminError);
    await expect(loadLinkTargets(notAdmin)).rejects.toBeInstanceOf(NotAdminError);
  });

  it("an admin of company A sees A's people and documents, none of company B's", async () => {
    const { loadDocumentsByPerson, loadLinkTargets } = await import("@/lib/documents-by-person.server");
    const out = await loadDocumentsByPerson({ db: await db(companyA), isAdmin: true });
    expect(out.people.map((p) => p.name)).toEqual(["Iris Fictive"]);
    const iris = out.people[0];
    expect(iris.key).toMatch(/^m:/);
    expect(iris.groups.flatMap((g) => g.rows)).toEqual([
      { documentId: docA, title: "Subscription form (fictional)", date: expect.any(String), chips: [`Account ${accountA.account_number}`] },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/Beta Fonds|Imaginaire/);
    const targets = await loadLinkTargets({ db: await db(companyA), isAdmin: true });
    expect(targets.accounts.map((a) => a.id)).toEqual([accountA.id]);
  });
});
