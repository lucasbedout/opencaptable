import { describe, expect, it, vi } from "vitest";
import { attemptDelivery, deliverDue, generateWebhookSecret, secretAad, sendTestEvent, type DeliverDeps } from "./deliver.server";
import { kickWebhooks } from "./kick.server";
import { verifySignature } from "./signing";
import type { TenantDb } from "@/lib/tenant-db";
import { memoryDb } from "@/lib/test/memory-db";

// The delivery state machine against an in-memory company-scoped db (tables as arrays). Checks
// claims, the retry schedule, the 6-attempt cap, disabling after 20 failures in a row (with an
// audit entry), and that nothing reaches another company's rows.

const ACME = "aaaa0000-0000-4000-8000-00000000000a";
const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";
type Row = Record<string, unknown>;

const NOW = new Date("2026-12-08T10:00:00Z");
function setup(opts: { failureCount?: number; active?: boolean; attempts?: number } = {}) {
  const tables: Record<string, Row[]> = {
    webhook_endpoints: [
      { id: "ep-1", company_id: ACME, url: "https://hooks.example.com/a", active: opts.active ?? true, secret_ciphertext: "cipher", failure_count: opts.failureCount ?? 0 },
      { id: "ep-g", company_id: GLOBEX, url: "https://globex.example.com", active: true, secret_ciphertext: "cipher", failure_count: 0 },
    ],
    webhook_deliveries: [
      {
        id: "dl-1",
        company_id: ACME,
        endpoint_id: "ep-1",
        event_type: "grant.created",
        payload: { id: "evt_1", type: "grant.created", company_id: ACME, data: { grant_id: "g1" } },
        status: "pending",
        attempts: opts.attempts ?? 0,
        next_attempt_at: "2026-12-08T09:59:00.000Z",
      },
      { id: "dl-g", company_id: GLOBEX, endpoint_id: "ep-g", event_type: "grant.created", payload: {}, status: "pending", attempts: 0, next_attempt_at: "2026-12-08T09:00:00.000Z" },
    ],
    equity_audit_log: [],
  };
  const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
  const decrypt = vi.fn((_blob: string, aad: string) => {
    expect(aad).toBe(secretAad(ACME, "ep-1"));
    return "whsec_unit";
  });
  const deps = (result: { ok: boolean; status: number | null; error: string | null }): DeliverDeps => ({
    now: () => NOW,
    decrypt,
    send: async (url, body, headers) => {
      sent.push({ url, body, headers });
      return result;
    },
  });
  return { db: memoryDb(ACME, tables), tables, sent, deps };
}
const delivery = (t: Record<string, Row[]>, id = "dl-1") => t.webhook_deliveries.find((r) => r.id === id)!;
const endpoint = (t: Record<string, Row[]>, id = "ep-1") => t.webhook_endpoints.find((r) => r.id === id)!;

describe("attemptDelivery", () => {
  it("delivers a signed request and marks it delivered", async () => {
    const { db, tables, sent, deps } = setup({ failureCount: 3 });
    const o = await attemptDelivery(db, "dl-1", deps({ ok: true, status: 204, error: null }));
    expect(o.status).toBe("delivered");
    expect(delivery(tables)).toMatchObject({ status: "delivered", attempts: 1, last_status_code: 204, next_attempt_at: null });
    expect(endpoint(tables).failure_count).toBe(0);
    expect(sent).toHaveLength(1);
    const h = sent[0].headers;
    expect(h["OpenCaptable-Event"]).toBe("grant.created");
    expect(h["OpenCaptable-Delivery"]).toBe("dl-1");
    expect(verifySignature("whsec_unit", h["OpenCaptable-Signature"], sent[0].body, { now: NOW.getTime() / 1000 })).toBe(true);
    expect(JSON.parse(sent[0].body)).toEqual(delivery(tables).payload);
  });

  it("schedules the retry 1 minute after a first failure and counts the failure on the endpoint", async () => {
    const { db, tables, deps } = setup();
    const o = await attemptDelivery(db, "dl-1", deps({ ok: false, status: 500, error: "HTTP 500" }));
    expect(o.status).toBe("pending");
    expect(delivery(tables)).toMatchObject({ status: "pending", attempts: 1, last_status_code: 500, last_error: "HTTP 500", next_attempt_at: "2026-12-08T10:01:00.000Z" });
    expect(endpoint(tables).failure_count).toBe(1);
  });

  it("gives up after the 6th attempt", async () => {
    const { db, tables, deps } = setup({ attempts: 5 });
    const o = await attemptDelivery(db, "dl-1", deps({ ok: false, status: null, error: "Timed out after 10 s" }));
    expect(o.status).toBe("failed");
    expect(delivery(tables)).toMatchObject({ status: "failed", attempts: 6, next_attempt_at: null });
  });

  it("disables the endpoint at the 20th failure in a row and records it in the audit log", async () => {
    const { db, tables, deps } = setup({ failureCount: 19 });
    await attemptDelivery(db, "dl-1", deps({ ok: false, status: 503, error: "HTTP 503" }));
    expect(endpoint(tables)).toMatchObject({ active: false, failure_count: 20, updated_by: "system:webhooks" });
    expect(tables.equity_audit_log).toHaveLength(1);
    expect(tables.equity_audit_log[0]).toMatchObject({ company_id: ACME, actor: "system:webhooks", entity: "webhook_endpoints", entity_id: "ep-1" });
    expect(JSON.stringify(tables.equity_audit_log[0])).not.toContain("cipher");
  });

  it("does not send to a disabled endpoint", async () => {
    const { db, tables, sent, deps } = setup({ active: false });
    const o = await attemptDelivery(db, "dl-1", deps({ ok: true, status: 200, error: null }));
    expect(o.status).toBe("failed");
    expect(sent).toHaveLength(0);
    expect(delivery(tables).last_error).toBe("Endpoint disabled");
  });

  it("skips a delivery that is not due or already claimed (no double send)", async () => {
    const { db, sent, deps } = setup();
    const d = deps({ ok: false, status: 500, error: "HTTP 500" });
    await attemptDelivery(db, "dl-1", d);
    // Now due in 1 minute: a second attempt right away (cron racing the background send) skips it.
    expect((await attemptDelivery(db, "dl-1", d)).status).toBe("skipped");
    expect(sent).toHaveLength(1);
  });

  it("cannot reach another company's delivery", async () => {
    const { db, tables, sent, deps } = setup();
    expect((await attemptDelivery(db, "dl-g", deps({ ok: true, status: 200, error: null }), { force: true })).status).toBe("skipped");
    expect(delivery(tables, "dl-g").status).toBe("pending");
    expect(sent).toHaveLength(0);
  });

  it("a crash while signing is a failed attempt, not an exception", async () => {
    const { db, tables } = setup();
    const o = await attemptDelivery(db, "dl-1", {
      now: () => NOW,
      decrypt: () => {
        throw new Error("bad key");
      },
      send: async () => ({ ok: true, status: 200, error: null }),
    });
    expect(o.status).toBe("pending");
    expect(delivery(tables).last_error).toBe("Could not sign or send the request");
  });
});

describe("deliverDue and sendTestEvent", () => {
  it("sends only this company's due rows", async () => {
    const { db, sent, deps } = setup();
    const out = await deliverDue(ACME, { db, deps: deps({ ok: true, status: 200, error: null }) });
    expect(out.map((o) => o.id)).toEqual(["dl-1"]);
    expect(sent.map((s) => s.url)).toEqual(["https://hooks.example.com/a"]);
  });
  it("never throws, even when the database does", async () => {
    const broken = { companyId: ACME, from: () => { throw new Error("db down"); } } as unknown as TenantDb;
    await expect(deliverDue(ACME, { db: broken, deps: setup().deps({ ok: true, status: 200, error: null }) })).resolves.toEqual([]);
  });
  it("queues and sends a webhook.test event at once", async () => {
    const { db, tables, sent, deps } = setup();
    const o = await sendTestEvent(db, "ep-1", deps({ ok: true, status: 200, error: null }));
    expect(o.status).toBe("delivered");
    const row = tables.webhook_deliveries.at(-1)!;
    expect(row).toMatchObject({ company_id: ACME, endpoint_id: "ep-1", event_type: "webhook.test", status: "delivered" });
    expect(String(row.event_id)).toMatch(/^evt_[0-9a-f-]{36}$/);
    expect(JSON.parse(sent[0].body)).toMatchObject({ type: "webhook.test", company_id: ACME });
  });
});

describe("secrets and the write path", () => {
  it("secrets are whsec_ + 32 random bytes, never repeated", () => {
    const a = generateWebhookSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a.slice(6), "base64url")).toHaveLength(32);
    expect(generateWebhookSecret()).not.toBe(a);
  });
  it("kickWebhooks never throws into the caller (outside a request scope, bad ids)", () => {
    expect(() => kickWebhooks(ACME)).not.toThrow();
    expect(() => kickWebhooks(null)).not.toThrow();
    expect(() => kickWebhooks("not-a-uuid")).not.toThrow();
  });
});

describe("encrypted outbox (docs/encryption.md)", () => {
  it("the stored payload holds the share count encrypted; the request carries the rendered summary", async () => {
    const saved = process.env.DATA_ENCRYPTION_KEY;
    process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    try {
      const { attachCodec, decodeRow, encodeInsertRows } = await import("@/lib/field-codec.server");
      const GRANT = "aaaaaaaa-0000-4000-8000-0000000000aa";
      const grant = encodeInsertRows("allocations", ACME, { id: GRANT, shares: 4321 }) as Row;
      const { tables, sent, deps } = setup();
      delivery(tables).payload = { id: "evt_1", type: "grant.created", company_id: ACME, data: { grant_id: GRANT, equity_type: "BSA", shares: grant.shares } };
      expect(JSON.stringify(delivery(tables).payload)).not.toContain("4321");
      // The same codec tenantDb applies, on the in-memory tables.
      const mem = memoryDb(ACME, tables) as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> };
      const db = {
        ...mem,
        from: (t: string) => {
          const q = mem.from(t);
          for (const op of ["select", "update", "insert"] as const) {
            const orig = q[op].bind(q);
            q[op] = (...a: unknown[]) => attachCodec(orig(...a), t, ACME, op);
          }
          // memoryDb resolves maybeSingle on its own (a real builder goes through then()).
          const one = q.maybeSingle.bind(q) as () => Promise<{ data: unknown; error: unknown }>;
          q.maybeSingle = async () => {
            const r = await one();
            return { ...r, data: decodeRow(t, ACME, r.data) };
          };
          return q;
        },
      } as unknown as TenantDb;
      const o = await attemptDelivery(db, "dl-1", deps({ ok: true, status: 200, error: null }));
      expect(o.status).toBe("delivered");
      const body = JSON.parse(sent[0].body);
      expect(body.data).toMatchObject({ grant_id: GRANT, shares: 4321, summary: "Grant of 4321 BSA created" });
      // At rest, still ciphertext.
      expect(JSON.stringify(delivery(tables).payload)).not.toContain("4321");
    } finally {
      if (saved === undefined) delete process.env.DATA_ENCRYPTION_KEY;
      else process.env.DATA_ENCRYPTION_KEY = saved;
    }
  });
});
