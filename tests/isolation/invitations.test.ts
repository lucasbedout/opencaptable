// Invitations must be accepted (hosted, against the running app and the local mail catcher):
//   - a person a company added ('invited') reads NOTHING of that company, through PostgREST (RLS) or
//     any app / API route, and sees only the invitation card;
//   - accept makes the company's data visible; decline removes the membership and the company cannot
//     invite that address again for 30 days (a hash of the address is kept, never the address);
//   - the invite wording leaves the login right after the invite email: a later ordinary sign-in
//     email names no inviter and no company;
//   - one invite email per address a day across all companies;
//   - names with links or addresses are refused.
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACME, PASSWORD, PEOPLE, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { call, enrollTotp, Jar, signInByEmail } from "./flow";

const MAILPIT = process.env.OCT_TEST_MAIL_URL?.trim() || process.env.MAILPIT_URL?.trim() || process.env.INBUCKET_URL?.trim() || "http://127.0.0.1:56324";
const RUN = randomBytes(3).toString("hex");
const WARNING = "OpenCaptable does not check who runs a company: accept only if you know them.";
const DECLINED = "This person declined an invitation from this company. You can invite them again 30 days after they declined.";

type Mail = { ID: string; Created: string };
async function mailsTo(email: string): Promise<Mail[]> {
  const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
  return ((await r.json()) as { messages?: Mail[] }).messages ?? [];
}
async function waitForMails(email: string, n: number): Promise<{ HTML: string; Text: string }[]> {
  for (let i = 0; i < 60; i++) {
    const list = await mailsTo(email);
    if (list.length >= n) {
      const sorted = [...list].sort((a, b) => Date.parse(a.Created) - Date.parse(b.Created));
      return Promise.all(sorted.map(async (m) => (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { HTML: string; Text: string }));
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`fewer than ${n} emails for ${email}`);
}

let admin: string; // Alice, Acme owner, aal2

/** A login for an address the admin added: give it the seed password and sign in (PostgREST + app cookie). */
async function invitee(email: string): Promise<{ sb: SupabaseClient; cookie: string; userId: string }> {
  const svc = serviceClient();
  const { data: profile } = await svc.from("profiles").select("id").eq("email", email).single();
  const userId = profile!.id as string;
  const { error } = await svc.auth.admin.updateUserById(userId, { password: PASSWORD });
  if (error) throw error;
  const s = await signIn(email);
  return { sb: s.client, cookie: await sessionCookie(s, ACME), userId };
}

async function addWithGrant(email: string, fullName = "Invitee Test") {
  return appFetch("/api/admin/members", {
    method: "POST",
    cookie: admin,
    body: JSON.stringify({ fullName, email, shares: 1200, vestingStartDate: "2025-01-15", vesting: { template: "standard_4y_1y_cliff" } }),
  });
}
const invite = (email: string, role = "holder") =>
  appFetch("/api/admin/members", { method: "POST", cookie: admin, body: JSON.stringify({ action: "invite", email, role }) });
const answer = (cookie: string, action: "accept" | "decline", companyId = ACME) =>
  appFetch("/api/invitations", { method: "POST", cookie, body: JSON.stringify({ companyId, action }) });

/** Every row of Acme this client can read, table by table (RLS). */
async function visibleAcme(sb: SupabaseClient) {
  const out: Record<string, number> = {};
  const tables: [string, string][] = [
    ["companies", "id"],
    ["company_members", "company_id"],
    ["allocations", "company_id"],
    ["company_facts", "company_id"],
    ["documents", "company_id"],
    ["document_links", "company_id"],
    ["pending_changes", "company_id"],
    ["equity_audit_log", "company_id"],
    ["agent_tokens", "company_id"],
    ["shareholder_accounts", "company_id"],
    ["security_classes", "company_id"],
    ["register_operations", "company_id"],
    ["register_lines", "company_id"],
  ];
  for (const [t, col] of tables) {
    const { data, error } = await sb.from(t).select("*").eq(col, ACME);
    out[t] = error ? 0 : (data ?? []).length;
  }
  const { data: files } = await sb.storage.from("documents").list(ACME);
  out["storage"] = (files ?? []).length;
  return out;
}

beforeAll(async () => {
  admin = await sessionCookie(await signIn(PEOPLE.alice.email, { mfa: true }), ACME);
});

describe("An invited person is not a member until they accept", () => {
  const email = `inv-${RUN}@acme.test`;
  let person: Awaited<ReturnType<typeof invitee>>;

  it("added with a grant: the row is 'invited', the admin sees it and the grant", async () => {
    const r = await addWithGrant(email);
    expect(r.status).toBe(200);
    const members = (await (await appFetch("/api/admin/members", { cookie: admin })).json()).members as { email: string; status: string }[];
    expect(members.find((m) => m.email === email)?.status).toBe("invited");
    // Existing members (production rows, the seed) stay active.
    expect(members.find((m) => m.email === PEOPLE.bruno.email)?.status).toBe("active");
    const grants = (await (await appFetch("/api/admin/allocations", { cookie: admin })).json()) as { allocations?: { email?: string }[] } | { email?: string }[];
    expect(JSON.stringify(grants)).toContain(email);
    person = await invitee(email);
  });

  it("reads nothing of the company through PostgREST (RLS)", async () => {
    const seen = await visibleAcme(person.sb);
    for (const [t, n] of Object.entries(seen)) expect(n, t).toBe(0);
    // Not even their own membership row, nor the helpers.
    const { data: isMember } = await person.sb.rpc("is_member", { company: ACME });
    expect(isMember).toBe(false);
  });

  it("every app page sends them to the invitation, every API route refuses", async () => {
    for (const p of ["/dashboard", "/admin", "/onboarding", "/onboarding/import", "/settings"]) {
      const r = await appFetch(p, { cookie: person.cookie });
      expect([302, 303, 307, 308], p).toContain(r.status);
      expect(r.headers.get("location") ?? "", p).toMatch(/\/invitations/);
    }
    for (const p of [
      "/api/allocations",
      "/api/register/me",
      "/api/register/me/statement",
      "/api/admin/members",
      "/api/admin/allocations",
      "/api/admin/documents",
      "/api/admin/export/cap-table.csv",
      "/api/admin/export/holders.csv",
      "/api/admin/export/ocf",
      "/api/admin/activity",
      "/api/admin/changes",
      "/api/admin/agents",
      "/api/admin/register/cap-table",
    ]) {
      const r = await appFetch(p, { cookie: person.cookie });
      expect(r.status, p).toBe(403);
      expect(await r.text(), p).not.toContain("Acme SAS");
    }
    const chat = await appFetch("/api/chat", { method: "POST", cookie: person.cookie, body: JSON.stringify({ messages: [] }) });
    expect(chat.status).toBeGreaterThanOrEqual(400);
    const sw = await appFetch("/api/company/switch", { method: "POST", cookie: person.cookie, body: JSON.stringify({ companyId: ACME }) });
    expect(sw.status).toBe(404);
  });

  it("sees one card: company, inviter, the warning", async () => {
    const list = await (await appFetch("/api/invitations", { cookie: person.cookie })).json();
    expect(list.invitations).toEqual([expect.objectContaining({ companyId: ACME, companyName: "Acme SAS", inviterEmail: PEOPLE.alice.email, role: "holder" })]);
    const page = await appFetch("/invitations", { cookie: person.cookie });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Acme SAS<!-- --> invited you.");
    expect(html).toContain(`Invited by <!-- -->${PEOPLE.alice.email}`);
    expect(html).toContain(WARNING);
    // Not a member yet: no grant figure on the page.
    expect(html).not.toContain("1200");
  });

  it("accept: audited, and the company's data becomes visible", async () => {
    const r = await answer(person.cookie, "accept");
    expect(r.status).toBe(200);
    expect((await r.json()).next).toBe("/dashboard");
    expect(r.headers.getSetCookie().join(";")).toContain(`oct_company=${ACME}`);
    const grants = await (await appFetch("/api/allocations", { cookie: person.cookie })).json();
    expect(JSON.stringify(grants)).toContain("1200");
    const seen = await visibleAcme(person.sb);
    expect(seen.companies).toBe(1);
    expect(seen.allocations).toBe(1);
    expect(seen.company_facts).toBeGreaterThan(0);
    expect((await appFetch("/dashboard", { cookie: person.cookie })).status).toBe(200);
    const { data: audit } = await serviceClient()
      .from("equity_audit_log")
      .select("action, reason, via, actor")
      .eq("company_id", ACME)
      .eq("entity", "company_members")
      .eq("action", "UPDATE")
      .eq("actor", `self:${email}`);
    expect(audit).toEqual([expect.objectContaining({ reason: "Accepted the invitation", via: "invitation" })]);
    // Answering again: nothing to answer.
    expect((await answer(person.cookie, "accept")).status).toBe(404);
  });

  it("an invited admin has no admin powers either", async () => {
    const adminEmail = `inv-admin-${RUN}@acme.test`;
    expect((await invite(adminEmail, "admin")).status).toBe(200);
    const p = await invitee(adminEmail);
    expect((await appFetch("/api/admin/members", { cookie: p.cookie })).status).toBe(403);
    const { data } = await p.sb.from("company_members").select("email").eq("company_id", ACME);
    expect(data ?? []).toEqual([]);
  });
});

describe("Decline", () => {
  it("removes the membership, keeps a hash only, and blocks a new invitation for 30 days", async () => {
    const email = `dec-${RUN}@acme.test`;
    const inv = await invite(email);
    expect(inv.status).toBe(200);
    const p = await invitee(email);
    const r = await answer(p.cookie, "decline");
    expect(r.status).toBe(200);
    // No company left: onboarding (create your own).
    expect((await r.json()).next).toBe("/onboarding");
    const svc = serviceClient();
    expect((await svc.from("company_members").select("user_id").eq("company_id", ACME).eq("user_id", p.userId)).data).toEqual([]);
    const { data: declines } = await svc.from("invite_declines").select("*").eq("company_id", ACME);
    expect((declines ?? []).length).toBeGreaterThan(0);
    expect(JSON.stringify(declines)).not.toContain("dec-");
    for (const [t, n] of Object.entries(await visibleAcme(p.sb))) expect(n, t).toBe(0);
    // The admin cannot invite or add them again.
    const again = await invite(email);
    expect(again.status).toBe(409);
    expect((await again.json()).message).toBe(DECLINED);
    expect((await addWithGrant(email)).status).toBe(409);
    // Nor any other path (database backstop).
    const { error } = await svc.from("company_members").insert({ company_id: ACME, user_id: p.userId, role: "holder", email });
    expect(error?.message).toBe(DECLINED);
  });

  it("with a grant already recorded: the row stays as 'declined' (equity is never deleted), still nothing visible", async () => {
    const email = `dec-grant-${RUN}@acme.test`;
    expect((await addWithGrant(email)).status).toBe(200);
    const p = await invitee(email);
    expect((await answer(p.cookie, "decline")).status).toBe(200);
    const { data } = await serviceClient().from("company_members").select("status").eq("company_id", ACME).eq("user_id", p.userId).single();
    expect(data?.status).toBe("declined");
    for (const [t, n] of Object.entries(await visibleAcme(p.sb))) expect(n, t).toBe(0);
    expect((await appFetch("/api/allocations", { cookie: p.cookie })).status).toBe(403);
    expect((await appFetch("/api/invitations", { cookie: p.cookie }).then((x) => x.json())).invitations).toEqual([]);
  });
});

describe("Invite wording is removed from the login right after the invite email", () => {
  it("a later ordinary sign-in email names no inviter and no company", async () => {
    const email = `wording-${RUN}@acme.test`;
    const r = await invite(email);
    expect((await r.json()).emailSent).toBe(true);
    const [first] = await waitForMails(email, 1);
    expect(first.HTML).toContain("invited you");
    expect(first.HTML).toContain("Acme SAS");
    // The login's metadata no longer carries it.
    const svc = serviceClient();
    const { data: profile } = await svc.from("profiles").select("id").eq("email", email).single();
    const { data: login } = await svc.auth.admin.getUserById(profile!.id);
    expect(login.user?.user_metadata?.invite_company ?? null).toBeNull();
    expect(login.user?.user_metadata?.invite_from ?? null).toBeNull();
    // An ordinary sign-in link for the same person (Supabase allows one email per login per second).
    await new Promise((res) => setTimeout(res, 2000));
    expect((await call(new Jar(), "/api/auth/magic-link", { method: "POST", body: JSON.stringify({ email }) })).status).toBe(200);
    const [, second] = await waitForMails(email, 2);
    expect(second.HTML).toContain("Sign in to Open Cap Table");
    expect(second.HTML).not.toContain("invited");
    expect(second.HTML).not.toContain("Acme");
    expect(second.HTML).not.toContain(PEOPLE.alice.email);
  });
});

describe("One invite email per address a day, across companies", () => {
  it("a second invite to the same address the same day is saved without an email", async () => {
    const email = `cap-${RUN}@acme.test`;
    const first = await (await invite(email)).json();
    expect(first.emailSent).toBe(true);
    // The admin removes and invites again: no second email.
    const id = first.invited.id as string;
    expect((await appFetch(`/api/admin/members?id=${id}`, { method: "DELETE", cookie: admin })).status).toBe(200);
    const second = await (await invite(email)).json();
    expect(second).toMatchObject({
      success: true,
      emailSent: false,
      emailPausedReason: "recipient_cap",
      emailPaused: "Invite saved. This person already got an invite email today; share the link yourself.",
    });
    // Another company on the same domain: no email either.
    const owner = `cap-owner-${RUN}@acme.test`;
    const { jar } = await signInByEmail(owner, "/onboarding");
    const created = await call(jar, "/api/companies", { method: "POST", body: JSON.stringify({ name: `Other Co ${RUN}` }) });
    expect(created.status).toBe(200);
    const otherAdmin = await enrollTotp(jar, RUN);
    const third = await (await call(otherAdmin, "/api/admin/members", { method: "POST", body: JSON.stringify({ action: "invite", email, role: "holder" }) })).json();
    expect(third.emailPausedReason).toBe("recipient_cap");
    await new Promise((res) => setTimeout(res, 1500));
    expect(await mailsTo(email)).toHaveLength(1);
    // The counter holds HMACs only.
    const { data } = await serviceClient().from("invite_recipient_emails").select("*").order("created_at", { ascending: false }).limit(20);
    expect(JSON.stringify(data)).not.toContain("cap-");
    for (const row of data ?? []) expect(row.recipient_hmac).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);
});

describe("No links in names", () => {
  it("company names and member names with a link or an address are refused", async () => {
    const { jar } = await signInByEmail(`names-${RUN}@acme.test`, "/onboarding");
    for (const body of [{ name: "Claim at evil.example" }, { name: "Fine Name", shortName: "www.evil" }, { name: "Write to eve@evil.test" }]) {
      const r = await call(jar, "/api/companies", { method: "POST", body: JSON.stringify(body) });
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect((await r.json()).message).toBe("Names can't contain links or email addresses.");
    }
    const m = await appFetch("/api/admin/members", { method: "POST", cookie: admin, body: JSON.stringify({ action: "invite", email: `n-${RUN}@acme.test`, fullName: "Visit https://evil.example" }) });
    expect(m.status).toBe(400);
    expect((await m.json()).error).toBe("Names can't contain links or email addresses.");
  });
});
