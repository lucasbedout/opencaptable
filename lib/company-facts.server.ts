import "server-only";
import { tenantDb } from "@/lib/tenant-db";
import { factsFromRows, type CompanyFacts, type CompanyFactRow } from "@/lib/company-facts";
import { defaultCompanyFacts } from "@/lib/default-facts";

/**
 * Load one company's facts in effect today from the `company_facts` table.
 * Falls back to neutral defaults (flagged source: "code-fallback") for missing keys or if the
 * table cannot be read. Company figures never live in code.
 */
export async function getCompanyFacts(companyId: string, asOf: Date = new Date()): Promise<CompanyFacts> {
  try {
    const { data, error } = await tenantDb(companyId)
      .from("company_facts")
      .select("key, value, effective_date, source_document, created_by, created_at");
    if (error) {
      console.error("[company-facts] load failed, using defaults:", error.message);
      return defaultCompanyFacts();
    }
    return factsFromRows((data ?? []) as CompanyFactRow[], defaultCompanyFacts(), asOf);
  } catch (e) {
    console.error("[company-facts] load failed, using defaults:", e);
    return defaultCompanyFacts();
  }
}

/**
 * The facts an employee's browser may receive. Round descriptions and provenance hold research
 * notes written by agents (document names, email subjects, people at the law firm): they are for
 * the audit trail, never for display. Admin pages and agent tools use getCompanyFacts() directly.
 */
export function publicFacts(facts: CompanyFacts): CompanyFacts {
  return {
    ...facts,
    fundingRounds: facts.fundingRounds.map((r) => ({ ...r, description: "" })),
    provenance: {},
  };
}
