// Webhook event catalogue. Pure, safe for client bundles (the admin UI lists the events).
// See docs/webhooks.md. The same list is enforced by a CHECK on webhook_endpoints.events.

export const WEBHOOK_EVENTS = [
  { type: "change.drafted", label: "A change was drafted (waiting for approval)" },
  { type: "change.applied", label: "A drafted change was applied" },
  { type: "change.rejected", label: "A drafted change was rejected" },
  { type: "grant.created", label: "A grant was created" },
  { type: "grant.updated", label: "A grant was updated" },
  { type: "grant.terminated", label: "A grant was cancelled or its holder left" },
  { type: "document.uploaded", label: "A document was uploaded" },
  { type: "document.archived", label: "A document was archived" },
  { type: "member.added", label: "A member was added" },
  { type: "member.removed", label: "A member was removed" },
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]["type"];
export const WEBHOOK_EVENT_TYPES: readonly string[] = WEBHOOK_EVENTS.map((e) => e.type);
/** Sent by "Send test event" only; endpoints do not subscribe to it. */
export const TEST_EVENT_TYPE = "webhook.test";

export function isWebhookEventType(v: unknown): v is WebhookEventType {
  return typeof v === "string" && WEBHOOK_EVENT_TYPES.includes(v);
}
