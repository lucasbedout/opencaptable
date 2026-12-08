// POST { code, next? } -> { ok, redirect }
// Lost authenticator: the signed-in person spends one of their own recovery codes. On success every
// second factor of their login (authenticator apps and passkeys) is removed, their other sessions are signed out, an audit entry lands
// in each company where they are owner or admin, and they are sent to /mfa to set up a new
// authenticator (which issues a new set of codes and voids the old ones).
// Only ever acts on the session's own user. Rate limited per login and per IP, fail closed.
// There is no transactional mail path in this app (Supabase sends only sign-in links), so no email
// is sent: the audit entry is the trace.
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getSessionUser } from "@/lib/tenant";
import { clientIp, rateLimit } from "@/lib/rate-limit.server";
import { recoverAttemptAllowed } from "@/lib/mfa-recovery";
import { safeNext } from "@/lib/auth-redirect";
import {
  auditMfaReset,
  consumeRecoveryCode,
  deleteSecondFactors,
  loginCompanyRoles,
  RecoveryError,
  revokeSessions,
} from "@/lib/mfa-recovery.server";

export const dynamic = "force-dynamic";

async function currentSessionId(): Promise<string | null> {
  try {
    const { data } = await (await createClient()).auth.getClaims();
    const id = data?.claims?.session_id;
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userId = session.user.id;

  if (!(await recoverAttemptAllowed(userId, clientIp(request), rateLimit)))
    return NextResponse.json({ error: "rate_limited", message: "Too many attempts. Wait 15 minutes and try again." }, { status: 429 });

  let body: { code?: unknown; next?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  try {
    if (!(await consumeRecoveryCode(userId, body.code)))
      return NextResponse.json({ error: "invalid_code", message: "This recovery code is not valid or was already used." }, { status: 400 });

    const removed = await deleteSecondFactors(userId);
    const signedOutOthers = await revokeSessions(userId, await currentSessionId());
    const adminOf = (await loginCompanyRoles(userId)).filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.companyId);
    await auditMfaReset({ kind: "recovery_code", userId, email: session.user.email ?? null }, `self:${session.user.email ?? userId}`, adminOf);

    const next = safeNext(typeof body.next === "string" ? body.next : null, "/admin");
    return NextResponse.json(
      { ok: true, factorsRemoved: removed, signedOutOthers, emailSent: false, redirect: `/mfa?next=${encodeURIComponent(next)}` },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    const err = e instanceof RecoveryError ? e : new RecoveryError("Could not reset your authenticator");
    console.error("[mfa-recover]", err.message);
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
}
