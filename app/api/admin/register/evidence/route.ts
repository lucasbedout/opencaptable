// Register evidence, valuations and hash checks (admin only, MFA when the company requires it).
//   GET                                   -> { evidence, valuations }
//   POST { action: "link", ...EvidenceInput }       -> { evidence }  (stored file re-hashed first)
//   POST { action: "remove", id, reason? }          -> { ok }        (recorded, never deleted)
//   POST { action: "valuation", ...ValuationInput } -> { valuation } (append-only)
//   POST { action: "verify" }                       -> { checked, ok, mismatched }
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { addValuation, linkEvidence, listEvidence, listValuations, removeEvidence, verifyEvidence } from "@/lib/register/reports.server";
import { RegisterError } from "@/lib/register/setup.server";

export const dynamic = "force-dynamic";

function fail(e: unknown, what: string) {
  if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error("[admin register evidence]", what, e instanceof Error ? e.name : "error");
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  try {
    const [evidence, valuations] = await Promise.all([listEvidence(auth.ctx.db), listValuations(auth.ctx.db)]);
    return NextResponse.json({ evidence, valuations });
  } catch (e) {
    return fail(e, "read");
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`admin-register-evidence:${auth.ctx.companyId}`, 300, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const { action, reason, ...rest } = body;
  const a = { actor: auth.actor, via: "admin-ui", reason: typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 500) : null };
  const db = auth.ctx.db;
  try {
    switch (action) {
      case "link":
        return NextResponse.json({ evidence: await linkEvidence(db, rest, a) });
      case "remove":
        if (typeof rest.id !== "string" || !UUID_RE.test(rest.id)) return NextResponse.json({ error: "evidence link not found" }, { status: 404 });
        await removeEvidence(db, rest.id, a);
        return NextResponse.json({ ok: true });
      case "valuation":
        return NextResponse.json({ valuation: await addValuation(db, rest, a) });
      case "verify":
        return NextResponse.json(await verifyEvidence(db));
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return fail(e, String(action));
  }
}
