import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { DbPendingChange, Json } from "@/lib/database.types";
import type { AgentIdentity } from "./auth";
import { Staged, ToolError, findTool, type ChangePreview, type ToolContext } from "./tools";

// Approval inbox. An agent token in "approval" mode never writes equity directly: each write tool
// call is dry-run (validated, before/after computed) and stored as a pending change. An admin then
// applies or rejects it. Applying re-runs the same tool with the same arguments, attributed to the
// agent and approved_by the admin, after checking the target rows did not change in between.

export const MAX_PENDING = 50;
export const PENDING_DAYS = 7;

/** Dry-run a write tool: returns what it would do, or throws the tool's validation error. */
export async function previewTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ChangePreview> {
  const tool = findTool(name);
  if (!tool || tool.scope !== "write") throw new ToolError(`${name} is not a write tool`, "invalid_input");
  try {
    await tool.handler(args, { ...ctx, dryRun: true });
  } catch (e) {
    if (e instanceof Staged) return e.preview;
    throw e;
  }
  // The handler returned without writing (no-op: already in that state).
  return { summary: "No change needed", entity: "allocations", entityId: null, before: null, after: null, targetVersion: null };
}

/** Mark pending changes past their expiry as expired. Cheap; called before listing or applying. */
export async function expireOldChanges() {
  await createAdminClient()
    .from("pending_changes")
    .update({ status: "expired", decided_at: new Date().toISOString(), decided_by: "system:expiry" })
    .eq("status", "pending")
    .lt("expires_at", new Date().toISOString());
}

export async function proposeChange(name: string, args: Record<string, unknown>, agent: AgentIdentity) {
  const preview = await previewTool(name, args, { agent });
  if (preview.summary === "No change needed") {
    return { status: "no_change", message: "Nothing to change: the data already matches." };
  }

  const supabase = createAdminClient();
  await expireOldChanges();
  const { count, error: countErr } = await supabase
    .from("pending_changes")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if (countErr) throw new ToolError(countErr.message, "internal");
  if ((count ?? 0) >= MAX_PENDING)
    throw new ToolError(
      `The approval inbox already holds ${MAX_PENDING} pending changes. Ask an admin to review them before proposing more.`,
      "conflict"
    );

  const { data, error } = await supabase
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
      document_id: typeof args.document_id === "string" ? args.document_id : null,
      reason: typeof args.reason === "string" ? args.reason : null,
    })
    .select("id, summary, expires_at")
    .single();
  if (error) throw new ToolError(error.message, "internal");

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
  const name = change.proposed_by.replace(/^agent:/, "");
  return {
    id: "pending-change",
    name,
    scopes: ["read", "write"],
    mode: "live",
    actor: change.proposed_by,
    via: change.proposed_via ?? "api",
    clientName: change.proposed_via?.startsWith("mcp:") ? change.proposed_via.slice(4) : null,
  };
}

/** Admin applies a pending change. Returns the updated change row. */
export async function applyChange(id: string, adminActor: string): Promise<DbPendingChange> {
  const supabase = createAdminClient();
  await expireOldChanges();

  // Claim it: only one admin can apply, and only while pending.
  const { data: claimed, error: claimErr } = await supabase
    .from("pending_changes")
    .update({ decided_by: adminActor, decided_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "pending")
    .is("decided_at", null)
    .select()
    .maybeSingle();
  if (claimErr) throw new ToolError(claimErr.message, "internal");
  if (!claimed) throw new ToolError("This change is no longer pending (applied, rejected or expired).", "conflict");
  const change = claimed as DbPendingChange;

  const finish = async (status: "applied" | "failed", result: unknown, note?: string) => {
    const { data, error } = await supabase
      .from("pending_changes")
      .update({ status, result: result as Json, decision_note: note ?? null })
      .eq("id", id)
      .select()
      .single();
    if (error) throw new ToolError(error.message, "internal");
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
    const result = await tool.handler(args, ctx);
    return finish("applied", result);
  } catch (e) {
    const message = e instanceof ToolError ? e.message : "Internal error";
    if (!(e instanceof ToolError)) console.error("[approvals] apply crashed:", change.tool, e);
    return finish("failed", null, message);
  }
}

export async function rejectChange(id: string, adminActor: string, note: string | null): Promise<DbPendingChange> {
  const { data, error } = await createAdminClient()
    .from("pending_changes")
    .update({ status: "rejected", decided_by: adminActor, decided_at: new Date().toISOString(), decision_note: note })
    .eq("id", id)
    .eq("status", "pending")
    .select()
    .maybeSingle();
  if (error) throw new ToolError(error.message, "internal");
  if (!data) throw new ToolError("This change is no longer pending.", "conflict");
  return data as DbPendingChange;
}

export async function listChanges(status: "pending" | "history", limit = 100): Promise<DbPendingChange[]> {
  await expireOldChanges();
  let q = createAdminClient().from("pending_changes").select("*").order("created_at", { ascending: false }).limit(limit);
  q = status === "pending" ? q.eq("status", "pending") : q.neq("status", "pending");
  const { data, error } = await q;
  if (error) throw new ToolError(error.message, "internal");
  return data as DbPendingChange[];
}
