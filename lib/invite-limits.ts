// Invite email caps (pure, no I/O). Stops a fresh account from using our domain to email strangers:
// a company younger than 7 days sends at most 10 invite emails per rolling 24 hours and 25 in its
// first 7 days; an older company 100 per rolling 24 hours. Over a cap the person is still added (the
// admin shares the sign-in link themselves), only the email is held back.
// Counting is in public.reserve_invite_email (one row per email, serialized per company).

export const NEW_COMPANY_DAYS = 7;
export const NEW_COMPANY_DAILY_CAP = 10;
export const NEW_COMPANY_TOTAL_CAP = 25;
export const COMPANY_DAILY_CAP = 100;

const DAY_MS = 24 * 3600 * 1000;

export interface InviteCounts {
  /** When the company was created. */
  companyCreatedAt: Date;
  /** The time the counts were taken (database clock). */
  now: Date;
  /** Invite emails in the last 24 hours, this one included. */
  sentLast24h: number;
  /** Invite emails sent during the company's first 7 days, this one included. */
  sentFirstWeek: number;
}

export type InviteCapDecision =
  | { allowed: true; newCompany: boolean }
  | { allowed: false; newCompany: boolean; cap: "daily" | "first_week"; limit: number; count: number };

export function isNewCompany(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() < NEW_COMPANY_DAYS * DAY_MS;
}

/** May this invite email go out? The counts already include it. */
export function inviteCapDecision(c: InviteCounts): InviteCapDecision {
  const newCompany = isNewCompany(c.companyCreatedAt, c.now);
  if (!newCompany) {
    return c.sentLast24h <= COMPANY_DAILY_CAP
      ? { allowed: true, newCompany }
      : { allowed: false, newCompany, cap: "daily", limit: COMPANY_DAILY_CAP, count: c.sentLast24h };
  }
  if (c.sentFirstWeek > NEW_COMPANY_TOTAL_CAP)
    return { allowed: false, newCompany, cap: "first_week", limit: NEW_COMPANY_TOTAL_CAP, count: c.sentFirstWeek };
  if (c.sentLast24h > NEW_COMPANY_DAILY_CAP)
    return { allowed: false, newCompany, cap: "daily", limit: NEW_COMPANY_DAILY_CAP, count: c.sentLast24h };
  return { allowed: true, newCompany };
}

/** What the admin reads when the email was held back. */
export function invitePausedMessage(d: Extract<InviteCapDecision, { allowed: false }>): string {
  if (d.cap === "first_week")
    return `Invite saved. We paused emails for new companies after ${d.limit} in their first week; share the link yourself or try again when your company is ${NEW_COMPANY_DAYS} days old.`;
  if (d.newCompany)
    return `Invite saved. We paused emails for new companies after ${d.limit} today; share the link yourself or try tomorrow.`;
  return `Invite saved. We paused emails after ${d.limit} today; share the link yourself or try tomorrow.`;
}

/** "3 days 4 hours" style age, for the operator alert. */
export function companyAgeLabel(createdAt: Date, now: Date): string {
  const hours = Math.max(0, Math.floor((now.getTime() - createdAt.getTime()) / 3600_000));
  const days = Math.floor(hours / 24);
  return days ? `${days} days ${hours % 24} hours` : `${hours} hours`;
}

/** Operator alert text: identifiers, counts and recipient domains only (no names, no cap table). */
export function inviteCapAlertText(a: {
  companyId: string;
  companyCreatedAt: Date;
  now: Date;
  decision: Extract<InviteCapDecision, { allowed: false }>;
  sentLast24h: number;
  sentFirstWeek: number;
  domains: string[];
}): string {
  return [
    "Invite email cap reached",
    `Message: company ${a.companyId} hit the ${a.decision.cap === "first_week" ? "first week" : "24 hour"} cap (${a.decision.limit})`,
    `Company: ${a.companyId}`,
    `Company age: ${companyAgeLabel(a.companyCreatedAt, a.now)}${a.decision.newCompany ? " (new company)" : ""}`,
    `Invite emails counted (sent or in flight), last 24 hours: ${a.sentLast24h}`,
    ...(a.decision.newCompany ? [`Invite emails counted, first ${NEW_COMPANY_DAYS} days: ${a.sentFirstWeek}`] : []),
    `Recipient domains (last 24 hours): ${a.domains.length ? a.domains.join(", ") : "none"}`,
    "Further invites from this company are saved without an email until the count drops.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Per-recipient cap, across ALL companies: one address gets at most 1 invite email per rolling 24
// hours and 3 per rolling 7 days, whoever sends them. Counted in public.reserve_invite_recipient on
// an HMAC of the address (never the address). Checked after the same-domain rule and before the
// company caps: an invite held back here is not counted against the company.
// ---------------------------------------------------------------------------

export const RECIPIENT_DAILY_CAP = 1;
export const RECIPIENT_WEEKLY_CAP = 3;
export const RECIPIENT_CAP_MESSAGE = "Invite saved. This person already got an invite email today; share the link yourself.";

export type InviteRecipientDecision = { allowed: true } | { allowed: false; cap: "daily" | "weekly"; limit: number; count: number };

/** May one more invite email go to this address? The counts already include it. */
export function inviteRecipientDecision(c: { sentLast24h: number; sentLast7d: number }): InviteRecipientDecision {
  if (c.sentLast24h > RECIPIENT_DAILY_CAP) return { allowed: false, cap: "daily", limit: RECIPIENT_DAILY_CAP, count: c.sentLast24h };
  if (c.sentLast7d > RECIPIENT_WEEKLY_CAP) return { allowed: false, cap: "weekly", limit: RECIPIENT_WEEKLY_CAP, count: c.sentLast7d };
  return { allowed: true };
}
