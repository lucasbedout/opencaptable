// Same-domain rule for invite emails (pure, no I/O). In hosted mode an invite email only goes to an
// address on the inviter's own email domain (or a subdomain of it), and never when the inviter signs
// in with a free or personal mail provider. Otherwise the person is still added and the admin shares
// the sign-in link themselves. lib/invite-email.server.ts applies it before the caps.

/** Free and personal mail providers. "name.*" means that name under any country TLD (hotmail.fr, yahoo.co.uk). */
export const FREE_MAIL_DOMAINS = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.*",
  "live.com",
  "yahoo.*",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "gmx.*",
  "aol.com",
  "orange.fr",
  "free.fr",
  "wanadoo.fr",
  "laposte.net",
  "sfr.fr",
  "yandex.*",
  "mail.ru",
  "zoho.com",
  "fastmail.com",
];

const COUNTRY_TLD = /^[a-z]{2,3}(\.[a-z]{2})?$/;

const clean = (d: string) => d.trim().toLowerCase().replace(/\.+$/, "");

/** a is b, or a subdomain of b. */
export function isSameOrSubdomain(a: string, b: string): boolean {
  const x = clean(a);
  const y = clean(b);
  return y !== "" && (x === y || x.endsWith(`.${y}`));
}

export function isFreeMailDomain(domain: string): boolean {
  const d = clean(domain);
  return FREE_MAIL_DOMAINS.some((entry) => {
    if (!entry.endsWith(".*")) return isSameOrSubdomain(d, entry);
    const base = entry.slice(0, -1); // "hotmail."
    return d.startsWith(base) && COUNTRY_TLD.test(d.slice(base.length));
  });
}

export type InviteDomainDecision =
  | { allowed: true }
  | { allowed: false; reason: "personal_inviter"; message: string }
  | { allowed: false; reason: "other_domain"; inviterDomain: string; message: string };

/**
 * May an invite email go from this inviter's domain to this recipient's domain?
 * `isDisposable` marks temporary inbox domains (treated like personal mail for the inviter).
 */
export function inviteDomainDecision(inviterDomain: string, recipientDomain: string, isDisposable: (d: string) => boolean = () => false): InviteDomainDecision {
  const inviter = clean(inviterDomain);
  if (!inviter || isFreeMailDomain(inviter) || isDisposable(inviter))
    return {
      allowed: false,
      reason: "personal_inviter",
      message: "Invite saved. Invites sent from a personal address are not emailed. Share the sign-in link yourself.",
    };
  if (!isSameOrSubdomain(recipientDomain, inviter))
    return {
      allowed: false,
      reason: "other_domain",
      inviterDomain: inviter,
      message: `Invite saved. We only email people at @${inviter}. Share the sign-in link with them yourself.`,
    };
  return { allowed: true };
}
