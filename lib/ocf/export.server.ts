import "server-only";
import type { TenantDb } from "@/lib/tenant-db";
import { companyById, companyCreatedAt } from "@/lib/tenant";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { toDateOnly } from "@/lib/calculations";
import type { DbAllocation, Json } from "@/lib/database.types";
import { buildOcfExport, type OcfExport } from "./export";
import { zipOcf } from "./package";

// OCF export of ONE company: every read goes through the company-scoped client (tenantDb), the
// company comes from the caller's session or agent token, never from an argument.

export class OcfExportError extends Error {
  constructor(message: string, public status = 500) {
    super(message);
  }
}

async function pages<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const size = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await read(from, from + size - 1);
    if (error) {
      console.error("[ocf export] read failed:", error.message);
      throw new OcfExportError("Could not read the cap table.");
    }
    out.push(...(data ?? []));
    if (!data || data.length < size) return out;
  }
}

/** Build the package for db's company. */
export async function exportCompanyOcf(db: TenantDb, now = new Date()): Promise<OcfExport & { companyName: string }> {
  const company = await companyById(db.companyId);
  if (!company) throw new OcfExportError("Company not found.", 404);
  const [createdAt, facts, members, allocations] = await Promise.all([
    companyCreatedAt(db.companyId),
    getCompanyFacts(db.companyId),
    pages((f, t) => db.from("company_members").select("user_id, email, full_name").order("user_id").range(f, t)),
    pages((f, t) => db.from("allocations").select("*").order("id").range(f, t)) as Promise<DbAllocation[]>,
  ]);
  const out = buildOcfExport({
    company: { ...company, createdAt },
    members: members as { user_id: string; email: string; full_name: string | null }[],
    allocations,
    facts,
    asOf: toDateOnly(now),
    generatedAt: now.toISOString(),
  });
  return { ...out, companyName: company.name };
}

export async function exportCompanyOcfZip(db: TenantDb, now = new Date()) {
  const out = await exportCompanyOcf(db, now);
  return { ...out, zip: await zipOcf(out.files) };
}

/** "acme-ocf-2026-12-07.zip": letters, digits and dashes only. */
export function ocfFileName(companyName: string, now = new Date()): string {
  const slug = companyName.normalize("NFKD").replace(/[^\w\s-]/g, "").trim().toLowerCase().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 40) || "company";
  return `${slug}-ocf-${toDateOnly(now)}.zip`;
}

/**
 * Audit entry for an export (the audit trigger only sees writes). Written BEFORE the file is handed
 * out: returns false when it could not be written, and the caller then refuses the export.
 */
export async function auditOcfExport(db: TenantDb, actor: string, via: string, counts: OcfExport["counts"]): Promise<boolean> {
  const { error } = await db.from("equity_audit_log").insert({
    actor,
    action: "EXPORT",
    entity: "ocf_export",
    entity_id: null,
    before: null,
    after: counts as unknown as Json,
    via,
    reason: "Exported the cap table as OCF",
    source_document: null,
    document_id: null,
  });
  if (error) console.error("[ocf export] audit write failed:", error.message);
  return !error;
}
