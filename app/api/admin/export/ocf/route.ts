// GET -> the active company's cap table as an OCF v1.2.0 package (.zip: Manifest.ocf.json + one
// file per object list). Owner / admin with MFA only; holders get 403. The export is written to the
// audit log before the file is sent: no audit entry, no file. Mapping: docs/ocf.md.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin } from "@/lib/admin-guard";
import { OcfExportError, auditOcfExport, exportCompanyOcfZip, ocfFileName } from "@/lib/ocf/export.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`ocf-export:${auth.ctx.companyId}`, 30, 3600);
  if (limited) return limited;
  try {
    const now = new Date();
    const out = await exportCompanyOcfZip(auth.ctx.db, now);
    if (!(await auditOcfExport(auth.ctx.db, auth.actor, "admin-ui", out.counts)))
      return NextResponse.json({ error: "Could not record the export in the audit log. Try again." }, { status: 503 });
    return new Response(Buffer.from(out.zip), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${ocfFileName(out.companyName, now)}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof OcfExportError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[ocf export]", e);
    return NextResponse.json({ error: "Export failed" }, { status: 500 });
  }
}
