import "server-only";
import { clientIp, rateLimitCheck } from "@/lib/rate-limit.server";
import type { AgentIdentity } from "./auth";

// Rate limits for /api/mcp and /api/agent/*. Postgres fixed-window counters (public.rate_limit_hit,
// service role only), so the limit holds across serverless instances. No new infrastructure.
//   - authenticated: AGENT_LIMIT requests per window per token;
//   - unauthenticated (missing / bad token): ANON_LIMIT per window per client IP, so token guessing
//     is slow. A bad token still gets its 401 until the IP is over the limit, then 429.
// Like every limiter in this app it fails closed: if the counter cannot be reached, the call is refused.
// That refusal is a 503 "service unavailable, retry" (R2-12), not a 429: the caller did nothing wrong.

export const RATE_WINDOW_SECONDS = 60;
export const AGENT_LIMIT = 60;
export const ANON_LIMIT = 20;

/** Retry-After (seconds) when the limiter itself is unavailable. */
export const UNAVAILABLE_RETRY_SECONDS = 5;

export type RateLimitDecision =
  | { ok: true }
  | { ok: false; unavailable?: false; retryAfter: number; limit: number }
  | { ok: false; unavailable: true; retryAfter: number };

/** What the counter answers: true / "allowed" = allowed, false / "limited" = over the limit, "unavailable" = unreachable. */
export type HitFn = (bucket: string, max: number, windowSeconds: number) => Promise<boolean | "allowed" | "limited" | "unavailable">;

/** Seconds until the current fixed window (aligned on the epoch, like rate_limit_hit) ends. Pure. */
export function retryAfterSeconds(windowSeconds: number, nowMs: number = Date.now()): number {
  const now = Math.floor(nowMs / 1000);
  const left = windowSeconds - (now % windowSeconds);
  return Math.max(1, Math.min(windowSeconds, left));
}

/** The bucket a request counts against. Pure. Tokens by id (never the secret), anonymous calls by IP. */
export function agentBucket(channel: "mcp" | "api", agent: Pick<AgentIdentity, "id"> | null, ip: string): { bucket: string; limit: number } {
  return agent
    ? { bucket: `agent-calls:token:${agent.id}`, limit: AGENT_LIMIT }
    : { bucket: `agent-calls:anon:${channel}:${ip}`, limit: ANON_LIMIT };
}

/** Count this request and decide. `hit` is injectable for tests. */
export async function checkAgentRateLimit(
  request: Request,
  channel: "mcp" | "api",
  agent: Pick<AgentIdentity, "id"> | null,
  hit: HitFn = rateLimitCheck,
  nowMs: number = Date.now()
): Promise<RateLimitDecision> {
  const { bucket, limit } = agentBucket(channel, agent, clientIp(request));
  let r: Awaited<ReturnType<HitFn>>;
  try {
    r = await hit(bucket, limit, RATE_WINDOW_SECONDS);
  } catch {
    r = "unavailable";
  }
  if (r === true || r === "allowed") return { ok: true };
  if (r === "unavailable") return { ok: false, unavailable: true, retryAfter: UNAVAILABLE_RETRY_SECONDS };
  return { ok: false, retryAfter: retryAfterSeconds(RATE_WINDOW_SECONDS, nowMs), limit };
}

export const UNAVAILABLE_MESSAGE = "Service unavailable, retry in a few seconds.";

/** Message shared by both routes. */
export function rateLimitMessage(d: { retryAfter: number; limit?: number; unavailable?: boolean }): string {
  if (d.unavailable) return UNAVAILABLE_MESSAGE;
  return `Too many requests: at most ${d.limit} per minute. Retry after ${d.retryAfter} seconds.`;
}
