// Grants of register holders (admin only, MFA when the company requires it).
//   POST { action: "grant", ...GrantInput, reason? } -> { lineId }  (posts the issuance, its vesting terms, its signed document)
//   POST { action: "sign", ...SignInput }            -> { ok }      (links the signed document of a grant)
// Applied directly (an admin is the approver) and audited by the database triggers.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin } from "@/lib/admin-guard";
import { recordGrant, signGrant } from "@/lib/register/holder-equity.server";
import { RegisterError } from "@/lib/register/setup.server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`admin-register-holders:${auth.ctx.companyId}`, 300, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  const { action, reason, ...rest } = body;
  const a = { actor: auth.actor, via: "admin-ui", reason: typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 500) : null };
  try {
    switch (action) {
      case "grant":
        return NextResponse.json(await recordGrant(auth.ctx.db, rest, a));
      case "sign":
        await signGrant(auth.ctx.db, rest, a);
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[admin register holders]", e instanceof Error ? e.name : "error");
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
