// export_cap_table: the agent side of the admin CSV export (lib/export/*).
//
// Read scope. Runs inside runInTenant like every company tool; the rows come from a tenantDb pinned
// to the token's company (never from an argument). Every call is written to the company's audit
// log with the agent as actor; if that write fails, no data is returned.
import type { ToolDef } from "./tools";
import { ToolError } from "./tool-error";
import { tenantDb } from "@/lib/tenant-db";
import { auditExport, buildExport, ExportError } from "@/lib/export/cap-table.server";
import { exportFilename, type ExportFormat, type ExportKind } from "@/lib/export/cap-table-csv";

const FORMATS = ["csv", "json"] as const;
const VIEWS = ["grants", "holders"] as const;

function pick<T extends string>(args: Record<string, unknown>, key: string, values: readonly T[], fallback: T): T {
  const v = args[key];
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) throw new ToolError(`${key} must be one of ${values.join(", ")}`);
  return v as T;
}

export const EXPORT_TOOLS: ToolDef[] = [
  {
    name: "export_cap_table",
    title: "Export cap table",
    scope: "read",
    description:
      "The cap table as a spreadsheet export, with the same per-grant figures as the admin grants table. " +
      "view \"grants\" (default): one row per active grant (holder, email, type, reference, shares, grant date, vesting start, cliff, length, yearly %, strike, BSA subscription price, vested today, exercised, forfeited or lapsed, remaining, status, departure date). " +
      "view \"holders\": one row per member with the totals of their active grants. " +
      "format \"csv\" (default) returns the CSV text (UTF-8 with BOM, formula-safe) in `csv`; \"json\" returns `rows`. Every export is recorded in the audit log.",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: [...FORMATS], description: "csv (default) or json." },
        view: { type: "string", enum: [...VIEWS], description: "grants (default): one row per grant. holders: one row per member." },
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const format: ExportFormat = pick(args, "format", FORMATS, "csv");
      const kind: ExportKind = pick(args, "view", VIEWS, "grants") === "holders" ? "holders" : "cap_table";
      const db = tenantDb(ctx.agent.companyId);
      try {
        const result = await buildExport(db, kind);
        await auditExport(db, { kind, format, rows: result.rows.length, asOf: result.asOf }, ctx.agent.actor, ctx.agent.via);
        const base = { view: kind === "holders" ? "holders" : "grants", as_of: result.asOf, row_count: result.rows.length };
        if (format === "json") return { ...base, columns: result.columns.map(([key, label]) => ({ key, label })), rows: result.rows };
        return { ...base, filename: exportFilename(null, kind, result.asOf), content_type: "text/csv; charset=utf-8", csv: result.csv };
      } catch (e) {
        if (e instanceof ExportError) throw new ToolError(e.message, e.status === 503 ? "unavailable" : "internal");
        throw e;
      }
    },
  },
];
