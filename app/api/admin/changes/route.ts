// Approval inbox for agent writes.
//   GET  /api/admin/changes?status=pending|history
//        -> { changes, refs, impacts }: refs resolve the ids the drafts mention to names (this company
//           only); impacts say what a departure date does to each grant.
//   POST /api/admin/changes { id, action: "apply" }
//   POST /api/admin/changes { id, action: "reject", note }   (note = the reason, required)
//   POST /api/admin/changes { batchId, action: "apply_batch" }   (all drafts of one import)
import { NextResponse } from "next/server";
import { requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { companyStepSeen, recordOnboardingEvent } from "@/lib/onboarding-events.server";
import { applyBatch, applyChange, expireOldChanges, listChanges, rejectChange } from "@/lib/agent/approvals";
import { ToolError } from "@/lib/agent/tools";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { terminationImpact, type TerminationImpact } from "@/lib/allocations";
import { collectRefIds, FACT_LABELS, type ChangeRefs } from "@/lib/change-format";
import { formatDateOnly } from "@/lib/date-only";
import { grantName } from "@/lib/id-labels";
import { resolveIdNames } from "@/lib/id-labels.server";
import { brandLocale } from "@/lib/brand.server";
import type { DbAllocation, DbPendingChange } from "@/lib/database.types";
import type { TenantDb } from "@/lib/tenant-db";
import { kickWebhooks } from "@/lib/webhooks/kick.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Everything the inbox shows. `result` (the tool's full output) is left out: it can be large and
// the inbox never shows it.
const HISTORY_COLUMNS =
  "id, company_id, tool, args, summary, preview, target_entity, target_id, target_version, proposed_by, proposed_via, source_document, document_id, reason, status, created_at, expires_at, decided_by, decided_at, decision_note, batch_id";

/** Decided changes of this company, most recently decided first. */
async function listHistory(db: TenantDb, companyId: string, limit: number): Promise<DbPendingChange[]> {
  await expireOldChanges(companyId);
  const { data, error } = await db
    .from("pending_changes")
    .select(HISTORY_COLUMNS)
    .in("status", ["applied", "rejected", "failed", "expired"])
    .order("decided_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as DbPendingChange[];
}

/** Names for the ids the changes mention, read through the company-scoped client only. */
async function resolve(db: TenantDb, companyId: string, changes: DbPendingChange[], locale: string) {
  const ids = collectRefIds(changes);
  const valid = (list: string[]) => list.filter((id) => UUID_RE.test(id)).slice(0, 500);
  const grantIds = valid(ids.grants);
  const docIds = valid(ids.documents);
  const factIds = valid(ids.facts);
  const [members, grants, docs, facts, names] = await Promise.all([
    db.from("company_members").select("user_id, email, full_name"),
    grantIds.length ? db.from("allocations").select("*").in("id", grantIds) : Promise.resolve({ data: [] }),
    docIds.length ? db.from("documents").select("id, title").in("id", docIds) : Promise.resolve({ data: [] }),
    factIds.length ? db.from("company_facts").select("id, key, effective_date").in("id", factIds) : Promise.resolve({ data: [] }),
    // Ids mentioned in free text (summaries, reasons, failure notes): never shown bare.
    resolveIdNames(db, ids.other, locale),
  ]);
  const people: Record<string, string> = Object.fromEntries(
    ((members.data ?? []) as { user_id: string; email: string; full_name: string | null }[]).map((m) => [m.user_id, m.full_name || m.email])
  );
  const grantRows = (grants.data ?? []) as DbAllocation[];
  const refs: ChangeRefs = {
    people,
    grants: Object.fromEntries(
      grantRows.map((g) => [
        g.id,
        grantName({ holder: people[g.user_id] ?? null, equity_type: g.equity_type, shares: g.shares, grant_reference: g.grant_reference }),
      ])
    ),
    documents: Object.fromEntries(((docs.data ?? []) as { id: string; title: string }[]).map((d) => [d.id, d.title])),
    facts: Object.fromEntries(
      ((facts.data ?? []) as { id: string; key: string; effective_date: string }[]).map((f) => [
        f.id,
        `${FACT_LABELS[f.key] ?? f.key}, effective ${formatDateOnly(f.effective_date, locale)}`,
      ])
    ),
    names,
  };

  // What each departure does to each grant, from the state the agent saw (the preview's "before").
  const impacts: Record<string, TerminationImpact[]> = {};
  const terminations = changes.filter((c) => c.tool === "set_termination");
  if (terminations.length) {
    const companyFacts = await getCompanyFacts(companyId);
    const byId = new Map(grantRows.map((g) => [g.id, g]));
    for (const c of terminations) {
      const preview = (c.preview ?? {}) as { before?: unknown };
      const args = (c.args ?? {}) as { termination_date?: unknown };
      const after = typeof args.termination_date === "string" ? args.termination_date : null;
      const before = Array.isArray(preview.before) ? (preview.before as { id?: unknown; termination_date?: unknown }[]) : [];
      impacts[c.id] = before.flatMap((b) => {
        const g = typeof b.id === "string" ? byId.get(b.id) : undefined;
        if (!g) return [];
        const asProposed = { ...g, termination_date: typeof b.termination_date === "string" ? b.termination_date : null };
        return [terminationImpact(asProposed, after, companyFacts.defaultVesting)];
      });
    }
  }
  return { refs, impacts };
}

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const status = new URL(request.url).searchParams.get("status") === "history" ? "history" : "pending";
  try {
    const changes =
      status === "history" ? await listHistory(auth.ctx.db, auth.ctx.companyId, 200) : await listChanges(auth.ctx.companyId, "pending", 200);
    const { refs, impacts } = await resolve(auth.ctx.db, auth.ctx.companyId, changes, brandLocale());
    return NextResponse.json({ changes, refs, impacts });
  } catch (e) {
    console.error("[admin changes] list failed", e);
    return NextResponse.json({ error: "Could not load drafted changes" }, { status: 500 });
  }
}

/** Onboarding funnel: the company's first applied draft (recorded once per company, never blocks). */
async function trackFirstApply(companyId: string, userId: string) {
  if (!(await companyStepSeen(companyId, "first_apply"))) await recordOnboardingEvent({ userId, companyId, step: "first_apply" });
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  kickWebhooks(auth.ctx.companyId);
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
    const result = await applyBatch(auth.ctx.companyId, batchId, auth.actor);
    await trackFirstApply(auth.ctx.companyId, auth.ctx.user.id);
    return NextResponse.json(result);
  }
  const id = typeof body.id === "string" ? body.id : "";
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "id must be a UUID" }, { status: 400 });
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 1000) : null;
  try {
    if (body.action === "apply") {
      const change = await applyChange(auth.ctx.companyId, id, auth.actor);
      await trackFirstApply(auth.ctx.companyId, auth.ctx.user.id);
      return NextResponse.json({ change });
    }
    if (body.action === "reject") {
      // The reason is stored on the change (decision_note) and shown in History and Activity.
      if (!note) return NextResponse.json({ error: "Give a reason to reject this change." }, { status: 400 });
      return NextResponse.json({ change: await rejectChange(auth.ctx.companyId, id, auth.actor, note) });
    }
    return NextResponse.json({ error: "action must be apply or reject" }, { status: 400 });
  } catch (e) {
    if (e instanceof ToolError) return NextResponse.json({ error: e.message }, { status: e.code === "conflict" ? 409 : 400 });
    console.error("[admin changes]", e);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
