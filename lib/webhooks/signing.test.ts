import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_ATTEMPTS,
  RETRY_DELAYS_SECONDS,
  WEBHOOK_EVENT_TYPES,
  computeSignature,
  isWebhookEventType,
  nextAttemptAt,
  signatureHeader,
  verifySignature,
} from "./signing";

const SECRET = "whsec_test_secret";
const BODY = '{"id":"evt_test","type":"grant.created"}';
const T = 1700000000;
// Computed independently: printf '%s' '1700000000.<body>' | openssl dgst -sha256 -hmac 'whsec_test_secret'
const VECTOR = "ac19003a7c40646c389037d14c6f2af91537dceda29d2bafcf2e9405800cb398";

describe("webhook signature", () => {
  it("matches a known HMAC-SHA256 vector", () => {
    expect(computeSignature(SECRET, T, BODY)).toBe(VECTOR);
  });
  it("formats the header as t=<unix>,v1=<hex>", () => {
    expect(signatureHeader(SECRET, T, BODY)).toBe(`t=${T},v1=${VECTOR}`);
  });
  it("verifies its own header within the tolerance", () => {
    expect(verifySignature(SECRET, signatureHeader(SECRET, T, BODY), BODY, { now: T + 60 })).toBe(true);
  });
  it("refuses a tampered body, a wrong secret, an old timestamp and junk", () => {
    const h = signatureHeader(SECRET, T, BODY);
    expect(verifySignature(SECRET, h, BODY.replace("created", "updated"), { now: T })).toBe(false);
    expect(verifySignature("whsec_other", h, BODY, { now: T })).toBe(false);
    expect(verifySignature(SECRET, h, BODY, { now: T + 301 })).toBe(false);
    expect(verifySignature(SECRET, "garbage", BODY, { now: T })).toBe(false);
    expect(verifySignature(SECRET, `t=${T},v1=zz`, BODY, { now: T })).toBe(false);
  });
});

describe("retry schedule", () => {
  const now = new Date("2026-12-08T00:00:00Z");
  const delay = (attempts: number) => {
    const next = nextAttemptAt(attempts, now);
    return next ? (next.getTime() - now.getTime()) / 1000 : null;
  };
  it("waits 1 min, 5 min, 30 min, 2 h, 12 h after failures 1 to 5", () => {
    expect([1, 2, 3, 4, 5].map(delay)).toEqual([60, 300, 1800, 7200, 43200]);
    expect(RETRY_DELAYS_SECONDS).toEqual([60, 300, 1800, 7200, 43200]);
  });
  it("gives up after the 6th attempt", () => {
    expect(MAX_ATTEMPTS).toBe(6);
    expect(delay(6)).toBeNull();
    expect(delay(7)).toBeNull();
  });
  it("rejects a non-positive attempt count", () => {
    expect(() => nextAttemptAt(0, now)).toThrow();
  });
});

describe("event catalogue", () => {
  it("has the ten launch events", () => {
    expect(WEBHOOK_EVENT_TYPES).toEqual([
      "change.drafted",
      "change.applied",
      "change.rejected",
      "grant.created",
      "grant.updated",
      "grant.terminated",
      "document.uploaded",
      "document.archived",
      "member.added",
      "member.removed",
    ]);
    expect(isWebhookEventType("grant.created")).toBe(true);
    expect(isWebhookEventType("webhook.test")).toBe(false);
    expect(isWebhookEventType(42)).toBe(false);
  });
  it("matches the CHECK constraint of the migration", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261208000500_webhooks.sql"), "utf8");
    for (const t of WEBHOOK_EVENT_TYPES) expect(sql).toContain(`'${t}'`);
  });
});

describe("outbox trigger never breaks the write (migration)", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261208000500_webhooks.sql"), "utf8");
  const fn = sql.slice(sql.indexOf("FUNCTION public.webhook_emit()"), sql.indexOf("$$;", sql.indexOf("FUNCTION public.webhook_emit()")));
  it("catches every error inside the trigger and only warns", () => {
    expect(fn).toContain("EXCEPTION WHEN OTHERS THEN");
    expect(fn).toContain("RAISE WARNING");
    expect(fn).not.toMatch(/RAISE EXCEPTION/);
  });
  it("runs AFTER the write on each emitting table", () => {
    for (const t of ["allocations", "documents", "company_members", "pending_changes"])
      expect(sql).toMatch(new RegExp(`CREATE TRIGGER ${t}_webhook AFTER [A-Z ]+ ON public\\.${t}`));
  });
  it("only queues for active endpoints of the row's own company that subscribed to the event", () => {
    expect(fn).toContain("WHERE e.company_id = cid AND e.active AND etype = ANY (e.events)");
  });
  it("never puts document contents or storage paths in a payload", () => {
    expect(fn).not.toContain("storage_path'");
    expect(fn).not.toContain("'sha256'");
  });
  it("keeps endpoints service-role only and deliveries readable by company admins only", () => {
    expect(sql).toContain("REVOKE ALL ON public.webhook_endpoints, public.webhook_deliveries FROM anon, authenticated;");
    expect(sql).toContain("GRANT SELECT ON public.webhook_deliveries TO authenticated;");
    expect(sql).not.toMatch(/GRANT [A-Z, ]*ON public\.webhook_endpoints[^;]*TO authenticated/);
    expect(sql).toContain("USING (public.is_company_admin(company_id))");
  });
});
