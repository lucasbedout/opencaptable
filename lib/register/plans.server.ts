import "server-only";
// Loads the share plans pages. Whole-company data: admins only (owner or admin with the second
// factor done, ctx.isAdmin), read through the company-scoped client, page by page.
import { NotAdminError } from "@/lib/documents-by-person.server";
import type { CompanyContext } from "@/lib/tenant";
import { loadLedger, todayUTC } from "./ledger.server";
import { loadGrantVesting } from "./overview.server";
import { planDetail, planRows, type PlanDetail, type PlanRow } from "./plans";
import { readAll } from "./read-all.server";

type AdminScope = Pick<CompanyContext, "db" | "isAdmin">;

/** Every share plan (pool) of the active company's register. */
export async function loadPlans(ctx: AdminScope, today: string = todayUTC()): Promise<PlanRow[]> {
  if (!ctx.isAdmin) throw new NotAdminError();
  return planRows(await loadLedger(ctx.db), today);
}

/**
 * One plan with its holders, their movements and their documents; null when the company has no
 * such plan. A holder's documents are those linked to their shareholder account (a link, the
 * account's own document, or register evidence on the account); the plan's documents are the
 * evidence of its operations. Superseded, archived and import-source documents are left out.
 */
export async function loadPlanDetail(ctx: AdminScope, poolId: string, today: string = todayUTC()): Promise<PlanDetail | null> {
  if (!ctx.isAdmin) throw new NotAdminError();
  const d = ctx.db;
  const [ledger, accounts, vesting, documents, links, evidence, operations] = await Promise.all([
    loadLedger(d),
    readAll<{ id: string; account_number: number; display_name: string; document_id: string | null }>((x, y) =>
      d.from("shareholder_accounts").select("id, account_number, display_name, document_id").order("id").range(x, y)
    ),
    loadGrantVesting(d),
    readAll<{ id: string; title: string; created_at: string }>((x, y) =>
      d.from("documents").select("id, title, created_at").is("superseded_at", null).is("archived_at", null).neq("folder", "import_source").order("id").range(x, y)
    ),
    readAll<{ document_id: string; shareholder_account_id: string | null }>((x, y) =>
      d.from("document_links").select("document_id, shareholder_account_id").is("removed_at", null).not("shareholder_account_id", "is", null).order("id").range(x, y)
    ),
    readAll<{ entity: string; entity_id: string; document_id: string }>((x, y) =>
      d.from("register_evidence").select("entity, entity_id, document_id").is("removed_at", null).in("entity", ["account", "operation"]).order("id").range(x, y)
    ),
    readAll<{ id: string; evidence_document_id: string | null }>((x, y) => d.from("register_operations").select("id, evidence_document_id").order("id").range(x, y)),
  ]);
  if (!ledger.pools.some((p) => p.id === poolId)) return null;
  return planDetail({
    ledger,
    poolId,
    today,
    accounts: accounts.map((a) => ({ id: a.id, account_number: Number(a.account_number), display_name: a.display_name })),
    vesting,
    documents: documents.map((x) => ({ id: x.id, title: x.title, date: x.created_at })),
    accountDocuments: [
      ...links.map((l) => ({ account_id: l.shareholder_account_id!, document_id: l.document_id })),
      ...accounts.filter((a) => a.document_id).map((a) => ({ account_id: a.id, document_id: a.document_id! })),
      ...evidence.filter((e) => e.entity === "account").map((e) => ({ account_id: e.entity_id, document_id: e.document_id })),
    ],
    operationDocuments: [
      ...operations.filter((o) => o.evidence_document_id).map((o) => ({ operation_id: o.id, document_id: o.evidence_document_id! })),
      ...evidence.filter((e) => e.entity === "operation").map((e) => ({ operation_id: e.entity_id, document_id: e.document_id })),
    ],
  });
}
