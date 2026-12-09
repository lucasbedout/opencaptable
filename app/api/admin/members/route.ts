// Members of the active company (owner / admin only, MFA when the company requires it).
//   GET                                   -> members with role, status (invited | active | declined) and departure (leaver status + date)
//   PATCH  { memberId, role }             -> admin | holder (never the owner, never yourself)
//   POST   { fullName, email, shares, vestingStartDate, strikePrice?, grantReference?, vesting } -> add a holder + first grant
//          vesting (required): { template, cliffMonths?, totalMonths?, yearlyPercentages? } (lib/vesting-templates.ts)
//   POST   { action: "invite", email, fullName?, role }                   -> invite by email (admin | holder)
//   DELETE ?id=<user id>                  -> remove the membership (only without equity history)
// Hosted: everyone added here starts as 'invited' and sees nothing of the company until they accept
// (lib/invitations.server.ts). An address that declined less than 30 days ago cannot be added again.
// Every query goes through ctx.db (company-scoped). A login may belong to other companies: it is
// never deleted here, and nothing about the person's other companies is read or returned.
import { NextResponse } from "next/server";
import { dbErrorResponse } from "@/lib/api-errors";
import { friendlyDbError } from "@/lib/storage-errors";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { allowedEmailDomains, domainsLabel, hasAllowedDomain } from "@/lib/auth-config";
import { AccountError, ensureLogin, normalizeEmail } from "@/lib/accounts.server";
import { resolveManualStrike } from "@/lib/vesting-defaults";
import { vestingFromRequest } from "@/lib/vesting-templates";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { sendInviteEmail } from "@/lib/invite-email.server";
import { isHostedMode } from "@/lib/tenant";
import { holderDeparture } from "@/lib/allocations";
import { kickWebhooks } from "@/lib/webhooks/kick.server";
import { checkDate, nameLinkError, normalizeName, parseShareCount } from "@/lib/validation";
import { DECLINED_MESSAGE, declinedRecently, newMemberStatus } from "@/lib/invitations.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const [{ data, error }, { data: grants }] = await Promise.all([
    auth.ctx.db.from("company_members").select("user_id, email, full_name, role, status, created_at").order("created_at", { ascending: false }),
    auth.ctx.db.from("allocations").select("user_id, termination_date, cancelled_at").is("cancelled_at", null),
  ]);
  if (error) return dbErrorResponse("admin members", error);
  const byUser = new Map<string, { termination_date: string | null; cancelled_at: string | null }[]>();
  for (const g of grants ?? []) byUser.set(g.user_id, [...(byUser.get(g.user_id) ?? []), g]);
  return NextResponse.json({
    members: (data ?? []).map((m) => ({
      id: m.user_id,
      email: m.email,
      full_name: m.full_name,
      role: m.role,
      status: m.status,
      created_at: m.created_at,
      departure: holderDeparture(byUser.get(m.user_id) ?? []),
    })),
  });
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  kickWebhooks(auth.ctx.companyId);
  let body: { memberId?: unknown; role?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const memberId = typeof body.memberId === "string" && UUID_RE.test(body.memberId) ? body.memberId : null;
  if (!memberId || (body.role !== "admin" && body.role !== "holder"))
    return NextResponse.json({ error: "memberId and role (admin | holder) are required" }, { status: 400 });
  if (memberId === auth.user.id) return NextResponse.json({ error: "You cannot change your own role" }, { status: 400 });

  const db = auth.ctx.db;
  const { data: target } = await db.from("company_members").select("role").eq("user_id", memberId).maybeSingle();
  if (!target) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  if (target.role === "owner") return NextResponse.json({ error: "The owner's role cannot be changed" }, { status: 400 });

  const { data, error } = await db
    .from("company_members")
    .update({ role: body.role, updated_by: auth.actor, changed_via: "admin-ui", change_reason: `Role set to ${body.role}` })
    .eq("user_id", memberId)
    .select("user_id, email, full_name, role")
    .single();
  if (error) return dbErrorResponse("admin members", error);
  return NextResponse.json({ member: { id: data.user_id, email: data.email, full_name: data.full_name, role: data.role } });
}

/** Self-host keeps the domain allow-list for new people; hosted companies invite anyone. */
function emailFromInput(raw: unknown): { email: string } | { error: string } {
  const domains = isHostedMode() ? [] : allowedEmailDomains();
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const full = s.includes("@") ? s : domains.length ? `${s}@${domains[0]}` : "";
  const email = normalizeEmail(full);
  if (!email) return { error: "Enter a full email address" };
  if (domains.length && !hasAllowedDomain(email)) return { error: `Email must be ${domainsLabel()}` };
  return { email };
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  kickWebhooks(auth.ctx.companyId);
  const limited = await limitOr429(`invite:${auth.ctx.companyId}`, 50, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const db = auth.ctx.db;
  const parsed = emailFromInput(body.email);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const email = parsed.email;
  // NFC, no control / bidi / zero-width characters, no HTML tags, max 200 (lib/validation.ts).
  const fullName = normalizeName(body.fullName) || null;
  // Names appear in invite emails and on the invitee's screens: no links, no addresses.
  const linkError = nameLinkError(fullName);
  if (linkError) return NextResponse.json({ error: linkError }, { status: 400 });

  const { data: already } = await db.from("company_members").select("user_id, status").eq("email", email).maybeSingle();
  if (already && already.status !== "declined") return NextResponse.json({ error: `${email} is already a member` }, { status: 409 });
  // Declined less than 30 days ago: not again. Checked before a login is created.
  let declined: boolean;
  try {
    declined = await declinedRecently(db, email);
  } catch (e) {
    console.error("[admin members] declined check:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not check this address. Try again." }, { status: 500 });
  }
  if (declined) return NextResponse.json({ error: "invite_declined", message: DECLINED_MESSAGE }, { status: 409 });
  // Declined long ago and kept for its equity history: a new invitation reuses that row.
  if (already) {
    if (body.action !== "invite") return NextResponse.json({ error: `${email} is already a member` }, { status: 409 });
    const { error: reinviteError } = await db
      .from("company_members")
      .update({ status: newMemberStatus(), invited_by: auth.user.id, updated_by: auth.actor, changed_via: "admin-ui", change_reason: "Invited again" })
      .eq("user_id", already.user_id)
      .eq("status", "declined");
    if (reinviteError) return NextResponse.json({ error: `Could not invite: ${friendlyDbError(reinviteError).message}` }, { status: 409 });
    const mail = await sendInviteEmail(
      { id: auth.ctx.companyId, name: auth.ctx.company.name, db },
      { userId: already.user_id, email, inviterName: auth.ctx.membership.full_name, inviterEmail: auth.user.email ?? null }
    );
    return NextResponse.json({ success: true, invited: { id: already.user_id, email, role: "holder" }, ...mail });
  }

  const invite = body.action === "invite";
  const role = invite && body.role === "admin" ? "admin" : "holder";
  let shares = 0;
  if (!invite) {
    if (!fullName || !body.vestingStartDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(body.vestingStartDate)))
      return NextResponse.json({ error: "fullName, email, shares, and vestingStartDate are required" }, { status: 400 });
    const parsedShares = parseShareCount(body.shares, "Shares");
    if ("error" in parsedShares) return NextResponse.json({ error: parsedShares.error }, { status: 400 });
    shares = parsedShares.value;
    const dateError = checkDate(String(body.vestingStartDate), "vestingStartDate");
    if (dateError) return NextResponse.json({ error: dateError }, { status: 400 });
  }
  // First grant's vesting and strike: checked before the login is created so a refusal leaves nothing behind.
  const vesting = invite ? null : vestingFromRequest(body.vesting);
  if (vesting && "error" in vesting) return NextResponse.json({ error: vesting.error }, { status: 400 });
  let strikePrice = 0;
  if (!invite) {
    const facts = await getCompanyFacts(auth.ctx.companyId);
    const strike = resolveManualStrike(body.strikePrice, String(body.vestingStartDate), facts);
    if ("error" in strike) return NextResponse.json({ error: strike.error }, { status: 400 });
    strikePrice = strike.strike;
  }

  let userId: string;
  try {
    userId = (await ensureLogin(email, fullName, auth.actor)).userId;
  } catch (e) {
    return NextResponse.json({ error: e instanceof AccountError ? e.message : "Could not create the login" }, { status: 500 });
  }
  const { error: memberError } = await db.from("company_members").insert({
    user_id: userId,
    role,
    email,
    full_name: fullName,
    // Hosted: invited until they accept. Self-host: a member at once.
    status: newMemberStatus(),
    invited_by: auth.user.id,
    updated_by: auth.actor,
    changed_via: "admin-ui",
    change_reason: invite ? `Invited as ${role}` : "Added from admin UI",
  });
  if (memberError) {
    console.error("[admin members] add member:", memberError.code, memberError.message);
    return NextResponse.json({ error: `Could not add the member: ${friendlyDbError(memberError).message}` }, { status: 500 });
  }

  if (invite) {
    // Email only: the invitee signs in with the magic link, nothing else is sent. Capped per company
    // (lib/invite-email.server.ts): over a cap the member stays, only the email is held back.
    const mail = await sendInviteEmail(
      { id: auth.ctx.companyId, name: auth.ctx.company.name, db },
      { userId, email, inviterName: auth.ctx.membership.full_name, inviterEmail: auth.user.email ?? null }
    );
    return NextResponse.json({ success: true, invited: { id: userId, email, role }, ...mail });
  }

  // First grant. Strike: the admin's value or the strike tier of the date, never hardcoded, never 0.
  const vestingStartDate = String(body.vestingStartDate);
  const grantRef = normalizeName(body.grantReference) || null;
  const { error: allocError } = await db.from("allocations").insert({
    user_id: userId,
    grant_date: vestingStartDate,
    vesting_start_date: vestingStartDate,
    ...(vesting && "terms" in vesting
      ? { cliff_months: vesting.terms.cliffMonths, vesting_months: vesting.terms.totalMonths, vesting_yearly_pct: vesting.terms.yearlyPercentages }
      : {}),
    shares,
    equity_type: "BSA",
    strike_price: strikePrice,
    status: "signed",
    grant_reference: grantRef,
    updated_by: auth.actor,
    changed_via: "admin-ui",
    change_reason: "Added with new member from admin UI",
  });
  if (allocError) console.error("[admin members] grant for new member:", allocError.code, allocError.message);
  if (allocError)
    return NextResponse.json(
      { error: `Member added but the grant failed: ${friendlyDbError(allocError).message} Add it manually.`, partialSuccess: true, userId },
      { status: 207 }
    );
  return NextResponse.json({ success: true, member: { id: userId, email, fullName, shares, grantReference: grantRef } });
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  kickWebhooks(auth.ctx.companyId);
  const memberId = new URL(request.url).searchParams.get("id") ?? "";
  if (!UUID_RE.test(memberId)) return NextResponse.json({ error: "Invalid member ID format" }, { status: 400 });
  if (memberId === auth.user.id) return NextResponse.json({ error: "You cannot remove yourself" }, { status: 400 });
  const db = auth.ctx.db;

  const { data: target } = await db.from("company_members").select("role").eq("user_id", memberId).maybeSingle();
  if (!target) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  if (target.role === "owner") return NextResponse.json({ error: "The owner cannot be removed" }, { status: 400 });

  // Equity is never hard-deleted: a member with any grant (even cancelled) stays.
  const { count, error: allocError } = await db
    .from("allocations")
    .select("id", { count: "exact", head: true })
    .eq("user_id", memberId);
  if (allocError) return dbErrorResponse("admin members", allocError);
  if ((count ?? 0) > 0)
    return NextResponse.json(
      { error: "This member has equity history and cannot be removed. Set a termination date or cancel their grants instead." },
      { status: 409 }
    );

  const { error } = await db.from("company_members").delete().eq("user_id", memberId);
  if (error) {
    console.error("[admin members] remove member:", error.code, error.message);
    return NextResponse.json({ error: `Could not remove the member: ${friendlyDbError(error).message}` }, { status: 409 });
  }
  return NextResponse.json({ success: true });
}
