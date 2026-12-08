import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { attachCodec, blindKey, encodeInsertRows, encodeUpdateBody, isEncryptedTable, type EncryptedTable } from "@/lib/field-codec.server";
import { decryptBytes, encryptBytes, encryptionEnabled, isEncryptedBytes } from "@/lib/field-crypto.server";

// The ONLY way server code touches company data with the service role (ADR-0006).
//
// tenantDb(companyId) wraps the service-role client so that every query on a tenant table is
// pinned to one company:
//   select / update / delete  get `.eq("company_id", companyId)` appended;
//   insert / upsert           get `company_id` set on every row (a different value throws).
// Storage paths must start with "<companyId>/".
//
// Field encryption (docs/encryption.md): the same wrapper applies the field codec
// (lib/field-codec.server.ts). Cap-table columns are encrypted on insert / update and decrypted on
// select; Storage objects are encrypted on upload and decrypted on download. The database and the
// bucket only hold ciphertext when DATA_ENCRYPTION_KEY is set. Tables without company_id (profiles, companies)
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
  "register_counters",
  "register_operations",
  "register_lines",
  "security_class_terms",
  "register_grant_links",
  "register_import_batches",
  "register_import_files",
  "register_import_rows",
  "register_evidence",
  "register_valuations",
  "register_grant_vesting",
] as const;
export type TenantTable = (typeof TENANT_TABLES)[number];

/**
 * Database functions server code may call, always for this company only: tenantDb passes its own
 * company as p_company (a caller cannot name another one). Each runs as one transaction.
 */
export const TENANT_RPCS = [
  "register_post_operation",
  "register_complete_exercise",
  "register_withdraw_exercise",
  "register_add_authorization",
  "register_set_class_retired",
  "register_import_publish",
  // Invitations (lib/invitations.server.ts): declined less than 30 days ago? / decline one.
  "invite_declined_recently",
  "decline_invitation",
] as const;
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
    const codec = <B>(b: B, op: "select" | "insert" | "upsert" | "update" | "delete") => attachCodec(b, table, companyId, op);
    wrap("select", (orig) => (...a) => codec(scope(orig(...a)), "select"));
    wrap("update", (orig) => (values, ...a) => codec(scope(orig(withoutCompany(values, companyId), ...a)), "update"));
    wrap("delete", (orig) => (...a) => codec(scope(orig(...a)), "delete"));
    wrap("insert", (orig) => (values, ...a) => codec(orig(encodeInsertRows(table, companyId, withCompany(values, companyId)), ...a), "insert"));
    wrap("upsert", (orig) => (values, ...a) => {
      // An upsert may land on an existing row with another id: its ciphertexts would be bound to the wrong row.
      if (isEncryptedTable(table)) throw new TenantError(`tenantDb: upsert is not available on ${table} (encrypted columns)`);
      return codec(orig(withCompany(values, companyId), ...a), "upsert");
    });
    return q;
  }

  const bucketPath = (path: string) => {
    if (typeof path !== "string" || !path.startsWith(`${companyId}/`) || path.includes(".."))
      throw new TenantError("tenantDb: storage path outside this company");
    return path;
  };

  async function readObject(bucket: string, path: string) {
    const { data, error } = await client.storage.from(bucket).download(path);
    if (error || !data) return { data: null, error: error ?? new Error("not found") };
    const bytes = decryptBytes(companyId, new Uint8Array(await data.arrayBuffer()), objectAad(bucket, path));
    return { data: new Blob([bytes as BlobPart], { type: data.type }), error: null };
  }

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
    /**
     * Invite email caps (lib/invite-email.server.ts only): count one invite email for this company,
     * atomically, and return the counts (this one included) and recent recipient domains.
     */
    reserveInviteEmail: async (recipientDomain: string) => {
      const { data, error } = await client.rpc("reserve_invite_email", { p_company: companyId, p_domain: recipientDomain });
      if (error) throw new Error(`reserve_invite_email: ${error.message}`);
      return data as {
        id: string;
        company_created_at: string;
        now: string;
        sent_last_24h: number;
        sent_first_week: number;
        domains_last_24h: string[];
      };
    },
    /** Record what happened to a reserved invite email ("paused" stops it counting). */
    settleInviteEmail: async (id: string, status: "sent" | "failed" | "paused") => {
      const { error } = await client.rpc("settle_invite_email", { p_company: companyId, p_id: id, p_status: status });
      if (error) throw new Error(`settle_invite_email: ${error.message}`);
    },
    /**
     * Per-recipient invite email cap (lib/invite-email.server.ts only), across all companies: count
     * one email to the address behind this HMAC and return the counts (this one included). The
     * address itself never reaches the database.
     */
    reserveInviteRecipient: async (recipientHmac: string) => {
      const { data, error } = await client.rpc("reserve_invite_recipient", { p_hmac: recipientHmac });
      if (error) throw new Error(`reserve_invite_recipient: ${error.message}`);
      return data as { id: string; sent_last_24h: number; sent_last_7d: number };
    },
    /** Record what happened to a reserved recipient email ("paused" and "failed" stop it counting). */
    settleInviteRecipient: async (id: string, status: "sent" | "failed" | "paused") => {
      const { error } = await client.rpc("settle_invite_recipient", { p_id: id, p_status: status });
      if (error) throw new Error(`settle_invite_recipient: ${error.message}`);
    },
    /**
     * Rows for a register writer (a SECURITY DEFINER function that inserts what it is given): ids
     * set, blind indexes computed, encrypted columns encrypted with this company's key. The function
     * never sees a plaintext value.
     */
    encodeRows: <R extends Record<string, unknown>>(table: EncryptedTable, rows: R[]): R[] => encodeInsertRows(table, companyId, rows) as R[],
    /** One row's columns for an update a writer applies (AAD = its id). */
    encodeUpdate: (table: EncryptedTable, id: string, values: Record<string, unknown>) => encodeUpdateBody(table, companyId, id, values),
    /** The blind index to filter on instead of an encrypted column (a source id, a class code). */
    blindKey: (table: EncryptedTable, column: string, value: string) => blindKey(companyId, table, column, value),
    /** One allow-listed database function, pinned to this company (p_company). */
    rpc: async <T = unknown>(fn: TenantRpc, args: Record<string, unknown>): Promise<{ data: T | null; error: { message: string; code?: string } | null }> => {
      if (!(TENANT_RPCS as readonly string[]).includes(fn)) throw new TenantError(`tenantDb: ${fn} is not allowed`);
      if ("p_company" in args) throw new TenantError("tenantDb: p_company is set by tenantDb");
      const { data, error } = await client.rpc(fn as never, { ...args, p_company: companyId } as never);
      return { data: (data ?? null) as T | null, error: error ? { message: error.message, code: error.code } : null };
    },
    /**
     * Encryption backfill only (lib/encrypt-existing.server.ts): rows exactly as stored, scoped to
     * this company, no decryption. Never use it to show data.
     */
    rawRows: (table: "allocations" | "company_facts" | "pending_changes" | "documents" | "equity_audit_log" | "webhook_deliveries", columns: string, range: [number, number]) =>
      client.from(table).select(columns).eq("company_id", companyId).order("id").range(range[0], range[1]),
    /**
     * Encryption backfill only: replace plaintext values of one row with their ciphertexts through
     * public.encrypt_backfill (bypasses the append-only and audit triggers for this one purpose; a
     * value already encrypted is never overwritten).
     */
    backfill: async (table: string, id: string, values: Record<string, unknown>) => {
      const { data, error } = await client.rpc("encrypt_backfill", { p_table: table, p_company: companyId, p_id: id, p_values: values as never });
      if (error) throw new Error(`encrypt_backfill ${table}: ${error.message}`);
      return data as number;
    },
    storage: {
      /** A new object path under this company's prefix. */
      path: (rest: string) => `${companyId}/${rest.replace(/^\/+/, "")}`,
      /** Encrypted with this company's key (AAD = bucket and path) when DATA_ENCRYPTION_KEY is set. */
      upload: (bucket: string, path: string, body: Uint8Array, opts: { contentType: string; upsert?: boolean }) =>
        client.storage.from(bucket).upload(bucketPath(path), encryptBytes(companyId, body, objectAad(bucket, path)), opts),
      /** The object's plaintext bytes (decrypted; objects stored before encryption come back as is). */
      download: (bucket: string, path: string) => readObject(bucket, bucketPath(path)),
      /**
       * Plaintext bytes of a document row read through this tenantDb (so it belongs to the company).
       * Files uploaded before multi-company (self-host upgrade) have no prefix; their row still proves
       * the company.
       */
      downloadForRow: (bucket: string, row: { company_id: string; storage_path: string }) => {
        if (row.company_id !== companyId) throw new TenantError("tenantDb: document of another company");
        return readObject(bucket, row.storage_path);
      },
      /**
       * Encrypt an object in place (same path, upsert): a browser upload through a signed upload URL,
       * or an object stored before encryption. Never deletes. Idempotent: an encrypted object is
       * skipped. `path` is a company path, or a document row of this company (legacy paths).
       */
      encryptInPlace: async (
        bucket: string,
        target: string | { company_id: string; storage_path: string },
        contentType: string
      ): Promise<"encrypted" | "skipped" | "disabled"> => {
        let path: string;
        if (typeof target === "string") path = bucketPath(target);
        else {
          if (target.company_id !== companyId) throw new TenantError("tenantDb: document of another company");
          path = target.storage_path;
        }
        const { data, error } = await client.storage.from(bucket).download(path);
        if (error || !data) throw new Error(`storage download failed: ${error?.message ?? "not found"}`);
        const bytes = new Uint8Array(await data.arrayBuffer());
        if (isEncryptedBytes(bytes)) return "skipped";
        const sealed = encryptBytes(companyId, bytes, objectAad(bucket, path));
        if (sealed === bytes) return "disabled";
        const { error: upErr } = await client.storage.from(bucket).upload(path, sealed, { contentType, upsert: true });
        if (upErr) throw new Error(`storage upload failed: ${upErr.message}`);
        return "encrypted";
      },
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
       * company). Only when encryption is off: a signed URL serves the stored bytes as they are.
       */
      signedUrlForRow: (bucket: string, row: { company_id: string; storage_path: string }, seconds: number, download: string) => {
        if (row.company_id !== companyId) throw new TenantError("tenantDb: document of another company");
        if (encryptionEnabled()) throw new TenantError("tenantDb: stored files are encrypted, stream them through the app");
        return client.storage.from(bucket).createSignedUrl(row.storage_path, seconds, { download });
      },
    },
  };
}

/** Storage objects are bound to their bucket and path: an object copied elsewhere does not decrypt. */
export const objectAad = (bucket: string, path: string) => `storage.${bucket}.${path}`;

export type TenantDb = ReturnType<typeof tenantDb>;
