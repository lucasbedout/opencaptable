import { adminEmails, appConfig } from "@/lib/app-config";

// Who may sign in, from configuration (lib/app-config.ts):
//   NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS  comma-separated domains that may sign in on their own.
//                                      Empty = invite-only: only people an admin (or an agent)
//                                      already added can sign in.
//   ADMIN_EMAILS                       comma-separated emails that get the admin role on first sign-in.

export function allowedEmailDomains(): string[] {
  return appConfig().allowedEmailDomains;
}

/** Domain check only. With no domains configured this is false: access then depends on an invite. */
export function hasAllowedDomain(email: string | undefined): boolean {
  if (!email) return false;
  const domain = email.toLowerCase().split("@")[1];
  return !!domain && allowedEmailDomains().includes(domain);
}

/** Client-side pre-check before sending a magic link. The server decides (see auth callback). */
export function mayRequestLink(email: string | undefined): boolean {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
  return allowedEmailDomains().length === 0 || hasAllowedDomain(email);
}

export function isAdminEmail(email: string | undefined): boolean {
  if (!email) return false;
  return adminEmails().includes(email.toLowerCase());
}

/** "@acme.com" or "@acme.com or @acme.fr": for messages. */
export function domainsLabel(): string {
  return allowedEmailDomains().map((d) => `@${d}`).join(" or ");
}
