// The caller's own invitations (hosted): a company added them, they have not answered yet.
//   GET                                       -> { invitations: [{ companyId, companyName, inviterEmail, role, invitedAt }] }
//   POST { companyId, action: "accept" }      -> the membership becomes active; that company becomes the active one
//   POST { companyId, action: "decline" }     -> the membership is removed; the company cannot invite this address for 30 days
// Both answer { ok, next } where next is where to go: the next invitation, the dashboard, or onboarding.
import { NextResponse } from "next/server";
import { limitOr429, UUID_RE } from "@/lib/admin-guard";
import { acceptInvitation, declineInvitation, InvitationError } from "@/lib/invitations.server";
import { ACTIVE_COMPANY_COOKIE, getSessionUser, invitationsOf, isHostedMode, membershipRows } from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ invitations: await invitationsOf(session.user.id) });
}

export async function POST(request: Request) {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = await limitOr429(`invitation:${session.user.id}`, 30, 3600);
  if (limited) return limited;
  let body: { companyId?: unknown; action?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const companyId = typeof body.companyId === "string" && UUID_RE.test(body.companyId) ? body.companyId : null;
  if (!companyId || (body.action !== "accept" && body.action !== "decline"))
    return NextResponse.json({ error: "companyId and action (accept | decline) are required" }, { status: 400 });

  try {
    if (body.action === "accept") await acceptInvitation(session.user, companyId);
    else await declineInvitation(session.user, companyId);
  } catch (e) {
    if (e instanceof InvitationError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[invitations]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Something went wrong. Try again." }, { status: 500 });
  }

  const { active, invited } = await membershipRows(session.user.id);
  const next = invited > 0 ? "/invitations" : active.length > 0 ? "/dashboard" : isHostedMode() ? "/onboarding" : "/login";
  const res = NextResponse.json({ ok: true, next });
  if (body.action === "accept")
    res.cookies.set(ACTIVE_COMPANY_COOKIE, companyId, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
  return res;
}
