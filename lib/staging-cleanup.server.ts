import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { tenantDb, type TenantDb } from "@/lib/tenant-db";
import { DOCUMENT_BUCKET } from "@/lib/documents.server";

// Daily cleanup of staged import uploads (QA N3), run by /api/cron/cleanup-staging.
//
// An admin upload on /onboarding/import is kept as "<company_id>/staging/<sha256>.<ext>" while the
// admin previews it. Staging bytes are NOT documents: no documents row points to them, nobody can open
// them, and drafting copies the bytes into a real document (import_source) with its own path. So a
// staged object never holds the only copy of a document. Rule:
//   - "documents are never deleted" stays as it is: this only touches "<company>/staging/<file>"
//     (tenantDb.storage.removeStaged refuses any other path);
//   - a staged object is deleted when it was last written more than STAGING_MAX_AGE_DAYS ago AND no
//     documents row of that company has its hash (the file never became a document: the admin
//     abandoned the preview or rejected the drafts before any was created).
// Companies are listed with the raw client (ids only); everything else goes through tenantDb.

export const STAGING_MAX_AGE_DAYS = 30;
const PAGE = 1000;
const STAGED_RE = /^([0-9a-f]{64})\.(xlsx|csv|pdf)$/;

export interface StagedObject {
  name: string;
  created_at?: string | null;
  updated_at?: string | null;
}

/**
 * The staged object names to delete. Pure. Unknown names (not "<sha256>.<ext>") and objects without
 * a readable date are kept: when in doubt, nothing is deleted.
 */
export function staleStagedObjects(objects: StagedObject[], documentHashes: Set<string>, now: Date, maxAgeDays = STAGING_MAX_AGE_DAYS): string[] {
  const cutoff = now.getTime() - maxAgeDays * 24 * 3600 * 1000;
  const out: string[] = [];
  for (const o of objects) {
    const m = STAGED_RE.exec(o.name);
    if (!m) continue;
    const at = Date.parse(o.updated_at ?? o.created_at ?? "");
    if (!Number.isFinite(at) || at >= cutoff) continue;
    if (documentHashes.has(m[1])) continue;
    out.push(o.name);
  }
  return out;
}

/** Clean one company's staging area. Returns how many objects were deleted. */
export async function cleanupCompanyStaging(db: TenantDb, now: Date): Promise<number> {
  const objects: StagedObject[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await db.storage.list(DOCUMENT_BUCKET, db.storage.path("staging"), { limit: PAGE, offset });
    if (error) throw new Error(`list staging: ${error.message}`);
    objects.push(...((data ?? []) as StagedObject[]));
    if (!data || data.length < PAGE) break;
  }
  const hashes = [...new Set(objects.map((o) => STAGED_RE.exec(o.name)?.[1]).filter((h): h is string => !!h))];
  if (hashes.length === 0) return 0;
  const known = new Set<string>();
  for (let i = 0; i < hashes.length; i += 200) {
    const { data, error } = await db.from("documents").select("sha256").in("sha256", hashes.slice(i, i + 200));
    // Cannot tell which files became documents: delete nothing.
    if (error) throw new Error(`read documents: ${error.message}`);
    for (const d of (data ?? []) as { sha256: string }[]) known.add(d.sha256);
  }
  const stale = staleStagedObjects(objects, known, now);
  for (let i = 0; i < stale.length; i += 100) {
    const batch = stale.slice(i, i + 100).map((n) => db.storage.path(`staging/${n}`));
    const { error } = await db.storage.removeStaged(DOCUMENT_BUCKET, batch);
    if (error) throw new Error(`remove staging: ${error.message}`);
  }
  return stale.length;
}

/** Every company, one after the other. A failure in one company is logged and does not stop the rest. */
export async function cleanupAllStaging(now = new Date()): Promise<{ companies: number; deleted: number; failed: number }> {
  const admin = createAdminClient();
  let companies = 0;
  let deleted = 0;
  let failed = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin.from("companies").select("id").order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`list companies: ${error.message}`);
    for (const { id } of data ?? []) {
      companies += 1;
      try {
        deleted += await cleanupCompanyStaging(tenantDb(id), now);
      } catch (e) {
        failed += 1;
        console.error("[cleanup-staging] company failed:", id, e instanceof Error ? e.message : e);
      }
    }
    if (!data || data.length < PAGE) break;
  }
  return { companies, deleted, failed };
}
