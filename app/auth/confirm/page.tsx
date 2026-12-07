import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BrandMark } from "@/components/brand-mark";
import { appConfig } from "@/lib/app-config";
import { parseOtpType, safeNext } from "@/lib/auth-redirect";
import { verifiedCompanyLabel } from "@/lib/confirm-label.server";
import { isHostedMode } from "@/lib/tenant";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Continue", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = { token_hash?: string; type?: string; next?: string; company?: string; sig?: string };

// Landing page of every emailed sign-in or invite link. Rendering it changes nothing: email
// scanners and link previews that open the link do not burn the one-time token. The token is
// only verified when the person presses Continue (POST /api/auth/confirm).
export default async function ConfirmPage({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const type = parseOtpType(p.type);
  const valid = !!p.token_hash && !!type;
  const company = verifiedCompanyLabel(p.company, p.sig);
  const target = company ?? (isHostedMode() ? "Open Cap Table" : appConfig().companyShortName);

  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <BrandMark size={48} className="rounded-lg mb-4 mx-auto" />
        </div>
        <Card>
          {valid ? (
            <>
              <CardHeader className="text-center">
                <CardTitle className="text-lg">{company ? `Join ${company}` : "Sign in"}</CardTitle>
                <CardDescription>Press the button to finish signing in. The link works once.</CardDescription>
              </CardHeader>
              <CardContent>
                <form method="POST" action="/api/auth/confirm">
                  <input type="hidden" name="token_hash" value={p.token_hash} />
                  <input type="hidden" name="type" value={type!} />
                  <input type="hidden" name="next" value={safeNext(p.next)} />
                  <Button type="submit" className="w-full">
                    Continue to {target}
                  </Button>
                </form>
              </CardContent>
            </>
          ) : (
            <>
              <CardHeader className="text-center">
                <CardTitle className="text-lg">This link is not valid</CardTitle>
                <CardDescription>Ask for a new sign-in link.</CardDescription>
              </CardHeader>
              <CardContent>
                <Link href="/login">
                  <Button className="w-full">Go to sign in</Button>
                </Link>
              </CardContent>
            </>
          )}
        </Card>
      </div>
    </main>
  );
}
