import "server-only";
import type { TenantDb } from "@/lib/tenant-db";
import type { DbAllocation, Json } from "@/lib/database.types";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { toDateOnly, todayUTC } from "@/lib/calculations";
import {
  CAP_TABLE_COLUMNS,
  HOLDER_COLUMNS,
  capTableRows,
  holderRows,
  rowsToCsv,
  type CapTableRow,
  type ExportFormat,
  type ExportKind,
  type ExportMember,
  type HolderRow,
} from "./cap-table-csv";

// Builds an export from one company's data and records it in that company's audit log.
// The database client is a tenantDb (ctx.db for admins, the token's company for agents): it only
// ever returns rows of that company.

export class ExportError extends Error {
  constructor(
    message: string,
    public status: 500 | 503 = 500
  ) {
    super(message);
  }
}

export interface ExportResult<R = CapTableRow | HolderRow> {
  kind: ExportKind;
  asOf: string;
  rows: R[];
  columns: readonly [string, string][];
  csv: string;
}

/** Load the company's members, active grants and facts, and build the rows and the CSV. */
export async function buildExport(db: TenantDb, kind: ExportKind, now: Date = todayUTC()): Promise<ExportResult> {
  const [grantsRes, membersRes, facts] = await Promise.all([
    db.from("allocations").select("*").is("cancelled_at", null).order("grant_date", { ascending: true }),
    db.from("company_members").select("user_id, email, full_name, role"),
    getCompanyFacts(db.companyId),
  ]);
  if (grantsRes.error || membersRes.error) {
    console.error("[export] query failed:", (grantsRes.error ?? membersRes.error)?.message?.slice(0, 300));
    throw new ExportError("Could not read the cap table. Try again in a moment.", 503);
  }
  const grants = (grantsRes.data ?? []) as DbAllocation[];
  const members = (membersRes.data ?? []) as ExportMember[];
  const asOf = toDateOnly(now);
  if (kind === "holders") {
    const rows = holderRows(grants, members, facts, now);
    return { kind, asOf, rows, columns: HOLDER_COLUMNS, csv: rowsToCsv(HOLDER_COLUMNS, rows) };
  }
  const rows = capTableRows(grants, members, facts, now);
  return { kind, asOf, rows, columns: CAP_TABLE_COLUMNS, csv: rowsToCsv(CAP_TABLE_COLUMNS, rows) };
}

const LABEL: Record<ExportKind, string> = { cap_table: "the cap table", holders: "the holders summary" };

/** The equity_audit_log row for an export. Pure (company_id is added by tenantDb). */
export function exportAuditRow(e: { kind: ExportKind; format: ExportFormat; rows: number; asOf: string }, actor: string, via: string) {
  return {
    actor,
    action: "EXPORT",
    entity: "exports",
    entity_id: e.kind,
    via,
    before: null,
    after: { export: e.kind, format: e.format, rows: e.rows, as_of: e.asOf } as Json,
    reason: `Exported ${LABEL[e.kind]} (${e.format.toUpperCase()}, ${e.rows} rows)`,
    source_document: null,
    document_id: null,
  };
}

/**
 * Record the export. Fails closed: if the entry cannot be written, the export is not delivered
 * (every export must be in the audit log).
 */
export async function auditExport(
  db: TenantDb,
  e: { kind: ExportKind; format: ExportFormat; rows: number; asOf: string },
  actor: string,
  via: string
): Promise<void> {
  const { error } = await db.from("equity_audit_log").insert(exportAuditRow(e, actor, via));
  if (error) {
    console.error("[export] audit write failed:", error.message?.slice(0, 300));
    throw new ExportError("Could not record the export in the audit log, so it was not delivered. Try again.", 503);
  }
}
