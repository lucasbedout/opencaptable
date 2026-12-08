// Audit log of the active company for the admin Activity tab: newest first, with the names needed
// to write plain sentences ("Grok granted 200 BSPCE to Alice, via MCP (Claude Code)").
// Also returns the decisions on drafted changes that never touch an equity table (rejections and
// failed applies) for the same time window, so the tab shows who rejected what, when and why.
//   GET ?before=<audit id>&beforeAt=<created_at of that entry>   -> the next older page
// Every entry is returned, system changes (writes made outside the app, actor "unattributed:*")
// included: the tab hides them unless the admin ticks "Show system changes". `names` resolves the
// ids found in reasons, summaries and notes (this company only), so no bare id reaches the screen.
import { NextResponse } from "next/server";
import { dbErrorResponse } from "@/lib/api-errors";
import { requireAdmin } from "@/lib/admin-guard";
import { brandLocale } from "@/lib/brand.server";
import { uuidsInText } from "@/lib/id-labels";
import { resolveIdNames } from "@/lib/id-labels.server";

export const dynamic = "force-dynamic";

const PAGE = 100;

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const url = new URL(request.url);
  const before = Number(url.searchParams.get("before")) || null;
  const beforeAtRaw = url.searchParams.get("beforeAt");
  const beforeAt = beforeAtRaw && !Number.isNaN(Date.parse(beforeAtRaw)) ? new Date(beforeAtRaw).toISOString() : null;
  const db = auth.ctx.db;

  let q = db.from("equity_audit_log").select("*").order("id", { ascending: false }).limit(PAGE);
  if (before) q = q.lt("id", before);
  const { data: rows, error } = await q;
  if (error) return dbErrorResponse("admin activity", error);

  // Decisions in the window this page covers: (oldest entry of a full page, beforeAt).
  const oldest = rows && rows.length === PAGE ? rows[rows.length - 1].created_at : null;
  let dq = db
    .from("pending_changes")
    .select("id, tool, summary, status, proposed_by, decided_by, decided_at, decision_note")
    .in("status", ["rejected", "failed"])
    .not("decided_at", "is", null)
    .order("decided_at", { ascending: false })
    .limit(200);
  if (oldest) dq = dq.gte("decided_at", oldest);
  if (beforeAt) dq = dq.lt("decided_at", beforeAt);

  const docIds = [...new Set((rows ?? []).map((r) => r.document_id).filter((x): x is string => !!x))];
  const [{ data: members }, { data: docs }, { data: decisions, error: decisionsError }] = await Promise.all([
    db.from("company_members").select("user_id, email, full_name"),
    docIds.length ? db.from("documents").select("id, title").in("id", docIds) : Promise.resolve({ data: [] as { id: string; title: string }[] }),
    dq,
  ]);
  if (decisionsError) console.error("[admin activity] decisions", decisionsError.message);
  const textIds = uuidsInText(
    ...(rows ?? []).flatMap((r) => [r.reason, r.source_document]),
    ...((decisions ?? []) as { summary: string; decision_note: string | null }[]).flatMap((d) => [d.summary, d.decision_note])
  );
  const names = await resolveIdNames(db, textIds, brandLocale());
  return NextResponse.json({
    names,
    entries: rows ?? [],
    decisions: decisions ?? [],
    people: Object.fromEntries((members ?? []).map((p) => [p.user_id, p.full_name || p.email])),
    documents: Object.fromEntries((docs ?? []).map((d) => [d.id, d.title])),
  });
}
