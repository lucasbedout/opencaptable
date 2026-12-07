// Register movements (admin only, MFA when the company requires it). The admin recording an
// operation is its approver. Every posting is one database transaction (register_post).
//   GET  /api/admin/register/operations -> { operations: [...with lines] }
//   POST { action: "post", operation }                                   -> { result }
//   POST { action: "complete_exercise", id, effectiveDate?, evidenceDocumentId? } -> { result }
//   POST { action: "withdraw_exercise", id }                             -> { result }
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { completeExercise, listOperations, postOperation, withdrawExercise } from "@/lib/register/ledger.server";
import { RegisterError } from "@/lib/register/setup.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  try {
    return NextResponse.json({ operations: await listOperations(auth.ctx.db) });
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`admin-register-ops:${auth.ctx.companyId}`, 600, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const a = { actor: auth.actor, via: "admin-ui", reason: typeof body.reason === "string" ? body.reason.slice(0, 500) : null };
  const id = typeof body.id === "string" && UUID_RE.test(body.id) ? body.id : null;
  const date = typeof body.effectiveDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveDate) ? body.effectiveDate : null;
  const evidence = typeof body.evidenceDocumentId === "string" && UUID_RE.test(body.evidenceDocumentId) ? body.evidenceDocumentId : null;
  try {
    switch (body.action) {
      case "post":
        return NextResponse.json({ result: await postOperation(auth.ctx.db, body.operation, a) });
      case "complete_exercise":
        if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
        return NextResponse.json({ result: await completeExercise(auth.ctx.db, id, a, { effectiveDate: date, evidenceDocumentId: evidence }) });
      case "withdraw_exercise":
        if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
        return NextResponse.json({ result: await withdrawExercise(auth.ctx.db, id, a) });
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[admin register operations]", String(body.action), e instanceof Error ? e.name : "error");
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
