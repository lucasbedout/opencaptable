import "server-only";
import { createClient } from "@supabase/supabase-js";
import { appConfig } from "@/lib/app-config";
import { safeNext } from "@/lib/auth-redirect";
import { clearInviteContextById, setInviteContext } from "@/lib/accounts.server";
import { signCompanyLabel } from "@/lib/confirm-label.server";

export interface InviteInfo {
  /** The invitee's login id (set up by ensureLogin). */
  userId: string;
  /** Company name shown in the email and on the confirm page. */
  companyName: string;
  /** Who invited them: their name in that company, or their email. */
  inviterName: string;
}

/** The emailRedirectTo of a link. The template appends `&token_hash=...&type=email`. */
export function magicLinkRedirect(appUrl: string, next: string, companyLabel?: { name: string; sig: string } | null): string {
  const params = new URLSearchParams({ next: safeNext(next) });
  if (companyLabel) {
    params.set("company", companyLabel.name);
    params.set("sig", companyLabel.sig);
  }
  return `${appUrl.replace(/\/$/, "")}/api/auth/callback?${params.toString()}`;
}

/**
 * Send a Supabase magic link from the server (anon key, no session). Callers rate-limit first.
 * `createUser: false` for invites: the login was created by the inviting company already.
 * `invite`: the email names the company and the inviter (template reads the login's metadata),
 * and the confirm page says "Continue to <Company>" (signed label in the link).
 */
export async function sendMagicLink(
  email: string,
  opts: { next?: string; createUser?: boolean; invite?: InviteInfo } = {}
): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return "Supabase is not configured";
  const supabase = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });

  let label: { name: string; sig: string } | null = null;
  if (opts.invite) {
    const name = opts.invite.companyName.slice(0, 120);
    try {
      await setInviteContext(opts.invite.userId, { company: name, from: opts.invite.inviterName });
    } catch (e) {
      // The plain sign-in email still goes out.
      console.error("[magic-link] invite context", e);
    }
    const sig = signCompanyLabel(name);
    label = sig ? { name, sig } : null;
  }

  try {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: magicLinkRedirect(appConfig().appUrl, opts.next ?? "/dashboard", label),
        shouldCreateUser: opts.createUser ?? true,
      },
    });
    return error ? error.message : null;
  } finally {
    // Supabase rendered the email during that request: the invite wording is used up. Removed now
    // so the next ordinary sign-in email of this login never names the inviter or the company (the
    // sign-in callback clears it again as a backstop).
    if (opts.invite) await clearInviteContextById(opts.invite.userId);
  }
}
