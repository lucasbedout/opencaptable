import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { tenantDb, type TenantDb } from "@/lib/tenant-db";
import { DOCUMENT_BUCKET } from "@/lib/documents.server";
import { DOCUMENT_FOLDERS } from "@/lib/documents";
import { aadFor, decodeValue, encodeLegacyAuditRow, encodeValue, ENCRYPTED_COLUMNS, LEGACY_ENCRYPTED_TABLES, type EncryptedTable, type FieldKind } from "@/lib/field-codec.server";
import { encryptText, encryptionEnabled, isEncryptedText } from "@/lib/field-crypto.server";

// One-off backfill (docs/encryption.md "Turning encryption on"), run by POST /api/ops/encrypt-existing.
// Encrypts every value written before DATA_ENCRYPTION_KEY was set, company by company:
//   - the encrypted columns of allocations, company_facts, pending_changes, documents;
//   - the copies of those rows in equity_audit_log (before / after / reason / source_document);
//   - webhook payloads that still carry a plaintext summary, title or share count;
//   - every Storage object of the company (document files, staged uploads), overwritten in place.
// Idempotent and resumable: a value or object already encrypted is skipped (and the SQL function
// never overwrites a ciphertext), nothing is deleted, no audit row or webhook event is written.
// Companies are listed with the raw client (ids only); everything else goes through tenantDb.

const PAGE = 500;

export interface CompanyReport {
  companyId: string;
  rows: Record<string, number>;
  files: { encrypted: number; skipped: number };
  errors: string[];
}

type Raw = Record<string, unknown>;

async function eachRow(db: TenantDb, table: Parameters<TenantDb["rawRows"]>[0], columns: string, fn: (r: Raw) => Promise<void>) {
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.rawRows(table, columns, [from, from + PAGE - 1]);
    if (error) throw new Error(`read ${table}: ${error.message}`);
    const rows = (data ?? []) as unknown as Raw[];
    for (const r of rows) await fn(r);
    if (rows.length < PAGE) break;
  }
}

/** The ciphertexts for the plaintext encrypted columns of one stored row. Pure apart from encryption. */
export function legacyRowChanges(table: EncryptedTable, companyId: string, row: Raw): Record<string, string> {
  const cols = ENCRYPTED_COLUMNS[table] as Record<string, FieldKind>;
  const out: Record<string, string> = {};
  const id = String(row.id);
  for (const [c, kind] of Object.entries(cols)) {
    const v = row[c];
    if (v === null || v === undefined || isEncryptedText(v)) continue;
    const aad = aadFor(table, c, id);
    out[c] = encodeValue(companyId, kind, decodeValue(companyId, kind, v, aad), aad) as string;
  }
  return out;
}

/** A legacy webhook payload with a plaintext summary, title or share count, encrypted whole. Null: nothing to do. */
export function legacyPayloadChange(companyId: string, deliveryId: string, payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const p = payload as Raw;
  const type = typeof p.type === "string" ? p.type : "";
  if (!/^(grant|document|change)\./.test(type)) return null;
  const d = (p.data && typeof p.data === "object" ? p.data : {}) as Raw;
  const plain = [d.summary, d.title, d.shares].some((v) => v !== null && v !== undefined && !isEncryptedText(v));
  if (!plain) return null;
  return encryptText(companyId, JSON.stringify(payload), aadFor("webhook_deliveries", "payload", deliveryId));
}

export async function encryptCompany(companyId: string): Promise<CompanyReport> {
  const db = tenantDb(companyId);
  const report: CompanyReport = { companyId, rows: {}, files: { encrypted: 0, skipped: 0 }, errors: [] };
  const count = (k: string) => (report.rows[k] = (report.rows[k] ?? 0) + 1);
  const fail = (where: string, e: unknown) => {
    if (report.errors.length < 20) report.errors.push(`${where}: ${e instanceof Error ? e.message : String(e)}`);
  };

  // Register tables (ADR-0007) were encrypted from their first row: only the older tables need it.
  for (const table of LEGACY_ENCRYPTED_TABLES) {
    const cols = Object.keys(ENCRYPTED_COLUMNS[table]);
    await eachRow(db, table, ["id", ...cols].join(", "), async (r) => {
      const change = legacyRowChanges(table, companyId, r);
      if (Object.keys(change).length === 0) return;
      try {
        if ((await db.backfill(table, String(r.id), change)) > 0) count(table);
      } catch (e) {
        fail(`${table} ${r.id}`, e);
      }
    });
  }

  await eachRow(db, "equity_audit_log", "id, entity, entity_id, before, after, reason, source_document", async (r) => {
    const change = encodeLegacyAuditRow(companyId, r);
    if (!change) return;
    try {
      if ((await db.backfill("equity_audit_log", String(r.id), change)) > 0) count("equity_audit_log");
    } catch (e) {
      fail(`equity_audit_log ${r.id}`, e);
    }
  });

  await eachRow(db, "webhook_deliveries", "id, payload", async (r) => {
    const payload = legacyPayloadChange(companyId, String(r.id), r.payload);
    if (!payload) return;
    try {
      if ((await db.backfill("webhook_deliveries", String(r.id), { payload })) > 0) count("webhook_deliveries");
    } catch (e) {
      fail(`webhook_deliveries ${r.id}`, e);
    }
  });

  // Files: every document row (covers legacy paths without the company prefix), then every object
  // under the company's folders (agent uploads waiting for approval, staged import files).
  const seen = new Set<string>();
  const seal = async (target: string | { company_id: string; storage_path: string }, mime: string) => {
    const path = typeof target === "string" ? target : target.storage_path;
    if (seen.has(path)) return;
    seen.add(path);
    try {
      const r = await db.storage.encryptInPlace(DOCUMENT_BUCKET, target, mime);
      if (r === "encrypted") report.files.encrypted++;
      else report.files.skipped++;
    } catch (e) {
      fail(`file ${path}`, e);
    }
  };
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from("documents").select("id, company_id, storage_path, mime_type").order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`read documents: ${error.message}`);
    for (const d of data ?? []) await seal(d, d.mime_type);
    if (!data || data.length < PAGE) break;
  }
  for (const folder of [...DOCUMENT_FOLDERS, "staging"]) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await db.storage.list(DOCUMENT_BUCKET, db.storage.path(folder), { limit: 1000, offset });
      if (error) {
        fail(`list ${folder}`, error);
        break;
      }
      for (const o of (data ?? []) as { name: string; id?: string | null; metadata?: { mimetype?: string } | null }[]) {
        if (!o.id) continue; // a sub-folder placeholder, not an object
        await seal(db.storage.path(`${folder}/${o.name}`), o.metadata?.mimetype || "application/octet-stream");
      }
      if (!data || data.length < 1000) break;
    }
  }
  return report;
}

/** Every company (or one), one after the other. A failure in one company does not stop the rest. */
export async function encryptExisting(opts: { companyId?: string } = {}): Promise<{ companies: number; reports: CompanyReport[]; failed: number }> {
  if (!encryptionEnabled()) throw new Error("DATA_ENCRYPTION_KEY is not set");
  const ids: string[] = [];
  if (opts.companyId) ids.push(opts.companyId);
  else {
    const admin = createAdminClient();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from("companies").select("id").order("id").range(from, from + 999);
      if (error) throw new Error(`list companies: ${error.message}`);
      ids.push(...(data ?? []).map((c) => c.id));
      if (!data || data.length < 1000) break;
    }
  }
  const reports: CompanyReport[] = [];
  let failed = 0;
  for (const id of ids) {
    try {
      const r = await encryptCompany(id);
      if (r.errors.length) failed++;
      reports.push(r);
    } catch (e) {
      failed++;
      reports.push({ companyId: id, rows: {}, files: { encrypted: 0, skipped: 0 }, errors: [e instanceof Error ? e.message : String(e)] });
    }
  }
  return { companies: ids.length, reports, failed };
}
