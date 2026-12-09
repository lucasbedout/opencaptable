// Cap-table import, after the upload (active company only). Owner / admin with MFA, or an owner /
// admin who has not enrolled a second factor yet while the company holds no applied data
// (requireOnboardingOwner, lib/admin-guard.ts): that caller works from a staging handle only.
//   POST { action: "preview", staging, fileName, sheet?, mapping, defaultType?, vestingTemplate?, expectedTotal? } -> rows + totals
//   POST { action: "draft",   staging, fileName, sheet?, mapping, defaultType?, expectedTotal?, confirmMismatch? } -> drafts (spreadsheet)
//   POST { action: "draft",   staging, fileName, rows, expectedTotal?, confirmMismatch? }                       -> drafts (reviewed PDF rows)
// `staging` is the handle /api/onboarding/upload returned. It is resolved under the caller's company
// only: another company's handle is a 404. The file becomes a document (import_source, same bytes =
// same document) only at "draft", right before the drafts are created; the preview stores nothing.
// Drafts are pending_changes (tool import_grant) in one batch; nothing is applied here.
// The preview runs every check the draft step runs. A totals mismatch blocks drafting unless the admin
// ticked "Create anyway" (confirmMismatch: true).
import { importVestingChoice } from "@/lib/import/validate";
import { NextResponse } from "next/server";
import { DocumentError, sha256Hex } from "@/lib/documents.server";
import { limitOr429, requireOnboardingOwner, UUID_RE } from "@/lib/admin-guard";
import { kickWebhooks } from "@/lib/webhooks/kick.server";
import { IMPORT_FIELDS, type ImportField, type ImportTotals } from "@/lib/import/columns";
import {
  ImportError,
  checkRows,
  draftRows,
  fileKind,
  parseStagingHandle,
  readStagedFile,
  readStoredFile,
  rowsFromInput,
  sheetRows,
  storeImportFile,
  type ImportSource,
} from "@/lib/import/import.server";
import { TotalsMismatch, ocfDraft, ocfPreview, parseOcfStagingHandle } from "@/lib/import/ocf.server";
import { recordOnboardingEvent } from "@/lib/onboarding-events.server";
import { SECOND_FACTOR_PROMPT } from "@/lib/auth-redirect";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function mappingArg(v: unknown): Partial<Record<ImportField, number>> | null {
  if (!v || typeof v !== "object") return null;
  const out: Partial<Record<ImportField, number>> = {};
  for (const f of IMPORT_FIELDS) {
    const n = (v as Record<string, unknown>)[f];
    if (typeof n === "number" && Number.isInteger(n)) out[f] = n;
  }
  return out;
}

export async function POST(request: Request) {
  const auth = await requireOnboardingOwner();
  if ("response" in auth) return auth.response;
  kickWebhooks(auth.ctx.companyId);
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  // OCF package (lib/import/ocf.server.ts): its own staging handle; rows always re-read from the file.
  const ocfStaging = parseOcfStagingHandle(body.staging);
  if (ocfStaging) return ocfAction(body, ocfStaging, auth);
  const staging = parseStagingHandle(body.staging);
  // Older clients still send the id of an import file that is already a document.
  const documentId = !staging && typeof body.documentId === "string" && UUID_RE.test(body.documentId) ? body.documentId : null;
  if (!staging && !documentId) return NextResponse.json({ error: "staging is required" }, { status: 400 });
  // Reading a stored document needs the second factor: without one, only the file just uploaded.
  if (!staging && auth.deferred)
    return NextResponse.json({ error: "mfa_required", message: SECOND_FACTOR_PROMPT, redirect: "/mfa?next=%2Fadmin" }, { status: 403 });
  const db = auth.ctx.db;
  const ext = staging ? staging.split(".")[1] : null;
  const givenName = typeof body.fileName === "string" ? body.fileName.trim().slice(0, 200) : "";
  // The name shown and stored is the one the admin uploaded; it must keep the staged file's type.
  const stagedName = (ext && givenName && fileKind(givenName) && givenName.toLowerCase().endsWith(`.${ext}`) ? givenName : `import.${ext}`);
  const source = async (): Promise<ImportSource> => {
    if (staging) return { fileName: stagedName, bytes: await readStagedFile(db, staging) };
    const { doc, bytes } = await readStoredFile(db, documentId!);
    return { fileName: doc.file_name, bytes };
  };
  const defaultType = body.defaultType === "BSPCE" || body.defaultType === "BSA" || body.defaultType === "SO" ? body.defaultType : null;
  // Vesting for rows with no vesting columns, chosen in the preview (preselected template).
  const vestingTemplate = importVestingChoice(body.vestingTemplate);
  const expectedTotal = typeof body.expectedTotal === "number" && Number.isInteger(body.expectedTotal) ? body.expectedTotal : null;

  try {
    if (body.action === "preview") {
      const r = await sheetRows(db, await source(), { sheet: typeof body.sheet === "string" ? body.sheet : null, mapping: mappingArg(body.mapping), defaultType, expectedTotal, vestingTemplate });
      return NextResponse.json({ rows: r.rows, totals: r.totals, mapping: r.mapping, strikeNote: r.strikeNote });
    }
    if (body.action === "draft") {
      const limited = await limitOr429(`import-draft:${auth.ctx.companyId}`, 30, 3600);
      if (limited) return limited;
      const imp = { db, actor: auth.actor, via: "onboarding" };
      const src = await source();
      // Registered as a document only now, right before the drafts that cite it (and only when at
      // least one row can be drafted). The drafts cite the name just uploaded.
      const registerDoc = async (rows: { problems: string[] }[]) => {
        if (!rows.some((r) => r.problems.length === 0)) return { id: "", file_name: src.fileName };
        const doc = await storeImportFile(imp, src.fileName, src.bytes);
        return { id: doc.id, file_name: src.fileName };
      };
      const confirmMismatch = body.confirmMismatch === true;
      const blocked = (t: ImportTotals) =>
        t.matches === false && !confirmMismatch
          ? NextResponse.json(
              { error: `The total does not match: expected ${t.target}, the valid rows add up to ${t.shares}. Tick "Create anyway" to draft them.` },
              { status: 409 }
            )
          : null;
      if (Array.isArray(body.rows)) {
        const r = await checkRows(db, rowsFromInput(body.rows), null, expectedTotal, sha256Hex(src.bytes), { vestingTemplate });
        return blocked(r.totals) ?? drafted(auth, await draftRows(imp, await registerDoc(r.rows), r.rows, r.totals, { vestingTemplate }));
      }
      const r = await sheetRows(db, src, { sheet: typeof body.sheet === "string" ? body.sheet : null, mapping: mappingArg(body.mapping), defaultType, expectedTotal, vestingTemplate });
      return blocked(r.totals) ?? drafted(auth, await draftRows(imp, await registerDoc(r.rows), r.rows, r.totals, { vestingTemplate }));
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    if (e instanceof ImportError) return NextResponse.json({ error: e.message }, { status: e.status });
    if (e instanceof DocumentError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[onboarding import]", e);
    return NextResponse.json({ error: "Import failed" }, { status: 500 });
  }
}

type Caller = { ctx: { db: Parameters<typeof ocfPreview>[0]; companyId: string }; user: { id: string }; actor: string; deferred: boolean };

/** Drafts created: record the funnel step; tell a caller without a second factor what comes next. */
async function drafted<T extends { drafted: unknown[] }>(auth: Caller, result: T) {
  await recordOnboardingEvent({ userId: auth.user.id, companyId: auth.ctx.companyId, step: "drafts_created", detail: `${result.drafted.length} drafts` });
  return NextResponse.json({ ...result, secondFactorRequired: auth.deferred });
}

async function ocfAction(body: Record<string, unknown>, handle: string, auth: Caller) {
  const fileName = typeof body.fileName === "string" ? body.fileName.trim().slice(0, 200) : "";
  const opts = {
    optionType: body.optionType === "BSPCE" ? ("BSPCE" as const) : ("SO" as const),
    expectedTotal: typeof body.expectedTotal === "number" && Number.isInteger(body.expectedTotal) ? body.expectedTotal : null,
  };
  try {
    if (body.action === "preview") return NextResponse.json(await ocfPreview(auth.ctx.db, handle, fileName, opts));
    if (body.action === "draft") {
      const limited = await limitOr429(`import-draft:${auth.ctx.companyId}`, 30, 3600);
      if (limited) return limited;
      const imp = { db: auth.ctx.db, actor: auth.actor, via: "onboarding" };
      return drafted(auth, await ocfDraft(imp, handle, fileName, { ...opts, confirmMismatch: body.confirmMismatch === true }));
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    if (e instanceof TotalsMismatch) return NextResponse.json({ error: e.message }, { status: 409 });
    if (e instanceof ImportError || e instanceof DocumentError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[onboarding import ocf]", e);
    return NextResponse.json({ error: "Import failed" }, { status: 500 });
  }
}
