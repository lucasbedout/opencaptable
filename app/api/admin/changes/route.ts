// Approval inbox for agent writes.
//   GET  /api/admin/changes?status=pending|history
//   POST /api/admin/changes { id, action: "apply" | "reject", note? }
//   POST /api/admin/changes { batchId, action: "apply_batch" }   (all drafts of one import)
import { NextResponse } from "next/server";
import { requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { applyBatch, applyChange, listChanges, rejectChange } from "@/lib/agent/approvals";
import { ToolError } from "@/lib/agent/tools";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const status = new URL(request.url).searchParams.get("status") === "history" ? "history" : "pending";
  try {
    return NextResponse.json({ changes: await listChanges(auth.ctx.companyId, status, 200) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  let body: { id?: unknown; action?: unknown; note?: unknown; batchId?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  if (body.action === "apply_batch") {
    // All drafts of one import, scoped to this company: another company's batch id matches nothing.
    const batchId = typeof body.batchId === "string" ? body.batchId : "";
    if (!UUID_RE.test(batchId)) return NextResponse.json({ error: "batchId must be a UUID" }, { status: 400 });
    return NextResponse.json(await applyBatch(auth.ctx.companyId, batchId, auth.actor));
  }
  const id = typeof body.id === "string" ? body.id : "";
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "id must be a UUID" }, { status: 400 });
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 1000) : null;
  try {
    if (body.action === "apply") return NextResponse.json({ change: await applyChange(auth.ctx.companyId, id, auth.actor) });
    if (body.action === "reject") return NextResponse.json({ change: await rejectChange(auth.ctx.companyId, id, auth.actor, note) });
    return NextResponse.json({ error: "action must be apply or reject" }, { status: 400 });
  } catch (e) {
    if (e instanceof ToolError) return NextResponse.json({ error: e.message }, { status: e.code === "conflict" ? 409 : 400 });
    console.error("[admin changes]", e);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
