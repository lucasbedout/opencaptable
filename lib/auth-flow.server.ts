import "server-only";
import { cookies } from "next/headers";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { ensureProfile, clearInviteContext } from "@/lib/accounts.server";
import { ACTIVE_COMPANY_COOKIE, isHostedMode, membershipsOf } from "@/lib/tenant";
import { selfHostJoin } from "@/lib/self-host.server";
import { postSignInPath } from "@/lib/auth-redirect";

/**
 * After a verified sign-in (magic link POST on /auth/confirm, or a PKCE / Google code): make sure
 * the profile exists, apply self-host access rules, and pick where to go. Owners and admins of a
 * company requiring MFA go to /mfa first. Returns a same-site path, or `{ refusal }` (already
 * signed out) when the person may not use this install.
 */
export async function finishSignIn(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  user: User,
  next: string
): Promise<{ path: string } | { refusal: string }> {
  try {
    // Global identity row (id + email). Company roles live in company_members.
    await ensureProfile(user.id, user.email ?? "", (user.user_metadata?.full_name as string) || null);
    // The invite wording in the email template reads these; this sign-in used them up.
    await clearInviteContext(user);

    if (!isHostedMode()) {
      // SECURITY: decide access server-side (the login form check is only a convenience).
      const refusal = await selfHostJoin(user);
      if (refusal) {
        await supabase.auth.signOut();
        return { refusal };
      }
    }
    const memberships = await membershipsOf(user.id);
    const active = (await cookies()).get(ACTIVE_COMPANY_COOKIE)?.value ?? null;
    return { path: postSignInPath({ hosted: isHostedMode(), memberships, activeCompanyId: active, next }) };
  } catch (e) {
    console.error("[auth] finish sign-in", e);
    await supabase.auth.signOut();
    return { refusal: "Sign-in failed. Try again." };
  }
}
