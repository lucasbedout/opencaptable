import "server-only";
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin } from "@/lib/admin-guard";
import { auditExport, buildExport, ExportError } from "./cap-table.server";
import { exportFilename, type ExportKind } from "./cap-table-csv";

// GET handler shared by /api/admin/export/cap-table.csv and /api/admin/export/holders.csv.
// Owner or admin of the active company (aal2 when the company requires MFA), via requireAdmin.
// Rows come from ctx.db, pinned to that company. Every download is written to the audit log first;
// if that fails, nothing is delivered.

export const EXPORTS_PER_MINUTE = 20;

export async function exportCsvResponse(kind: ExportKind): Promise<Response> {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const { ctx } = auth;
  const limited = await limitOr429(`export:${ctx.user.id}`, EXPORTS_PER_MINUTE, 60);
  if (limited) return limited;
  try {
    const result = await buildExport(ctx.db, kind);
    await auditExport(ctx.db, { kind, format: "csv", rows: result.rows.length, asOf: result.asOf }, ctx.actor, "admin-ui");
    const filename = exportFilename(ctx.company?.short_name, kind, result.asOf);
    return new NextResponse(result.csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof ExportError)
      return NextResponse.json(
        { error: e.status === 503 ? "unavailable" : "export_failed", message: e.message },
        { status: e.status, headers: e.status === 503 ? { "Retry-After": "30" } : undefined }
      );
    console.error("[export] failed:", e);
    return NextResponse.json({ error: "export_failed", message: "Export failed. Try again." }, { status: 500 });
  }
}
