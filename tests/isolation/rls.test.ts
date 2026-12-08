// Database-level isolation: Postgres RLS, table privileges and storage policies, hit directly
// through PostgREST / Storage with each persona's own session. The app server is not involved.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACME, GLOBEX, GRANTS, PEOPLE, anonClient, serviceClient, signIn } from "./helpers";

const BUCKET = "equity-documents";
const PDF = new TextEncoder().encode("%PDF-1.4\n% fictitious test file\n");

type Persona = "anon" | "acmeHolder" | "acmeAdmin" | "acmeAdminNoMfa" | "globexHolder" | "globexAdmin" | "zoeBoth";
const clients = {} as Record<Persona, SupabaseClient>;
const fixtures = {
  acmeLinkedDoc: "", // linked to Bruno's grant
  acmeUnlinkedDoc: "",
  globexLinkedDoc: "", // linked to Hélène's grant
  globexUnlinkedDoc: "",
  acmeImportDoc: "", // a whole cap-table import file, linked to Bruno's grant: admins only
  paths: {} as Record<string, string>,
  webhookEndpoints: {} as Record<string, string>,
};

async function makeDoc(company: string, title: string, linkGrant: string | null, folder: "grant_letters" | "import_source" = "grant_letters") {
  const svc = serviceClient();
  const path = `${company}/${folder}/${randomUUID()}/${title.replace(/\W+/g, "_")}.pdf`;
  const up = await svc.storage.from(BUCKET).upload(path, PDF, { contentType: "application/pdf" });
  if (up.error) throw up.error;
  const { data, error } = await svc
    .from("documents")
    .insert({
      company_id: company,
      folder,
      title,
      file_name: `${title}.pdf`,
      storage_path: path,
      mime_type: "application/pdf",
      size_bytes: PDF.byteLength,
      sha256: randomUUID().replace(/-/g, "").repeat(2),
      created_by: "test:isolation",
    })
    .select("id")
    .single();
  if (error) throw error;
  if (linkGrant) {
    const l = await svc.from("document_links").insert({ company_id: company, document_id: data.id, allocation_id: linkGrant, created_by: "test:isolation" });
    if (l.error) throw l.error;
  }
  fixtures.paths[data.id] = path;
  return data.id as string;
}

beforeAll(async () => {
  const svc = serviceClient();
  fixtures.acmeLinkedDoc = await makeDoc(ACME, "Acme grant letter Bruno", GRANTS.acmeBruno);
  fixtures.acmeUnlinkedDoc = await makeDoc(ACME, "Acme board minutes", null);
  fixtures.globexLinkedDoc = await makeDoc(GLOBEX, "Globex grant letter Helene", GRANTS.globexHelene);
  fixtures.globexUnlinkedDoc = await makeDoc(GLOBEX, "Globex board minutes", null);
  fixtures.acmeImportDoc = await makeDoc(ACME, "Acme cap table import", GRANTS.acmeBruno, "import_source");
  for (const company of [ACME, GLOBEX]) {
    await svc.from("pending_changes").insert({
      company_id: company, tool: "cancel_grant", args: {}, summary: "test draft", preview: {}, proposed_by: "agent:test",
    });
    await svc.from("agent_tokens").insert({
      company_id: company, name: `iso-${randomUUID().slice(0, 8)}`, token_hash: randomUUID().replace(/-/g, "").repeat(2), scopes: ["read"],
    });
    await svc.from("company_usage").upsert({ company_id: company, period: "2026-12-01", documents: 1, pages: 1 });
    // A webhook endpoint (service role only) and one delivery (company admins may read it).
    const ep = await svc
      .from("webhook_endpoints")
      .insert({ company_id: company, url: `https://hooks.${company.slice(0, 4)}.test/oct`, events: ["grant.created", "grant.updated"], secret_ciphertext: "iso-cipher", created_by: "test:isolation" })
      .select("id")
      .single();
    if (ep.error) throw ep.error;
    fixtures.webhookEndpoints[company] = ep.data.id;
    const dl = await svc.from("webhook_deliveries").insert({
      company_id: company, endpoint_id: ep.data.id, event_id: `evt_${randomUUID()}`, event_type: "grant.created", payload: { id: "evt_iso" },
    });
    if (dl.error) throw dl.error;
  }
  // Recovery codes (hashes only) for every persona's login: user sessions must never read them.
  for (const person of [PEOPLE.alice, PEOPLE.bruno, PEOPLE.helene, PEOPLE.gaston, PEOPLE.zoe]) {
    const r = await svc.rpc("mfa_replace_recovery_codes", { p_user: person.id, p_hashes: [randomUUID().replace(/-/g, "").repeat(2)] });
    if (r.error) throw r.error;
  }
  clients.anon = anonClient();
  clients.acmeHolder = (await signIn(PEOPLE.bruno.email)).client;
  clients.acmeAdmin = (await signIn(PEOPLE.alice.email, { mfa: true })).client;
  clients.acmeAdminNoMfa = (await signIn(PEOPLE.alice.email)).client;
  clients.globexHolder = (await signIn(PEOPLE.helene.email)).client;
  clients.globexAdmin = (await signIn(PEOPLE.gaston.email, { mfa: true })).client;
  clients.zoeBoth = (await signIn(PEOPLE.zoe.email)).client;
}, 60_000);

/** Companies whose rows a persona may see at all, per table. Empty = nothing. */
const ALL = (p: Persona) => ({ acmeAdmin: [ACME], globexAdmin: [GLOBEX] })[p as "acmeAdmin" | "globexAdmin"] ?? [];
const MEMBER_OF: Record<Persona, string[]> = {
  anon: [],
  acmeHolder: [ACME],
  acmeAdmin: [ACME],
  acmeAdminNoMfa: [ACME],
  globexHolder: [GLOBEX],
  globexAdmin: [GLOBEX],
  zoeBoth: [ACME, GLOBEX],
};
const SELF: Record<Persona, string | null> = {
  anon: null,
  acmeHolder: PEOPLE.bruno.id,
  acmeAdmin: PEOPLE.alice.id,
  acmeAdminNoMfa: PEOPLE.alice.id,
  globexHolder: PEOPLE.helene.id,
  globexAdmin: PEOPLE.gaston.id,
  zoeBoth: PEOPLE.zoe.id,
};
const PERSONAS = Object.keys(MEMBER_OF) as Persona[];
const OTHER = (p: Persona) => [ACME, GLOBEX].filter((c) => !MEMBER_OF[p].includes(c));

async function rows(p: Persona, table: string) {
  const { data, error } = await clients[p].from(table).select("*");
  return error ? [] : ((data ?? []) as Record<string, unknown>[]);
}

describe("RLS reads: nobody sees another company's rows", () => {
  const TENANT_TABLES = [
    "company_members", "allocations", "company_facts", "equity_audit_log", "documents",
    "document_links", "pending_changes", "agent_tokens", "company_usage", "company_secrets",
    "webhook_endpoints", "webhook_deliveries",
  ];
  for (const p of PERSONAS) {
    for (const t of TENANT_TABLES) {
      it(`${p} reads ${t}: no row of a company they do not belong to`, async () => {
        const r = await rows(p, t);
        for (const row of r) expect(MEMBER_OF[p]).toContain(row.company_id);
        expect(r.filter((row) => OTHER(p).includes(row.company_id as string))).toHaveLength(0);
      });
    }
    it(`${p} reads companies: only their own`, async () => {
      const r = await rows(p, "companies");
      expect(r.map((x) => x.id).sort()).toEqual([...MEMBER_OF[p]].sort());
    });
  }

  it("error monitoring (app_errors) is service-only: no persona and not anon can read it", async () => {
    for (const p of [...PERSONAS, "anon" as const]) expect(await rows(p, "app_errors")).toHaveLength(0);
  });

  it("anon sees nothing in any table", async () => {
    for (const t of ["companies", "company_members", "profiles", "allocations", "company_facts", "documents", "pending_changes"]) {
      expect(await rows("anon", t)).toHaveLength(0);
    }
  });

  for (const p of ["acmeHolder", "globexHolder", "zoeBoth", "acmeAdminNoMfa"] as Persona[]) {
    it(`${p} (holder rights) sees only their own grants, membership and profile; no colleague`, async () => {
      const self = SELF[p]!;
      for (const r of await rows(p, "allocations")) expect(r.user_id).toBe(self);
      for (const r of await rows(p, "company_members")) expect(r.user_id).toBe(self);
      for (const r of await rows(p, "profiles")) expect(r.id).toBe(self);
      expect(await rows(p, "equity_audit_log")).toHaveLength(0);
      expect(await rows(p, "pending_changes")).toHaveLength(0);
      expect(await rows(p, "company_usage")).toHaveLength(0);
      expect(await rows(p, "webhook_deliveries")).toHaveLength(0);
    });
  }

  it("a person in both companies sees exactly their own grant in each", async () => {
    const ids = (await rows("zoeBoth", "allocations")).map((r) => r.id).sort();
    expect(ids).toEqual([GRANTS.acmeZoe, GRANTS.globexZoe].sort());
  });

  for (const p of ["acmeAdmin", "globexAdmin"] as Persona[]) {
    it(`${p} sees all of their company and only their company's people`, async () => {
      const own = ALL(p)[0];
      const grants = await rows(p, "allocations");
      expect(grants.length).toBeGreaterThan(0);
      for (const g of grants) expect(g.company_id).toBe(own);
      const members = await rows(p, "company_members");
      const memberIds = new Set(members.map((m) => m.user_id));
      for (const pr of await rows(p, "profiles")) expect(memberIds.has(pr.id)).toBe(true);
      expect((await rows(p, "pending_changes")).length).toBeGreaterThan(0);
      expect(await rows(p, "agent_tokens")).toHaveLength(0); // token hashes: service role only
      expect(await rows(p, "company_secrets")).toHaveLength(0);
      expect(await rows(p, "webhook_endpoints")).toHaveLength(0); // encrypted signing secrets: service role only
      const deliveries = await rows(p, "webhook_deliveries");
      expect(deliveries.length).toBeGreaterThan(0);
      for (const d of deliveries) expect(d.company_id).toBe(own);
    });
  }

  it("an admin without MFA has no admin rights (aal1)", async () => {
    expect(await rows("acmeAdminNoMfa", "pending_changes")).toHaveLength(0);
    expect(await rows("acmeAdminNoMfa", "equity_audit_log")).toHaveLength(0);
    const { data } = await clients.acmeAdminNoMfa.rpc("is_company_admin", { company: ACME });
    expect(data).toBe(false);
  });

  it("is_company_admin / is_member answer false for the other company", async () => {
    expect((await clients.acmeAdmin.rpc("is_company_admin", { company: GLOBEX })).data).toBe(false);
    expect((await clients.acmeAdmin.rpc("is_member", { company: GLOBEX })).data).toBe(false);
    expect((await clients.globexAdmin.rpc("is_company_admin", { company: ACME })).data).toBe(false);
    expect((await clients.acmeAdmin.rpc("is_company_admin", { company: ACME })).data).toBe(true);
  });

  for (const p of PERSONAS) {
    it(`${p} cannot read any recovery code, not even their own`, async () => {
      expect(await rows(p, "mfa_recovery_codes")).toHaveLength(0);
    });
  }

  it("service-only functions refuse user sessions", async () => {
    for (const p of ["acmeAdmin", "globexHolder"] as Persona[]) {
      expect((await clients[p].rpc("mfa_replace_recovery_codes", { p_user: SELF[p], p_hashes: ["0".repeat(64)] })).error).not.toBeNull();
      expect((await clients[p].rpc("mfa_revoke_sessions", { p_user: PEOPLE.helene.id })).error).not.toBeNull();
      expect((await clients[p].rpc("rate_limit_hit", { p_bucket: "x", p_max: 1, p_window_seconds: 60 })).error).not.toBeNull();
      expect(
        (await clients[p].rpc("reserve_import_usage", { p_company: GLOBEX, p_documents: 1, p_pages: 1, p_max_documents: 9, p_max_pages: 9 })).error
      ).not.toBeNull();
      expect((await clients[p].rpc("webhook_due_companies", { p_limit: 10 })).error).not.toBeNull();
    }
  });
});

describe("RLS writes: user sessions cannot write any tenant table", () => {
  let grantsBefore: unknown = null;
  beforeAll(async () => {
    const { data } = await serviceClient().from("allocations").select("id, shares, updated_at").in("id", [GRANTS.globexHelene, GRANTS.acmeBruno]).order("id");
    grantsBefore = data;
    expect(data).toHaveLength(2);
  });
  const WRITES: [string, Record<string, unknown>][] = [
    ["allocations", { company_id: GLOBEX, user_id: PEOPLE.helene.id, grant_date: "2025-01-01", shares: 1, equity_type: "SO", strike_price: 1 }],
    ["company_facts", { company_id: GLOBEX, key: "share_price", value: 1, effective_date: "2025-01-01", created_by: "x" }],
    ["company_members", { company_id: GLOBEX, user_id: PEOPLE.alice.id, role: "owner", email: "alice@acme.test" }],
    ["companies", { name: "Evil", short_name: "Evil" }],
    ["pending_changes", { company_id: GLOBEX, tool: "x", args: {}, summary: "x", preview: {}, proposed_by: "x" }],
    ["agent_tokens", { company_id: GLOBEX, name: "evil", token_hash: "0".repeat(64) }],
    ["document_links", { company_id: GLOBEX, document_id: "00000000-0000-4000-8000-000000000000", profile_id: PEOPLE.helene.id, created_by: "x" }],
    ["profiles", { id: randomUUID(), email: "evil@x.test" }],
    ["mfa_recovery_codes", { user_id: PEOPLE.alice.id, code_hash: "0".repeat(64) }],
    ["webhook_endpoints", { company_id: GLOBEX, url: "https://evil.test", events: ["grant.created"], secret_ciphertext: "x", created_by: "x" }],
    ["webhook_deliveries", { company_id: GLOBEX, endpoint_id: "00000000-0000-4000-8000-000000000000", event_id: `evt_${randomUUID()}`, event_type: "grant.created", payload: {} }],
  ];
  for (const p of PERSONAS) {
    for (const [table, row] of WRITES) {
      it(`${p} cannot insert into ${table}`, async () => {
        const { error } = await clients[p].from(table).insert(row);
        expect(error).not.toBeNull();
      });
    }
    it(`${p} cannot update or delete grants of either company`, async () => {
      for (const id of [GRANTS.globexHelene, GRANTS.acmeBruno]) {
        const u = await clients[p].from("allocations").update({ shares: 999999 }).eq("id", id).select();
        expect(u.error !== null || (u.data ?? []).length === 0).toBe(true);
        const d = await clients[p].from("allocations").delete().eq("id", id).select();
        expect(d.error !== null || (d.data ?? []).length === 0).toBe(true);
      }
      const m = await clients[p].from("company_members").update({ role: "owner" }).eq("user_id", SELF[p] ?? PEOPLE.bruno.id).select();
      expect(m.error !== null || (m.data ?? []).length === 0).toBe(true);
      const own = SELF[p] ?? PEOPLE.alice.id;
      const c = await clients[p].from("mfa_recovery_codes").insert({ user_id: own, code_hash: "1".repeat(64) });
      expect(c.error).not.toBeNull();
      const cu = await clients[p].from("mfa_recovery_codes").update({ used_at: null }).eq("user_id", own).select();
      expect(cu.error !== null || (cu.data ?? []).length === 0).toBe(true);
      const cd = await clients[p].from("mfa_recovery_codes").delete().eq("user_id", own).select();
      expect(cd.error !== null || (cd.data ?? []).length === 0).toBe(true);
    });
  }
  it("the grants are untouched", async () => {
    const { data } = await serviceClient().from("allocations").select("id, shares, updated_at").in("id", [GRANTS.globexHelene, GRANTS.acmeBruno]).order("id");
    // shares is stored as text (plaintext seed values, or enc:v1 ciphertext after the backfill).
    expect(JSON.stringify(data)).toBe(JSON.stringify(grantsBefore));
  });
});

describe("Composite keys: a row can never point at another company's row", () => {
  const svc = () => serviceClient();
  it("an Acme link to a Globex grant is rejected", async () => {
    const { error } = await svc().from("document_links").insert({ company_id: ACME, document_id: fixtures.acmeUnlinkedDoc, allocation_id: GRANTS.globexHelene, created_by: "test" });
    expect(error?.message).toMatch(/foreign key/);
  });
  it("an Acme link to a Globex document is rejected", async () => {
    const { error } = await svc().from("document_links").insert({ company_id: ACME, document_id: fixtures.globexUnlinkedDoc, allocation_id: GRANTS.acmeBruno, created_by: "test" });
    expect(error?.message).toMatch(/foreign key/);
  });
  it("an Acme link to a Globex-only person is rejected", async () => {
    const { error } = await svc().from("document_links").insert({ company_id: ACME, document_id: fixtures.acmeUnlinkedDoc, profile_id: PEOPLE.helene.id, created_by: "test" });
    expect(error?.message).toMatch(/foreign key/);
  });
  it("an Acme grant for a Globex-only person is rejected", async () => {
    const { error } = await svc().from("allocations").insert({ company_id: ACME, user_id: PEOPLE.helene.id, grant_date: "2025-01-01", shares: 1, equity_type: "SO", strike_price: 1 });
    expect(error?.message).toMatch(/foreign key/);
  });
  it("an Acme grant resting on a Globex document is rejected", async () => {
    const { error } = await svc().from("allocations").update({ document_id: fixtures.globexUnlinkedDoc }).eq("id", GRANTS.acmeBruno);
    expect(error?.message).toMatch(/foreign key/);
  });
  it("an Acme webhook delivery pointing at a Globex endpoint is rejected", async () => {
    const { error } = await serviceClient().from("webhook_deliveries").insert({
      company_id: ACME, endpoint_id: fixtures.webhookEndpoints[GLOBEX], event_id: `evt_${randomUUID()}`, event_type: "grant.created", payload: {},
    });
    expect(error).not.toBeNull();
  });
  it("a write in one company queues webhook deliveries for that company's endpoints only", async () => {
    const svc = serviceClient();
    const before = await svc.from("webhook_deliveries").select("id", { count: "exact", head: true }).eq("company_id", GLOBEX);
    const { data: orig } = await svc.from("allocations").select("grant_reference").eq("id", GRANTS.acmeBruno).single();
    const up = await svc.from("allocations").update({ grant_reference: `iso-${randomUUID().slice(0, 6)}`, updated_by: "test:isolation" }).eq("id", GRANTS.acmeBruno).select("id");
    expect(up.error).toBeNull();
    await svc.from("allocations").update({ grant_reference: orig?.grant_reference ?? null, updated_by: "test:isolation" }).eq("id", GRANTS.acmeBruno);
    const { data: acme } = await svc.from("webhook_deliveries").select("payload").eq("company_id", ACME).eq("event_type", "grant.updated");
    expect((acme ?? []).length).toBeGreaterThan(0);
    for (const d of acme ?? []) expect((d.payload as { company_id: string }).company_id).toBe(ACME);
    const after = await svc.from("webhook_deliveries").select("id", { count: "exact", head: true }).eq("company_id", GLOBEX);
    expect(after.count).toBe(before.count);
  });
  it("company_id never changes", async () => {
    const { error } = await svc().from("allocations").update({ company_id: GLOBEX }).eq("id", GRANTS.acmeBruno);
    expect(error).not.toBeNull();
  });
  it("a document outside its company prefix is rejected", async () => {
    const { error } = await svc().from("documents").insert({
      company_id: ACME, folder: "other", title: "x", file_name: "x.pdf", storage_path: `${GLOBEX}/other/x.pdf`,
      mime_type: "application/pdf", size_bytes: 1, sha256: "a".repeat(64), created_by: "test",
    });
    expect(error?.message).toMatch(/company id/);
  });
});

describe("Documents and storage", () => {
  const canRead = async (p: Persona, docId: string) => {
    const { data } = await clients[p].from("documents").select("id").eq("id", docId);
    return (data ?? []).length === 1;
  };
  const canDownload = async (p: Persona, docId: string) => {
    const { data, error } = await clients[p].storage.from(BUCKET).download(fixtures.paths[docId]);
    return !error && !!data;
  };

  const MATRIX: [Persona, keyof typeof fixtures, boolean][] = [
    ["acmeHolder", "acmeLinkedDoc", true],
    ["acmeHolder", "acmeUnlinkedDoc", false],
    ["acmeHolder", "globexLinkedDoc", false],
    ["acmeHolder", "globexUnlinkedDoc", false],
    ["acmeAdmin", "acmeLinkedDoc", true],
    ["acmeAdmin", "acmeUnlinkedDoc", true],
    ["acmeAdmin", "globexLinkedDoc", false],
    ["acmeAdmin", "globexUnlinkedDoc", false],
    ["acmeAdminNoMfa", "acmeUnlinkedDoc", false],
    ["globexHolder", "globexLinkedDoc", true],
    ["globexHolder", "globexUnlinkedDoc", false],
    ["globexHolder", "acmeLinkedDoc", false],
    ["globexAdmin", "globexUnlinkedDoc", true],
    ["globexAdmin", "acmeLinkedDoc", false],
    ["globexAdmin", "acmeUnlinkedDoc", false],
    ["zoeBoth", "acmeLinkedDoc", false],
    ["zoeBoth", "globexLinkedDoc", false],
    ["anon", "acmeLinkedDoc", false],
    ["anon", "globexLinkedDoc", false],
    // An import file is the whole cap table: linking it to a grant never shows it to the holder.
    ["acmeHolder", "acmeImportDoc", false],
    ["acmeAdmin", "acmeImportDoc", true],
    ["globexAdmin", "acmeImportDoc", false],
  ];
  for (const [p, doc, allowed] of MATRIX) {
    it(`${p} ${allowed ? "can" : "cannot"} read and download ${doc}`, async () => {
      const id = fixtures[doc] as string;
      expect(await canRead(p, id)).toBe(allowed);
      expect(await canDownload(p, id)).toBe(allowed);
    });
  }

  it("an archived document is hidden from its holder, still readable by admins, never deleted", async () => {
    const id = await makeDoc(ACME, "Acme archived letter Bruno", GRANTS.acmeBruno);
    expect(await canRead("acmeHolder", id)).toBe(true);
    const svc = serviceClient();
    const { error } = await svc
      .from("documents")
      .update({ archived_at: new Date().toISOString(), archived_by: "test:isolation", changed_via: "test" })
      .eq("id", id);
    expect(error).toBeNull();
    expect(await canRead("acmeHolder", id)).toBe(false);
    expect(await canDownload("acmeHolder", id)).toBe(false);
    expect(await canRead("acmeAdmin", id)).toBe(true);
    expect((await svc.from("documents").delete().eq("id", id)).error).not.toBeNull();
    // Archiving does not open other columns: documents stay immutable.
    expect((await svc.from("documents").update({ title: "renamed" }).eq("id", id)).error).not.toBeNull();
  });

  it("a colleague in the same company cannot open another holder's document", async () => {
    const chloe = (await signIn(PEOPLE.chloe.email)).client;
    expect((await chloe.from("documents").select("id").eq("id", fixtures.acmeLinkedDoc)).data).toHaveLength(0);
    expect((await chloe.storage.from(BUCKET).download(fixtures.paths[fixtures.acmeLinkedDoc])).error).not.toBeNull();
  });

  for (const p of PERSONAS) {
    it(`${p}: listing, guessing and uploading in the other company's prefix fails`, async () => {
      for (const company of OTHER(p)) {
        const list = await clients[p].storage.from(BUCKET).list(`${company}/grant_letters`);
        expect(list.data ?? []).toHaveLength(0);
        const guess = await clients[p].storage.from(BUCKET).download(`${company}/grant_letters/${randomUUID()}/x.pdf`);
        expect(guess.error).not.toBeNull();
        const up = await clients[p].storage.from(BUCKET).upload(`${company}/grant_letters/${randomUUID()}/evil.pdf`, PDF, { contentType: "application/pdf" });
        expect(up.error).not.toBeNull();
        const signed = await clients[p].storage.from(BUCKET).createSignedUrl(fixtures.paths[company === ACME ? fixtures.acmeUnlinkedDoc : fixtures.globexUnlinkedDoc], 60);
        expect(signed.error).not.toBeNull();
      }
      // Even in their own prefix, user sessions cannot upload: only the server issues upload URLs.
      for (const company of MEMBER_OF[p]) {
        const up = await clients[p].storage.from(BUCKET).upload(`${company}/other/${randomUUID()}/x.pdf`, PDF, { contentType: "application/pdf" });
        expect(up.error).not.toBeNull();
      }
    });
  }
});
