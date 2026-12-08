import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import {
  AGENT_LIMIT,
  ANON_LIMIT,
  RATE_WINDOW_SECONDS,
  agentBucket,
  checkAgentRateLimit,
  rateLimitMessage,
  retryAfterSeconds,
  UNAVAILABLE_RETRY_SECONDS,
} from "./rate-limit";

/** The same fixed-window rule as public.rate_limit_hit, in memory. */
function fakeCounter(nowMs: () => number) {
  const hits = new Map<string, number>();
  return async (bucket: string, max: number, windowSeconds: number) => {
    const w = Math.floor(nowMs() / 1000 / windowSeconds) * windowSeconds;
    const k = `${bucket}@${w}`;
    const n = (hits.get(k) ?? 0) + 1;
    hits.set(k, n);
    return n <= max;
  };
}

const req = (ip = "203.0.113.7") =>
  new Request("https://app.test/api/mcp", { method: "POST", headers: { "x-forwarded-for": `${ip}, 10.0.0.1` } });

describe("agent rate limit", () => {
  it("allows 60 calls a minute per token, then refuses with Retry-After (QA: 300 rapid calls, no 429)", async () => {
    let now = Date.UTC(2026, 11, 7, 12, 0, 15);
    const hit = fakeCounter(() => now);
    const agent = { id: "token-a" };
    const results = [];
    for (let i = 0; i < 300; i++) results.push(await checkAgentRateLimit(req(), "mcp", agent, hit, now));
    expect(results.filter((r) => r.ok)).toHaveLength(AGENT_LIMIT);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, retryAfter: 45, limit: AGENT_LIMIT });
    // Another token is counted separately.
    expect((await checkAgentRateLimit(req(), "mcp", { id: "token-b" }, hit, now)).ok).toBe(true);
    // Next window: allowed again.
    now += RATE_WINDOW_SECONDS * 1000;
    expect((await checkAgentRateLimit(req(), "mcp", agent, hit, now)).ok).toBe(true);
  });

  it("limits unauthenticated calls per IP at 20 a minute", async () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0);
    const hit = fakeCounter(() => now);
    const ok = [];
    for (let i = 0; i < 25; i++) ok.push((await checkAgentRateLimit(req("198.51.100.1"), "api", null, hit, now)).ok);
    expect(ok.filter(Boolean)).toHaveLength(ANON_LIMIT);
    expect((await checkAgentRateLimit(req("198.51.100.2"), "api", null, hit, now)).ok).toBe(true);
  });

  it("buckets by token id (never the secret) or by channel + IP", () => {
    expect(agentBucket("mcp", { id: "t1" }, "1.2.3.4")).toEqual({ bucket: "agent-calls:token:t1", limit: AGENT_LIMIT });
    expect(agentBucket("api", null, "1.2.3.4")).toEqual({ bucket: "agent-calls:anon:api:1.2.3.4", limit: ANON_LIMIT });
  });

  it("fails closed when the counter refuses", async () => {
    const r = await checkAgentRateLimit(req(), "mcp", { id: "t" }, async () => false, Date.UTC(2026, 0, 1, 0, 0, 59));
    expect(r).toEqual({ ok: false, retryAfter: 1, limit: AGENT_LIMIT });
  });

  it("R2-12: an unreachable counter is 'unavailable' (503), not 'over the limit' (429)", async () => {
    const down = await checkAgentRateLimit(req(), "mcp", { id: "t" }, async () => "unavailable");
    expect(down).toEqual({ ok: false, unavailable: true, retryAfter: UNAVAILABLE_RETRY_SECONDS });
    const threw = await checkAgentRateLimit(req(), "api", null, async () => {
      throw new Error("fetch failed");
    });
    expect(threw).toMatchObject({ ok: false, unavailable: true });
    expect(rateLimitMessage(down as { retryAfter: number; unavailable: true })).toBe("Service unavailable, retry in a few seconds.");
    expect(await checkAgentRateLimit(req(), "mcp", { id: "t" }, async () => "limited", Date.UTC(2026, 0, 1, 0, 0, 30))).toEqual({
      ok: false,
      retryAfter: 30,
      limit: AGENT_LIMIT,
    });
    expect(await checkAgentRateLimit(req(), "mcp", { id: "t" }, async () => "allowed")).toEqual({ ok: true });
  });

  it("computes Retry-After within the window", () => {
    expect(retryAfterSeconds(60, Date.UTC(2026, 0, 1, 0, 0, 0))).toBe(60);
    expect(retryAfterSeconds(60, Date.UTC(2026, 0, 1, 0, 0, 59, 900))).toBe(1);
    expect(rateLimitMessage({ retryAfter: 12, limit: 60 })).toMatch(/60 per minute.*12 seconds/);
  });
});
