// Deployment configuration. Everything that names a company lives in environment variables,
// so the same code runs any company's instance. See .env.local.example for the full list.
//
// NEXT_PUBLIC_* values are inlined into the browser bundle at build time (they must be read with
// a literal `process.env.NEXT_PUBLIC_X`). Nothing secret or confidential goes in them.

function list(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function clean(v: string | undefined): string | undefined {
  // `vercel env pull` can leave a trailing literal "\n" on values.
  const t = v?.replace(/\\n/g, "").trim();
  return t ? t : undefined;
}

export interface AppConfig {
  /** Legal or full name, e.g. "Acme SAS". */
  companyName: string;
  /** Short name used in headings, e.g. "Acme". */
  companyShortName: string;
  /** Public origin of this deployment, e.g. "https://equity.example.com". */
  appUrl: string;
  /** Logo in /public, e.g. "/logo.svg". Empty: no logo, the short name is shown. */
  logoPath: string;
  /** ISO 4217 code used to format money. */
  currency: string;
  /** BCP 47 locale used to format numbers and dates. */
  locale: string;
  /** Email domains that may sign in on their own. Empty: invite-only (an admin adds people). */
  allowedEmailDomains: string[];
}

export function appConfig(): AppConfig {
  const companyName = clean(process.env.NEXT_PUBLIC_COMPANY_NAME) ?? "Your Company";
  return {
    companyName,
    companyShortName: clean(process.env.NEXT_PUBLIC_COMPANY_SHORT_NAME) ?? companyName,
    appUrl: clean(process.env.NEXT_PUBLIC_APP_URL) ?? "http://localhost:3000",
    logoPath: clean(process.env.NEXT_PUBLIC_LOGO_PATH) ?? "",
    currency: clean(process.env.NEXT_PUBLIC_CURRENCY) ?? "EUR",
    locale: clean(process.env.NEXT_PUBLIC_LOCALE) ?? "fr-FR",
    allowedEmailDomains: list(clean(process.env.NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS)),
  };
}

/** Server only: admin allow-list. Not NEXT_PUBLIC, so it never reaches the browser. */
export function adminEmails(): string[] {
  return list(clean(process.env.ADMIN_EMAILS));
}
