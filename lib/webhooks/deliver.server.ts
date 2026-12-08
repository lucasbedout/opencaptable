import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { tenantDb, type TenantDb } from "@/lib/tenant-db";
import { decryptSecret, encryptSecret } from "@/lib/secrets.server";
import { isHostedMode } from "@/lib/public-help";
import type { Json } from "@/lib/database.types";
import {
  DELIVERY_HEADER,
  DISABLE_AFTER_FAILURES,
  EVENT_HEADER,
  SECRET_PREFIX,
  SIGNATURE_HEADER,
  TEST_EVENT_TYPE,
  nextAttemptAt,
  signatureHeader,
} from "./signing";
import { postWebhook, type SendResult } from "./send.server";

// Delivery of the webhook outbox (webhook_deliveries). Rows are inserted by the webhook_emit
// trigger in the same transaction as the write (see the migration), or by "Send test event".
// This module sends them: right after the request that wrote them (kick.server.ts, next/server
// after()), and from the retry cron (/api/cron/webhooks). Every query goes through tenantDb.

/** Lease on a claimed delivery, so the cron and an immediate attempt never send it twice. */
const LEASE_SECONDS = 120;
export const SYSTEM_ACTOR = "system:webhooks";

/** A new signing secret: whsec_ + 32 random bytes (base64url). Shown once, stored encrypted. */
export function generateWebhookSecret(): string {
  return SECRET_PREFIX + randomBytes(32).toString("base64url");
}

/** AES-GCM associated data: the ciphertext only decrypts for this company and this endpoint. */
export function secretAad(companyId: string, endpointId: string): string {
  return `webhook:${companyId}:${endpointId}`;
}

export function encryptWebhookSecret(secret: string, companyId: string, endpointId: string): string {
  return encryptSecret(secret, secretAad(companyId, endpointId));
}

export interface DeliverDeps {
  send: (url: string, body: string, headers: Record<string, string>) => Promise<SendResult>;
  now: () => Date;
  decrypt: (blob: string, aad: string) => string;
}

export function defaultDeps(): DeliverDeps {
  const hosted = isHostedMode();
  return {
    send: (url, body, headers) => postWebhook(url, body, headers, { hosted }),
    now: () => new Date(),
    decrypt: decryptSecret,
  };
}

interface EndpointRow {
  id: string;
  url: string;
  active: boolean;
  secret_ciphertext: string;
  failure_count: number;
}

export interface AttemptOutcome {
  id: string;
  status: "delivered" | "pending" | "failed" | "skipped";
  statusCode: number | null;
  error: string | null;
}

/** The exact bytes sent and the headers, for one delivery. Pure. */
export function buildRequest(payload: unknown, secret: string, eventType: string, deliveryId: string, now: Date) {
  const body = JSON.stringify(payload);
  const t = Math.floor(now.getTime() / 1000);
  return {
    body,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "OpenCaptable-Webhooks/1",
      [SIGNATURE_HEADER]: signatureHeader(secret, t, body),
      [EVENT_HEADER]: eventType,
      [DELIVERY_HEADER]: deliveryId,
    },
  };
}

/** Audit entry when an endpoint is disabled after too many failures (shows in Activity). */
async function auditDisabled(db: TenantDb, endpoint: EndpointRow, failures: number) {
  const { error } = await db.from("equity_audit_log").insert({
    actor: SYSTEM_ACTOR,
    action: "UPDATE",
    entity: "webhook_endpoints",
    entity_id: endpoint.id,
    before: { url: endpoint.url, active: true } as Json,
    after: { url: endpoint.url, active: false, failure_count: failures } as Json,
    reason: `Disabled the webhook ${endpoint.url} after ${failures} failed deliveries in a row`,
    via: "webhooks",
    source_document: null,
    document_id: null,
  });
  if (error) console.error("[webhooks] audit write failed:", error.message);
}

/**
 * Claim one due delivery (atomic: still pending and due), send it, record the outcome, and update
 * the endpoint's consecutive failure count. `force` skips the due check (test event, manual retry).
 */
export async function attemptDelivery(
  db: TenantDb,
  deliveryId: string,
  deps: DeliverDeps = defaultDeps(),
  opts: { force?: boolean; endpoints?: Map<string, EndpointRow | null> } = {}
): Promise<AttemptOutcome> {
  const now = deps.now();
  const lease = new Date(now.getTime() + LEASE_SECONDS * 1000).toISOString();
  let claim = db.from("webhook_deliveries").update({ next_attempt_at: lease }).eq("id", deliveryId).eq("status", "pending");
  if (!opts.force) claim = claim.lte("next_attempt_at", now.toISOString());
  const { data: d, error: claimErr } = await claim.select("id, endpoint_id, event_type, payload, attempts").maybeSingle();
  if (claimErr) throw new Error(`webhook claim: ${claimErr.message}`);
  if (!d) return { id: deliveryId, status: "skipped", statusCode: null, error: null };

  const cache = opts.endpoints ?? new Map<string, EndpointRow | null>();
  let endpoint = cache.get(d.endpoint_id);
  if (endpoint === undefined) {
    const { data, error } = await db
      .from("webhook_endpoints")
      .select("id, url, active, secret_ciphertext, failure_count")
      .eq("id", d.endpoint_id)
      .maybeSingle();
    if (error) throw new Error(`webhook endpoint: ${error.message}`);
    endpoint = (data as EndpointRow | null) ?? null;
    cache.set(d.endpoint_id, endpoint);
  }

  const attempts = d.attempts + 1;
  if (!endpoint || !endpoint.active) {
    await db
      .from("webhook_deliveries")
      .update({ status: "failed", next_attempt_at: null, last_error: "Endpoint disabled" })
      .eq("id", d.id);
    return { id: d.id, status: "failed", statusCode: null, error: "Endpoint disabled" };
  }

  let result: SendResult;
  try {
    const secret = deps.decrypt(endpoint.secret_ciphertext, secretAad(db.companyId, endpoint.id));
    const req = buildRequest(d.payload, secret, d.event_type, d.id, now);
    result = await deps.send(endpoint.url, req.body, req.headers);
  } catch (e) {
    console.error("[webhooks] send crashed:", e instanceof Error ? e.message : e);
    result = { ok: false, status: null, error: "Could not sign or send the request" };
  }

  if (result.ok) {
    await db
      .from("webhook_deliveries")
      .update({
        status: "delivered",
        attempts,
        delivered_at: deps.now().toISOString(),
        next_attempt_at: null,
        last_status_code: result.status,
        last_error: null,
      })
      .eq("id", d.id);
    if (endpoint.failure_count !== 0) {
      await db.from("webhook_endpoints").update({ failure_count: 0 }).eq("id", endpoint.id);
      endpoint.failure_count = 0;
    }
    return { id: d.id, status: "delivered", statusCode: result.status, error: null };
  }

  const next = nextAttemptAt(attempts, deps.now());
  await db
    .from("webhook_deliveries")
    .update({
      status: next ? "pending" : "failed",
      attempts,
      next_attempt_at: next ? next.toISOString() : null,
      last_status_code: result.status,
      last_error: (result.error ?? "Failed").slice(0, 500),
    })
    .eq("id", d.id);

  const failures = endpoint.failure_count + 1;
  endpoint.failure_count = failures;
  if (failures >= DISABLE_AFTER_FAILURES) {
    const { data: disabled } = await db
      .from("webhook_endpoints")
      .update({
        failure_count: failures,
        active: false,
        disabled_at: deps.now().toISOString(),
        disabled_reason: `${failures} failed deliveries in a row`,
        updated_by: SYSTEM_ACTOR,
        updated_at: deps.now().toISOString(),
      })
      .eq("id", endpoint.id)
      .eq("active", true)
      .select("id");
    endpoint.active = false;
    if (disabled?.length) await auditDisabled(db, endpoint, failures);
  } else {
    await db.from("webhook_endpoints").update({ failure_count: failures }).eq("id", endpoint.id);
  }
  return { id: d.id, status: next ? "pending" : "failed", statusCode: result.status, error: result.error };
}

/** Send this company's due deliveries, oldest first. Never throws. */
export async function deliverDue(companyId: string, opts: { limit?: number; deps?: DeliverDeps; db?: TenantDb } = {}) {
  const outcomes: AttemptOutcome[] = [];
  try {
    const db = opts.db ?? tenantDb(companyId);
    const deps = opts.deps ?? defaultDeps();
    const { data, error } = await db
      .from("webhook_deliveries")
      .select("id")
      .eq("status", "pending")
      .lte("next_attempt_at", deps.now().toISOString())
      .order("next_attempt_at", { ascending: true })
      .limit(opts.limit ?? 25);
    if (error) throw new Error(error.message);
    const endpoints = new Map<string, EndpointRow | null>();
    for (const { id } of data ?? []) {
      try {
        outcomes.push(await attemptDelivery(db, id, deps, { endpoints }));
      } catch (e) {
        console.error("[webhooks] delivery failed:", e instanceof Error ? e.message : e);
      }
    }
  } catch (e) {
    console.error("[webhooks] deliverDue failed:", e instanceof Error ? e.message : e);
  }
  return outcomes;
}

/** Insert a webhook.test delivery for one endpoint and send it now. */
export async function sendTestEvent(db: TenantDb, endpointId: string, deps: DeliverDeps = defaultDeps()): Promise<AttemptOutcome> {
  const evt = `evt_${randomUUID()}`;
  const { data, error } = await db
    .from("webhook_deliveries")
    .insert({
      endpoint_id: endpointId,
      event_id: evt,
      event_type: TEST_EVENT_TYPE,
      payload: {
        id: evt,
        type: TEST_EVENT_TYPE,
        created_at: deps.now().toISOString(),
        company_id: db.companyId,
        data: { summary: "Test event from Open Cap Table", endpoint_id: endpointId },
      } as Json,
    })
    .select("id")
    .single();
  if (error) throw new Error(`webhook test insert: ${error.message}`);
  return attemptDelivery(db, data.id, deps, { force: true });
}
