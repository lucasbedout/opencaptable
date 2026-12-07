import "server-only";
import { UUID_RE, tenantDb } from "@/lib/tenant-db";
import type { DbPendingChange, Json } from "@/lib/database.types";
import type { AgentIdentity } from "./auth";
import { dbFail } from "./tool-error";
import { Staged, ToolError, findTool, runInTenant, type ChangePreview, type ToolContext } from "./tools";

// Approval inbox. An agent token in "approval" mode never writes equity directly: each write tool
// call is dry-run (validated, before/after computed) and stored as a pending change. An admin then
// applies or rejects it. Applying re-runs the same tool with the same arguments, attributed to the
// agent and approved_by the admin, after checking the target rows did not change in between.
//
// Every function takes the company explicitly and reads pending_changes through tenantDb: a change
// of company A can never be listed, applied or rejected from company B.

export const MAX_PENDING = 50;
/** An import may draft more at once (one per row of the file). */
export const MAX_PENDING_WITH_IMPORT = 500;
export const PENDING_DAYS = 7;

/** Dry-run a write tool: returns what it would do, or throws the tool's validation error. */
export async function previewTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ChangePreview> {
  const tool = findTool(name);
  if (!tool || tool.scope !== "write") throw new ToolError(`${name} is not a write tool`, "invalid_input");
  return runInTenant(ctx.agent.companyId, async () => {
    try {
      await tool.handler(args, { ...ctx, dryRun: true });
    } catch (e) {
      if (e instanceof Staged) return e.preview;
      throw e;
    }
    // The handler returned without writing (no-op: already in that state).
    return { summary: "No change needed", entity: "allocations", entityId: null, before: null, after: null, targetVersion: null } as ChangePreview;
  });
}

/** Mark this company's pending changes past their expiry as expired. */
export async function expireOldChanges(companyId: string) {
  await tenantDb(companyId)
    .from("pending_changes")
    .update({ status: "expired", decided_at: new Date().toISOString(), decided_by: "system:expiry" })
    .eq("status", "pending")
    .lt("expires_at", new Date().toISOString());
}

export async function proposeChange(
  name: string,
  args: Record<string, unknown>,
  agent: AgentIdentity,
  opts: { batchId?: string; maxPending?: number } = {}
) {
  const preview = await previewTool(name, args, { agent });
  if (preview.summary === "No change needed") {
    return { status: "no_change", message: "Nothing to change: the data already matches." };
  }

  const db = tenantDb(agent.companyId);
  await expireOldChanges(agent.companyId);
  const max = opts.maxPending ?? MAX_PENDING;
  const { count, error: countErr } = await db
    .from("pending_changes")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if (countErr) throw dbFail(countErr);
  if ((count ?? 0) >= max)
    throw new ToolError(
      `The approval inbox already holds ${count} pending changes. Ask an admin to review them before proposing more.`,
      "conflict"
    );

  // The document_id column points to a stored document. A draft upload (or a change that cites one)
  // keeps its id in args only, until the upload is applied.
  let documentId = typeof args.document_id === "string" && UUID_RE.test(args.document_id) ? args.document_id : null;
  if (documentId) {
    const { data: doc, error: docErr } = await db.from("documents").select("id").eq("id", documentId).maybeSingle();
    if (docErr) throw dbFail(docErr);
    if (!doc) documentId = null;
  }

  const { data, error } = await db
    .from("pending_changes")
    .insert({
      tool: name,
      args: args as Json,
      summary: preview.summary,
      preview: { ...preview } as unknown as Json,
      target_entity: preview.entity,
      target_id: preview.entityId,
      target_version: preview.targetVersion,
      proposed_by: agent.actor,
      proposed_via: agent.via,
      source_document: typeof args.source_document === "string" ? args.source_document : null,
      document_id: documentId,
      reason: typeof args.reason === "string" ? args.reason : null,
      batch_id: opts.batchId ?? null,
    })
    .select("id, summary, expires_at")
    .single();
  if (error) throw dbFail(error);

  return {
    status: "pending_approval",
    change_id: data.id,
    summary: data.summary,
    expires_at: data.expires_at,
    warnings: preview.warnings ?? [],
    message:
      "Nothing on the cap table changes until an admin reviews this change and applies it. Pending changes expire after 7 days. Check its status with get_change.",
  };
}

function agentFromChange(change: DbPendingChange): AgentIdentity {
  const name = change.proposed_by.replace(/^(agent|admin):/, "");
  return {
    id: "pending-change",
    companyId: change.company_id,
    name,
    scopes: ["read", "write"],
    mode: "live",
    actor: change.proposed_by,
    via: change.proposed_via ?? "api",
    clientName: change.proposed_via?.startsWith("mcp:") ? change.proposed_via.slice(4) : null,
  };
}

/** An admin of `companyId` applies one of its pending changes. Returns the updated change row. */
export async function applyChange(companyId: string, id: string, adminActor: string): Promise<DbPendingChange> {
  const db = tenantDb(companyId);
  await expireOldChanges(companyId);

  // Claim it: only one admin can apply, and only while pending. Scoped: another company's id matches nothing.
  const { data: claimed, error: claimErr } = await db
    .from("pending_changes")
    .update({ decided_by: adminActor, decided_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "pending")
    .is("decided_at", null)
    .select()
    .maybeSingle();
  if (claimErr) throw dbFail(claimErr);
  if (!claimed) throw new ToolError("This change is no longer pending (applied, rejected or expired).", "conflict");
  const change = claimed as DbPendingChange;
  if (change.company_id !== companyId) throw new ToolError("Change not found", "not_found");

  const finish = async (status: "applied" | "failed", result: unknown, note?: string) => {
    const { data, error } = await db
      .from("pending_changes")
      .update({ status, result: result as Json, decision_note: note ?? null })
      .eq("id", id)
      .select()
      .single();
    if (error) throw dbFail(error);
    return data as DbPendingChange;
  };

  const tool = findTool(change.tool);
  if (!tool) return finish("failed", null, `Unknown tool ${change.tool}`);
  const ctx: ToolContext = { agent: agentFromChange(change), approvedBy: adminActor, applyingChangeId: id };
  const args = change.args as Record<string, unknown>;

  try {
    const now = await previewTool(change.tool, args, ctx);
    if ((now.targetVersion ?? null) !== (change.target_version ?? null)) {
      return finish(
        "failed",
        { stale: true, now: now as unknown },
        "The data changed after the agent proposed this. Reject it and ask the agent to propose it again."
      );
    }
    const result = await runInTenant(companyId, () => tool.handler(args, ctx));
    return finish("applied", result);
  } catch (e) {
    const message = e instanceof ToolError ? e.message : "Internal error";
    if (!(e instanceof ToolError)) console.error("[approvals] apply crashed:", change.tool, e);
    return finish("failed", null, message);
  }
}

export async function rejectChange(companyId: string, id: string, adminActor: string, note: string | null): Promise<DbPendingChange> {
  const { data, error } = await tenantDb(companyId)
    .from("pending_changes")
    .update({ status: "rejected", decided_by: adminActor, decided_at: new Date().toISOString(), decision_note: note })
    .eq("id", id)
    .eq("status", "pending")
    .select()
    .maybeSingle();
  if (error) throw dbFail(error);
  if (!data) throw new ToolError("This change is no longer pending.", "conflict");
  return data as DbPendingChange;
}

export async function listChanges(companyId: string, status: "pending" | "history", limit = 100): Promise<DbPendingChange[]> {
  await expireOldChanges(companyId);
  let q = tenantDb(companyId).from("pending_changes").select("*").order("created_at", { ascending: false }).limit(limit);
  q = status === "pending" ? q.eq("status", "pending") : q.neq("status", "pending");
  const { data, error } = await q;
  if (error) throw dbFail(error);
  return data as DbPendingChange[];
}

/** Apply every pending change of one import batch of this company, in order. */
export async function applyBatch(companyId: string, batchId: string, adminActor: string) {
  await expireOldChanges(companyId);
  const { data, error } = await tenantDb(companyId)
    .from("pending_changes")
    .select("id")
    .eq("batch_id", batchId)
    .eq("status", "pending")
    .order("created_at", { ascending: true });
  if (error) throw dbFail(error);
  const results: { id: string; status: string; note: string | null }[] = [];
  for (const { id } of data ?? []) {
    try {
      const c = await applyChange(companyId, id, adminActor);
      results.push({ id, status: c.status, note: c.decision_note });
    } catch (e) {
      results.push({ id, status: "failed", note: e instanceof ToolError ? e.message : "Internal error" });
    }
  }
  return {
    applied: results.filter((r) => r.status === "applied").length,
    failed: results.filter((r) => r.status !== "applied"),
    total: results.length,
  };
}
