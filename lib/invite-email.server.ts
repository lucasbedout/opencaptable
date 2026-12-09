import "server-only";
// THE one way the app emails someone on a company's behalf (an invitation). Every invite email goes
// through sendInviteEmail: hosted, it only emails people on the inviter's own domain
// (lib/invite-domain.ts), then counts the email against the company's caps (lib/invite-limits.ts),
// sends it or holds it back, and alerts the operator the first time a company hits a cap in a day.
// lib/invite-paths.test.ts fails when another file passes `invite:` to sendMagicLink.
//
// Holders added by CSV import, the onboarding import or agent tools get a login and no email: the
// admin invites them from /admin, which comes back here.
import { appConfig } from "@/lib/app-config";
import { emailDomainOf, isDisposableDomain } from "@/lib/disposable-email.server";
import { inviteDomainDecision } from "@/lib/invite-domain";
import { inviteCapAlertText, inviteCapDecision, invitePausedMessage } from "@/lib/invite-limits";
import { sendMagicLink } from "@/lib/magic-link.server";
import { sendAlert } from "@/lib/monitoring.server";
import { rateLimit } from "@/lib/rate-limit.server";
import { isHostedMode } from "@/lib/tenant";
import type { TenantDb } from "@/lib/tenant-db";

export interface InviteEmailResult {
  emailSent: boolean;
  /** Set when the email was held back: what the admin reads. */
  emailPaused: string | null;
  /** Why it was held back: the same-domain rule, a cap, or the counter being unreachable. */
  emailPausedReason: "other_domain" | "personal_inviter" | "cap" | "unavailable" | null;
  /** Set when sending was tried and failed. */
  emailError: string | null;
  /** Where the invitee signs in, for the admin to share when no email went out. */
  signInUrl: string;
}

/** Who invited: name and email when both are known, so the invitee can check who it is. */
export function inviterLabel(fullName: string | null | undefined, email: string | null | undefined): string {
  const name = (fullName ?? "").trim();
  const mail = (email ?? "").trim();
  if (name && mail && name.toLowerCase() !== mail.toLowerCase()) return `${name} (${mail})`;
  return mail || name || "An admin";
}

export async function sendInviteEmail(
  company: { id: string; name: string; db: TenantDb },
  invite: { userId: string; email: string; inviterName: string | null; inviterEmail: string | null }
): Promise<InviteEmailResult> {
  const signInUrl = `${appConfig().appUrl.replace(/\/$/, "")}/login`;
  let reservation: Awaited<ReturnType<TenantDb["reserveInviteEmail"]>> | null = null;

  // Same-domain rule and caps protect the hosted service's sending domain. A self-hosted install
  // sends from its own.
  if (isHostedMode()) {
    // Only people on the inviter's own domain get an email, never from a personal address. Checked
    // before the caps: these invites are not counted and raise no alert.
    const domain = inviteDomainDecision(emailDomainOf(invite.inviterEmail ?? ""), emailDomainOf(invite.email), (d) => isDisposableDomain(d));
    if (!domain.allowed) return { emailSent: false, emailPaused: domain.message, emailPausedReason: domain.reason, emailError: null, signInUrl };
    try {
      reservation = await company.db.reserveInviteEmail(emailDomainOf(invite.email));
    } catch (e) {
      // Fail closed: no counter, no email. The person is added; the admin shares the link.
      console.error("[invite-email] reserve", e instanceof Error ? e.message : String(e));
      return {
        emailSent: false,
        emailPaused: "Invite saved. We could not send the email right now; share the link yourself or try again later.",
        emailPausedReason: "unavailable",
        emailError: null,
        signInUrl,
      };
    }
    const now = new Date(reservation.now);
    const companyCreatedAt = new Date(reservation.company_created_at);
    const decision = inviteCapDecision({
      companyCreatedAt,
      now,
      sentLast24h: reservation.sent_last_24h,
      sentFirstWeek: reservation.sent_first_week,
    });
    if (!decision.allowed) {
      await company.db.settleInviteEmail(reservation.id, "paused").catch((e) => console.error("[invite-email] settle", e));
      // First time in a day for this company, and at most 20 such alerts a day overall.
      if ((await rateLimit(`invite-cap-alert:${company.id}`, 1, 86400)) && (await rateLimit("invite-cap-alert", 20, 86400))) {
        await sendAlert(
          inviteCapAlertText({
            companyId: company.id,
            companyCreatedAt,
            now,
            decision,
            sentLast24h: reservation.sent_last_24h - 1,
            sentFirstWeek: reservation.sent_first_week - 1,
            domains: reservation.domains_last_24h,
          })
        ).catch((e) => console.error("[invite-email] alert", e));
      }
      return { emailSent: false, emailPaused: invitePausedMessage(decision), emailPausedReason: "cap", emailError: null, signInUrl };
    }
  }

  const mailError = await sendMagicLink(invite.email, {
    next: "/dashboard",
    createUser: false,
    invite: { userId: invite.userId, companyName: company.name, inviterName: inviterLabel(invite.inviterName, invite.inviterEmail) },
  });
  if (reservation)
    await company.db.settleInviteEmail(reservation.id, mailError ? "failed" : "sent").catch((e) => console.error("[invite-email] settle", e));
  return { emailSent: !mailError, emailPaused: null, emailPausedReason: null, emailError: mailError, signInUrl };
}
