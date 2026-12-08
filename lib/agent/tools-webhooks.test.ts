import { describe, expect, it, vi } from "vitest";
import { memoryDb } from "@/lib/test/memory-db";
import type { AgentIdentity } from "./auth";

// list_webhooks: read-only, the token's company only, never a secret.

const ACME = "aaaa0000-0000-4000-8000-00000000000a";
const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";
const { tables } = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]> }));

vi.mock("@/lib/tenant-db", async (orig) => ({
  ...(await orig<typeof import("@/lib/tenant-db")>()),
  tenantDb: (companyId: string) => memoryDb(companyId, tables),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const { runTool, TOOLS } = await import("./tools");

const agent = (scopes: ("read" | "write")[] = ["read"]): AgentIdentity => ({
  id: "t",
  companyId: ACME,
  name: "bot",
  scopes,
  mode: "approval",
  actor: "agent:bot",
  via: "api",
  clientName: null,
});

tables.webhook_endpoints = [
  { id: "ep-a", company_id: ACME, url: "https://hooks.acme.test", events: ["grant.created"], active: true, failure_count: 0, secret_ciphertext: "ACME-CIPHER", created_at: "1" },
  { id: "ep-g", company_id: GLOBEX, url: "https://hooks.globex.test", events: ["grant.created"], active: true, failure_count: 0, secret_ciphertext: "GLOBEX-CIPHER", created_at: "1" },
];
tables.webhook_deliveries = [
  { id: "d-a", company_id: ACME, endpoint_id: "ep-a", event_type: "grant.created", status: "delivered", attempts: 1, payload: { secret: "no" } },
  { id: "d-g", company_id: GLOBEX, endpoint_id: "ep-g", event_type: "grant.created", status: "failed", attempts: 6, payload: {} },
];

describe("list_webhooks", () => {
  it("is a read tool registered in TOOLS", () => {
    const t = TOOLS.find((x) => x.name === "list_webhooks");
    expect(t?.scope).toBe("read");
    expect(TOOLS.filter((x) => x.name.includes("webhook")).map((x) => x.name)).toEqual(["list_webhooks"]);
  });
  it("lists the token's company only, without secrets or payloads", async () => {
    const r = (await runTool("list_webhooks", {}, { agent: agent() })) as { webhooks: unknown[]; recent_deliveries: unknown[] };
    const text = JSON.stringify(r);
    expect(r.webhooks).toHaveLength(1);
    expect(r.recent_deliveries).toHaveLength(1);
    expect(text).toContain("hooks.acme.test");
    expect(text).not.toContain("globex");
    expect(text).not.toContain("CIPHER");
    expect(text).not.toContain("payload");
  });
  it("can leave deliveries out, and refuses a smuggled company id", async () => {
    const r = (await runTool("list_webhooks", { include_deliveries: false }, { agent: agent() })) as Record<string, unknown>;
    expect(r.recent_deliveries).toBeUndefined();
    await expect(runTool("list_webhooks", { company_id: GLOBEX }, { agent: agent() })).rejects.toThrow(/Unknown argument/);
  });
});
