// The signed-in person's own authenticator recovery codes.
//   GET   -> { remaining }                 unused codes left (a count, never a code)
//   POST  -> { codes }                     a new set, shown once; every older code stops working.
//                                          Needs a TOTP-verified (aal2) session.
// Codes are never logged and never returned again after this response.
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/tenant";
import { rateLimit } from "@/lib/rate-limit.server";
import { issueRecoveryCodes, RecoveryError, remainingRecoveryCodes } from "@/lib/mfa-recovery.server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ remaining: await remainingRecoveryCodes(session.user.id) }, { headers: NO_STORE });
  } catch (e) {
    const err = e instanceof RecoveryError ? e : new RecoveryError("Could not read your recovery codes");
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
}

export async function POST() {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.aal !== "aal2")
    return NextResponse.json({ error: "mfa_required", message: "Verify your authenticator code first (/mfa)." }, { status: 403 });
  if (!(await rateLimit(`mfa-codes:user:${session.user.id}`, 10, 3600)))
    return NextResponse.json({ error: "rate_limited", message: "Too many requests. Try again later." }, { status: 429 });
  try {
    const codes = await issueRecoveryCodes(session.user.id);
    return NextResponse.json({ codes }, { headers: NO_STORE });
  } catch (e) {
    const err = e instanceof RecoveryError ? e : new RecoveryError("Could not create recovery codes");
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
}
