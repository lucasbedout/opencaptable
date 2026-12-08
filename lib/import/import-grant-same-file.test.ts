import { describe, expect, it, vi } from "vitest";
import type { AgentIdentity } from "@/lib/agent/auth";

// R2-3, defence in depth: import_grant refuses a grant that another draft of the same import file
// already recorded, even with allow_duplicate. In-memory database: Bob exists and has one active
// grant, created from the import file DOC_ID.
const { grants } = vi.hoisted(() => ({
  grants: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const api: Record<string, unknown> = {};
      for (const m of ["select", "ilike", "order", "in", "limit"]) api[m] = () => api;
      api.eq = (k: string, v: unknown) => (filters.push([k, v]), api);
      api.is = (k: string, v: unknown) => (filters.push([k, v]), api);
      api.maybeSingle = async () => {
        if (table === "documents") return { data: { id: DOC_ID, title: "Import: captable.csv", file_name: "captable.csv" }, error: null };
        if (table === "company_members")
          return { data: { user_id: "u-bob", email: "bob@acme.test", full_name: "Bob", role: "holder", company_id: COMPANY }, error: null };
        return { data: null, error: null };
      };
      api.then = (ok: (v: unknown) => unknown) =>
        ok({
          data: table === "allocations" ? grants.filter((g) => filters.every(([k, v]) => k === "company_id" || g[k] === v)) : [],
          error: null,
        });
      return api;
    },
  }),
}));

vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return { getCompanyFacts: async () => defaultCompanyFacts() };
});

import { previewTool } from "@/lib/agent/approvals";

const COMPANY = "00000000-0000-4000-8000-0000000000c1";
const DOC_ID = "00000000-0000-4000-8000-0000000000d1";
const agent: AgentIdentity = {
  id: "import",
  companyId: COMPANY,
  name: "admin:test",
  scopes: ["read", "write"],
  mode: "approval",
  actor: "admin:test",
  via: "onboarding",
  clientName: null,
};
const args = {
  email: "bob@acme.test",
  full_name: "Bob",
  shares: 1000,
  equity_type: "BSPCE",
  grant_date: "2025-03-01",
  strike_price: 0.5,
  vesting_template: "standard_4y_1y_cliff",
  document_id: DOC_ID,
  reason: "Imported from captable (1).csv, line 2",
};
const existing = { id: "g1", user_id: "u-bob", equity_type: "BSPCE", shares: 1000, grant_date: "2025-03-01", document_id: DOC_ID, cancelled_at: null };

describe("import_grant: same file, same grant (R2-3)", () => {
  it("refuses a grant already recorded from the same file, even with allow_duplicate", async () => {
    grants.splice(0, grants.length, existing);
    await expect(previewTool("import_grant", { ...args, allow_duplicate: true }, { agent })).rejects.toThrow(
      /already recorded from the same import file/
    );
  });

  it("a grant from another file still follows the allow_duplicate rule", async () => {
    grants.splice(0, grants.length, { ...existing, document_id: "00000000-0000-4000-8000-0000000000d2" });
    await expect(previewTool("import_grant", args, { agent })).rejects.toThrow(/same type and share count/);
    const p = await previewTool("import_grant", { ...args, allow_duplicate: true }, { agent });
    expect(p.summary).toMatch(/^Grant 1,000 BSPCE/);
  });

  it("a cancelled grant from the same file does not block", async () => {
    grants.splice(0, grants.length, { ...existing, cancelled_at: "2025-04-01T00:00:00Z" });
    const p = await previewTool("import_grant", args, { agent });
    expect(p.entity).toBe("allocations");
  });
});
