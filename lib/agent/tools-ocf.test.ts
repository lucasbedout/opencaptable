import { describe, expect, it, vi } from "vitest";

// export_ocf is registered in TOOLS (read scope, no arguments), reads the token's company only and
// writes an audit entry with the agent as actor.
const { calls } = vi.hoisted(() => ({ calls: { db: [] as string[], audit: [] as unknown[][] } }));
vi.mock("@/lib/ocf/export.server", () => ({
  exportCompanyOcf: async (db: { companyId: string }) => {
    calls.db.push(db.companyId);
    return { files: { "Manifest.ocf.json": {} }, counts: { stakeholders: 1, issuances: 2, exercises: 0, cancellations: 0 }, companyName: "Acme SAS" };
  },
  auditOcfExport: async (...args: unknown[]) => (calls.audit.push(args), true),
}));
vi.mock("@/lib/tenant-db", () => ({ tenantDb: (companyId: string) => ({ companyId }) }));

import { TOOLS, runTool } from "./tools";

const agent = { id: "t", companyId: "aaaa0000-0000-4000-8000-00000000000a", name: "bot", scopes: ["read"], mode: "approval", actor: "agent:bot", via: "mcp:test", clientName: null } as const;

describe("export_ocf tool", () => {
  it("is listed with the read scope and takes no argument", () => {
    const t = TOOLS.find((x) => x.name === "export_ocf")!;
    expect(t.scope).toBe("read");
    expect(t.inputSchema).toMatchObject({ properties: {}, additionalProperties: false });
  });

  it("exports the token's company and audits it as the agent; a company id argument is refused", async () => {
    const r = (await runTool("export_ocf", {}, { agent: { ...agent, scopes: [...agent.scopes] } })) as { counts: { issuances: number } };
    expect(r.counts.issuances).toBe(2);
    expect(calls.db).toEqual([agent.companyId]);
    expect(calls.audit[0].slice(1)).toEqual(["agent:bot", "mcp:test", r.counts]);
    await expect(runTool("export_ocf", { company_id: "bbbb0000-0000-4000-8000-00000000000b" }, { agent: { ...agent, scopes: [...agent.scopes] } })).rejects.toThrow(/Unknown argument/);
  });
});
