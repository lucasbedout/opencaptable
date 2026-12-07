// Register import (admin only, MFA when the company requires it). No AI: cells never go to a model.
//   GET                          -> { batches }
//   GET ?batch=<id>              -> { review }: batch, files, plan (problems, differences, preview)
//   POST multipart action=inspect, files[], mappings? -> { inspection } (stores nothing)
//   POST multipart action=stage, files[], mappings?, label? -> { batch_id }
//   POST { action: "decide", batch, key, resolution|null } -> { review }
//   POST { action: "as_of", batch, date|null }            -> { review }
//   POST { action: "publish", batch }                     -> { result } (all or nothing)
//   POST { action: "abandon", batch }                     -> { ok }
//   POST { action: "purge_expired" }                      -> { purged }
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { RegisterError } from "@/lib/register/setup.server";
import {
  abandonBatch,
  decide,
  inspectFiles,
  listBatches,
  publishBatch,
  purgeExpiredStaging,
  reviewBatch,
  setAsOf,
  stageBatch,
  type ChosenMappings,
  type UploadedFile,
} from "@/lib/register/import/import.server";

export const dynamic = "force-dynamic";

function fail(e: unknown, what: string) {
  if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
  // Never log cell contents or file names: only which step failed.
  console.error("[admin register import]", what, e instanceof Error ? e.name : "error");
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const batch = new URL(request.url).searchParams.get("batch");
  try {
    if (batch) {
      if (!UUID_RE.test(batch)) return NextResponse.json({ error: "import batch not found" }, { status: 404 });
      return NextResponse.json({ review: await reviewBatch(auth.ctx.db, batch) });
    }
    return NextResponse.json({ batches: await listBatches(auth.ctx.db) });
  } catch (e) {
    return fail(e, "read");
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`admin-register-import:${auth.ctx.companyId}`, 300, 3600);
  if (limited) return limited;
  const a = { actor: auth.actor, via: "admin-ui" };
  const db = auth.ctx.db;

  if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "Send the files as multipart/form-data" }, { status: 400 });
    }
    const files: UploadedFile[] = [];
    for (const v of form.getAll("files")) if (v instanceof File) files.push({ name: v.name, bytes: new Uint8Array(await v.arrayBuffer()) });
    let mappings: ChosenMappings = {};
    const m = form.get("mappings");
    if (typeof m === "string" && m.trim()) {
      try {
        mappings = JSON.parse(m);
      } catch {
        return NextResponse.json({ error: "mappings must be JSON" }, { status: 400 });
      }
    }
    const action = form.get("action");
    try {
      if (action === "inspect") return NextResponse.json({ inspection: await inspectFiles(db, files, "equify", mappings) });
      if (action === "stage") {
        const label = form.get("label");
        return NextResponse.json(await stageBatch(db, { files, mappings, label: typeof label === "string" ? label.slice(0, 200) : null }, { ...a, reason: "Staged for review" }));
      }
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    } catch (e) {
      return fail(e, String(action));
    }
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const batch = typeof body.batch === "string" && UUID_RE.test(body.batch) ? body.batch : null;
  try {
    if (body.action === "purge_expired") return NextResponse.json(await purgeExpiredStaging(db));
    if (!batch) return NextResponse.json({ error: "batch is required" }, { status: 400 });
    switch (body.action) {
      case "decide":
        await decide(db, batch, String(body.key ?? ""), body.resolution ?? null, a);
        return NextResponse.json({ review: await reviewBatch(db, batch) });
      case "as_of":
        await setAsOf(db, batch, typeof body.date === "string" && body.date ? body.date : null, a);
        return NextResponse.json({ review: await reviewBatch(db, batch) });
      case "publish":
        return NextResponse.json({ result: await publishBatch(db, batch, { ...a, reason: "Published after review" }) });
      case "abandon":
        await abandonBatch(db, batch, a);
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return fail(e, String(body.action));
  }
}
