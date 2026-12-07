// Admin document store.
//   GET  /api/admin/documents[?all=1]  -> documents (latest versions unless all) with their links
//   POST /api/admin/documents { action: "prepare", folder, fileName }               -> signed upload URL
//   POST /api/admin/documents { action: "finalize", path, folder, fileName, title?, note?, replacesId?, link? }
//   POST /api/admin/documents { action: "link", documentId, allocationId | profileId | companyFactId }
//   POST /api/admin/documents { action: "unlink", linkId }
// Admin actions apply directly (admins are the approvers). Every one is audited by DB triggers.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import type { TenantDb } from "@/lib/tenant-db";
import { DocumentError, createUploadUrl, finalizeUpload, isFolder } from "@/lib/documents.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Target = { allocation_id?: string; profile_id?: string; company_fact_id?: string };

function targetFrom(body: Record<string, unknown>): Target | null {
  const keys: [string, keyof Target][] = [
    ["allocationId", "allocation_id"],
    ["profileId", "profile_id"],
    ["companyFactId", "company_fact_id"],
  ];
  const found = keys.filter(([k]) => typeof body[k] === "string" && UUID_RE.test(body[k] as string));
  if (found.length !== 1) return null;
  return { [found[0][1]]: body[found[0][0]] as string };
}

async function addLink(supabase: TenantDb, documentId: string, target: Target, actor: string) {
  let q = supabase.from("document_links").select("id").eq("document_id", documentId).is("removed_at", null);
  for (const col of ["allocation_id", "profile_id", "company_fact_id"] as const) {
    q = target[col] ? q.eq(col, target[col]!) : q.is(col, null);
  }
  const { data: existing } = await q.maybeSingle();
  if (existing) return existing.id;
  const { data, error } = await supabase
    .from("document_links")
    .insert({ document_id: documentId, ...target, created_by: actor })
    .select("id")
    .single();
  if (error) throw new DocumentError(error.message, 400);
  return data.id;
}

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const all = new URL(request.url).searchParams.get("all") === "1";
  const supabase = auth.ctx.db;
  let q = supabase.from("documents").select("*").order("created_at", { ascending: false }).limit(500);
  if (!all) q = q.is("superseded_at", null);
  const { data: docs, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const ids = (docs ?? []).map((d) => d.id);
  const { data: links } = ids.length
    ? await supabase.from("document_links").select("*").in("document_id", ids).is("removed_at", null)
    : { data: [] };
  return NextResponse.json({ documents: docs ?? [], links: links ?? [] });
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`admin-documents:${auth.ctx.companyId}`, 120, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const fileName = typeof body.fileName === "string" ? body.fileName.trim().slice(0, 300) : "";

  try {
    switch (body.action) {
      case "prepare": {
        if (!isFolder(body.folder)) return NextResponse.json({ error: "Unknown folder" }, { status: 400 });
        if (!fileName) return NextResponse.json({ error: "fileName is required" }, { status: 400 });
        return NextResponse.json(await createUploadUrl(auth.ctx.db, body.folder, fileName));
      }
      case "finalize": {
        if (!isFolder(body.folder)) return NextResponse.json({ error: "Unknown folder" }, { status: 400 });
        if (typeof body.path !== "string" || !fileName) return NextResponse.json({ error: "path and fileName are required" }, { status: 400 });
        const replacesId = typeof body.replacesId === "string" && UUID_RE.test(body.replacesId) ? body.replacesId : null;
        const doc = await finalizeUpload(auth.ctx.db, {
          storagePath: body.path,
          fileName,
          title: typeof body.title === "string" ? body.title : undefined,
          folder: body.folder,
          note: typeof body.note === "string" ? body.note.slice(0, 2000) : null,
          createdBy: auth.actor,
          via: "admin-ui",
          replacesId,
        });
        const link = body.link && typeof body.link === "object" ? targetFrom(body.link as Record<string, unknown>) : null;
        if (link) await addLink(auth.ctx.db, doc.id, link, auth.actor);
        return NextResponse.json({ document: doc });
      }
      case "link": {
        const documentId = typeof body.documentId === "string" && UUID_RE.test(body.documentId) ? body.documentId : null;
        const target = targetFrom(body);
        if (!documentId || !target) return NextResponse.json({ error: "documentId and one target are required" }, { status: 400 });
        return NextResponse.json({ linkId: await addLink(auth.ctx.db, documentId, target, auth.actor) });
      }
      case "unlink": {
        const linkId = typeof body.linkId === "string" && UUID_RE.test(body.linkId) ? body.linkId : null;
        if (!linkId) return NextResponse.json({ error: "linkId is required" }, { status: 400 });
        const { error } = await auth.ctx.db
          .from("document_links")
          .update({ removed_at: new Date().toISOString(), removed_by: auth.actor })
          .eq("id", linkId)
          .is("removed_at", null);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    if (e instanceof DocumentError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[admin documents]", e);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
