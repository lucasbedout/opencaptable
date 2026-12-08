// OCF (Open Cap Format) tools for agents. Appended to TOOLS in lib/agent/tools.ts.
// runTool runs every tool inside runInTenant(token's company); this file reads through a tenantDb
// pinned to that same company (ctx.agent.companyId comes from the token, never from arguments).
import { tenantDb } from "@/lib/tenant-db";
import { auditOcfExport, exportCompanyOcf } from "@/lib/ocf/export.server";
import { MANIFEST_FILE } from "@/lib/ocf/export";
import type { ToolDef } from "./tools";
import { ToolError } from "./tool-error";

export const OCF_TOOLS: ToolDef[] = [
  {
    name: "export_ocf",
    title: "Export the cap table as OCF",
    scope: "read",
    description:
      "The company's cap table in Open Cap Format (OCF 1.2.0): the manifest and every OCF file as JSON (stakeholders, stock class, stock plan, vesting terms, valuation, transactions: issuances, vesting starts, exercises, cancellations). " +
      "Save each entry of `files` under its name, in one folder, to get a valid OCF package. Recorded in the audit log. Mapping and limits: docs/ocf.md.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    handler: async (_args, ctx) => {
      const db = tenantDb(ctx.agent.companyId);
      const out = await exportCompanyOcf(db);
      if (!(await auditOcfExport(db, ctx.agent.actor, ctx.agent.via, out.counts)))
        throw new ToolError("Could not record the export in the audit log. Try again.", "internal");
      return { ocf_version: "1.2.0", manifest: MANIFEST_FILE, counts: out.counts, files: out.files };
    },
  },
];
