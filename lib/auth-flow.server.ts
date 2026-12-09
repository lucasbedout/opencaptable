import "server-only";
import { cookies } from "next/headers";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { ensureProfile, clearInviteContext } from "@/lib/accounts.server";
import { ACTIVE_COMPANY_COOKIE, isHostedMode, membershipRows } from "@/lib/tenant";
import { selfHostJoin } from "@/lib/self-host.server";
import { postSignInPath } from "@/lib/auth-redirect";
import { hasVerifiedSecondFactor } from "@/lib/mfa-factors";
import { recordOnboardingEvent } from "@/lib/onboarding-events.server";

/**
 * After a verified sign-in (magic link POST on /auth/confirm, or a PKCE / Google code): make sure
 * the profile exists, apply self-host access rules, and pick where to go. Owners and admins of a
 * company requiring MFA who have a second factor go to /mfa first; those who never enrolled one are
 * asked later (when they apply drafts or open the admin). Returns a same-site path, or `{ refusal }` (already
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
    // Active memberships only; invitations waiting for an answer are shown first (/invitations).
    const { active: memberships, invited } = await membershipRows(user.id);
    const active = (await cookies()).get(ACTIVE_COMPANY_COOKIE)?.value ?? null;
    // The session just created reads the login's factors from the auth server (user.factors as fallback).
    const listed = await supabase.auth.mfa.listFactors().catch(() => null);
    const enrolled = hasVerifiedSecondFactor(listed?.data?.all ?? user.factors);
    const path = postSignInPath({ hosted: isHostedMode(), memberships, activeCompanyId: active, next, enrolled, pendingInvitations: invited });
    const company = memberships.find((m) => m.company_id === active) ?? memberships[0];
    await recordOnboardingEvent({ userId: user.id, companyId: company?.company_id ?? null, step: "signed_in", detail: path.split("?")[0] });
    return { path };
  } catch (e) {
    console.error("[auth] finish sign-in", e);
    await supabase.auth.signOut();
    return { refusal: "Sign-in failed. Try again." };
  }
}
