import "server-only";
import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { requireCompany, type CompanyContext } from "@/lib/tenant";
import { rateLimit } from "@/lib/rate-limit.server";
import { onboardingAccessFor } from "@/lib/onboarding.server";
import { SECOND_FACTOR_PROMPT } from "@/lib/auth-redirect";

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

/**
 * The ONLY guard that relaxes MFA, and only for the onboarding import routes
 * (/api/onboarding/upload, /api/onboarding/import): upload a file, preview it, create drafts.
 * Allows an owner / admin of the active company when MFA is satisfied (aal2, or the company does not
 * require it), OR when they have never enrolled a second factor and the company holds no applied
 * cap-table data yet (`deferred`). Everyone else: 401 / 403 (mfa_required for an owner / admin who
 * has a second factor at aal1, or whose company already holds data). Drafts are written through
 * ctx.db (tenantDb, service role) as before; nothing here applies them or reads applied data.
 */
export async function requireOnboardingOwner(): Promise<
  { ctx: CompanyContext; user: User; actor: string; deferred: boolean } | { response: NextResponse }
> {
  const guard = await requireCompany();
  if ("response" in guard) return guard;
  const ctx = guard.ctx;
  const access = await onboardingAccessFor(ctx);
  if (access === "forbidden") return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  if (access === "step_up")
    return {
      response: NextResponse.json(
        {
          error: "mfa_required",
          message: ctx.mfaEnrolled ? "Verify your second factor first (/mfa)." : SECOND_FACTOR_PROMPT,
          redirect: "/mfa?next=%2Fonboarding%2Fimport",
        },
        { status: 403 }
      ),
    };
  return { ctx, user: ctx.user, actor: ctx.actor, deferred: access === "deferred" };
}

/** 429 response when a bucket is over its limit, else null. */
export async function limitOr429(bucket: string, max: number, windowSeconds: number): Promise<NextResponse | null> {
  if (await rateLimit(bucket, max, windowSeconds)) return null;
  return NextResponse.json({ error: "rate_limited", message: "Too many requests. Try again later." }, { status: 429 });
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
