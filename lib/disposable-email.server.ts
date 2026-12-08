import "server-only";
// Temporary inbox services (disposable email). Refused for account creation: creating a company,
// and a sign-in link for an address that has no login yet. People already invited by a company
// keep signing in whatever their address. List: lib/disposable-email/ (CC0, see NOTICE.md).
import vendored from "@/lib/disposable-email/domains.json";

/** Domains we saw in abuse ourselves. Kept here so a list refresh never drops them. */
export const EXTRA_DOMAINS = ["euploading.com"];

export const DISPOSABLE_EMAIL_MESSAGE = "Use your work or personal email. Temporary inbox services are not accepted.";

const BLOCKED = new Set<string>([...(vendored as string[]), ...EXTRA_DOMAINS]);

/** The domain of an email (lower case, no trailing dot), or "" when there is none. */
export function emailDomainOf(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 0) return "";
  return email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
}

/** true when the domain, or any domain it is a subdomain of, is a temporary inbox service. */
export function isDisposableDomain(domain: string, blocked: ReadonlySet<string> = BLOCKED): boolean {
  const labels = domain.trim().toLowerCase().replace(/\.+$/, "").split(".");
  // a.b.example.com -> a.b.example.com, b.example.com, example.com (never the bare TLD).
  for (let i = 0; i < labels.length - 1; i++) {
    if (blocked.has(labels.slice(i).join("."))) return true;
  }
  return false;
}

export function isDisposableEmail(email: string): boolean {
  const domain = emailDomainOf(email);
  return domain !== "" && isDisposableDomain(domain);
}
