import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { getCompanyContext, getSessionUser, isHostedMode } from "@/lib/tenant";
import { onboardingStepLabel, safeNext } from "@/lib/auth-redirect";
import { MfaClient } from "./mfa-client";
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

/** The verified TOTP factor of this login, read server-side (never waits on the browser auth lock). */
async function verifiedTotpFactorId(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error || !data) return null;
    return data.totp.find((f) => f.status === "verified")?.id ?? null;
  } catch {
    return null;
  }
}

// Owners and admins of a company that requires MFA verify a TOTP code at sign-in and before any
// admin action or document download. Holders have no admin power to protect: they go to /dashboard.
export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const raw = (await searchParams).next;
  const next = safeNext(raw, "/admin");
  const session = await getSessionUser();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/mfa?next=${next}`)}`);

  const ctx = await getCompanyContext();
  if (!ctx) redirect(isHostedMode() ? "/onboarding" : "/login");
  if (!ctx.adminRole) redirect("/dashboard");

  const factorId = session.aal === "aal2" ? null : await verifiedTotpFactorId();
  const enrolled = !!factorId;
  const codesLeft = session.aal === "aal2" ? await recoveryCodesLeft(session.user.id) : null;

  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        {next === "/onboarding" && <p className="text-xs text-muted-foreground mb-2">{onboardingStepLabel("authenticator")}</p>}
        <Card>
          <CardHeader>
            <CardTitle>{enrolled ? "Verify it's you" : "Set up your authenticator"}</CardTitle>
            <CardDescription>
              {enrolled
                ? `Enter the 6-digit code from your authenticator app to manage ${ctx.company.short_name}.`
                : "Admins confirm a code from an authenticator app before changing the cap table or opening documents."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {session.aal === "aal2" ? (
              <p className="text-sm">
                Already verified in this session. <a className="text-primary underline" href={next}>Continue</a>
              </p>
            ) : null}
            {session.aal === "aal2" ? (
              <RecoveryCodesManager initialRemaining={codesLeft} />
            ) : (
              <MfaClient next={next} verifiedFactorId={factorId} />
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
