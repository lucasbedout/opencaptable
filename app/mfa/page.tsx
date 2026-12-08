import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCompanyContext, getSessionUser, isHostedMode } from "@/lib/tenant";
import { onboardingStepLabel, safeNext, SECOND_FACTOR_PROMPT } from "@/lib/auth-redirect";
import { secondFactorsToDelete, verifiedSecondFactors } from "@/lib/mfa-factors";
import { recordOnboardingEvent } from "@/lib/onboarding-events.server";
import { AddPasskey, MfaClient } from "./mfa-client";
import { RecoveryCodesManager } from "./recovery-codes";
import { remainingRecoveryCodes } from "@/lib/mfa-recovery.server";

/** Unused recovery codes of this login, or null when they cannot be read. */
async function recoveryCodesLeft(userId: string): Promise<number | null> {
  try {
    return await remainingRecoveryCodes(userId);
  } catch {
    return null;
  }
}

export const dynamic = "force-dynamic";

// Owners and admins of a company that requires MFA add a second factor (a passkey: Face ID, Touch ID,
// Windows Hello, a security key; or an authenticator app) before they apply drafts or open the admin,
// and verify it at sign-in and before any page once they have one. Holders have no admin power to
// protect: they go to /dashboard. The factors are read server-side (user.factors from the auth
// server), so the page never waits on the browser auth lock before showing the right screen.
export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string; from?: string }> }) {
  const params = await searchParams;
  const next = safeNext(params.next, "/admin");
  const session = await getSessionUser();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/mfa?next=${next}`)}`);

  const ctx = await getCompanyContext();
  if (!ctx) redirect(isHostedMode() ? "/onboarding" : "/login");
  if (!ctx.adminRole) redirect("/dashboard");

  const verified = verifiedSecondFactors(ctx.user.factors);
  const unverifiedIds = secondFactorsToDelete(ctx.user.factors)
    .filter((f) => f.status !== "verified")
    .map((f) => f.id);
  const enrolled = verified.length > 0;
  const aal2 = session.aal === "aal2";
  const codesLeft = aal2 ? await recoveryCodesLeft(session.user.id) : null;
  // Passkeys need WebAuthn MFA on in Supabase Auth; MFA_PASSKEYS says it is (lib/env.ts).
  const passkeys = process.env.MFA_PASSKEYS?.trim() === "true";
  const fromOnboarding = params.from === "onboarding" || next.startsWith("/onboarding");
  await recordOnboardingEvent({
    userId: ctx.user.id,
    companyId: ctx.companyId,
    step: "mfa_page_viewed",
    detail: `${aal2 ? "aal2" : enrolled ? "verify" : "enroll"} next=${next.split("?")[0]}`,
  });

  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        {fromOnboarding && !aal2 && !enrolled && <p className="text-xs text-muted-foreground mb-2">{onboardingStepLabel("secure")}</p>}
        <Card>
          <CardHeader>
            <CardTitle>{aal2 ? "Your second factor" : enrolled ? "Verify it's you" : "Add a second factor"}</CardTitle>
            <CardDescription>
              {aal2
                ? `Verified in this session. You can manage ${ctx.company.short_name}.`
                : enrolled
                  ? `Confirm it's you to manage ${ctx.company.short_name}.`
                  : SECOND_FACTOR_PROMPT}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {aal2 ? (
              <>
                <p className="text-sm">
                  <a className="text-primary underline" href={next}>
                    Continue
                  </a>
                </p>
                {passkeys && !verified.some((f) => f.type === "webauthn") && <AddPasskey />}
                <RecoveryCodesManager initialRemaining={codesLeft} />
              </>
            ) : (
              <MfaClient next={next} factors={verified.map((f) => ({ id: f.id, type: f.type }))} staleFactorIds={unverifiedIds} passkeys={passkeys} />
            )}
            <p className="mt-4 text-center text-xs text-muted-foreground">
              <a href="/logout" className="hover:underline">
                Sign out
              </a>
            </p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
