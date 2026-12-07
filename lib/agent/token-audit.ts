import "server-only";
import type { TenantDb } from "@/lib/tenant-db";
import type { Json } from "@/lib/database.types";

// Agent token events (created, revoked, mode changed) in the company's audit log. agent_tokens has
// no audit trigger (its rows carry the token hash and churn on every call through last_used_at),
// so the routes that change a token write the entry themselves. The hash is never logged.

export type TokenEvent =
  | { kind: "created"; tokenId: string; name: string; scopes: string[]; mode: string }
  | { kind: "revoked"; tokenId: string; name: string | null }
  | { kind: "mode"; tokenId: string; name: string | null; from: string | null; to: string };

/** The equity_audit_log row for a token event. Pure (company_id is added by tenantDb). */
export function tokenAuditRow(event: TokenEvent, actor: string, via: string) {
  const base = { actor, entity: "agent_tokens", entity_id: event.tokenId, via, source_document: null, document_id: null };
  switch (event.kind) {
    case "created":
      return {
        ...base,
        action: "INSERT",
        before: null,
        after: { name: event.name, scopes: event.scopes, mode: event.mode } as Json,
        reason: `Created agent token ${event.name}`,
      };
    case "revoked":
      return {
        ...base,
        action: "UPDATE",
        before: { name: event.name, revoked_at: null } as Json,
        after: { name: event.name, revoked_at: new Date().toISOString() } as Json,
        reason: `Revoked agent token ${event.name ?? event.tokenId}`,
      };
    case "mode":
      return {
        ...base,
        action: "UPDATE",
        before: { name: event.name, mode: event.from } as Json,
        after: { name: event.name, mode: event.to } as Json,
        reason: `Set agent token ${event.name ?? event.tokenId} to ${event.to} mode`,
      };
  }
}

/**
 * Write the entry. The token change already happened: a failure here is logged, not thrown, so
 * the caller's answer (a token shown once) is never lost.
 */
export async function auditTokenEvent(db: TenantDb, event: TokenEvent, actor: string, via = "admin-ui"): Promise<void> {
  const { error } = await db.from("equity_audit_log").insert(tokenAuditRow(event, actor, via));
  if (error) console.error("[agent tokens] audit write failed:", error.message);
}
