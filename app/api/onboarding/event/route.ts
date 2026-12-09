// POST { step, detail?, factorType? } -> 204. Onboarding funnel steps only a browser sees:
//   mfa_enroll_started  the person chose a second factor (detail: "totp" or "webauthn")
//   mfa_enroll_error    enrolling or verifying failed (detail: the error message, scrubbed, 300 chars)
//   mfa_verified        the second factor was verified (accepted only when the session is aal2)
// Session required, rate-limited per login, step allowlist (lib/onboarding-events.ts). Every other
// step is recorded by the server itself. Never returns data.
import { NextResponse } from "next/server";
import { getCompanyContext, getSessionUser } from "@/lib/tenant";
import { rateLimit } from "@/lib/rate-limit.server";
import { isClientStep } from "@/lib/onboarding-events";
import { recordOnboardingEvent } from "@/lib/onboarding-events.server";

export const dynamic = "force-dynamic";

const done = () => new NextResponse(null, { status: 204 });

export async function POST(request: Request) {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const text = await request.text().catch(() => "");
  if (text.length > 2_000) return NextResponse.json({ error: "Body too large" }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  if (!isClientStep(body.step)) return NextResponse.json({ error: "Unknown step" }, { status: 400 });
  if (!(await rateLimit(`onboarding-event:${session.user.id}`, 60, 3600))) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  const factorType = body.factorType === "webauthn" || body.factorType === "totp" ? body.factorType : null;
  let detail: string | null = typeof body.detail === "string" ? body.detail : null;
  if (body.step === "mfa_verified") {
    // Only a session that really is aal2 counts; the detail is the factor type, nothing else.
    if (session.aal !== "aal2") return done();
    detail = factorType;
  } else if (body.step === "mfa_enroll_started") {
    detail = factorType;
  } else if (factorType) {
    detail = `${factorType}: ${detail ?? ""}`;
  }
  const ctx = await getCompanyContext().catch(() => null);
  await recordOnboardingEvent({
    userId: session.user.id,
    companyId: ctx?.companyId ?? null,
    step: body.step,
    detail,
    userAgent: request.headers.get("user-agent"),
  });
  return done();
}
