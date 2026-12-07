import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// The ONLY way server code touches company data with the service role (ADR-0006).
//
// tenantDb(companyId) wraps the service-role client so that every query on a tenant table is
// pinned to one company:
//   select / update / delete  get `.eq("company_id", companyId)` appended;
//   insert / upsert           get `company_id` set on every row (a different value throws).
// Storage paths must start with "<companyId>/". Tables without company_id (profiles, companies)
// are not reachable through it: see lib/tenant.ts for the few global lookups.
//
// The raw service-role client (`createAdminClient`) may only be imported by the files listed in
// eslint.config.mjs (no-restricted-imports). Everything else goes through here.

export const TENANT_TABLES = [
  "allocations",
  "company_facts",
  "documents",
  "document_links",
  "pending_changes",
  "agent_tokens",
  "equity_audit_log",
  "company_members",
  "company_usage",
  "company_secrets",
  "webhook_endpoints",
  "webhook_deliveries",
  "shareholder_accounts",
  "security_classes",
  "share_pools",
  "pool_authorizations",
  "register_operations",
  "register_lines",
  "register_import_mappings",
  "register_import_batches",
  "register_import_files",
  "register_import_rows",
  "register_evidence",
  "register_valuations",
] as const;
export type TenantTable = (typeof TENANT_TABLES)[number];

/**
 * Database functions server code may call, always for this company only: tenantDb passes its own
 * company as p_company (a caller cannot name another one). Each runs as one transaction.
 */
export const TENANT_RPCS = ["register_post", "register_complete_exercise", "register_withdraw_exercise", "register_import_publish"] as const;
export type TenantRpc = (typeof TENANT_RPCS)[number];

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TenantError extends Error {}

type AnyFn = (...args: unknown[]) => unknown;

function withCompany(values: unknown, companyId: string): unknown {
  const tag = (row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new TenantError("tenantDb: rows must be objects");
    const r = row as Record<string, unknown>;
    if (r.company_id !== undefined && r.company_id !== companyId)
      throw new TenantError("tenantDb: refusing to write a row of another company");
    return { ...r, company_id: companyId };
  };
  return Array.isArray(values) ? values.map(tag) : tag(values);
}

function withoutCompany(values: unknown, companyId: string): unknown {
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new TenantError("tenantDb: update needs an object");
  const { company_id, ...rest } = values as Record<string, unknown>;
  if (company_id !== undefined && company_id !== companyId) throw new TenantError("tenantDb: company_id cannot change");
  return rest;
}

export function tenantDb(companyId: string) {
  if (typeof companyId !== "string" || !UUID_RE.test(companyId)) throw new TenantError("tenantDb: invalid company id");
  const client = createAdminClient();

  function from<T extends TenantTable>(table: T) {
    if (!(TENANT_TABLES as readonly string[]).includes(table)) throw new TenantError(`tenantDb: ${table} is not a tenant table`);
    const q = client.from(table);
    const m = q as unknown as Record<string, AnyFn>;
    const scope = (builder: unknown) => (builder as { eq: (c: string, v: string) => unknown }).eq("company_id", companyId);
    const wrap = (name: string, make: (orig: AnyFn) => AnyFn) => {
      const orig = m[name];
      // A method the builder lacks is replaced by one that refuses: never an unscoped fallback.
      m[name] =
        typeof orig === "function"
          ? make(orig.bind(q) as AnyFn)
          : () => {
              throw new TenantError(`tenantDb: ${name} is not available`);
            };
    };
    wrap("select", (orig) => (...a) => scope(orig(...a)));
    wrap("update", (orig) => (values, ...a) => scope(orig(withoutCompany(values, companyId), ...a)));
    wrap("delete", (orig) => (...a) => scope(orig(...a)));
    wrap("insert", (orig) => (values, ...a) => orig(withCompany(values, companyId), ...a));
    wrap("upsert", (orig) => (values, ...a) => orig(withCompany(values, companyId), ...a));
    return q;
  }

  const bucketPath = (path: string) => {
    if (typeof path !== "string" || !path.startsWith(`${companyId}/`) || path.includes(".."))
      throw new TenantError("tenantDb: storage path outside this company");
    return path;
  };

  return {
    companyId,
    from,
    /** Monthly import usage reservation for this company (atomic, capped). */
    reserveImportUsage: async (documents: number, pages: number, maxDocuments: number, maxPages: number) => {
      const { data, error } = await client.rpc("reserve_import_usage", {
        p_company: companyId,
        p_documents: documents,
        p_pages: pages,
        p_max_documents: maxDocuments,
        p_max_pages: maxPages,
      });
      if (error) throw new Error(error.message);
      return data === true;
    },
    /** One allow-listed database function, pinned to this company (p_company). */
    rpc: async <T = unknown>(fn: TenantRpc, args: Record<string, unknown>): Promise<{ data: T | null; error: { message: string; code?: string } | null }> => {
      if (!(TENANT_RPCS as readonly string[]).includes(fn)) throw new TenantError(`tenantDb: ${fn} is not allowed`);
      if ("p_company" in args) throw new TenantError("tenantDb: p_company is set by tenantDb");
      const { data, error } = await client.rpc(fn as never, { ...args, p_company: companyId } as never);
      return { data: (data ?? null) as T | null, error: error ? { message: error.message, code: error.code } : null };
    },
    storage: {
      /** A new object path under this company's prefix. */
      path: (rest: string) => `${companyId}/${rest.replace(/^\/+/, "")}`,
      upload: (bucket: string, path: string, body: Uint8Array, opts: { contentType: string; upsert?: boolean }) =>
        client.storage.from(bucket).upload(bucketPath(path), body, opts),
      download: (bucket: string, path: string) => client.storage.from(bucket).download(bucketPath(path)),
      createSignedUploadUrl: (bucket: string, path: string) => client.storage.from(bucket).createSignedUploadUrl(bucketPath(path)),
      /** Objects directly under a folder of this company ("<companyId>/<folder>"), one page. */
      list: (bucket: string, folder: string, opts: { limit: number; offset: number }) =>
        client.storage.from(bucket).list(bucketPath(folder), { limit: opts.limit, offset: opts.offset, sortBy: { column: "name", order: "asc" } }),
      /**
       * Delete staged import uploads (lib/staging-cleanup.server.ts). Only "<companyId>/staging/<file>"
       * objects: staging bytes are not documents. Any other path throws, so a document's file can
       * never be deleted through here.
       */
      removeStaged: (bucket: string, paths: string[]) => {
        for (const p of paths) {
          if (!/^staging\/[^/]+$/.test(bucketPath(p).slice(companyId.length + 1)))
            throw new TenantError("tenantDb: only staged uploads can be removed");
        }
        return client.storage.from(bucket).remove(paths);
      },
      /** Remove objects: only temporary staging copies (equity documents are never deleted). */
      removeStaging: (paths: string[]) => {
        if (paths.some((p) => !p.startsWith(`${companyId}/import-staging/`))) throw new TenantError("tenantDb: only import staging copies can be removed");
        return client.storage.from("register-import-staging").remove(paths.map(bucketPath));
      },
      /**
       * Signed download URL for a document row read through this tenantDb (so it belongs to the
       * company). Files uploaded before multi-company (self-host upgrade) have no prefix; their row
       * still proves the company.
       */
      signedUrlForRow: (bucket: string, row: { company_id: string; storage_path: string }, seconds: number, download: string) => {
        if (row.company_id !== companyId) throw new TenantError("tenantDb: document of another company");
        return client.storage.from(bucket).createSignedUrl(row.storage_path, seconds, { download });
      },
    },
  };
}

export type TenantDb = ReturnType<typeof tenantDb>;
