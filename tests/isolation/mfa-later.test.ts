// Second factor later (docs/runbook.md "MFA"): an owner who has NEVER enrolled a second factor may,
// at aal1, create the company, upload, preview and create DRAFTS while the company holds no applied
// data. Everything else needs aal2: applying, every /api/admin/* route, documents, the admin pages.
// An owner WITH a factor at aal1 gets no onboarding exception. Holders: 403 everywhere. Another
// company's staging handle: 404. Plus the onboarding funnel events. Local stack only.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACME, PEOPLE, serviceClient, sessionCookie, signIn } from "./helpers";
import { Jar, call, enrollTotp, signInByEmail } from "./flow";

const RUN = randomBytes(3).toString("hex");
const owner = `later-owner-${RUN}@latertest.test`;
const CSV = (tag: string) =>
  [
    "Name,Email,Number of BSPCE,Grant date,Strike price,Plan",
    `Ana Lopez,ana.lopez+${tag}@latertest.test,1000,2025-03-01,0.5,BSPCE 2025`,
    `Ben Moreau,ben.moreau+${tag}@latertest.test,500,2025-04-01,0.5,BSPCE 2025`,
  ].join("\n");

/** Every /api/admin/* route file with the HTTP methods it exports, dynamic segments filled. */
function adminRoutes(): { path: string; method: string }[] {
  const out: { path: string; method: string }[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f === "route.ts") {
        const src = readFileSync(p, "utf8");
        const url = "/" + dir.replace(/^app\//, "").replace(/\[[^\]]+\]/g, "00000000-0000-4000-8000-000000000000");
        for (const m of src.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)) out.push({ path: url, method: m[1] });
      }
    }
  };
  walk("app/api/admin");
  return out;
}

async function upload(jar: Jar, csv: string, name = "later.csv") {
  const form = new FormData();
  form.append("file", new Blob([csv], { type: "text/csv" }), name);
  return call(jar, "/api/onboarding/upload", { method: "POST", body: form });
}

const state: { jar?: Jar; companyId?: string; staging?: string; batchId?: string; fileName?: string; guess?: unknown; aal2?: Jar } = {};

describe("Second factor later: a not-enrolled owner imports drafts at aal1", () => {
  it("signs up, creates the company and lands on the import step (not /mfa)", async () => {
    const { jar, landed } = await signInByEmail(owner, "/onboarding");
    expect(landed).toBe("/onboarding");
    const r = await call(jar, "/api/companies", { method: "POST", body: JSON.stringify({ name: `Later Test ${RUN}`, shortName: "Later", country: "FR", currency: "EUR" }) });
    expect(r.status).toBe(200);
    state.companyId = (await r.json()).company.id;
    // A second submit with the same name (double click, "Back") reuses the company: no duplicate.
    const again = await call(jar, "/api/companies", { method: "POST", body: JSON.stringify({ name: `later test ${RUN}`, shortName: "Later" }) });
    expect(again.status).toBe(200);
    expect((await again.json()).company.id).toBe(state.companyId);
    const page = await call(jar, "/onboarding");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Step 2 of 3: import");
    expect((await call(jar, "/onboarding/import")).status).toBe(200);
    state.jar = jar;
  });

  it("uploads, previews and creates drafts for its own company only", async () => {
    const jar = state.jar!;
    const up = await upload(jar, CSV(RUN));
    expect(up.status).toBe(200);
    const u = await up.json();
    state.staging = u.staging;
    state.fileName = u.fileName;
    state.guess = u.sheets[0].guess;
    const body = { staging: u.staging, fileName: u.fileName, mapping: u.sheets[0].guess, defaultType: "BSPCE", vestingTemplate: "standard_4y_1y_cliff" };
    const preview = await call(jar, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "preview", ...body }) });
    expect(preview.status).toBe(200);
    expect((await preview.json()).totals.valid).toBe(2);
    const draft = await call(jar, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "draft", ...body }) });
    expect(draft.status).toBe(200);
    const d = await draft.json();
    expect(d.drafted).toHaveLength(2);
    expect(d.secondFactorRequired).toBe(true);
    state.batchId = d.batchId;
    const { data: rows } = await serviceClient().from("pending_changes").select("company_id, status").eq("batch_id", d.batchId);
    expect(rows).toHaveLength(2);
    for (const r of rows!) expect(r).toEqual({ company_id: state.companyId, status: "pending" });
    const { count } = await serviceClient().from("allocations").select("id", { count: "exact", head: true }).eq("company_id", state.companyId!);
    expect(count).toBe(0);
  });

  it("gets 403 on every /api/admin/* route and on apply; admin pages send it to /mfa", async () => {
    const jar = state.jar!;
    const routes = adminRoutes();
    expect(routes.length).toBeGreaterThan(15);
    for (const { path, method } of routes) {
      const r = await call(jar, path, method === "GET" || method === "DELETE" ? { method } : { method, body: JSON.stringify({}) });
      expect(r.status, `${method} ${path}`).toBe(403);
    }
    const apply = await call(jar, "/api/admin/changes", { method: "POST", body: JSON.stringify({ action: "apply_batch", batchId: state.batchId }) });
    expect(apply.status).toBe(403);
    expect((await apply.json()).error).toBe("mfa_required");
    for (const p of ["/admin", "/settings"]) {
      const r = await call(jar, p);
      expect(r.status, p).toBe(307);
      expect(r.headers.get("location"), p).toContain("/mfa?next=");
    }
    const mfa = await call(jar, "/mfa?next=%2Fadmin&from=onboarding");
    const html = await mfa.text();
    expect(html).toContain("Add a second factor to apply your drafts and open the admin. It protects your cap table.");
    expect(html).toContain("Step 3 of 3: secure your account");
    // Other aal2-only surfaces: documents, agent tokens, exports, webhooks, recovery codes.
    expect((await call(jar, "/api/documents/00000000-0000-4000-8000-000000000000")).status).not.toBe(200);
    expect((await call(jar, "/api/mfa/recovery-codes", { method: "POST" })).status).toBe(403);
    // A stored document cannot be read through the import route without the second factor.
    const legacy = await call(jar, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "preview", documentId: "00000000-0000-4000-8000-000000000000" }) });
    expect(legacy.status).toBe(403);
  });

  it("another company's staging handle is a 404, both ways", async () => {
    const alice = await signIn(PEOPLE.alice.email, { mfa: true });
    const aliceJar = new Jar();
    for (const part of (await sessionCookie(alice, ACME)).split("; ")) {
      const i = part.indexOf("=");
      aliceJar.cookies.set(part.slice(0, i), part.slice(i + 1));
    }
    const up = await upload(aliceJar, CSV(`${RUN}-acme`), "acme-later.csv");
    expect(up.status).toBe(200);
    const acmeStaging = (await up.json()).staging;
    const theirs = await call(state.jar!, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "preview", staging: acmeStaging, fileName: "acme-later.csv", mapping: state.guess }) });
    expect(theirs.status).toBe(404);
    const ours = await call(aliceJar, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "preview", staging: state.staging, fileName: state.fileName, mapping: state.guess }) });
    expect(ours.status).toBe(404);
  });

  it("after a second factor (aal2) the owner applies the drafts and the grants are live", async () => {
    state.aal2 = await enrollTotp(state.jar!, RUN);
    const r = await call(state.aal2, "/api/admin/changes", { method: "POST", body: JSON.stringify({ action: "apply_batch", batchId: state.batchId }) });
    expect(r.status).toBe(200);
    expect((await r.json()).applied).toBe(2);
    const grants = await (await call(state.aal2, "/api/admin/allocations")).json();
    expect(grants.allocations).toHaveLength(2);
  });

  it("the same owner, now enrolled, at aal1 again: 403 on the onboarding import routes, /mfa first everywhere", async () => {
    const { jar, landed } = await signInByEmail(owner, "/dashboard");
    expect(landed).toBe("/mfa");
    expect((await upload(jar, CSV(`${RUN}-b`))).status).toBe(403);
    const imp = await call(jar, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "preview", staging: state.staging, fileName: state.fileName, mapping: state.guess }) });
    expect(imp.status).toBe(403);
    for (const p of ["/onboarding", "/onboarding/import", "/dashboard"]) {
      const r = await call(jar, p);
      expect(r.headers.get("location") ?? "", p).toContain("/mfa?next=");
    }
  });

  it("a not-enrolled admin of a company that already holds applied data gets 403 on the import routes", async () => {
    const admin = `later-admin-${RUN}@latertest.test`;
    const { jar } = await signInByEmail(admin, "/dashboard");
    const svc = serviceClient();
    const { data: u } = await svc.from("profiles").select("id").eq("email", admin).single();
    const { error } = await svc.from("company_members").insert({ company_id: state.companyId, user_id: u!.id, role: "admin", email: admin, status: "active", updated_by: "test", changed_via: "test" });
    expect(error).toBeNull();
    jar.cookies.set("oct_company", state.companyId!);
    const up = await upload(jar, CSV(`${RUN}-c`));
    expect(up.status).toBe(403);
    expect((await up.json()).error).toBe("mfa_required");
    expect((await call(jar, "/onboarding/import")).headers.get("location") ?? "").toContain("/mfa?next=");
  });
});

describe("Second factor later: who else is refused", () => {
  it("an owner WITH a factor at aal1 (Alice, Acme) gets 403 on the onboarding import routes", async () => {
    const alice = await signIn(PEOPLE.alice.email);
    const cookie = await sessionCookie(alice, ACME);
    const jar = new Jar();
    for (const part of cookie.split("; ")) jar.cookies.set(part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1));
    expect((await upload(jar, CSV(`${RUN}-d`))).status).toBe(403);
    expect((await call(jar, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "preview", staging: "x" }) })).status).toBe(403);
  });

  it("holders get 403 on the onboarding routes and every admin route", async () => {
    const bruno = await signIn(PEOPLE.bruno.email);
    const jar = new Jar();
    for (const part of (await sessionCookie(bruno, ACME)).split("; ")) jar.cookies.set(part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1));
    expect((await upload(jar, CSV(`${RUN}-e`))).status).toBe(403);
    expect((await call(jar, "/api/onboarding/import", { method: "POST", body: JSON.stringify({ action: "preview", staging: "x" }) })).status).toBe(403);
    for (const { path, method } of adminRoutes()) {
      const r = await call(jar, path, method === "GET" || method === "DELETE" ? { method } : { method, body: JSON.stringify({}) });
      expect(r.status, `${method} ${path}`).toBe(403);
    }
  });
});

describe("Onboarding funnel events", () => {
  it("records the steps of the run above, with no email and no figure", async () => {
    const { data: prof } = await serviceClient().from("profiles").select("id").eq("email", owner).single();
    const { data: ev } = await serviceClient().from("onboarding_events").select("step, ok, detail, company_id, user_agent").eq("user_id", prof!.id);
    const steps = new Set((ev ?? []).map((e) => e.step));
    for (const s of ["signed_in", "company_created", "onboarding_viewed", "upload_ok", "drafts_created", "mfa_page_viewed", "first_apply"]) expect(steps, s).toContain(s);
    expect(JSON.stringify(ev)).not.toContain("@");
    expect(JSON.stringify(ev)).not.toMatch(/\b1000\b|\b500\b/);
    const { data: funnel, error } = await serviceClient().from("onboarding_funnel").select("*").limit(50);
    expect(error).toBeNull();
    expect(funnel!.length).toBeGreaterThan(0);
  });

  it("POST /api/onboarding/event: session required, step allowlist, mfa_verified only at aal2", async () => {
    expect((await call(new Jar(), "/api/onboarding/event", { method: "POST", body: JSON.stringify({ step: "mfa_enroll_started" }) })).status).toBe(401);
    const { jar } = await signInByEmail(`later-ev-${RUN}@latertest.test`, "/onboarding");
    expect((await call(jar, "/api/onboarding/event", { method: "POST", body: JSON.stringify({ step: "first_apply" }) })).status).toBe(400);
    expect((await call(jar, "/api/onboarding/event", { method: "POST", body: JSON.stringify({ step: "mfa_enroll_error", factorType: "webauthn", detail: "NotAllowedError for me@x.test" }) })).status).toBe(204);
    expect((await call(jar, "/api/onboarding/event", { method: "POST", body: JSON.stringify({ step: "mfa_verified", factorType: "totp" }) })).status).toBe(204);
    const { data: prof } = await serviceClient().from("profiles").select("id").eq("email", `later-ev-${RUN}@latertest.test`).single();
    const { data: ev } = await serviceClient().from("onboarding_events").select("step, ok, detail").eq("user_id", prof!.id);
    expect(ev!.find((e) => e.step === "mfa_enroll_error")).toEqual({ step: "mfa_enroll_error", ok: false, detail: "webauthn: NotAllowedError for [email]" });
    expect(ev!.some((e) => e.step === "mfa_verified")).toBe(false);
  });

  it("anon and authenticated cannot read the events table or the funnel view", async () => {
    const bruno = await signIn(PEOPLE.bruno.email);
    for (const t of ["onboarding_events", "onboarding_funnel"]) {
      const { data } = await bruno.client.from(t).select("*").limit(5);
      expect(data ?? [], t).toHaveLength(0);
    }
  });
});
