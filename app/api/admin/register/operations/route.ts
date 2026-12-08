// Register movements (admin only, MFA when the company requires it). The admin recording an
// operation is its approver. Every posting is validated by the app (lib/register/validate.ts) and
// written by one database transaction (register_post_operation), retried if the register moved.
//   GET  /api/admin/register/operations[?offset=0&limit=200] -> { operations: [...with lines], next_offset }
//   POST { action: "post", operation, reason? }                          -> { result }  (a backdated entry needs a reason)
//   POST { action: "complete_exercise", id, effectiveDate?, evidenceDocumentId? } -> { result }
//   POST { action: "withdraw_exercise", id }                             -> { result }
//   POST { action: "link_grant", lineId, allocationId } | { action: "unlink_grant", id } -> { ok }
// Errors carry a code and, for the admin who asked, the details (`issues`).
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { completeExercise, listOperations, postOperation, withdrawExercise } from "@/lib/register/ledger.server";
import { linkGrant, unlinkGrant } from "@/lib/register/grants.server";
import { RegisterError } from "@/lib/register/setup.server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const q = new URL(request.url).searchParams;
  try {
    return NextResponse.json(await listOperations(auth.ctx.db, { offset: Number(q.get("offset") ?? 0) || 0, limit: Number(q.get("limit") ?? 200) || 200 }));
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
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
      case "link_grant": {
        const lineId = typeof body.lineId === "string" && UUID_RE.test(body.lineId) ? body.lineId : null;
        const allocationId = typeof body.allocationId === "string" && UUID_RE.test(body.allocationId) ? body.allocationId : null;
        if (!lineId || !allocationId) return NextResponse.json({ error: "lineId and allocationId are required" }, { status: 400 });
        return NextResponse.json({ link: await linkGrant(auth.ctx.db, lineId, allocationId, a) });
      }
      case "unlink_grant":
        if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
        await unlinkGrant(auth.ctx.db, id, a);
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message, code: e.code, ...(e.issues ? { issues: e.issues } : {}) }, { status: e.status });
    console.error("[admin register operations]", String(body.action), e instanceof Error ? e.name : "error");
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
