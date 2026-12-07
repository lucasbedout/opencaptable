// Where the help center lives. No server-only imports: the middleware and client components use
// these helpers too.
//
// Self-host: the help center is in the app at /help.
// Hosted (HOSTED_MODE=true): it moved to the public site, PUBLIC_HELP_URL (default
// https://opencaptable.dev/help). The middleware sends /help and /help/... there with a 308.

export const DEFAULT_PUBLIC_HELP_URL = "https://opencaptable.dev/help";

/** HOSTED_MODE=true: many companies, self-serve signup, roles from memberships only. */
export function isHostedMode(): boolean {
  return /^(1|true|yes)$/i.test((process.env.HOSTED_MODE ?? "").trim());
}

/** The public help center root, without a trailing slash. Server side only (reads PUBLIC_HELP_URL). */
export function publicHelpUrl(): string {
  // `vercel env pull` can leave a trailing literal "\n" on values.
  const v = (process.env.PUBLIC_HELP_URL ?? "").replace(/\\n/g, "").trim();
  return (v || DEFAULT_PUBLIC_HELP_URL).replace(/\/+$/, "");
}

/** Root of the help center for this deployment: "/help" (self-host) or the public URL (hosted). */
export function helpBaseUrl(): string {
  return isHostedMode() ? publicHelpUrl() : "/help";
}

/**
 * A help link under a base from helpBaseUrl(). helpLink(base, "/the-basics/vesting-explained").
 * Pure, so client components can call it with the base passed down from the server.
 */
export function helpLink(base: string, subpath = ""): string {
  const root = base.replace(/\/+$/, "");
  if (!subpath || subpath === "/") return root;
  return `${root}/${subpath.replace(/^\/+/, "")}`;
}

/**
 * Hosted mode only: the public URL a request for /help or /help/... goes to. Null for any other
 * path, and always null in self-host mode. Keeps the subpath and the query string.
 */
export function helpRedirectTarget(pathname: string, search = ""): string | null {
  if (!isHostedMode()) return null;
  if (pathname !== "/help" && !pathname.startsWith("/help/")) return null;
  return helpLink(publicHelpUrl(), pathname.slice("/help".length)) + search;
}
