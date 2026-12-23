import "server-only";
// Register reports, evidence and valuations through the company-scoped client.
//   reportInput()     everything a report needs, read in full (paged)
//   linkEvidence()    attach a stored document to a register record; its stored bytes are hashed
//                     again first and must match the hash recorded when it was uploaded
//   verifyEvidence()  re-hash every document the register relies on (evidence, operation
//                     documents, kept import originals): run after an import or a restore
//   addValuation()    a dated value per class, append-only (a correction replaces, never edits)
import { z } from "zod";
import type { TenantDb } from "@/lib/tenant-db";
import { DOCUMENT_BUCKET, sha256Hex } from "@/lib/documents.server";
import { loadLedger } from "./ledger.server";
import { readAll } from "./read-all.server";
import type { ReportInput } from "./reports";
import { issuesText } from "./setup";
import { RegisterError, type Attribution } from "./setup.server";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "must be a UUID");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

export async function reportInput(db: TenantDb, generatedBy: string, companyName: string): Promise<ReportInput> {
  try {
    const [ledger, accounts, classes, operations, evidence] = await Promise.all([
      loadLedger(db),
      readAll((a, b) =>
        db
          .from("shareholder_accounts")
          .select("id, account_number, kind, display_name, first_name, last_name, birth_date, birth_place, nationality, legal_name, legal_form, registration_number, representative, address")
          .order("account_number")
          .range(a, b)
      ),
      readAll((a, b) => db.from("security_classes").select("id, code, name, kind, category, nominal_value, currency, characteristics, created_on, retired_on").order("id").range(a, b)),
      readAll((a, b) =>
        db
          .from("register_operations")
          .select("id, operation_number, kind, status, effective_date, inscription_date, posted_at, description, unit_price, ratio_numerator, ratio_denominator, rounding, source_document, evidence_document_id, corrects_operation_id, approved_by")
          .order("id")
          .range(a, b)
      ),
      readAll((a, b) =>
        db.from("register_evidence").select("entity, entity_id, role, document_id, signed_on, signers, signature_method").is("removed_at", null).order("id").range(a, b)
      ),
    ]);
    const docIds = [...new Set([...evidence.map((e) => e.document_id), ...operations.map((o) => o.evidence_document_id).filter((x): x is string => !!x)])];
    const docs = await documentsById(db, docIds, "id, title, sha256");
    const byId = new Map(docs.map((d) => [d.id, d]));
    return {
      company: { name: companyName },
      generated_at: new Date().toISOString(),
      generated_by: generatedBy,
      ledger,
      accounts: accounts as ReportInput["accounts"],
      classes: classes.map((c) => ({ ...c, nominal_value: c.nominal_value === null ? null : Number(c.nominal_value) })) as ReportInput["classes"],
      operations: operations.map((o) => ({
        ...o,
        unit_price: o.unit_price === null ? null : Number(o.unit_price),
        ratio_numerator: o.ratio_numerator === null ? null : Number(o.ratio_numerator),
        ratio_denominator: o.ratio_denominator === null ? null : Number(o.ratio_denominator),
      })) as ReportInput["operations"],
      evidence: evidence.map((e) => ({ ...e, title: byId.get(e.document_id)?.title ?? "?", sha256: byId.get(e.document_id)?.sha256 ?? "" })),
      documents: docs,
    };
  } catch (e) {
    if (e instanceof RegisterError) throw e;
    throw new RegisterError("could not read the register", 500);
  }
}

/** Documents by id, 200 per request (URL length; never more than one response holds). */
async function documentsById(db: TenantDb, ids: string[], columns: "id, title, sha256") {
  const out: { id: string; title: string; sha256: string }[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from("documents").select(columns).in("id", ids.slice(i, i + 200));
    if (error) throw new RegisterError("could not read the register's documents", 500);
    out.push(...(data ?? []));
  }
  return out;
}

async function storedHash(db: TenantDb, doc: { company_id: string; storage_path: string }): Promise<string | null> {
  if (doc.company_id !== db.companyId) return null;
  if (doc.storage_path.startsWith(`${db.companyId}/`)) {
    const { data, error } = await db.storage.download(DOCUMENT_BUCKET, doc.storage_path);
    if (error || !data) return null;
    return sha256Hex(new Uint8Array(await data.arrayBuffer()));
  }
  // Files from before multi-company have no company prefix: their row proves the company.
  const { data: signed } = await db.storage.signedUrlForRow(DOCUMENT_BUCKET, doc, 60, "file");
  if (!signed?.signedUrl) return null;
  const r = await fetch(signed.signedUrl);
  return r.ok ? sha256Hex(new Uint8Array(await r.arrayBuffer())) : null;
}

export const EvidenceInput = z
  .object({
    entity: z.enum(["operation", "account", "class", "authorization", "valuation", "grant"]),
    entity_id: uuid,
    document_id: uuid,
    role: z.enum(["signed_original", "signature_evidence", "minutes", "supporting"]),
    signed_on: isoDate.nullish(),
    signers: z.string().trim().max(1000).nullish(),
    signature_method: z.enum(["handwritten", "electronic_simple", "electronic_advanced", "electronic_qualified"]).nullish(),
    signature_reference: z.string().trim().max(500).nullish(),
    note: z.string().trim().max(2000).nullish(),
  })
  .strict();

export async function linkEvidence(db: TenantDb, input: unknown, a: Attribution) {
  const p = EvidenceInput.safeParse(input);
  if (!p.success) throw new RegisterError(issuesText(p.error), 400);
  const { data: doc } = await db.from("documents").select("id, company_id, storage_path, sha256, superseded_at").eq("id", p.data.document_id).maybeSingle();
  if (!doc) throw new RegisterError("document not found", 404);
  const actual = await storedHash(db, doc);
  if (actual !== doc.sha256) throw new RegisterError("the stored file does not match its recorded SHA-256: it cannot serve as evidence", 409);
  const { data, error } = await db
    .from("register_evidence")
    .insert({ ...p.data, sha256_at_link: doc.sha256, created_by: a.actor, changed_via: a.via, approved_by: a.actor, change_reason: a.reason ?? null })
    .select("*")
    .single();
  if (error) {
    if (error.code === "23505") throw new RegisterError("this document is already linked to that record in that role", 409);
    if (error.code === "23503") throw new RegisterError("the linked record or document is not in this company", 404, "foreign_key");
    throw new RegisterError("could not link the evidence", 500);
  }
  return data;
}

export async function removeEvidence(db: TenantDb, id: string, a: Attribution) {
  const { data, error } = await db
    .from("register_evidence")
    .update({ removed_at: new Date().toISOString(), removed_by: a.actor, changed_via: a.via, change_reason: a.reason ?? "Removed" })
    .eq("id", id)
    .is("removed_at", null)
    .select("id");
  if (error) throw new RegisterError("could not remove the link", 500);
  if (!data?.length) throw new RegisterError("evidence link not found", 404);
}

export async function listEvidence(db: TenantDb) {
  const rows = await readAll((x, y) => db.from("register_evidence").select("*").is("removed_at", null).order("created_at").range(x, y));
  const ids = [...new Set(rows.map((r) => r.document_id))];
  const docs = await documentsById(db, ids, "id, title, sha256");
  const t = new Map(docs.map((d) => [d.id, d.title]));
  return rows.map((r) => ({ ...r, title: t.get(r.document_id) ?? "" }));
}

export interface VerifyResult {
  checked: number;
  ok: number;
  mismatched: { document_id: string; title: string; recorded: string; actual: string | null; linked_as: string | null }[];
}

/**
 * Re-hash every document the register relies on and compare with what was recorded: the
 * document's own hash, and for evidence the hash at the time it was linked. A missing file counts
 * as a mismatch (actual: null).
 */
export async function verifyEvidence(db: TenantDb): Promise<VerifyResult> {
  const [ev, ops, files] = await Promise.all([
    readAll((x, y) => db.from("register_evidence").select("document_id, sha256_at_link").is("removed_at", null).order("id").range(x, y)),
    readAll((x, y) => db.from("register_operations").select("evidence_document_id").not("evidence_document_id", "is", null).order("id").range(x, y)),
    readAll((x, y) => db.from("register_import_files").select("document_id").not("document_id", "is", null).order("id").range(x, y)),
  ]);
  const atLink = new Map<string, string>();
  for (const e of ev) atLink.set(e.document_id, e.sha256_at_link);
  const ids = [...new Set([...ev.map((e) => e.document_id), ...ops.map((o) => o.evidence_document_id as string), ...files.map((f) => f.document_id as string)])];
  const out: VerifyResult = { checked: 0, ok: 0, mismatched: [] };
  for (let i = 0; i < ids.length; i += 200) {
    const { data: docs } = await db.from("documents").select("id, company_id, storage_path, sha256, title").in("id", ids.slice(i, i + 200));
    for (const d of docs ?? []) {
      out.checked += 1;
      const actual = await storedHash(db, d);
      const linked = atLink.get(d.id) ?? null;
      if (actual === d.sha256 && (linked === null || linked === d.sha256)) out.ok += 1;
      else out.mismatched.push({ document_id: d.id, title: d.title, recorded: d.sha256, actual, linked_as: linked });
    }
  }
  return out;
}

export const ValuationInput = z
  .object({
    security_class_id: uuid,
    valued_on: isoDate,
    price_per_unit: z.number().nonnegative().finite(),
    currency: z.string().regex(/^[A-Z]{3}$/).default("EUR"),
    method: z.enum(["financing_round", "independent_appraisal", "board_decision", "formula", "transaction", "other"]),
    basis: z.string().trim().max(2000).nullish(),
    replaces_id: uuid.nullish(),
    source_id: z.string().trim().min(1).max(200).nullish(),
  })
  .strict();

export async function addValuation(db: TenantDb, input: unknown, a: Attribution) {
  const p = ValuationInput.safeParse(input);
  if (!p.success) throw new RegisterError(issuesText(p.error), 400);
  const { data, error } = await db
    .from("register_valuations")
    .insert({ ...p.data, created_by: a.actor, changed_via: a.via, approved_by: a.actor, change_reason: a.reason ?? null })
    .select("*")
    .single();
  if (error) {
    if (error.code === "23505") throw new RegisterError("that valuation was already replaced (replace the latest one)", 409);
    if (error.code === "23503") throw new RegisterError("class or replaced valuation not in this company", 404);
    throw new RegisterError("could not record the valuation", 500);
  }
  return data;
}

/** Valuations in force: each one not replaced by a later row. */
export async function listValuations(db: TenantDb) {
  const rows = await readAll((x, y) => db.from("register_valuations").select("*").order("valued_on").order("created_at").range(x, y));
  const replaced = new Set(rows.map((r) => r.replaces_id).filter(Boolean));
  return rows.map((r) => ({ ...r, price_per_unit: Number(r.price_per_unit), replaced: replaced.has(r.id) }));
}
