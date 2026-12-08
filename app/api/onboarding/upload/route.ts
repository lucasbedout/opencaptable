// POST multipart/form-data { file } -> keep the file in the company's staging area (not a document yet), then:
//   .xlsx / .csv -> sheets with headers, a sample and the auto-guessed column mapping (no AI)
//   .pdf         -> text extracted locally, grants read by an LLM, normalized rows + totals
// Owner / admin with MFA. Rate-limited per company. Nothing is drafted and no document is created:
// the file becomes a document (import_source) only when the admin creates the drafts
// (/api/onboarding/import action "draft", with the returned staging handle).
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin } from "@/lib/admin-guard";
import { DocumentError } from "@/lib/documents.server";
import { ImportError, fileKind, pdfRows, previewSheets, stageImportFile } from "@/lib/import/import.server";
import { isOcfUpload, ocfUpload } from "@/lib/import/ocf.server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Vercel caps request bodies near 4.5 MB. */
const MAX_UPLOAD = 4 * 1024 * 1024;

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`import-upload:${auth.ctx.companyId}`, 30, 3600);
  if (limited) return limited;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Send the file as multipart/form-data" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "file is required" }, { status: 400 });
  if (file.size === 0 || file.size > MAX_UPLOAD) return NextResponse.json({ error: "The file must be between 1 byte and 4 MB." }, { status: 400 });
  const ocf = isOcfUpload(file.name);
  const kind = fileKind(file.name);
  if (!kind && !ocf) return NextResponse.json({ error: "Upload an .xlsx, .csv or .pdf file, or an OCF package (.zip or .json)." }, { status: 400 });

  const db = auth.ctx.db;
  try {
    // OCF package (lib/import/ocf.server.ts): parsed, checked, staged; drafts come at /api/onboarding/import.
    if (ocf) return NextResponse.json(await ocfUpload(db, file.name.slice(0, 200), new Uint8Array(await file.arrayBuffer())));
    // Always the name of the file just uploaded, even when identical bytes were uploaded before
    // under another name.
    const src = { fileName: file.name.slice(0, 200), bytes: new Uint8Array(await file.arrayBuffer()) };
    const staging = await stageImportFile(db, src.fileName, src.bytes);
    if (kind === "sheet") return NextResponse.json({ staging, kind, fileName: src.fileName, sheets: await previewSheets(src) });
    const r = await pdfRows(db, src);
    return NextResponse.json({ staging, kind, fileName: src.fileName, rows: r.rows, totals: r.totals, strikeNote: r.strikeNote, pages: r.pages, model: r.model, source: r.source, notes: r.notes });
  } catch (e) {
    if (e instanceof ImportError || e instanceof DocumentError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[onboarding upload]", e);
    return NextResponse.json({ error: "Could not read this file." }, { status: 500 });
  }
}
