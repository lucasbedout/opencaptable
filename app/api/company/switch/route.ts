// POST { companyId } -> make one of the caller's companies the active one (cookie).
// The cookie only selects: every request checks it against the caller's memberships again.
import { NextResponse } from "next/server";
import { ACTIVE_COMPANY_COOKIE, getSessionUser, membershipsOf } from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { companyId?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const memberships = await membershipsOf(session.user.id);
  const target = memberships.find((m) => m.company_id === body.companyId);
  // Same answer for "no such company" and "not yours": nothing to learn by probing ids.
  if (!target) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const res = NextResponse.json({ ok: true, company: { id: target.company_id, name: target.company.name } });
  res.cookies.set(ACTIVE_COMPANY_COOKIE, target.company_id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return res;
}
