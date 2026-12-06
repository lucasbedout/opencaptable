import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ensureProfile } from "@/lib/accounts.server";
import { isHostedMode, membershipsOf } from "@/lib/tenant";
import { selfHostJoin } from "@/lib/self-host.server";

/** Only same-site relative paths: never an open redirect. */
function safeNext(raw: string | null): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.includes("\\") ? raw : "/dashboard";
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const token_hash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = safeNext(searchParams.get("next"));

  const supabase = await createClient();
  let user = null;

  // Magic link (OTP) verification
  if (token_hash && type) {
    const { data, error } = await supabase.auth.verifyOtp({ token_hash, type: type as "email" | "signup" | "recovery" | "magiclink" });
    if (error) return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(error.message)}`);
    user = data.user;
  }

  // PKCE code exchange (magic link with PKCE, Google OAuth)
  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(error.message)}`);
    user = data.user;
  }

  if (!user) return NextResponse.redirect(`${origin}/login?error=auth_failed`);

  try {
    // Global identity row (id + email). Company roles live in company_members.
    await ensureProfile(user.id, user.email ?? "", (user.user_metadata?.full_name as string) || null);

    if (isHostedMode()) {
      // Anyone may sign in; what they see depends only on their memberships. No company yet:
      // create one (signup) or wait for an invite.
      const memberships = await membershipsOf(user.id);
      if (memberships.length === 0) return NextResponse.redirect(`${origin}/onboarding`);
      return NextResponse.redirect(`${origin}${next}`);
    }

    // SECURITY: decide access server-side (the login form check is only a convenience).
    const refusal = await selfHostJoin(user);
    if (refusal) {
      await supabase.auth.signOut();
      return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(refusal)}`);
    }
    return NextResponse.redirect(`${origin}${next}`);
  } catch (e) {
    console.error("[auth callback]", e);
    await supabase.auth.signOut();
    return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent("Sign-in failed. Try again.")}`);
  }
}
