import "server-only";
import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { requireCompany, type CompanyContext } from "@/lib/tenant";
import { rateLimit } from "@/lib/rate-limit.server";

/**
 * The signed-in owner/admin of the active company (with MFA when the company requires it), or a
 * 401/403 response. `ctx.db` is the company-scoped client every admin route must use.
 */
export async function requireAdmin(
  opts: { owner?: boolean } = {}
): Promise<{ ctx: CompanyContext; user: User; actor: string } | { response: NextResponse }> {
  const guard = await requireCompany({ admin: true, owner: opts.owner });
  if ("response" in guard) return guard;
  return { ctx: guard.ctx, user: guard.ctx.user, actor: guard.ctx.actor };
}

/** 429 response when a bucket is over its limit, else null. */
export async function limitOr429(bucket: string, max: number, windowSeconds: number): Promise<NextResponse | null> {
  if (await rateLimit(bucket, max, windowSeconds)) return null;
  return NextResponse.json({ error: "rate_limited", message: "Too many requests. Try again later." }, { status: 429 });
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
