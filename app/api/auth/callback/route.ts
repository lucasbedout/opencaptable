import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { allowedEmailDomains, domainsLabel, hasAllowedDomain, isAdminEmail } from "@/lib/auth-config";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const token_hash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = searchParams.get("next") ?? "/dashboard";

  const supabase = await createClient();

  let user = null;

  // Handle magic link (OTP) verification
  if (token_hash && type) {
    const { data, error } = await supabase.auth.verifyOtp({
      token_hash,
      type: type as "email" | "signup" | "recovery",
    });

    if (error) {
      console.error("OTP verification error:", error.message);
      return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(error.message)}`);
    }

    user = data.user;
  }

  // Handle OAuth code exchange (if needed later)
  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (error) {
      console.error("Code exchange error:", error.message);
      return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(error.message)}`);
    }

    user = data.user;
  }

  // If we have a user, ensure profile exists
  if (user) {
    const { data: existingProfile } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();

    // SECURITY: decide access server-side (the login form check is only a convenience).
    // With allowed domains configured: the domain decides. Without: invite-only, the profile
    // must already exist (created by an admin or an agent).
    const inviteOnly = allowedEmailDomains().length === 0;
    const allowed = inviteOnly ? !!existingProfile : hasAllowedDomain(user.email);
    if (!allowed) {
      await supabase.auth.signOut();
      const message = inviteOnly
        ? "This app is invite-only. Ask an admin to add you."
        : `Access restricted to ${domainsLabel()} addresses.`;
      return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(message)}`);
    }

    if (!existingProfile) {
      // Create profile. Use the service-role client: the RLS INSERT policy now
      // only permits self-inserts with role = 'user' (anti self-escalation), so
      // provisioning an admin-email user's profile must bypass RLS here. The
      // role is derived server-side from the email allow-list, never the client.
      const role = isAdminEmail(user.email) ? "admin" : "user";

      const adminClient = createAdminClient();
      const { error: profileError } = await adminClient.from("profiles").insert({
        id: user.id,
        email: user.email!,
        full_name: (user.user_metadata?.full_name as string) || null,
        avatar_url: (user.user_metadata?.avatar_url as string) || null,
        role,
        updated_by: `self:${user.email}`,
        changed_via: "sign-in",
        change_reason: "First sign-in",
      });

      if (profileError) {
        console.error("Profile creation error:", profileError.message);
      }
    }

    // Redirect to destination
    return NextResponse.redirect(`${origin}${next}`);
  }

  // No user - something went wrong
  return NextResponse.redirect(`${origin}/login?error=auth_failed`);
}
