// Environment variables: one list, one check (R2-11). Client- and edge-safe: no value is ever
// returned, only names. The README "Self-host" table and .env.local.example follow this list.
//
// `required: true` variables gate the app: without one, every page answers a 503 "Server not
// configured" page and every API route a 503 JSON naming the missing variables (lib/supabase/middleware.ts),
// instead of crashing with "URL and Key are required". The others are optional or needed only for one
// feature; the app runs without them.

export type EnvScope = "required" | "production" | "hosted" | "self-host" | "optional";

export interface EnvVar {
  name: string;
  scope: EnvScope;
  /** One line for the docs. */
  description: string;
}

export const ENV_VARS: readonly EnvVar[] = [
  { name: "NEXT_PUBLIC_SUPABASE_URL", scope: "required", description: "Supabase project URL (Project Settings > API)." },
  { name: "NEXT_PUBLIC_SUPABASE_ANON_KEY", scope: "required", description: "Supabase anon (public) key." },
  { name: "SUPABASE_SERVICE_ROLE_KEY", scope: "required", description: "Supabase service-role key. Server only, never in the browser." },
  { name: "NEXT_PUBLIC_APP_URL", scope: "production", description: "Public URL of the app, e.g. https://equity.example.com. Magic-link redirects and CSRF checks. Defaults to http://localhost:3000." },
  { name: "SECRETS_ENCRYPTION_KEY", scope: "production", description: "32 random bytes, base64 (openssl rand -base64 32). Encrypts company model keys; also keys recovery codes when RECOVERY_CODE_PEPPER is unset." },
  { name: "DATA_ENCRYPTION_KEY", scope: "hosted", description: "32 random bytes, base64 (openssl rand -base64 32). Encrypts cap-table values and files so the database operator only sees ciphertext (docs/encryption.md). Required when HOSTED_MODE=true. Self-host: optional (unset = plaintext). Losing it loses the data." },
  { name: "HOSTED_MODE", scope: "optional", description: "true: multi-company with self-serve signup (ADR-0006). Unset: self-host, one company." },
  { name: "NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS", scope: "self-host", description: "Comma-separated email domains allowed to sign in." },
  { name: "ADMIN_EMAILS", scope: "self-host", description: "Comma-separated admin emails. The first one to sign in becomes owner." },
  { name: "SELF_HOST_REQUIRE_MFA", scope: "self-host", description: "true: admins must use a second factor (passkey or authenticator app)." },
  { name: "NEXT_PUBLIC_COMPANY_NAME", scope: "optional", description: "Company name (self-host) or product name on public pages (hosted)." },
  { name: "NEXT_PUBLIC_COMPANY_SHORT_NAME", scope: "optional", description: "Short name." },
  { name: "NEXT_PUBLIC_LOGO_PATH", scope: "optional", description: "Logo under /public." },
  { name: "NEXT_PUBLIC_CURRENCY", scope: "optional", description: "EUR (default) or USD." },
  { name: "NEXT_PUBLIC_LOCALE", scope: "optional", description: "Number and date locale, e.g. en-US." },
  { name: "EXTRA_ALLOWED_ORIGINS", scope: "optional", description: "Other origins serving the same deployment, comma-separated (CSRF)." },
  { name: "NEXT_PUBLIC_GOOGLE_AUTH", scope: "hosted", description: "true: show Continue with Google (turn the Google provider on in Supabase first)." },
  { name: "PUBLIC_HELP_URL", scope: "hosted", description: "Public help center that /help redirects to. Default https://opencaptable.dev/help." },
  { name: "AI_GATEWAY_API_KEY", scope: "optional", description: "Vercel AI Gateway key for the free default model that reads PDF grant letters." },
  { name: "RECOVERY_CODE_PEPPER", scope: "optional", description: "Keys the hashes of authenticator recovery codes. Falls back to SECRETS_ENCRYPTION_KEY." },
  { name: "MFA_PASSKEYS", scope: "optional", description: "true: offer passkeys (Face ID, Touch ID, Windows Hello) as a second factor on /mfa. Turn WebAuthn MFA on in Supabase Auth first (runbook, Hosted project setup step 3)." },
  { name: "ANTHROPIC_API_KEY", scope: "optional", description: "Help center assistant." },
  { name: "KB_URL", scope: "optional", description: "Knowledge base for the MCP tools search_knowledge, get_rules, get_benchmarks. Default https://opencaptable.dev." },
  { name: "CRON_SECRET", scope: "optional", description: "Protects /api/cron/* (Vercel Cron sends it). Unset: the daily staging cleanup is off." },
  { name: "DB_ALERT_SECRET", scope: "hosted", description: "Shared with the database (private.ops_config alert_secret): lets it ask the app to email ALERT_EMAIL when someone logs in to the database directly." },
  { name: "RESEND_API_KEY", scope: "optional", description: "Monitoring: send error alerts by email (with ALERT_EMAIL)." },
  { name: "ALERT_EMAIL", scope: "optional", description: "Monitoring: who receives error alerts, comma-separated." },
  { name: "ALERT_FROM", scope: "optional", description: "Monitoring: sender of error alerts." },
  { name: "ALERT_WEBHOOK_URL", scope: "optional", description: "Monitoring: Slack-style incoming webhook for error alerts." },
];

export const REQUIRED_ENV = ENV_VARS.filter((v) => v.scope === "required").map((v) => v.name);

/**
 * Names of the required variables that are missing or blank. Reads each name explicitly so Next.js
 * inlines the NEXT_PUBLIC_ ones. Values are never returned.
 */
export function missingRequiredEnv(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    HOSTED_MODE: process.env.HOSTED_MODE,
    DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY,
  }
): string[] {
  // `vercel env pull` can leave a literal "\n" in values: a value of only that is blank.
  const blank = (n: string) => !(env[n] ?? "").replace(/\\n/g, "").trim();
  const missing = REQUIRED_ENV.filter(blank);
  // Hosted mode never stores cap-table data in plaintext: without the data key it does not start.
  if (env.HOSTED_MODE === "true" && blank("DATA_ENCRYPTION_KEY")) missing.push("DATA_ENCRYPTION_KEY");
  return missing;
}

/** "Server not configured: missing NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY" */
export function notConfiguredMessage(missing: string[]): string {
  return `Server not configured: missing ${missing.join(", ")}`;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The 503 page shown instead of a crash. Variable names only, no values. */
export function notConfiguredHtml(missing: string[]): string {
  const items = missing.map((n) => `<li><code>${escapeHtml(n)}</code></li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Server not configured</title>
<style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#111}code{background:#f3f3f3;padding:.1rem .3rem;border-radius:4px}</style></head>
<body><h1>Server not configured</h1><p>This deployment is missing required environment variables:</p><ul>${items}</ul>
<p>Set them (Vercel: Project Settings &gt; Environment Variables, locally: <code>.env.local</code>), then redeploy or restart. See the README section "Self-host: deploy your own".</p></body></html>`;
}
