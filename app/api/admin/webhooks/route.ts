// Signed outbound webhooks of the active company (docs/webhooks.md).
//   GET  -> endpoints (never the secret), the last 50 deliveries, the event catalogue
//   POST { action: "create", url, events, description? }  -> secret shown ONCE
//   POST { action: "test" | "disable" | "enable" | "rotate", id }   (rotate -> new secret shown ONCE)
//   POST { action: "retry", deliveryId }
// Owners and admins (with a verified authenticator when the company requires one) may manage
// webhooks; holders get 403. Everything goes through ctx.db: another company's id matches nothing (404).
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { secretsConfigured } from "@/lib/secrets.server";
import { isHostedMode } from "@/lib/public-help";
import { WEBHOOK_EVENTS, isWebhookEventType } from "@/lib/webhooks/catalog";
import { checkWebhookUrl, resolveSafe, WebhookUrlError } from "@/lib/webhooks/ssrf.server";
import { encryptWebhookSecret, generateWebhookSecret, sendTestEvent, attemptDelivery, defaultDeps } from "@/lib/webhooks/deliver.server";
import { webhookAuditRow, type WebhookAuditEvent } from "@/lib/webhooks/audit";
import type { TenantDb } from "@/lib/tenant-db";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_ENDPOINTS = 10;
const ENDPOINT_COLUMNS = "id, url, description, events, active, failure_count, created_by, created_at, disabled_at, disabled_reason";
const DELIVERY_COLUMNS = "id, endpoint_id, event_id, event_type, status, attempts, next_attempt_at, last_status_code, last_error, created_at, delivered_at";

async function audit(db: TenantDb, event: WebhookAuditEvent, actor: string) {
  const { error } = await db.from("equity_audit_log").insert(webhookAuditRow(event, actor));
  if (error) console.error("[webhooks] audit write failed:", error.message);
}

function fail(message: string, status = 500) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const db = auth.ctx.db;
  const [endpoints, deliveries] = await Promise.all([
    db.from("webhook_endpoints").select(ENDPOINT_COLUMNS).order("created_at"),
    db.from("webhook_deliveries").select(DELIVERY_COLUMNS).order("created_at", { ascending: false }).limit(50),
  ]);
  if (endpoints.error || deliveries.error) {
    console.error("[webhooks] list failed:", endpoints.error?.message ?? deliveries.error?.message);
    return fail("Could not load webhooks");
  }
  return NextResponse.json({
    endpoints: endpoints.data ?? [],
    deliveries: deliveries.data ?? [],
    events: WEBHOOK_EVENTS,
    canManage: true,
    secretsConfigured: secretsConfigured(),
  });
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`webhooks:${auth.ctx.companyId}`, 60, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return fail("Body must be JSON", 400);
  }
  const db = auth.ctx.db;
  const companyId = auth.ctx.companyId;
  const hosted = isHostedMode();

  if (body.action === "create") {
    if (!secretsConfigured()) return fail("The server has no SECRETS_ENCRYPTION_KEY: webhook secrets cannot be stored.", 503);
    let url: URL;
    try {
      url = checkWebhookUrl(body.url, hosted);
      await resolveSafe(url.hostname, hosted);
    } catch (e) {
      return fail(e instanceof WebhookUrlError ? e.message : "That URL cannot be reached.", 400);
    }
    const events = Array.isArray(body.events) ? [...new Set(body.events)] : [];
    if (events.length === 0 || !events.every(isWebhookEventType)) return fail("Pick at least one event from the list.", 400);
    const description = typeof body.description === "string" ? body.description.trim().slice(0, 200) || null : null;
    const { count, error: countErr } = await db.from("webhook_endpoints").select("id", { count: "exact", head: true });
    if (countErr) return fail("Could not add the webhook");
    if ((count ?? 0) >= MAX_ENDPOINTS) return fail(`A company can have ${MAX_ENDPOINTS} webhooks at most.`, 409);

    const id = randomUUID();
    const secret = generateWebhookSecret();
    const { data, error } = await db
      .from("webhook_endpoints")
      .insert({
        id,
        url: url.toString(),
        description,
        events: events as string[],
        secret_ciphertext: encryptWebhookSecret(secret, companyId, id),
        created_by: auth.actor,
        updated_by: auth.actor,
      })
      .select(ENDPOINT_COLUMNS)
      .single();
    if (error) {
      console.error("[webhooks] create failed:", error.message);
      return fail("Could not add the webhook");
    }
    await audit(db, { kind: "created", endpointId: id, url: data.url, events: data.events }, auth.actor);
    return NextResponse.json({ endpoint: data, secret });
  }

  if (body.action === "retry") {
    const deliveryId = typeof body.deliveryId === "string" && UUID_RE.test(body.deliveryId) ? body.deliveryId : null;
    if (!deliveryId) return fail("deliveryId is required", 400);
    const { data, error } = await db
      .from("webhook_deliveries")
      .update({ status: "pending", attempts: 0, next_attempt_at: new Date().toISOString(), last_error: null })
      .eq("id", deliveryId)
      .neq("status", "delivered")
      .select("id");
    if (error) return fail("Could not retry");
    if (!data?.length) return fail("Not found", 404);
    const outcome = await attemptDelivery(db, deliveryId, defaultDeps(), { force: true });
    return NextResponse.json({ outcome });
  }

  const id = typeof body.id === "string" && UUID_RE.test(body.id) ? body.id : null;
  if (!id) return fail("id is required", 400);
  const { data: endpoint, error: readErr } = await db.from("webhook_endpoints").select("id, url, active").eq("id", id).maybeSingle();
  if (readErr) return fail("Could not load the webhook");
  if (!endpoint) return fail("Not found", 404);
  const now = new Date().toISOString();

  if (body.action === "test") {
    if (!endpoint.active) return fail("Enable this webhook first.", 409);
    try {
      return NextResponse.json({ outcome: await sendTestEvent(db, id) });
    } catch (e) {
      console.error("[webhooks] test failed:", e instanceof Error ? e.message : e);
      return fail("Could not send the test event");
    }
  }
  if (body.action === "disable" || body.action === "enable") {
    const enable = body.action === "enable";
    if (endpoint.active === enable) return NextResponse.json({ ok: true });
    const { error } = await db
      .from("webhook_endpoints")
      .update(
        enable
          ? { active: true, failure_count: 0, disabled_at: null, disabled_reason: null, updated_by: auth.actor, updated_at: now }
          : { active: false, disabled_at: now, disabled_reason: "Disabled by an admin", updated_by: auth.actor, updated_at: now }
      )
      .eq("id", id);
    if (error) return fail("Could not update the webhook");
    await audit(db, { kind: enable ? "enabled" : "disabled", endpointId: id, url: endpoint.url }, auth.actor);
    return NextResponse.json({ ok: true });
  }
  if (body.action === "rotate") {
    if (!secretsConfigured()) return fail("The server has no SECRETS_ENCRYPTION_KEY: webhook secrets cannot be stored.", 503);
    const secret = generateWebhookSecret();
    const { error } = await db
      .from("webhook_endpoints")
      .update({ secret_ciphertext: encryptWebhookSecret(secret, companyId, id), updated_by: auth.actor, updated_at: now })
      .eq("id", id);
    if (error) return fail("Could not rotate the secret");
    await audit(db, { kind: "rotated", endpointId: id, url: endpoint.url }, auth.actor);
    return NextResponse.json({ secret });
  }
  return fail("Unknown action", 400);
}
