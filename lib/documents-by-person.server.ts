import "server-only";
import type { CompanyContext } from "@/lib/tenant";
import { readAll } from "@/lib/register/read-all.server";
import {
  buildDocumentsByPerson,
  type AccountInput,
  type AllocationInput,
  type DocumentInput,
  type DocumentsByPerson,
  type EvidenceInput,
  type LineInput,
  type LinkInput,
  type MemberInput,
  type OperationInput,
} from "@/lib/documents-by-person";

/** Thrown when a caller without admin powers (role and, when required, MFA) asks for admin data. */
export class NotAdminError extends Error {
  constructor() {
    super("admin_required");
  }
}

type AdminScope = Pick<CompanyContext, "db" | "isAdmin">;

function assertAdmin(ctx: AdminScope) {
  if (!ctx.isAdmin) throw new NotAdminError();
}

/**
 * Every person of the active company with their documents, for the admin documents page. Admins
 * only (owner or admin with MFA when required): it lists every member, every shareholder account
 * and every document of the company. Reads through the company-scoped client; every table is read
 * page by page, so a large register is never cut at PostgREST's row limit.
 */
export async function loadDocumentsByPerson(ctx: AdminScope): Promise<DocumentsByPerson> {
  assertAdmin(ctx);
  const d = ctx.db;
  const [members, accounts, allocations, documents, links, evidence, operations, lines] = await Promise.all([
    readAll<MemberInput>((x, y) => d.from("company_members").select("user_id, email, full_name, role").order("user_id").range(x, y)),
    readAll<AccountInput>((x, y) =>
      d.from("shareholder_accounts").select("id, account_number, display_name, kind, user_id, document_id, archived_at, holder_group").order("id").range(x, y)
    ),
    readAll<AllocationInput>((x, y) =>
      d.from("allocations").select("id, user_id, equity_type, grant_date, grant_reference, cancelled_at").order("id").range(x, y)
    ),
    readAll<DocumentInput>((x, y) =>
      d
        .from("documents")
        .select("id, title, folder, created_at, superseded_at, archived_at")
        .is("superseded_at", null)
        .is("archived_at", null)
        .neq("folder", "import_source")
        .order("id")
        .range(x, y)
    ),
    readAll<LinkInput>((x, y) =>
      d
        .from("document_links")
        .select("document_id, allocation_id, profile_id, company_fact_id, shareholder_account_id")
        .is("removed_at", null)
        .order("id")
        .range(x, y)
    ),
    readAll<EvidenceInput>((x, y) =>
      d
        .from("register_evidence")
        .select("entity, entity_id, document_id")
        .is("removed_at", null)
        .in("entity", ["account", "operation", "grant"])
        .order("id")
        .range(x, y)
    ),
    readAll<OperationInput>((x, y) =>
      d.from("register_operations").select("id, operation_number, status, evidence_document_id").order("id").range(x, y)
    ),
    readAll<LineInput>((x, y) =>
      d.from("register_lines").select("id, operation_id, account_id, quantity, pool_effect, reverses_line_id").order("id").range(x, y)
    ),
  ]);
  return buildDocumentsByPerson({ members, accounts, allocations, documents, links, evidence, operations, lines });
}

export interface LinkTargets {
  members: { id: string; email: string; full_name: string | null }[];
  allocations: {
    id: string;
    shares: number;
    equityType: string;
    grantReference: string | null;
    user: { id: string; fullName: string | null; email: string } | null;
  }[];
  accounts: { id: string; accountNumber: number; displayName: string }[];
}

/** What a document can be linked to from the admin documents page: members, grants, shareholder accounts. Admins only. */
export async function loadLinkTargets(ctx: AdminScope): Promise<LinkTargets> {
  assertAdmin(ctx);
  const d = ctx.db;
  const [members, allocations, accounts] = await Promise.all([
    readAll<{ user_id: string; email: string; full_name: string | null }>((x, y) =>
      d.from("company_members").select("user_id, email, full_name").order("user_id").range(x, y)
    ),
    readAll<{ id: string; user_id: string; shares: number; equity_type: string; grant_reference: string | null }>((x, y) =>
      d.from("allocations").select("id, user_id, shares, equity_type, grant_reference").order("grant_date").order("id").range(x, y)
    ),
    readAll<{ id: string; account_number: number; display_name: string }>((x, y) =>
      d.from("shareholder_accounts").select("id, account_number, display_name").is("archived_at", null).order("account_number").range(x, y)
    ),
  ]);
  const byUser = new Map(members.map((m) => [m.user_id, m]));
  return {
    members: members
      .map((m) => ({ id: m.user_id, email: m.email, full_name: m.full_name }))
      .sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email)),
    allocations: allocations.map((a) => {
      const m = byUser.get(a.user_id);
      return {
        id: a.id,
        shares: a.shares,
        equityType: a.equity_type,
        grantReference: a.grant_reference,
        user: m ? { id: m.user_id, fullName: m.full_name, email: m.email } : null,
      };
    }),
    accounts: accounts.map((a) => ({ id: a.id, accountNumber: a.account_number, displayName: a.display_name })),
  };
}
