// Invite abuse limits, against the running app (HOSTED_MODE=true) and the local mail catcher:
//   - a temporary inbox address cannot get a sign-in link for a new account, nor create a company;
//   - an invite to another domain than the inviter's adds the member but sends no email;
//   - a new company's 11th invite of the day adds the member but sends no email (the admin is told);
//   - a burst of parallel invites never sends more than the cap (public.reserve_invite_email).
// Optional: OCT_TEST_ALERT_FILE, a file where the app's ALERT_WEBHOOK_URL posts land, to check the
// operator alert (domains only).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { ANON_KEY, APP_URL, SUPABASE_URL, serviceClient, sessionCookie, totp } from "./helpers";

const MAILPIT = process.env.OCT_TEST_MAIL_URL?.trim() || process.env.MAILPIT_URL?.trim() || process.env.INBUCKET_URL?.trim() || "http://127.0.0.1:56324";
const RUN = randomBytes(3).toString("hex");
const IP = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const DISPOSABLE = "Use your work or personal email. Temporary inbox services are not accepted.";

class Jar {
  cookies = new Map<string, string>();
  take(r: Response) {
    for (const c of r.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (!pair.slice(i + 1) || /max-age=0/i.test(c)) this.cookies.delete(pair.slice(0, i));
      else this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function call(jar: Jar, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", jar.header());
  headers.set("origin", APP_URL);
  headers.set("x-forwarded-for", IP());
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  const r = await fetch(`${APP_URL}${path}`, { ...init, headers, redirect: "manual" });
  jar.take(r);
  return r;
}

async function messagesTo(email: string): Promise<{ ID: string }[]> {
  const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
  return ((await r.json()) as { messages?: { ID: string }[] }).messages ?? [];
}

async function waitForMail(email: string): Promise<{ HTML: string }> {
  for (let i = 0; i < 40; i++) {
    const [m] = await messagesTo(email);
    if (m) return (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { HTML: string };
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`no email for ${email}`);
}

/** Magic link sign-up, a new company, TOTP: a jar of an owner with admin powers. */
async function newCompanyOwner(owner: string, name: string): Promise<{ jar: Jar; companyId: string }> {
  const jar = new Jar();
  expect((await call(jar, "/api/auth/magic-link", { method: "POST", body: JSON.stringify({ email: owner, next: "/onboarding" }) })).status).toBe(200);
  const html = (await waitForMail(owner)).HTML;
  const link = /href="([^"]+)"/.exec(html)![1].replace(/&amp;/g, "&");
  const confirmUrl = new URL((await call(jar, link.slice(APP_URL.length))).headers.get("location")!, APP_URL);
  const form = new URLSearchParams({
    token_hash: confirmUrl.searchParams.get("token_hash")!,
    type: confirmUrl.searchParams.get("type")!,
    next: confirmUrl.searchParams.get("next")!,
  });
  expect((await call(jar, "/api/auth/confirm", { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } })).status).toBe(303);
  const created = await call(jar, "/api/companies", { method: "POST", body: JSON.stringify({ name, country: "FR", currency: "EUR" }) });
  expect(created.status).toBe(200);
  const companyId = (await created.json()).company.id as string;
  // TOTP enrolment, as /mfa does in the browser.
  const raw = [...jar.cookies].filter(([k]) => /^sb-.*-auth-token(\.\d+)?$/.test(k)).sort().map(([, v]) => v).join("");
  const session = JSON.parse(Buffer.from(raw.replace(/^base64-/, ""), "base64").toString("utf8"));
  const sb = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  await sb.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  const { data: enrolled, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: `inv-${RUN}` });
  if (error) throw error;
  const { error: vErr } = await sb.auth.mfa.challengeAndVerify({ factorId: enrolled.id, code: totp(enrolled.totp.secret) });
  if (vErr) throw vErr;
  const { data: s } = await sb.auth.getSession();
  const cookie = await sessionCookie({ client: sb, accessToken: s.session!.access_token, refreshToken: s.session!.refresh_token, userId: s.session!.user.id }, companyId);
  const admin = new Jar();
  for (const part of cookie.split("; ")) admin.cookies.set(part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1));
  return { jar: admin, companyId };
}

const inviteBody = (email: string) => JSON.stringify({ action: "invite", email, role: "holder" });

describe("Temporary inbox addresses cannot create accounts", () => {
  it("refuses a sign-in link for a new address on a disposable domain (and its subdomains)", async () => {
    for (const email of [`pentest-${RUN}@euploading.com`, `pentest-${RUN}@mx.euploading.com`, `pentest-${RUN}@mailinator.com`]) {
      const r = await call(new Jar(), "/api/auth/magic-link", { method: "POST", body: JSON.stringify({ email }) });
      expect(r.status, email).toBe(400);
      expect((await r.json()).message).toBe(DISPOSABLE);
    }
    await new Promise((res) => setTimeout(res, 1000));
    expect(await messagesTo(`pentest-${RUN}@euploading.com`)).toHaveLength(0);
    // Nobody was created.
    const { data } = await serviceClient().from("profiles").select("id").ilike("email", `pentest-${RUN}@%`);
    expect(data ?? []).toHaveLength(0);
  });

  it("refuses to create a company for a disposable login (Google sign-in creates the login first)", async () => {
    const email = `owner-${RUN}@euploading.com`;
    const password = `pw-${randomBytes(9).toString("hex")}`;
    const { error } = await serviceClient().auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    const sb = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data } = await sb.auth.signInWithPassword({ email, password });
    const cookie = await sessionCookie({ client: sb, accessToken: data.session!.access_token, refreshToken: data.session!.refresh_token, userId: data.user!.id });
    const jar = new Jar();
    for (const part of cookie.split("; ")) jar.cookies.set(part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1));
    const r = await call(jar, "/api/companies", { method: "POST", body: JSON.stringify({ name: "Cross Tenant Target Co" }) });
    expect(r.status).toBe(400);
    expect((await r.json()).message).toBe(DISPOSABLE);
    const { count } = await serviceClient().from("companies").select("id", { count: "exact", head: true }).eq("created_by", data.user!.id);
    expect(count).toBe(0);
    // Someone who already has a login (added by a company) keeps signing in.
    expect((await call(new Jar(), "/api/auth/magic-link", { method: "POST", body: JSON.stringify({ email }) })).status).toBe(200);
  });
});

describe("Invite emails only go to the inviter's own domain", () => {
  it("an invite to another domain adds the member, sends no email, and is not counted", async () => {
    const { jar, companyId } = await newCompanyOwner(`owner3-${RUN}@samedomain.test`, `Domain Co ${RUN}`);
    const stranger = `stranger-${RUN}@elsewhere.test`;
    const r = await call(jar, "/api/admin/members", { method: "POST", body: inviteBody(stranger) });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      success: true,
      emailSent: false,
      emailPausedReason: "other_domain",
      emailPaused: "Invite saved. We only email people at @samedomain.test. Share the sign-in link with them yourself.",
      signInUrl: `${APP_URL}/login`,
    });
    const members = (await (await call(jar, "/api/admin/members")).json()).members as { email: string }[];
    expect(members.map((m) => m.email)).toContain(stranger);
    await new Promise((res) => setTimeout(res, 1500));
    expect(await messagesTo(stranger)).toHaveLength(0);
    const { count } = await serviceClient().from("invite_emails").select("id", { count: "exact", head: true }).eq("company_id", companyId);
    expect(count).toBe(0);
  }, 120_000);
});

describe("Invite email caps for a new company", () => {
  it("the 11th invite of the day adds the member but sends no email", async () => {
    const owner = `owner-${RUN}@capstest.test`;
    const { jar, companyId } = await newCompanyOwner(owner, `Oct Pentest Co ${RUN}`);
    // Same domain as the owner (and a subdomain of it): the only invites that are emailed.
    const invitee = (i: number) => `p${i}-${RUN}@${i % 2 ? "" : "paris."}capstest.test`;
    const results = [];
    for (let i = 1; i <= 11; i++) {
      const r = await call(jar, "/api/admin/members", { method: "POST", body: inviteBody(invitee(i)) });
      expect(r.status, `invite ${i}`).toBe(200);
      results.push(await r.json());
    }
    expect(results.slice(0, 10).map((r) => r.emailSent)).toEqual(Array(10).fill(true));
    expect(results[10]).toMatchObject({
      success: true,
      emailSent: false,
      emailPaused: "Invite saved. We paused emails for new companies after 10 today; share the link yourself or try tomorrow.",
      signInUrl: `${APP_URL}/login`,
    });
    // All 11 are members.
    const members = (await (await call(jar, "/api/admin/members")).json()).members as { email: string }[];
    for (let i = 1; i <= 11; i++) expect(members.map((m) => m.email)).toContain(invitee(i));
    // 10 emails, none for the 11th. The email names the inviter's address.
    const first = await waitForMail(invitee(1));
    expect(first.HTML).toContain(owner);
    for (let i = 2; i <= 10; i++) await waitForMail(invitee(i));
    await new Promise((res) => setTimeout(res, 1500));
    expect(await messagesTo(invitee(11))).toHaveLength(0);
    // The counter: 10 sent, 1 paused, domains only.
    const { data: rows } = await serviceClient().from("invite_emails").select("status, recipient_domain").eq("company_id", companyId);
    expect((rows ?? []).filter((r) => r.status === "sent")).toHaveLength(10);
    expect((rows ?? []).filter((r) => r.status === "paused")).toHaveLength(1);
    for (const r of rows ?? []) expect(r.recipient_domain).toMatch(/^(paris\.)?capstest\.test$/);
    // The operator alert (when the app posts to a capture file): ids, counts and domains, no address.
    const alertFile = process.env.OCT_TEST_ALERT_FILE?.trim();
    if (alertFile && existsSync(alertFile)) {
      const alert = readFileSync(alertFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).text as string).find((t) => t.includes(companyId));
      expect(alert).toBeTruthy();
      expect(alert).toContain("Invite emails counted (sent or in flight), last 24 hours: 10");
      expect(alert).toMatch(/Recipient domains \(last 24 hours\): (paris\.)?capstest\.test/);
      expect(alert).not.toContain("@");
      expect(alert).not.toContain("Oct Pentest Co");
    }
  }, 120_000);

  it("a burst of 15 parallel invites sends 10 emails at most", async () => {
    const { jar, companyId } = await newCompanyOwner(`owner2-${RUN}@capstest.test`, `Burst Co ${RUN}`);
    const responses = await Promise.all(
      Array.from({ length: 15 }, (_, i) => call(jar, "/api/admin/members", { method: "POST", body: inviteBody(`b${i}-${RUN}@capstest.test`) }).then((r) => r.json()))
    );
    expect(responses.every((r) => r.success)).toBe(true);
    expect(responses.filter((r) => r.emailSent)).toHaveLength(10);
    expect(responses.filter((r) => r.emailPaused)).toHaveLength(5);
    const { data: rows } = await serviceClient().from("invite_emails").select("status").eq("company_id", companyId);
    expect((rows ?? []).filter((r) => r.status === "sent")).toHaveLength(10);
  }, 120_000);
});
