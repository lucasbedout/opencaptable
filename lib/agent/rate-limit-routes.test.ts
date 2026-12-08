import { beforeEach, describe, expect, it, vi } from "vitest";

// R2-12: when the database is down the limiter cannot count. /api/mcp and /api/agent/* answer 503
// with Retry-After ("Service unavailable, retry"), not 429. Over the limit is still 429; no token is
// still 401.

const { box } = vi.hoisted(() => ({ box: { outcome: "allowed" as "allowed" | "limited" | "unavailable", agent: null as unknown } }));

vi.mock("@/lib/rate-limit.server", () => ({
  rateLimitCheck: async () => box.outcome,
  rateLimit: async () => box.outcome === "allowed",
  clientIp: () => "203.0.113.9",
}));
vi.mock("@/lib/agent/auth", () => ({ authenticateAgent: async () => box.agent, recordClientName: async (a: unknown) => a }));
vi.mock("@/lib/tenant", () => ({ companyById: async () => null }));
vi.mock("@/lib/brand.server", () => ({ brandFor: () => ({ companyName: "Acme", currency: "EUR" }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import * as mcp from "@/app/api/mcp/route";
import * as rest from "@/app/api/agent/[tool]/route";

const call = () => new Request("https://app.test/api/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
const params = { params: Promise.resolve({ tool: "get_cap_table" }) };

beforeEach(() => {
  box.outcome = "allowed";
  box.agent = null;
});

describe("rate limiter unavailable", () => {
  it("MCP: 503 + Retry-After + JSON-RPC -32603", async () => {
    box.outcome = "unavailable";
    const r = (await mcp.POST(call()))!;
    expect(r.status).toBe(503);
    expect(r.headers.get("Retry-After")).toBe("5");
    const body = await r.json();
    expect(body.error).toMatchObject({ code: -32603, message: "Service unavailable, retry in a few seconds." });
  });

  it("REST: 503 + Retry-After + error unavailable", async () => {
    box.outcome = "unavailable";
    const r = (await rest.POST(new Request("https://app.test/api/agent/get_cap_table", { method: "POST", body: "{}" }), params))!;
    expect(r.status).toBe(503);
    expect(r.headers.get("Retry-After")).toBe("5");
    expect((await r.json()).error).toBe("unavailable");
  });

  it("over the limit is still 429, a bad token still 401", async () => {
    box.outcome = "limited";
    expect((await mcp.POST(call()))!.status).toBe(429);
    expect((await rest.POST(new Request("https://app.test/api/agent/x", { method: "POST", body: "{}" }), params))!.status).toBe(429);
    box.outcome = "allowed";
    expect((await mcp.POST(call()))!.status).toBe(401);
    expect((await rest.POST(new Request("https://app.test/api/agent/x", { method: "POST", body: "{}" }), params))!.status).toBe(401);
  });
});
