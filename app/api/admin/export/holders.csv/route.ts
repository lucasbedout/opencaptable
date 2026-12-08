// GET -> the active company's members with the totals of their active grants, as a CSV download
// (<short-name>-holders-YYYY-MM-DD.csv). Owner / admin only. Audited.
import { exportCsvResponse } from "@/lib/export/admin-export-route.server";

export const dynamic = "force-dynamic";

export async function GET() {
  return exportCsvResponse("holders");
}
