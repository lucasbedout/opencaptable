// Webhook tools for agents: read-only. Endpoints, their subscribed events and recent delivery
// health. Never the signing secret. Creating, changing or rotating a webhook stays in /admin.
// The company is the token's (ctx.agent.companyId); tenantDb pins every query to it.
import type { ToolDef } from "./tools";
import { ToolError, dbFail } from "./tool-error";
import { tenantDb } from "@/lib/tenant-db";

export const WEBHOOK_TOOLS: ToolDef[] = [
  {
    name: "list_webhooks",
    title: "List webhooks",
    scope: "read",
    description:
      "The company's outbound webhooks: URL, subscribed events, active or disabled, consecutive failures, and the status of the last deliveries. Secrets are never returned. Admins add, disable or rotate webhooks in /admin -> Webhooks.",
    inputSchema: {
      type: "object",
      properties: { include_deliveries: { type: "boolean", description: "Add the 20 most recent deliveries (default true)." } },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      if (args.include_deliveries !== undefined && typeof args.include_deliveries !== "boolean")
        throw new ToolError("include_deliveries must be true or false");
      const db = tenantDb(ctx.agent.companyId);
      const { data: endpoints, error } = await db
        .from("webhook_endpoints")
        .select("id, url, description, events, active, failure_count, created_at, disabled_at, disabled_reason")
        .order("created_at");
      if (error) throw dbFail(error);
      const result: Record<string, unknown> = { webhooks: endpoints ?? [] };
      if (args.include_deliveries !== false) {
        const { data: deliveries, error: dErr } = await db
          .from("webhook_deliveries")
          .select("id, endpoint_id, event_id, event_type, status, attempts, last_status_code, last_error, created_at, delivered_at, next_attempt_at")
          .order("created_at", { ascending: false })
          .limit(20);
        if (dErr) throw dbFail(dErr);
        result.recent_deliveries = deliveries ?? [];
      }
      return result;
    },
  },
];
