import type { Json } from "@/lib/database.types";

// Webhook endpoint changes in the company's audit log (Activity tab). webhook_endpoints has no audit
// trigger (its rows hold the encrypted secret and churn on every failed delivery through
// failure_count), so the admin route writes the entry itself. Secrets never appear here.

export type WebhookAuditEvent =
  | { kind: "created"; endpointId: string; url: string; events: string[] }
  | { kind: "enabled" | "disabled" | "rotated"; endpointId: string; url: string };

/** The equity_audit_log row (company_id is added by tenantDb). Pure. */
export function webhookAuditRow(event: WebhookAuditEvent, actor: string, via = "admin-ui") {
  const base = { actor, entity: "webhook_endpoints", entity_id: event.endpointId, via, source_document: null, document_id: null };
  switch (event.kind) {
    case "created":
      return {
        ...base,
        action: "INSERT",
        before: null,
        after: { url: event.url, events: event.events, active: true } as Json,
        reason: `Added the webhook ${event.url}`,
      };
    case "enabled":
    case "disabled":
      return {
        ...base,
        action: "UPDATE",
        before: { url: event.url, active: event.kind === "disabled" } as Json,
        after: { url: event.url, active: event.kind === "enabled" } as Json,
        reason: `${event.kind === "enabled" ? "Enabled" : "Disabled"} the webhook ${event.url}`,
      };
    case "rotated":
      return {
        ...base,
        action: "UPDATE",
        before: { url: event.url } as Json,
        after: { url: event.url, secret_rotated: true } as Json,
        reason: `Rotated the signing secret of the webhook ${event.url}`,
      };
  }
}
