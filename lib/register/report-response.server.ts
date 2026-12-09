import "server-only";
import { NextResponse } from "next/server";
import { reportToPdf, reportToXlsx } from "./export.server";
import type { Report } from "./reports";

export type ReportFormat = "xlsx" | "pdf";
export const formatFrom = (v: string | null): ReportFormat | null => (v === null || v === "xlsx" ? "xlsx" : v === "pdf" ? "pdf" : null);

/** A report as a private download. The file name carries no personal data (account numbers only). */
export async function reportResponse(r: Report, format: ReportFormat): Promise<NextResponse> {
  const bytes = format === "pdf" ? await reportToPdf(r) : await reportToXlsx(r);
  const type = format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const name = `${r.name.replace(/[^A-Za-z0-9._-]/g, "-")}.${format}`;
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
