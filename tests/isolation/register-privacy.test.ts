// Register access is invite-only and admin access needs the second factor, on every register route,
// table and bucket. Also: importing or creating accounts never creates a login, and the scheduled
// staging purge needs its secret and reaches every company. Fictional personas only.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RegisterPayload } from "@/lib/register/import/payload";
import { syntheticPayload } from "@/lib/register/import/synthetic-payload";
import { PASSWORD, PEOPLE, appFetch, serviceClient, sessionCookie, signIn } from "./helpers";
import { actor, db, newCompany } from "./register-helpers";

const ADMIN_GETS = [
  "/api/admin/register/setup",
  "/api/admin/register/operations",
  "/api/admin/register/cap-table",
  "/api/admin/register/evidence",
  "/api/admin/register/reports?type=cap_table&format=pdf",
  "/api/admin/register/reports?type=journal&format=xlsx",
];
const ADMIN_POSTS = ["/api/admin/register/setup", "/api/admin/register/operations", "/api/admin/register/evidence"];
const HOLDER_GETS = ["/api/register/me", "/api/register/me/statement?format=pdf"];
const TABLES = [
  "shareholder_accounts", "security_classes", "share_pools", "pool_authorizations", "register_operations", "register_lines",
  "register_import_batches", "register_import_files", "register_import_rows", "register_evidence", "register_valuations",
  "security_class_terms", "register_grant_links", "register_counters",
];

const tag = randomUUID().slice(0, 8);
const outsiderEmail = `outsider-${tag}@fictional.test`;
let outsider: { client: SupabaseClient; cookie: string };
const cookies = {} as Record<"holder" | "adminNoMfa", string>;

beforeAll(async () => {
  // A real login that nobody invited: it can sign in, and belongs to no company.
  const { error } = await serviceClient().auth.admin.createUser({ email: outsiderEmail, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  const s = await signIn(outsiderEmail);
  outsider = { client: s.client, cookie: await sessionCookie(s) };
  cookies.holder = await sessionCookie(await signIn(PEOPLE.bruno.email));
  cookies.adminNoMfa = await sessionCookie(await signIn(PEOPLE.alice.email));
});

describe("invite-only: a signed-in person in no company", () => {
  for (const path of [...ADMIN_GETS, ...HOLDER_GETS]) {
    it(`gets 403 no_company on GET ${path}`, async () => {
      const r = await appFetch(path, { cookie: outsider.cookie });
      expect(r.status).toBe(403);
      expect(await r.text()).toContain("no_company");
    });
  }
  for (const path of ADMIN_POSTS) {
    it(`gets 403 on POST ${path}`, async () => {
      expect((await appFetch(path, { cookie: outsider.cookie, method: "POST", body: JSON.stringify({ action: "verify" }) })).status).toBe(403);
    });
  }
  it("reads nothing from any register table or bucket", async () => {
    for (const t of TABLES) expect((await outsider.client.from(t).select("id").limit(5)).data ?? [], t).toEqual([]);
    for (const b of ["equity-documents", "register-import-staging"]) expect((await outsider.client.storage.from(b).list("")).data ?? [], b).toEqual([]);
  });
  it("cannot reach a company by forging the active-company cookie", async () => {
    const { ACME } = await import("./helpers");
    const r = await appFetch("/api/register/me", { cookie: `${outsider.cookie}; oct_company=${ACME}` });
    expect(r.status).toBe(403);
  });
});

describe("admin routes need an admin with a verified second factor", () => {
  for (const path of ADMIN_GETS) {
    it(`anon 401, holder 403, admin without MFA 403 mfa_required on GET ${path}`, async () => {
      expect((await appFetch(path)).status).toBe(401);
      expect((await appFetch(path, { cookie: cookies.holder })).status).toBe(403);
      const r = await appFetch(path, { cookie: cookies.adminNoMfa });
      expect(r.status).toBe(403);
      expect(await r.text()).toContain("mfa_required");
    });
  }
  for (const path of ADMIN_POSTS) {
    it(`no write without MFA on POST ${path}`, async () => {
      const r = await appFetch(path, { cookie: cookies.adminNoMfa, method: "POST", body: JSON.stringify({ action: "verify" }) });
      expect(r.status).toBe(403);
    });
  }
});

describe("no login is ever created for a holder", () => {
  it("importing holders with email addresses creates no user and no membership", async () => {
    const company = await newCompany("No Invite SAS");
    const { stagePayload, publishBatch } = await import("@/lib/register/import/import.server");
    const d = await db(company);
    const { batch_id } = await stagePayload(d, RegisterPayload.parse(syntheticPayload({ label: `no invite ${tag}` })), actor);
    await publishBatch(d, batch_id, actor);
    const svc = serviceClient();
    // Emails are encrypted: read through the app's client.
    const { data: accounts } = await d.from("shareholder_accounts").select("email, user_id");
    expect(accounts!.some((a) => a.email === "ana@example.invalid")).toBe(true);
    const { data: raw } = await svc.from("shareholder_accounts").select("email").eq("company_id", company);
    expect(JSON.stringify(raw)).not.toContain("ana@example.invalid");
    expect(accounts!.every((a) => a.user_id === null)).toBe(true);
    expect((await svc.from("company_members").select("user_id").eq("company_id", company)).data).toEqual([]);
    const { data: users } = await svc.auth.admin.listUsers({ perPage: 1000 });
    expect(users.users.some((u) => u.email === "ana@example.invalid")).toBe(false);
  });
});

describe("scheduled staging expiry", () => {
  it("the cron route refuses a call without its secret", async () => {
    const r = await appFetch("/api/cron/register-import-purge");
    expect([401, 503]).toContain(r.status);
    const forged = await appFetch("/api/cron/register-import-purge", { headers: { authorization: "Bearer not-the-secret-0123456789" } });
    expect([401, 503]).toContain(forged.status);
  });

  it("purges expired staging in every company and keeps published originals", async () => {
    const { stagePayload, publishBatch } = await import("@/lib/register/import/import.server");
    const { purgeAllExpiredStaging } = await import("@/lib/register/import/expiry.server");
    const [a, b] = [await newCompany("Expiry A SAS"), await newCompany("Expiry B SAS")];
    const staged = (await stagePayload(await db(a), RegisterPayload.parse(syntheticPayload({ label: `expiry a ${tag}` })), actor)).batch_id;
    const published = (await stagePayload(await db(b), RegisterPayload.parse(syntheticPayload({ label: `expiry b ${tag}` })), actor)).batch_id;
    await publishBatch(await db(b), published, actor);
    const r = await purgeAllExpiredStaging(new Date(Date.now() + 30 * 86400_000));
    expect(r.failed).toBe(0);
    expect(r.purged).toBeGreaterThanOrEqual(2);
    const svc = serviceClient();
    const batch = async (id: string) => (await svc.from("register_import_batches").select("status, purged_at").eq("id", id).single()).data!;
    expect(await batch(staged)).toMatchObject({ status: "abandoned" });
    expect((await batch(staged)).purged_at).not.toBeNull();
    expect(await batch(published)).toMatchObject({ status: "published" });
    const files = (await svc.from("register_import_files").select("staging_path, document_id, company_id").in("batch_id", [staged, published])).data!;
    expect(files.every((f) => f.staging_path === null)).toBe(true);
    // The published batch's original stays, as a document whose stored bytes still match.
    const kept = files.find((f) => f.company_id === b)!.document_id!;
    const { verifyEvidence } = await import("@/lib/register/reports.server");
    const v = await verifyEvidence(await db(b));
    expect(v.mismatched).toEqual([]);
    expect(v.checked).toBe(1);
    expect(kept).toBeTruthy();
  });
});
