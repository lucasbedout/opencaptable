import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

// Fixed-window rate limits stored in Postgres (public.rate_limit_hit, service role only), so they
// hold across serverless instances. Buckets are hashed: no email or IP is stored in clear.

export function bucketKey(...parts: (string | null | undefined)[]): string {
  return createHash("sha256").update(parts.map((p) => (p ?? "").toLowerCase()).join("|")).digest("hex").slice(0, 40);
}

export type RateLimitOutcome = "allowed" | "limited" | "unavailable";

/**
 * Count one call. "unavailable" when the counter cannot be reached (database down): callers that
 * can tell the client to retry later (503) use this; rateLimit() below fails closed on it.
 */
export async function rateLimitCheck(bucket: string, max: number, windowSeconds: number): Promise<RateLimitOutcome> {
  try {
    const { data, error } = await createAdminClient().rpc("rate_limit_hit", {
      p_bucket: bucketKey(bucket),
      p_max: max,
      p_window_seconds: windowSeconds,
    });
    if (error) {
      console.error("[rate-limit]", error.message);
      return "unavailable";
    }
    return data === true ? "allowed" : "limited";
  } catch (e) {
    console.error("[rate-limit]", e instanceof Error ? e.message : String(e));
    return "unavailable";
  }
}

/** true when the call is allowed. Fails closed (false) when the limiter cannot be reached. */
export async function rateLimit(bucket: string, max: number, windowSeconds: number): Promise<boolean> {
  return (await rateLimitCheck(bucket, max, windowSeconds)) === "allowed";
}

/** Best-effort client IP (Vercel sets x-forwarded-for). */
export function clientIp(request: Request): string {
  return (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";
}
