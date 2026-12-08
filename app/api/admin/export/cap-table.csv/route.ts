// GET -> the active company's cap table, one row per active grant, as a CSV download
// (<short-name>-cap-table-YYYY-MM-DD.csv). Owner / admin only. Audited.
import { exportCsvResponse } from "@/lib/export/admin-export-route.server";

export const dynamic = "force-dynamic";

export async function GET() {
  return exportCsvResponse("cap_table");
}
