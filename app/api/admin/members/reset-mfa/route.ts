// POST { userId } -> reset another member's authenticator (owner only, aal2 session).
// For a member who lost their phone and has no recovery code left. Removes every second factor (authenticator apps and passkeys) of
// the member's login, voids their recovery codes, signs them out everywhere, and writes an audit
// entry. They set up a new authenticator at their next admin sign-in.
//
// Rules (lib/mfa-recovery.ts resetAuthorization): caller is an owner of the active company with a
// second-factor-verified (aal2) session; target is another member of the SAME company (tenant-scoped lookup);
// a target who also belongs to a company the caller does not own is refused (409), since the
// factor is per login and would drop for that company too.
// No email is sent: the app has no transactional mail path (Supabase sends only sign-in links).
import { NextResponse } from "next/server";
import { dbErrorResponse } from "@/lib/api-errors";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { resetAuthorization } from "@/lib/mfa-recovery";
import {
  auditMfaReset,
  deleteSecondFactors,
  invalidateRecoveryCodes,
  loginCompanyRoles,
  RecoveryError,
  revokeSessions,
} from "@/lib/mfa-recovery.server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await requireAdmin({ owner: true });
  if ("response" in auth) return auth.response;
  const { ctx } = auth;

  let body: { userId?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const targetId = typeof body.userId === "string" && UUID_RE.test(body.userId) ? body.userId : null;
  if (!targetId) return NextResponse.json({ error: "userId is required" }, { status: 400 });

  const limited = await limitOr429(`mfa-reset:${ctx.companyId}`, 20, 3600);
  if (limited) return limited;

  const { data: target, error } = await ctx.db
    .from("company_members")
    .select("user_id, email, full_name, role")
    .eq("user_id", targetId)
    // Only someone who accepted: a company has no say over the login of a person it merely invited.
    .eq("status", "active")
    .maybeSingle();
  if (error) return dbErrorResponse("admin reset-mfa", error);

  try {
    const targetCompanies = target ? (await loginCompanyRoles(targetId)).map((m) => m.companyId) : [];
    const decision = resetAuthorization({
      callerId: ctx.user.id,
      callerRole: ctx.role,
      callerAal: ctx.aal,
      callerOwnedCompanyIds: ctx.memberships.filter((m) => m.role === "owner").map((m) => m.company_id),
      targetId,
      targetInCompany: !!target,
      targetCompanyIds: targetCompanies,
    });
    if (!decision.ok) return NextResponse.json({ error: decision.error, message: decision.message }, { status: decision.status });

    const removed = await deleteSecondFactors(targetId);
    await invalidateRecoveryCodes(targetId);
    const signedOut = await revokeSessions(targetId, null);
    await auditMfaReset(
      { kind: "owner_reset", userId: targetId, email: target!.email ?? null, name: target!.full_name ?? null },
      ctx.actor,
      [ctx.companyId, ...targetCompanies]
    );
    return NextResponse.json({ success: true, factorsRemoved: removed, signedOut, emailSent: false });
  } catch (e) {
    const err = e instanceof RecoveryError ? e : new RecoveryError("Could not reset the authenticator");
    console.error("[mfa-reset]", err.message);
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
}
