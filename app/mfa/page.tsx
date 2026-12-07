import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getSessionUser } from "@/lib/tenant";
import { MfaClient } from "./mfa-client";

export const dynamic = "force-dynamic";

function safeNext(raw: string | undefined): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/admin";
}

// Owners and admins of a company that requires MFA verify a TOTP code before any admin action or
// document download. Holders may turn it on too (optional).
export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const session = await getSessionUser();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/mfa?next=${safeNext(next)}`)}`);
  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        {safeNext(next) === "/onboarding" && <p className="text-xs text-muted-foreground mb-2">Step 3 of 4</p>}
        <Card>
          <CardHeader>
            <CardTitle>Authenticator</CardTitle>
            <CardDescription>
              Admins confirm a code from their authenticator app before changing the cap table or opening documents.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {session.aal === "aal2" ? (
              <p className="text-sm">
                Already verified in this session. <a className="text-primary underline" href={safeNext(next)}>Continue</a>
              </p>
            ) : (
              <MfaClient next={safeNext(next)} />
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
