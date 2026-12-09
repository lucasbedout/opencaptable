// Pure helpers for the sign-in flow (no I/O): safe `next` paths, where to go after sign-in, and the
// confirm step that keeps email scanners from burning one-time links.

/** Only same-site relative paths: never an open redirect ("//evil", "/\\evil", "https://..."). */
export function safeNext(raw: string | null | undefined, fallback = "/dashboard"): string {
  return typeof raw === "string" &&
    raw.startsWith("/") &&
    !raw.startsWith("//") &&
    !raw.includes("\\") &&
    // Control characters (tabs, newlines) can turn "/\t/evil" into "//evil" in some browsers.
    !/[\u0000-\u001f]/.test(raw)
    ? raw
    : fallback;
}

/** OTP types the confirm step accepts. Anything else is refused before calling Supabase. */
export const OTP_TYPES = ["email", "magiclink", "signup", "invite", "recovery", "email_change"] as const;
export type OtpType = (typeof OTP_TYPES)[number];

export function parseOtpType(raw: string | null | undefined): OtpType | null {
  return (OTP_TYPES as readonly string[]).includes(raw ?? "") ? (raw as OtpType) : null;
}

/** Supabase auth cookies ("sb-<ref>-auth-token", chunked ".0", ".1", code verifier). */
export function isSessionCookie(name: string): boolean {
  return name.startsWith("sb-");
}

export interface SignInMembership {
  company_id: string;
  role: string;
  company: { require_mfa: boolean };
}

/**
 * Where a person goes right after their link (or Google) is verified.
 * - Invitations waiting for an answer: /invitations first (accept or decline each), then `next`.
 * - Hosted, no company yet: /onboarding.
 * - Owner or admin of the active company when it requires MFA, with a verified second factor
 *   (`enrolled`) and an aal1 session: /mfa?next=<destination>, so the factor is asked at sign-in.
 * - Owner or admin who never enrolled a second factor: `next` (the second factor is asked later, when
 *   they apply drafts or open the admin; see onboardingAccess).
 * - Everyone else: `next`.
 * The active company is the cookie's one when it is a membership, else the first (same rule as
 * getCompanyContext).
 */
export function postSignInPath(input: {
  hosted: boolean;
  memberships: SignInMembership[];
  activeCompanyId?: string | null;
  next: string;
  aal?: "aal1" | "aal2";
  /** The login has a verified second factor (authenticator app or passkey). */
  enrolled?: boolean;
  /** Invitations (status 'invited') waiting for this person's answer. */
  pendingInvitations?: number;
}): string {
  const next = safeNext(input.next);
  if ((input.pendingInvitations ?? 0) > 0) return invitationsPath(next);
  if (input.memberships.length === 0) return input.hosted ? "/onboarding" : next;
  const m = input.memberships.find((x) => x.company_id === input.activeCompanyId) ?? input.memberships[0];
  const admin = m.role === "owner" || m.role === "admin";
  if (admin && m.company.require_mfa && input.aal !== "aal2" && input.enrolled !== false) {
    if (next === "/mfa" || next.startsWith("/mfa?")) return next;
    return `/mfa?next=${encodeURIComponent(next)}`;
  }
  return next;
}

/** The invitation cards, then `next`. */
export function invitationsPath(next: string): string {
  const n = safeNext(next);
  return n === "/dashboard" || n.startsWith("/invitations") ? "/invitations" : `/invitations?next=${encodeURIComponent(n)}`;
}

/**
 * The confirm page URL for a link that landed on /api/auth/callback with a token. GET on that page
 * never verifies anything: the person presses "Continue", which POSTs the token.
 */
export function confirmPagePath(params: URLSearchParams): string | null {
  const tokenHash = params.get("token_hash");
  const type = parseOtpType(params.get("type"));
  if (!tokenHash || !type) return null;
  const out = new URLSearchParams({ token_hash: tokenHash, type, next: safeNext(params.get("next")) });
  const company = params.get("company");
  const sig = params.get("sig");
  if (company && sig) {
    out.set("company", company);
    out.set("sig", sig);
  }
  return `/auth/confirm?${out.toString()}`;
}

/** Onboarding steps, shared by /onboarding, /onboarding/import and /mfa so the labels never drift. */
export const ONBOARDING_STEPS = { company: 1, import: 2, secure: 3 } as const;
export const ONBOARDING_TOTAL = 3;
export function onboardingStepLabel(step: keyof typeof ONBOARDING_STEPS): string {
  const titles = { company: "your company", import: "import", secure: "secure your account" } as const;
  return `Step ${ONBOARDING_STEPS[step]} of ${ONBOARDING_TOTAL}: ${titles[step]}`;
}

/** What /mfa says to an owner / admin who has no second factor yet. */
export const SECOND_FACTOR_PROMPT = "Add a second factor to apply your drafts and open the admin. It protects your cap table.";

/** Pages an owner / admin reaches without the second-factor step-up (no loop, no blocked exit). */
function stepUpExempt(path: string): boolean {
  const p = path.split(/[?#]/)[0];
  return p === "/mfa" || p.startsWith("/mfa/") || p === "/logout" || p === "/login" || p.startsWith("/auth/") || p.startsWith("/api/");
}

/**
 * Where to send a page request first, or null. An owner / admin of a company that requires MFA
 * (`mfaRequired`: admin role, aal1 session) who already ENROLLED a second factor verifies it before
 * any page, onboarding included. Not enrolled yet: no redirect here (onboarding is open to them, and
 * /admin, /settings and every admin API ask for the factor). Holders never have mfaRequired.
 */
export function mfaStepUpRedirect(path: string, s: { mfaRequired: boolean; enrolled: boolean }): string | null {
  if (!s.mfaRequired || !s.enrolled || stepUpExempt(path)) return null;
  return `/mfa?next=${encodeURIComponent(safeNext(path))}`;
}

/**
 * Who may use onboarding (company import: upload, preview, drafts) and how.
 * - "full": owner / admin with MFA satisfied (aal2, or the company does not require MFA).
 * - "deferred": owner / admin of a company that requires MFA, aal1 session, who has NEVER enrolled a
 *   second factor, while the company has no applied cap-table data (no active grant, no company
 *   facts). They may upload, preview and create drafts. Nothing is applied and nothing applied is read.
 * - "step_up": an owner / admin who must verify a second factor first: they have one (aal1 session,
 *   no onboarding exception), or the company already holds applied data.
 * - "forbidden": not an owner / admin.
 */
export type OnboardingAccess = "full" | "deferred" | "step_up" | "forbidden";
export function onboardingAccess(s: { adminRole: boolean; mfaRequired: boolean; enrolled: boolean; companyHasData: boolean }): OnboardingAccess {
  if (!s.adminRole) return "forbidden";
  if (!s.mfaRequired) return "full";
  if (s.enrolled || s.companyHasData) return "step_up";
  return "deferred";
}

/**
 * Paths the middleware passes through without touching the Supabase session. /logout must never
 * wait on a token refresh (a slow or stuck refresh left sign-out spinning with no redirect).
 */
export function skipsSessionRefresh(path: string): boolean {
  return path === "/logout" || path.startsWith("/logout/");
}

/** How long /logout waits for Supabase to revoke the session before clearing cookies anyway. */
export const LOGOUT_REVOKE_TIMEOUT_MS = 2500;

/** Resolves "done" when `p` settles within `ms`, else "timeout". Never rejects. */
export async function settleWithin(p: Promise<unknown>, ms: number): Promise<"done" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([p.then(() => "done" as const, () => "done" as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
