import { describe, expect, it, vi } from "vitest";
import type { AgentIdentity } from "@/lib/agent/auth";

// import_grant / create_grant dry-run (the check proposeChange runs before drafting), with an
// in-memory database: no holder yet, no grants, the import file exists. Nothing is written.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const api: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "ilike", "order", "in", "limit"]) api[m] = () => api;
      api.maybeSingle = async () =>
        table === "documents" ? { data: { id: DOC_ID, title: "Import: captable.csv", file_name: "captable.csv" }, error: null } : { data: null, error: null };
      api.then = (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
      return api;
    },
  }),
}));

vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return { getCompanyFacts: async () => defaultCompanyFacts() };
});

import { previewTool } from "@/lib/agent/approvals";

const DOC_ID = "00000000-0000-4000-8000-0000000000d1";
const agent: AgentIdentity = {
  id: "import",
  companyId: "00000000-0000-4000-8000-0000000000c1",
  name: "admin:test",
  scopes: ["read", "write"],
  mode: "approval",
  actor: "admin:test",
  via: "onboarding",
  clientName: null,
};

const bsa = {
  email: "bob@acme.test",
  full_name: "Bob",
  shares: 1000,
  equity_type: "BSA",
  grant_date: "2025-03-01",
  strike_price: 0.5,
  subscription_price: 0,
  vesting_months: 24,
  cliff_months: 12,
  document_id: DOC_ID,
  reason: "Imported from captable.csv, line 9",
};

describe("a 24-month grant with no yearly table (QA #3)", () => {
  it("import_grant drafts it (linear, the default 4 x 25% is not recorded) instead of failing on the 4 x 25% default", async () => {
    const p = await previewTool("import_grant", bsa, { agent });
    const grant = (p.after as { grant: { vesting_months: number; vesting_yearly_pct: number[] } }).grant;
    expect(grant.vesting_months).toBe(24);
    expect(grant.vesting_yearly_pct).toEqual([]);
  });

  it("an explicit back-loaded table is stored as given", async () => {
    const p = await previewTool("import_grant", { ...bsa, vesting_months: 48, vesting_yearly_pct: [10, 20, 30, 40] }, { agent });
    expect((p.after as { grant: { vesting_yearly_pct: number[] } }).grant.vesting_yearly_pct).toEqual([10, 20, 30, 40]);
  });

  it("a 48-month grant without a recorded company default is stored linear, explicitly (nothing borrowed from the code fallback)", async () => {
    const p = await previewTool("import_grant", { ...bsa, vesting_months: 48 }, { agent });
    expect((p.after as { grant: { vesting_yearly_pct: number[] | null } }).grant.vesting_yearly_pct).toEqual([]);
  });
});
