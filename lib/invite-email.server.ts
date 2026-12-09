import "server-only";
// THE one way the app emails someone on a company's behalf (an invitation). Every invite email goes
// through sendInviteEmail: hosted, it only emails people on the inviter's own domain
// (lib/invite-domain.ts), never names a company whose name reads as a link, counts the email against
// the recipient's cap across all companies (1 a day, 3 a week, on an HMAC of the address), then
// against the company's caps (lib/invite-limits.ts), sends it or holds it back, and alerts the
// operator the first time a company hits a cap in a day. The invitee still has to accept the
// invitation in the app (company_members.status, lib/invitations.server.ts).
// lib/invite-paths.test.ts fails when another file passes `invite:` to sendMagicLink.
//
// Holders added by CSV import, the onboarding import or agent tools get a login and no email: the
// admin invites them from /admin, which comes back here.
import { createHmac } from "node:crypto";
import { appConfig } from "@/lib/app-config";
import { emailDomainOf, isDisposableDomain } from "@/lib/disposable-email.server";
import { inviteDomainDecision } from "@/lib/invite-domain";
import {
  inviteCapAlertText,
  inviteCapDecision,
  invitePausedMessage,
  inviteRecipientDecision,
  RECIPIENT_CAP_MESSAGE,
} from "@/lib/invite-limits";
import { sendMagicLink } from "@/lib/magic-link.server";
import { sendAlert } from "@/lib/monitoring.server";
import { rateLimit } from "@/lib/rate-limit.server";
import { isHostedMode } from "@/lib/tenant";
import type { TenantDb } from "@/lib/tenant-db";
import { containsLinkOrEmail } from "@/lib/validation";

export interface InviteEmailResult {
  emailSent: boolean;
  /** Set when the email was held back: what the admin reads. */
  emailPaused: string | null;
  /** Why it was held back: the same-domain rule, a cap (company or recipient), a company name that reads as a link, or the counter being unreachable. */
  emailPausedReason: "other_domain" | "personal_inviter" | "cap" | "recipient_cap" | "name_link" | "unavailable" | null;
  /** Set when sending was tried and failed. */
  emailError: string | null;
  /** Where the invitee signs in, for the admin to share when no email went out. */
  signInUrl: string;
}

/**
 * Who invited: name and email when both are known, so the invitee can check who it is. A name that
 * reads as a link (stored before names were checked) is left out.
 */
export function inviterLabel(fullName: string | null | undefined, email: string | null | undefined): string {
  const raw = (fullName ?? "").trim();
  const name = raw && raw.toLowerCase() !== (email ?? "").trim().toLowerCase() && containsLinkOrEmail(raw) ? "" : raw;
  const mail = (email ?? "").trim();
  if (name && mail && name.toLowerCase() !== mail.toLowerCase()) return `${name} (${mail})`;
  return mail || name || "An admin";
}

/**
 * HMAC-SHA256 of the lowercased address, keyed with a key derived from SECRETS_ENCRYPTION_KEY: what
 * the per-recipient cap counts on. Throws when the secret is missing (the caller fails closed).
 */
export function inviteRecipientHmac(email: string, secret = process.env.SECRETS_ENCRYPTION_KEY): string {
  const raw = (secret ?? "").trim();
  if (raw.length < 16) throw new Error("SECRETS_ENCRYPTION_KEY is not set");
  const key = createHmac("sha256", Buffer.from(raw, "base64")).update("oct:invite-recipient:v1").digest();
  return createHmac("sha256", key).update(email.trim().toLowerCase()).digest("hex");
}

const UNAVAILABLE = "Invite saved. We could not send the email right now; share the link yourself or try again later.";
const NAME_LINK_PAUSED = "Invite saved. We do not email invites while the company name contains a link or an email address; share the link yourself.";

export async function sendInviteEmail(
  company: { id: string; name: string; db: TenantDb },
  invite: { userId: string; email: string; inviterName: string | null; inviterEmail: string | null }
): Promise<InviteEmailResult> {
  const signInUrl = `${appConfig().appUrl.replace(/\/$/, "")}/login`;
  let reservation: Awaited<ReturnType<TenantDb["reserveInviteEmail"]>> | null = null;
  let recipient: Awaited<ReturnType<TenantDb["reserveInviteRecipient"]>> | null = null;
  const settleRecipient = async (status: "sent" | "failed" | "paused") => {
    if (recipient) await company.db.settleInviteRecipient(recipient.id, status).catch((e) => console.error("[invite-email] settle recipient", e));
  };

  // Same-domain rule and caps protect the hosted service's sending domain. A self-hosted install
  // sends from its own.
  if (isHostedMode()) {
    // Only people on the inviter's own domain get an email, never from a personal address. Checked
    // before the caps: these invites are not counted and raise no alert.
    const domain = inviteDomainDecision(emailDomainOf(invite.inviterEmail ?? ""), emailDomainOf(invite.email), (d) => isDisposableDomain(d));
    if (!domain.allowed) return { emailSent: false, emailPaused: domain.message, emailPausedReason: domain.reason, emailError: null, signInUrl };
    // A company name that reads as a link would become a link in our email (names are checked on
    // creation; this covers older rows).
    if (containsLinkOrEmail(company.name))
      return { emailSent: false, emailPaused: NAME_LINK_PAUSED, emailPausedReason: "name_link", emailError: null, signInUrl };

    // Per recipient, across every company: 1 a day, 3 a week. Not counted against the company.
    try {
      recipient = await company.db.reserveInviteRecipient(inviteRecipientHmac(invite.email));
    } catch (e) {
      // Fail closed: no counter, no email. The person is added; the admin shares the link.
      console.error("[invite-email] reserve recipient", e instanceof Error ? e.message : String(e));
      return { emailSent: false, emailPaused: UNAVAILABLE, emailPausedReason: "unavailable", emailError: null, signInUrl };
    }
    const forRecipient = inviteRecipientDecision({ sentLast24h: recipient.sent_last_24h, sentLast7d: recipient.sent_last_7d });
    if (!forRecipient.allowed) {
      await settleRecipient("paused");
      return { emailSent: false, emailPaused: RECIPIENT_CAP_MESSAGE, emailPausedReason: "recipient_cap", emailError: null, signInUrl };
    }

    try {
      reservation = await company.db.reserveInviteEmail(emailDomainOf(invite.email));
    } catch (e) {
      // Fail closed: no counter, no email. The person is added; the admin shares the link.
      console.error("[invite-email] reserve", e instanceof Error ? e.message : String(e));
      await settleRecipient("paused");
      return { emailSent: false, emailPaused: UNAVAILABLE, emailPausedReason: "unavailable", emailError: null, signInUrl };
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
      await settleRecipient("paused");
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
  await settleRecipient(mailError ? "failed" : "sent");
  return { emailSent: !mailError, emailPaused: null, emailPausedReason: null, emailError: mailError, signInUrl };
}
