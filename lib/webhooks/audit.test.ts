import { describe, expect, it } from "vitest";
import { describeChange, type AuditEntry } from "@/lib/activity";
import { webhookAuditRow } from "./audit";

// Webhook changes read as plain sentences in Activity, and never carry a secret.

const entry = (row: ReturnType<typeof webhookAuditRow> | Record<string, unknown>): AuditEntry =>
  ({ id: 1, created_at: "2026-12-08T00:00:00Z", approved_by: null, ...row }) as AuditEntry;
const URL_ = "https://hooks.example.com/oct";

describe("webhook audit entries", () => {
  it("describes each admin action", () => {
    expect(describeChange(entry(webhookAuditRow({ kind: "created", endpointId: "e", url: URL_, events: ["grant.created"] }, "admin:a@b.co")), {})).toBe(
      `added the webhook ${URL_}`
    );
    expect(describeChange(entry(webhookAuditRow({ kind: "disabled", endpointId: "e", url: URL_ }, "admin:a@b.co")), {})).toBe(`disabled the webhook ${URL_}`);
    expect(describeChange(entry(webhookAuditRow({ kind: "enabled", endpointId: "e", url: URL_ }, "admin:a@b.co")), {})).toBe(`enabled the webhook ${URL_}`);
    expect(describeChange(entry(webhookAuditRow({ kind: "rotated", endpointId: "e", url: URL_ }, "admin:a@b.co")), {})).toBe(
      `rotated the signing secret of the webhook ${URL_}`
    );
  });
  it("describes an automatic disable after failures", () => {
    const e = entry({
      actor: "system:webhooks",
      action: "UPDATE",
      entity: "webhook_endpoints",
      entity_id: "e",
      before: { url: URL_, active: true },
      after: { url: URL_, active: false, failure_count: 20 },
      source_document: null,
      reason: null,
      via: "webhooks",
      document_id: null,
    });
    expect(describeChange(e, {})).toBe(`disabled the webhook ${URL_} after 20 failed deliveries in a row`);
  });
  it("never stores a secret", () => {
    for (const kind of ["created", "enabled", "disabled", "rotated"] as const) {
      const row = webhookAuditRow(kind === "created" ? { kind, endpointId: "e", url: URL_, events: [] } : { kind, endpointId: "e", url: URL_ }, "admin:a");
      expect(JSON.stringify(row)).not.toMatch(/whsec_|ciphertext/);
    }
  });
});
