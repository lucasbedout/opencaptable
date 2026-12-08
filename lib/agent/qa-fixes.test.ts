import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbAllocation } from "@/lib/database.types";
import type { AgentIdentity } from "./auth";

// QA fixes on the agent tools (bugs 6, 20, 21, 22, 34, 35, 36). The database and storage are an
// in-memory recorder: every query is logged with its table, method and arguments, so a test can
// check what was (and was not) sent.

type Op = { method: string; args: unknown[] };
type Call = { table: string; ops: Op[]; terminal: string };
type Result = { data: unknown; error: unknown; count?: number };

const { state } = vi.hoisted(() => ({
  state: {
    calls: [] as Call[],
    uploads: [] as { bucket: string; path: string; size: number }[],
    downloads: new Map<string, Uint8Array>(),
    respond: (() => ({ data: null, error: null })) as (c: Call) => Result,
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const call: Call = { table, ops: [], terminal: "await" };
      const chain: Record<string, unknown> = {};
      const record =
        (method: string) =>
        (...args: unknown[]) => {
          call.ops.push({ method, args });
          return chain;
        };
      for (const m of ["select", "insert", "update", "upsert", "delete", "eq", "neq", "is", "in", "lt", "gt", "or", "ilike", "order", "limit"])
        chain[m] = record(m);
      const finish = (terminal: string) => {
        call.terminal = terminal;
        state.calls.push(call);
        return Promise.resolve(state.respond(call));
      };
      chain.maybeSingle = () => finish("maybeSingle");
      chain.single = () => finish("single");
      chain.then = (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) => finish("await").then(resolve, reject);
      return chain;
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, body: Uint8Array) => {
          state.uploads.push({ bucket, path, size: body.byteLength });
          state.downloads.set(path, body);
          return { data: { path }, error: null };
        },
        download: async (path: string) => {
          const b = state.downloads.get(path);
          return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "Object not found" } };
        },
      }),
    },
    rpc: async () => ({ data: true, error: null }),
  }),
}));

vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return { getCompanyFacts: async () => defaultCompanyFacts() };
});

import { TOOLS, WRITE_MODE_NOTE, yearlyPctForNewLength, draftAuditEntry, findTool, matchesDocumentText, mergeAuditEntries, runInTenant, runTool, sameFieldValue, unchangedFields } from "./tools";
import { previewTool } from "./approvals";
import { tokenAuditRow } from "./token-audit";
import { describeChange as describeActivity } from "@/lib/activity";

const COMPANY_ID = "00000000-0000-4000-8000-0000000000c1";
const GRANT_ID = "00000000-0000-4000-8000-000000000011";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n").toString("base64");

function agent(mode: "approval" | "live" = "approval"): AgentIdentity {
  return { id: "token-1", companyId: COMPANY_ID, name: "qa-bot", scopes: ["read", "write"], mode, actor: "agent:qa-bot", via: "mcp:QA", clientName: "QA" };
}

function grant(overrides: Partial<DbAllocation> = {}): DbAllocation {
  return {
    id: GRANT_ID,
    company_id: COMPANY_ID,
    user_id: "00000000-0000-4000-8000-000000000012",
    grant_date: "2024-01-01",
    vesting_start_date: "2024-01-01",
    signature_date: null,
    shares: 10000,
    equity_type: "BSPCE",
    strike_price: 1,
    subscription_price: 0,
    status: "signed",
    grant_reference: "BSPCE 2024-1",
    cliff_months: null,
    vesting_months: null,
    vesting_yearly_pct: null,
    termination_date: null,
    cancelled_at: null,
    source_document: "grant letter",
    change_reason: null,
    verified_at: "2024-01-02T00:00:00Z",
    updated_by: null,
    created_at: "2024-01-02T00:00:00Z",
    updated_at: "2024-01-02T00:00:00Z",
    approved_by: null,
    changed_via: null,
    document_id: null,
    exercised_shares: 0,
    exercise_date: null,
    exercise_price: null,
    lapsed_shares: 0,
    lapsed_date: null,
    pending_exercise_shares: 0,
    pending_exercise_date: null,
    pending_exercise_note: null,
    ...overrides,
  } as DbAllocation;
}

const inserts = (table: string) =>
  state.calls.filter((c) => c.table === table && c.ops.some((o) => o.method === "insert")).map((c) => c.ops.find((o) => o.method === "insert")!.args[0] as Record<string, unknown>);

beforeEach(() => {
  state.calls = [];
  state.uploads = [];
  state.downloads = new Map();
  state.respond = () => ({ data: null, error: null });
});

// ---------------------------------------------------------------------------
describe("bug 6: attach_document", () => {
  it("in approval mode drafts the upload: sanitized name, id-based path, no documents row", async () => {
    let inserted: Record<string, unknown> | null = null;
    state.respond = (c) => {
      if (c.table === "pending_changes" && c.ops.some((o) => o.method === "insert")) {
        inserted = c.ops.find((o) => o.method === "insert")!.args[0] as Record<string, unknown>;
        return { data: { id: "change-1", summary: inserted.summary, expires_at: "2026-12-14T00:00:00Z" }, error: null };
      }
      if (c.table === "pending_changes" && c.ops.some((o) => o.method === "select")) return { data: null, error: null, count: 0 };
      return { data: null, error: null };
    };
    const out = (await runTool(
      "attach_document",
      { file_name: "../../etc/passwd.pdf", content_base64: PDF, folder: "grant_letters", reason: "QA" },
      { agent: agent("approval") }
    )) as Record<string, unknown>;

    expect(out.status).toBe("pending_approval");
    expect(typeof out.document_id).toBe("string");
    // Bytes staged under the company, path built from the document id only.
    expect(state.uploads).toHaveLength(1);
    expect(state.uploads[0].path).toBe(`${COMPANY_ID}/grant_letters/${out.document_id}.pdf`);
    expect(state.uploads[0].path).not.toMatch(/passwd|\.\./);
    // No documents row and no link until an admin applies the draft.
    expect(inserts("documents")).toHaveLength(0);
    expect(inserts("document_links")).toHaveLength(0);
    // The draft holds the clean name and no file content.
    const args = inserted!.args as Record<string, unknown>;
    expect(inserted!.tool).toBe("attach_document");
    expect(args.file_name).toBe("passwd.pdf");
    expect(args.content_base64).toBeUndefined();
    expect(args.staged_path).toBe(state.uploads[0].path);
    // The FK column stays empty: the document does not exist yet.
    expect(inserted!.document_id).toBeNull();
  });

  it("applying the draft registers the staged file with the promised id and clean name", async () => {
    const id = "00000000-0000-4000-8000-0000000000d1";
    const path = `${COMPANY_ID}/grant_letters/${id}.pdf`;
    const bytes = new Uint8Array(Buffer.from(PDF, "base64"));
    state.downloads.set(path, bytes);
    const { sha256Hex } = await import("@/lib/documents.server");
    state.respond = (c) => {
      if (c.table === "documents" && c.ops.some((o) => o.method === "insert"))
        return { data: { ...(c.ops.find((o) => o.method === "insert")!.args[0] as object) }, error: null };
      return { data: null, error: null };
    };
    const staged = { document_id: id, file_name: "passwd.pdf", folder: "grant_letters", reason: "QA", staged_path: path, sha256: sha256Hex(bytes), size_bytes: bytes.byteLength };
    const ctx = { agent: { ...agent("live"), id: "pending-change" }, applyingChangeId: "change-1", approvedBy: "admin:a@acme.test" };
    await runInTenant(COMPANY_ID, () => findTool("attach_document")!.handler(staged, ctx));
    const [doc] = inserts("documents");
    expect(doc).toMatchObject({ id, file_name: "passwd.pdf", storage_path: path, company_id: COMPANY_ID });
  });

  it("refuses a staged file whose bytes changed", async () => {
    const id = "00000000-0000-4000-8000-0000000000d2";
    const path = `${COMPANY_ID}/grant_letters/${id}.pdf`;
    state.downloads.set(path, new Uint8Array(Buffer.from(PDF, "base64")));
    const staged = { document_id: id, file_name: "a.pdf", folder: "grant_letters", reason: "QA", staged_path: path, sha256: "0".repeat(64) };
    const ctx = { agent: agent("live"), applyingChangeId: "change-1", approvedBy: "admin:a@acme.test" };
    await expect(runInTenant(COMPANY_ID, () => findTool("attach_document")!.handler(staged, ctx))).rejects.toMatchObject({ code: "conflict" });
    expect(inserts("documents")).toHaveLength(0);
  });

  it("an agent cannot pass staged_path itself", async () => {
    await expect(
      runTool("attach_document", { file_name: "a.pdf", content_base64: PDF, folder: "other", reason: "x", staged_path: "x" }, { agent: agent("live") })
    ).rejects.toThrow(/Unknown argument/);
  });

  it("in live mode stores the file under an id-based path with the clean name", async () => {
    state.respond = (c) =>
      c.table === "documents" && c.ops.some((o) => o.method === "insert")
        ? { data: { ...(c.ops.find((o) => o.method === "insert")!.args[0] as object), id: "doc-1" }, error: null }
        : { data: null, error: null };
    await runTool("attach_document", { file_name: "../../etc/passwd.pdf", content_base64: PDF, folder: "other", reason: "x" }, { agent: agent("live") });
    expect(state.uploads[0].path).toMatch(new RegExp(`^${COMPANY_ID}/other/[0-9a-f-]{36}\\.pdf$`));
    expect(inserts("documents")[0].file_name).toBe("passwd.pdf");
  });
});

// ---------------------------------------------------------------------------
describe("bug 21: update_grant no-op", () => {
  it("refuses an update that changes nothing, and drafts nothing", async () => {
    state.respond = (c) => (c.table === "allocations" ? { data: grant(), error: null } : { data: null, error: null });
    await expect(
      previewTool("update_grant", { grant_id: GRANT_ID, changes: { shares: 10000 }, source_document: "letter v2", reason: "QA" }, { agent: agent() })
    ).rejects.toMatchObject({ code: "invalid_input", message: "No change: shares is already 10000." });
    await expect(
      runTool("update_grant", { grant_id: GRANT_ID, changes: { shares: 10000 }, source_document: "letter v2", reason: "QA" }, { agent: agent() })
    ).rejects.toThrow(/No change/);
    expect(inserts("pending_changes")).toHaveLength(0);
  });

  it("keeps only the fields that really change", async () => {
    state.respond = (c) => (c.table === "allocations" ? { data: grant(), error: null } : { data: { full_name: "Casey" }, error: null });
    const p = await previewTool(
      "update_grant",
      { grant_id: GRANT_ID, changes: { shares: 10000, strike_price: 2 }, source_document: "letter v2", reason: "QA" },
      { agent: agent() }
    );
    expect(p.after).toEqual({ strike_price: 2 });
    expect(p.summary).toMatch(/strike_price$/);
  });

  it("compares values the way the database returns them", () => {
    expect(sameFieldValue("1.50", 1.5)).toBe(true);
    expect(sameFieldValue(null, undefined)).toBe(true);
    expect(sameFieldValue(null, [])).toBe(false);
    expect(sameFieldValue(["10", "20"], [10, 20])).toBe(true);
    expect(sameFieldValue("2024-01-01", "2024-01-02")).toBe(false);
    expect(unchangedFields({ shares: 10000, status: "signed" }, { shares: 10000, status: "promised" })).toEqual(["shares"]);
  });
});

// ---------------------------------------------------------------------------
describe("bug 22: search_documents with SQL-like text", () => {
  it("never sends the query text to the database and returns a clean result", async () => {
    const docs = [
      { id: "d1", title: "Grant letter Élodie", file_name: "lettre.pdf", created_at: "2026-01-01" },
      { id: "d2", title: "Statuts", file_name: "statuts.pdf", created_at: "2026-01-01" },
    ];
    state.respond = (c) => (c.table === "documents" ? { data: docs, error: null } : { data: null, error: null });
    const out = await runTool("search_documents", { query: "' OR 1=1 --" }, { agent: agent() });
    expect(out).toEqual([]);
    const sent = JSON.stringify(state.calls.flatMap((c) => c.ops.map((o) => o.args)));
    expect(sent).not.toMatch(/OR 1=1/);
    expect(state.calls.some((c) => c.ops.some((o) => o.method === "or" || o.method === "ilike"))).toBe(false);
    const found = (await runTool("search_documents", { query: "elodie" }, { agent: agent() })) as { id: string }[];
    expect(found.map((d) => d.id)).toEqual(["d1"]);
  });

  it("turns an upstream HTML block page into a JSON tool error", async () => {
    state.respond = () => ({ data: null, error: { message: "<!DOCTYPE html><title>Attention Required! | Cloudflare</title>Sorry, you have been blocked" } });
    const err = (await runTool("search_documents", { query: "x" }, { agent: agent() }).catch((e) => e)) as { code: string; message: string };
    expect(err.code).toBe("invalid_input");
    expect(err.message).not.toMatch(/</);
  });

  it("matches title or file name, case and accents ignored", () => {
    expect(matchesDocumentText({ title: "PV AGE", file_name: "pv.pdf" }, "age")).toBe(true);
    expect(matchesDocumentText({ title: "Élodie", file_name: "x.pdf" }, "elo")).toBe(true);
    expect(matchesDocumentText({ title: "a", file_name: "b" }, "' OR 1=1 --")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("bug 20: audit log", () => {
  it("get_audit_log includes drafts with status, proposer, client and decider", async () => {
    state.respond = (c) => {
      if (c.table === "equity_audit_log")
        return { data: [{ id: 1, created_at: "2026-12-01T10:00:00Z", actor: "admin:a", action: "INSERT", entity: "allocations" }], error: null };
      if (c.table === "pending_changes")
        return {
          data: [
            { id: "c1", tool: "update_grant", summary: "Update x", status: "pending", target_entity: "allocations", target_id: GRANT_ID, proposed_by: "agent:qa-bot", proposed_via: "mcp:QA", created_at: "2026-12-02T10:00:00Z", decided_by: null, decided_at: null, decision_note: null, source_document: "s", document_id: null, reason: "r" },
            { id: "c2", tool: "create_grant", summary: "Grant y", status: "rejected", target_entity: "allocations", target_id: null, proposed_by: "agent:qa-bot", proposed_via: "mcp:QA", created_at: "2026-11-30T10:00:00Z", decided_by: "admin:a", decided_at: "2026-11-30T11:00:00Z", decision_note: "no", source_document: "s", document_id: null, reason: "r" },
          ],
          error: null,
        };
      return { data: null, error: null };
    };
    const out = (await runTool("get_audit_log", {}, { agent: agent() })) as Record<string, unknown>[];
    expect(out.map((e) => e.kind)).toEqual(["draft", "write", "draft"]);
    expect(out[0]).toMatchObject({ change_id: "c1", status: "pending", actor: "agent:qa-bot", via: "mcp:QA", action: "PROPOSE" });
    expect(out[2]).toMatchObject({ status: "rejected", decided_by: "admin:a", decision_note: "no" });
    const writesOnly = (await runTool("get_audit_log", { include_drafts: false }, { agent: agent() })) as Record<string, unknown>[];
    expect(writesOnly.map((e) => e.kind)).toEqual(["write"]);
  });

  it("merges newest first and caps at the limit", () => {
    const w = [{ created_at: "2026-01-02T00:00:00Z", n: 1 }];
    const d = [draftAuditEntry({ id: "c", tool: "t", summary: "s", status: "applied", target_entity: null, target_id: null, proposed_by: "agent:x", proposed_via: "api", created_at: "2026-01-03T00:00:00Z", decided_by: "admin:y", decided_at: "2026-01-03T01:00:00Z", decision_note: null, source_document: null, document_id: null, reason: null })];
    const merged = mergeAuditEntries(w, d, 1);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ kind: "draft", status: "applied", decided_by: "admin:y" });
  });

  it("token events never log the hash and read as sentences", () => {
    const created = tokenAuditRow({ kind: "created", tokenId: "t1", name: "legal-bot", scopes: ["read", "write"], mode: "approval" }, "admin:o@acme.test", "admin-ui");
    expect(JSON.stringify(created)).not.toMatch(/hash/);
    expect(created).toMatchObject({ entity: "agent_tokens", entity_id: "t1", action: "INSERT", actor: "admin:o@acme.test" });
    const mode = tokenAuditRow({ kind: "mode", tokenId: "t1", name: "legal-bot", from: "approval", to: "live" }, "admin:o", "admin-ui");
    const revoked = tokenAuditRow({ kind: "revoked", tokenId: "t1", name: "legal-bot" }, "admin:o", "admin-ui");
    const entry = (r: typeof created) => ({ id: 1, created_at: "", approved_by: null, ...r });
    expect(describeActivity(entry(created), {})).toBe("created the agent token legal-bot");
    expect(describeActivity(entry(mode), {})).toBe("set the agent token legal-bot to live mode");
    expect(describeActivity(entry(revoked), {})).toBe("revoked the agent token legal-bot");
  });
});

// ---------------------------------------------------------------------------
describe("bugs 34, 35, 36: tool descriptions, schemas, docs", () => {
  const props = (t: (typeof TOOLS)[number]) => Object.keys((t.inputSchema.properties as Record<string, unknown>) ?? {});
  const required = (t: (typeof TOOLS)[number]) => (t.inputSchema.required as string[] | undefined) ?? [];

  it("every required argument is a declared property", () => {
    for (const t of TOOLS) for (const r of required(t)) expect(props(t), `${t.name}.${r}`).toContain(r);
  });

  it("no tool requires source_document when document_id is accepted instead", () => {
    for (const t of TOOLS) {
      if (props(t).includes("document_id") && props(t).includes("source_document")) expect(required(t), t.name).not.toContain("source_document");
    }
  });

  it("update_grant accepts null where the handler does", () => {
    const changes = (findTool("update_grant")!.inputSchema.properties as Record<string, { properties: Record<string, { type: unknown }> }>).changes.properties;
    for (const k of ["signature_date", "grant_reference", "cliff_months", "vesting_months", "vesting_yearly_pct", "termination_date"])
      expect(changes[k].type, k).toContain("null");
  });

  it("every write tool says what approval and live mode do; none claims to go live immediately", () => {
    for (const t of TOOLS) {
      expect(t.description, t.name).not.toMatch(/goes live immediately|applies directly/i);
      if (t.scope !== "write") continue;
      if (["import_grant", "import_cap_table"].includes(t.name)) expect(t.description, t.name).toMatch(/always|every row becomes a draft/i);
      else if (t.name === "attach_document") expect(t.description).toMatch(/approval mode/i);
      else expect(t.description, t.name).toContain(WRITE_MODE_NOTE);
    }
  });

  it("docs/agents-mcp.md lists every tool and the right count", () => {
    const doc = readFileSync(new URL("../../docs/agents-mcp.md", import.meta.url), "utf8");
    expect(doc).toContain(`### Tools (${TOOLS.length})`);
    for (const t of TOOLS) expect(doc, t.name).toContain(`| \`${t.name}\` | ${t.scope} |`);
    const counts = [...doc.matchAll(/\b(\d+) tools\b/g)].map((m) => Number(m[1]));
    for (const n of counts) expect(n).toBe(TOOLS.length);
  });
});

// ---------------------------------------------------------------------------
describe("coordinator follow-ups: strike tier warning, vesting length change", () => {
  it("update_grant to 24 months drops 4-year yearly percentages instead of failing", async () => {
    state.respond = (c) =>
      c.table === "allocations" ? { data: grant({ vesting_months: 48, vesting_yearly_pct: [10, 20, 30, 40] }), error: null } : { data: { full_name: "Casey" }, error: null };
    const p = await previewTool(
      "update_grant",
      { grant_id: GRANT_ID, changes: { vesting_months: 24 }, source_document: "amendment", reason: "QA" },
      { agent: agent() }
    );
    expect((p.after as Record<string, unknown>).vesting_months).toBe(24);
    expect((p.after as Record<string, unknown>).vesting_yearly_pct).not.toEqual([10, 20, 30, 40]);
  });

  it("keeps yearly percentages that still fit, clears or linearizes the rest", () => {
    const d = { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] };
    const cur = { cliff_months: null, vesting_months: 48, vesting_yearly_pct: [25, 25, 25, 25] };
    expect(yearlyPctForNewLength(cur, { vesting_months: 48 }, d)).toBeUndefined();
    expect(yearlyPctForNewLength({ ...cur, vesting_yearly_pct: [] }, { vesting_months: 24 }, d)).toBeUndefined();
    // Company default is 4 yearly entries: does not fit 24 months either, so linear.
    expect(yearlyPctForNewLength(cur, { vesting_months: 24 }, d)).toEqual([]);
    // Company default linear: the kept 4 entries are cleared to the default.
    expect(yearlyPctForNewLength(cur, { vesting_months: 24 }, { ...d, yearlyPercentages: [] })).toBeNull();
  });

  it("create_grant does not warn about a strike tier when none is recorded", async () => {
    state.respond = (c) =>
      c.table === "company_members"
        ? { data: { user_id: "00000000-0000-4000-8000-000000000012", id: "m1", email: "casey@acme.test", full_name: "Casey" }, error: null }
        : c.table === "allocations"
          ? { data: [], error: null }
          : { data: null, error: null };
    const p = await previewTool(
      "create_grant",
      { email: "casey@acme.test", shares: 100, equity_type: "BSPCE", grant_date: "2025-01-01", strike_price: 0.5, vesting_template: "standard_4y_1y_cliff", source_document: "letter", reason: "QA" },
      { agent: agent() }
    );
    expect(p.warnings ?? []).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe("QA round 2: strike 0 is a missing strike (#19 / #43)", () => {
  const holderResponse = (c: Call): Result =>
    c.table === "company_members"
      ? { data: { user_id: "00000000-0000-4000-8000-000000000012", id: "m1", email: "casey@acme.test", full_name: "Casey" }, error: null }
      : c.table === "allocations"
        ? { data: [], error: null }
        : { data: null, error: null };

  it("create_grant refuses strike_price 0 without tiers", async () => {
    state.respond = holderResponse;
    await expect(
      previewTool(
        "create_grant",
        { email: "casey@acme.test", shares: 100, equity_type: "BSPCE", grant_date: "2025-01-01", strike_price: 0, source_document: "letter", reason: "QA" },
        { agent: agent() }
      )
    ).rejects.toThrow(/Strike price required/);
    expect(inserts("pending_changes")).toHaveLength(0);
  });

  it("update_grant refuses a strike_price of 0", async () => {
    state.respond = (c) => (c.table === "allocations" ? { data: grant(), error: null } : { data: null, error: null });
    await expect(
      previewTool("update_grant", { grant_id: GRANT_ID, changes: { strike_price: 0 }, source_document: "letter v2", reason: "QA" }, { agent: agent() })
    ).rejects.toThrow(/Strike price required/);
  });

  it("get_cap_table names the missing company facts instead of 'neutral defaults' (#40)", async () => {
    state.respond = (c) => (c.table === "allocations" || c.table === "company_members" ? { data: [], error: null } : { data: null, error: null });
    const out = (await runTool("get_cap_table", {}, { agent: agent() })) as { warnings: string[] };
    const w = out.warnings.join("\n");
    expect(w).not.toMatch(/neutral/i);
    expect(w).toMatch(/Not recorded yet: share_price, fmv_per_share, valuation, fully_diluted_shares/);
    expect(w).toMatch(/set_company_fact/);
  });

  it("link_document summary names the grant, never its id (#30)", async () => {
    state.respond = (c) => {
      if (c.table === "documents") return { data: { id: "00000000-0000-4000-8000-0000000000d1", title: "Grant letter", file_name: "g.pdf", superseded_at: null }, error: null };
      if (c.table === "allocations") return { data: grant(), error: null };
      if (c.table === "company_members") return { data: { full_name: "Casey", email: "casey@acme.test" }, error: null };
      return { data: null, error: null, count: 0 };
    };
    const p = await previewTool(
      "link_document",
      { document_id: "00000000-0000-4000-8000-0000000000d1", grant_id: GRANT_ID, reason: "QA" },
      { agent: agent() }
    ).catch((e) => e);
    const summary = String((p as { summary?: string }).summary ?? (p as Error).message);
    expect(summary).toMatch(/^Link "Grant letter" to grant Casey · BSPCE · 10,000 shares/);
    expect(summary).not.toContain(GRANT_ID);
  });

  const ACCOUNT_ID = "00000000-0000-4000-8000-0000000000a7";
  const DOC_ID = "00000000-0000-4000-8000-0000000000d1";

  it("link_document takes a shareholder account by number and drafts the link like any other", async () => {
    state.respond = (c) => {
      if (c.table === "documents") return { data: { id: DOC_ID, title: "Subscription form", file_name: "s.pdf", superseded_at: null }, error: null };
      if (c.table === "shareholder_accounts") return { data: { id: ACCOUNT_ID, account_number: 7, display_name: "Fictive Holding SAS" }, error: null };
      return { data: null, error: null, count: 0 };
    };
    const p = (await previewTool("link_document", { document_id: DOC_ID, account_number: 7, reason: "QA" }, { agent: agent() })) as {
      summary: string;
      entity: string;
      after: unknown;
    };
    expect(p.summary).toBe('Link "Subscription form" to shareholder account 7 (Fictive Holding SAS)');
    expect(p.entity).toBe("document_links");
    expect(p.after).toEqual({ document_id: DOC_ID, shareholder_account_id: ACCOUNT_ID });
    const lookup = state.calls.find((c) => c.table === "shareholder_accounts")!;
    expect(lookup.ops).toContainEqual({ method: "eq", args: ["account_number", 7] });
  });

  it("link_document refuses an unknown account number and two targets at once", async () => {
    state.respond = (c) => {
      if (c.table === "documents") return { data: { id: DOC_ID, title: "Subscription form", file_name: "s.pdf", superseded_at: null }, error: null };
      return { data: null, error: null };
    };
    const missing = (await runTool("link_document", { document_id: DOC_ID, account_number: 99, reason: "QA" }, { agent: agent("live") }).catch((e) => e)) as { code: string };
    expect(missing.code).toBe("not_found");
    const two = (await runTool("link_document", { document_id: DOC_ID, account_number: 7, grant_id: GRANT_ID, reason: "QA" }, { agent: agent("live") }).catch((e) => e)) as { message: string };
    expect(two.message).toMatch(/exactly one of grant_id, holder_email, company_fact_id, account_number/);
    expect(state.calls.some((c) => c.table === "document_links" && c.ops.some((o) => o.method === "insert"))).toBe(false);
  });

  it("search_documents by account_number reads the account's links, own document and evidence", async () => {
    state.respond = (c) => {
      if (c.table === "shareholder_accounts" && c.terminal === "maybeSingle" && c.ops.some((o) => o.method === "eq" && o.args[0] === "account_number"))
        return { data: { id: ACCOUNT_ID, account_number: 7, display_name: "Fictive Holding SAS" }, error: null };
      if (c.table === "shareholder_accounts") return { data: { document_id: "doc-own" }, error: null };
      if (c.table === "document_links") return { data: [{ document_id: "doc-link" }], error: null };
      if (c.table === "register_evidence") return { data: [{ document_id: "doc-ev" }], error: null };
      if (c.table === "documents") return { data: [], error: null };
      return { data: null, error: null };
    };
    await runTool("search_documents", { account_number: 7 }, { agent: agent() });
    const docs = state.calls.find((c) => c.table === "documents")!;
    const inIds = docs.ops.find((o) => o.method === "in")!;
    expect(inIds.args[0]).toBe("id");
    expect(new Set(inIds.args[1] as string[])).toEqual(new Set(["doc-link", "doc-own", "doc-ev"]));
    const links = state.calls.find((c) => c.table === "document_links")!;
    expect(links.ops).toContainEqual({ method: "eq", args: ["shareholder_account_id", ACCOUNT_ID] });
  });
});
