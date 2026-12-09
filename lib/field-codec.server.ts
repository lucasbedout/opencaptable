import "server-only";
import { randomUUID } from "node:crypto";
import { blindIndex, decryptText, encryptText, encryptionEnabled, isEncryptedText, storesPlaintext } from "@/lib/field-crypto.server";

// Field codec (docs/encryption.md): which columns hold cap-table values, and how they are encrypted
// on the way into the database and decrypted on the way out. tenantDb (lib/tenant-db.ts) applies it
// to every query; codecFrom() applies it to the few reads made with a user's own session (RLS).
//
// The application sees the same values and types as before (numbers stay numbers). The database
// sees "enc:v1:..." strings bound to "<table>.<column>.<row id>".

export type FieldKind = "int" | "num" | "text" | "json";

export const ENCRYPTED_COLUMNS = {
  allocations: {
    shares: "int",
    strike_price: "num",
    subscription_price: "num",
    exercised_shares: "int",
    exercise_price: "num",
    lapsed_shares: "int",
    pending_exercise_shares: "int",
    pending_exercise_note: "text",
    change_reason: "text",
    source_document: "text",
  },
  company_facts: { value: "json", note: "text", source_document: "text" },
  pending_changes: {
    args: "json",
    summary: "text",
    preview: "json",
    result: "json",
    reason: "text",
    decision_note: "text",
    source_document: "text",
  },
  documents: { title: "text", file_name: "text", note: "text" },
  // Shareholder register (ADR-0007). The holder's identity is cap-table data: the shareholder list
  // is the cap table. Readable: ids, account numbers, kinds, dates, statuses, pool effects, FKs.
  shareholder_accounts: {
    display_name: "text",
    first_name: "text",
    last_name: "text",
    birth_date: "text",
    birth_place: "text",
    nationality: "text",
    legal_name: "text",
    legal_form: "text",
    registration_number: "text",
    representative: "text",
    address: "text",
    email: "text",
    source_id: "text",
    note: "text",
    change_reason: "text",
    source_document: "text",
  },
  security_classes: {
    code: "text",
    name: "text",
    nominal_value: "num",
    exercise_ratio_numerator: "int",
    exercise_ratio_denominator: "int",
    exercise_price: "num",
    characteristics: "text",
    source_id: "text",
    change_reason: "text",
    source_document: "text",
  },
  security_class_terms: { ratio_numerator: "int", ratio_denominator: "int", exercise_price: "num", change_reason: "text" },
  share_pools: { name: "text", source_id: "text", change_reason: "text" },
  pool_authorizations: { quantity: "int", resolution: "text", source_id: "text", change_reason: "text", source_document: "text" },
  register_operations: {
    source_id: "text",
    description: "text",
    ratio_numerator: "int",
    ratio_denominator: "int",
    rounding: "text",
    unit_price: "num",
    nominal_value_after: "num",
    change_reason: "text",
    source_document: "text",
  },
  register_lines: { quantity: "int" },
  register_grant_links: { change_reason: "text" },
  // Vesting terms of register grants: dates and month counts stay readable, like the grant schedule on allocations.
  register_grant_vesting: { change_reason: "text", source_document: "text" },
  register_import_batches: { label: "text", resolutions: "json", sheets: "json", change_reason: "text" },
  register_import_files: { file_name: "text" },
  register_import_rows: { source_id: "text", data: "json", issues: "json" },
  register_evidence: { signers: "text", signature_reference: "text", note: "text", change_reason: "text" },
  register_valuations: { price_per_unit: "num", basis: "text", source_id: "text", change_reason: "text" },
} as const satisfies Record<string, Record<string, FieldKind>>;

/** Tables encrypted since field encryption shipped (allocations...): the backfill handles these only. */
export const LEGACY_ENCRYPTED_TABLES = ["allocations", "company_facts", "pending_changes", "documents"] as const;

/**
 * Blind indexes: `<key column>: <encrypted column>`. A keyed HMAC of the plaintext (company key),
 * computed by the codec on insert and update, so the database can enforce uniqueness and the app can
 * find a record by its source id or code without the operator learning the value.
 */
export const BLIND_INDEXES: Partial<Record<EncryptedTable, Record<string, string>>> = {
  shareholder_accounts: { source_key: "source_id" },
  security_classes: { code_key: "code", source_key: "source_id" },
  share_pools: { name_key: "name", source_key: "source_id" },
  pool_authorizations: { source_key: "source_id" },
  register_operations: { source_key: "source_id" },
  register_valuations: { source_key: "source_id" },
};

/** The blind index of one value: what to filter on instead of the encrypted column. */
export function blindKey(companyId: string, table: EncryptedTable, column: string, value: string): string {
  return blindIndex(companyId, `${table}.${column}`, value);
}

function addBlindKeys(table: string, companyId: string, r: Record<string, unknown>) {
  const idx = BLIND_INDEXES[table as EncryptedTable];
  if (!idx) return;
  for (const [key, col] of Object.entries(idx)) {
    if (!(col in r)) continue;
    const v = r[col];
    if (v === null || v === undefined) r[key] = null;
    else if (!isEncryptedText(v)) r[key] = blindKey(companyId, table as EncryptedTable, col, String(v));
  }
}

export type EncryptedTable = keyof typeof ENCRYPTED_COLUMNS;

/** Columns with a database default that is a cap-table value: set (and so encrypted) by the app on insert. */
const INSERT_DEFAULTS: Partial<Record<EncryptedTable, Record<string, unknown>>> = {
  allocations: { exercised_shares: 0, lapsed_shares: 0, pending_exercise_shares: 0 },
};

/**
 * equity_audit_log.reason is copied by the audit trigger from coalesce(change_reason, note) of the
 * audited row: the columns it may come from, in that order (the first that decrypts wins).
 */
const AUDIT_REASON_SOURCE: Partial<Record<EncryptedTable, string[]>> = {
  allocations: ["change_reason"],
  company_facts: ["note"],
  documents: ["note"],
  shareholder_accounts: ["change_reason", "note"],
  security_classes: ["change_reason"],
  security_class_terms: ["change_reason"],
  share_pools: ["change_reason"],
  pool_authorizations: ["change_reason"],
  register_operations: ["change_reason"],
  register_grant_links: ["change_reason"],
  register_grant_vesting: ["change_reason"],
  register_import_batches: ["change_reason"],
  register_evidence: ["change_reason", "note"],
  register_valuations: ["change_reason"],
};

function decodeAuditReason(companyId: string, entity: EncryptedTable, entityId: string, value: unknown): unknown {
  const cols = AUDIT_REASON_SOURCE[entity] ?? [];
  if (!isEncryptedText(value)) return value;
  for (let i = 0; i < cols.length; i++) {
    try {
      return decodeValue(companyId, "text", value, aadFor(entity, cols[i], entityId));
    } catch (e) {
      if (i === cols.length - 1) throw e;
    }
  }
  return value;
}

export function isEncryptedTable(t: string): t is EncryptedTable {
  return Object.prototype.hasOwnProperty.call(ENCRYPTED_COLUMNS, t);
}

function columnsOf(table: string): Record<string, FieldKind> | null {
  return isEncryptedTable(table) ? (ENCRYPTED_COLUMNS[table] as Record<string, FieldKind>) : null;
}

export const aadFor = (table: string, column: string, rowId: string) => `${table}.${column}.${rowId}`;

// ---------------------------------------------------------------------------
// One value
// ---------------------------------------------------------------------------

export function encodeValue(companyId: string, kind: FieldKind, value: unknown, aad: string): unknown {
  if (value === null || value === undefined) return value;
  if (isEncryptedText(value)) return value; // already a ciphertext (copied as is, e.g. a backfill retry)
  if (storesPlaintext()) return value; // self-host without a key: stored exactly as before
  const plain = kind === "json" ? JSON.stringify(value) : String(value);
  return encryptText(companyId, plain, aad);
}

export function decodeValue(companyId: string, kind: FieldKind, value: unknown, aad: string): unknown {
  if (value === null || value === undefined) return value;
  if (isEncryptedText(value)) {
    const plain = decryptText(companyId, value, aad);
    if (kind === "json") return JSON.parse(plain);
    if (kind === "int" || kind === "num") return Number(plain);
    return plain;
  }
  // Written before encryption (or self-host without a key). Numeric columns are text in the
  // database now: give the application its number back.
  if ((kind === "int" || kind === "num") && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return value;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** Insert rows: give each an id (the AAD needs it), fill value defaults, encrypt. */
export function encodeInsertRows(table: string, companyId: string, values: unknown): unknown {
  const cols = columnsOf(table);
  if (!cols) return values;
  const one = (row: unknown) => {
    const r = { ...(row as Record<string, unknown>) };
    if (typeof r.id !== "string") r.id = randomUUID();
    const defaults = INSERT_DEFAULTS[table as EncryptedTable] ?? {};
    for (const [c, v] of Object.entries(defaults)) if (r[c] === undefined) r[c] = v;
    addBlindKeys(table, companyId, r);
    for (const [c, kind] of Object.entries(cols)) if (c in r) r[c] = encodeValue(companyId, kind, r[c], aadFor(table, c, r.id as string));
    return r;
  };
  return Array.isArray(values) ? values.map(one) : one(values);
}

/** Does an update body touch an encrypted column? */
export function touchesEncrypted(table: string, values: unknown): boolean {
  const cols = columnsOf(table);
  if (!cols || !values || typeof values !== "object") return false;
  return Object.keys(values as object).some((k) => k in cols);
}

export function encodeUpdateBody(table: string, companyId: string, rowId: string, values: Record<string, unknown>): Record<string, unknown> {
  const cols = columnsOf(table);
  if (!cols) return values;
  const out = { ...values };
  addBlindKeys(table, companyId, out);
  for (const [c, kind] of Object.entries(cols)) if (c in out) out[c] = encodeValue(companyId, kind, out[c], aadFor(table, c, rowId));
  return out;
}

/** Decrypt the encrypted columns of one row of `table` (needs its id). */
export function decodeRow(table: string, companyId: string, row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const r = row as Record<string, unknown>;
  if (table === "equity_audit_log") return decodeAuditRow(companyId, r);
  if (table === "webhook_deliveries") return "payload" in r ? { ...r, payload: renderWebhookPayload(companyId, r.payload, r.id as string | undefined) } : r;
  const cols = columnsOf(table);
  if (!cols) return row;
  const present = Object.keys(cols).filter((c) => c in r && r[c] !== null && r[c] !== undefined);
  if (present.length === 0) return row;
  if (typeof r.id !== "string") throw new Error(`field codec: ${table} rows need their id to be decrypted`);
  const out = { ...r };
  for (const c of present) out[c] = decodeValue(companyId, cols[c], r[c], aadFor(table, c, r.id));
  return out;
}

/** Encrypt the encrypted columns of a whole row copy (an audit log before/after) with its source AAD. */
export function encodeRowCopy(table: string, companyId: string, row: unknown): unknown {
  const cols = columnsOf(table);
  if (!cols || !row || typeof row !== "object" || Array.isArray(row)) return row;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== "string") return row;
  const out = { ...r };
  for (const [c, kind] of Object.entries(cols)) if (c in out) out[c] = encodeValue(companyId, kind, out[c], aadFor(table, c, r.id));
  return out;
}

// ---------------------------------------------------------------------------
// equity_audit_log: the audit trigger copies whole rows, so before/after hold the source row's
// ciphertexts (source AAD); reason and source_document are copied from the row too.
// ---------------------------------------------------------------------------

export function decodeAuditRow(companyId: string, r: Record<string, unknown>): Record<string, unknown> {
  const entity = typeof r.entity === "string" ? r.entity : "";
  const entityId = typeof r.entity_id === "string" ? r.entity_id : "";
  if (!isEncryptedTable(entity) || !entityId) return r;
  const out = { ...r };
  if ("before" in r) out.before = decodeRow(entity, companyId, r.before);
  if ("after" in r) out.after = decodeRow(entity, companyId, r.after);
  if (AUDIT_REASON_SOURCE[entity] && "reason" in r) out.reason = decodeAuditReason(companyId, entity, entityId, r.reason);
  const cols = ENCRYPTED_COLUMNS[entity] as Record<string, FieldKind>;
  if ("source_document" in cols && "source_document" in r)
    out.source_document = decodeValue(companyId, "text", r.source_document, aadFor(entity, "source_document", entityId));
  return out;
}

/** The encrypted form of an audit row written before encryption (backfill). Null: nothing to change. */
export function encodeLegacyAuditRow(companyId: string, r: Record<string, unknown>): Record<string, unknown> | null {
  const entity = typeof r.entity === "string" ? r.entity : "";
  const entityId = typeof r.entity_id === "string" ? r.entity_id : "";
  if (!isEncryptedTable(entity) || !entityId) return null;
  const cols = ENCRYPTED_COLUMNS[entity] as Record<string, FieldKind>;
  const change: Record<string, unknown> = {};
  const rowNeeds = (row: unknown) =>
    !!row && typeof row === "object" && Object.keys(cols).some((c) => {
      const v = (row as Record<string, unknown>)[c];
      return v !== null && v !== undefined && !isEncryptedText(v);
    });
  for (const side of ["before", "after"] as const) if (rowNeeds(r[side])) change[side] = encodeRowCopy(entity, companyId, r[side]);
  const reasonCol = AUDIT_REASON_SOURCE[entity]?.[0];
  if (reasonCol && typeof r.reason === "string" && !isEncryptedText(r.reason))
    change.reason = encodeValue(companyId, "text", r.reason, aadFor(entity, reasonCol, entityId));
  if ("source_document" in cols && typeof r.source_document === "string" && !isEncryptedText(r.source_document))
    change.source_document = encodeValue(companyId, "text", r.source_document, aadFor(entity, "source_document", entityId));
  return Object.keys(change).length ? change : null;
}

// ---------------------------------------------------------------------------
// webhook_deliveries.payload. The webhook trigger (SQL, no key) copies the source row's ciphertexts
// into data: shares (allocations.shares), title (documents.title), summary (pending_changes.summary).
// The human summary is rendered here, in the app, right before sending. Payloads written before
// encryption are stored whole as one ciphertext by the backfill (AAD webhook_deliveries.payload.<id>).
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>;

export function renderWebhookPayload(companyId: string, payload: unknown, deliveryId?: string): unknown {
  let p = payload;
  if (isEncryptedText(p)) {
    if (!deliveryId) throw new Error("field codec: webhook payload needs its delivery id to be decrypted");
    p = JSON.parse(decryptText(companyId, p, aadFor("webhook_deliveries", "payload", deliveryId)));
  }
  if (!p || typeof p !== "object" || Array.isArray(p)) return p;
  const po = p as Obj;
  const data = po.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return p;
  const d = { ...(data as Obj) };
  const type = typeof po.type === "string" ? po.type : "";

  if (type.startsWith("grant.") && typeof d.grant_id === "string") {
    const shares = decodeValue(companyId, "int", d.shares, aadFor("allocations", "shares", d.grant_id));
    d.shares = shares;
    if (d.summary === undefined || d.summary === null) {
      const label = `Grant of ${shares ?? "?"} ${typeof d.equity_type === "string" ? d.equity_type : ""}`;
      d.summary =
        type === "grant.created"
          ? `${label} created`
          : type === "grant.terminated"
            ? d.reason === "departure"
              ? `${label}: holder departure recorded`
              : `${label} cancelled`
            : `${label} updated`;
    }
  } else if (type.startsWith("document.") && typeof d.document_id === "string") {
    const title = decodeValue(companyId, "text", d.title, aadFor("documents", "title", d.document_id));
    d.title = typeof title === "string" ? title.slice(0, 200) : title;
    if (d.summary === undefined || d.summary === null)
      d.summary = `Document "${d.title ?? ""}" ${type === "document.archived" ? "archived" : "uploaded"}`;
  } else if (type.startsWith("change.") && typeof d.change_id === "string") {
    const summary = decodeValue(companyId, "text", d.summary, aadFor("pending_changes", "summary", d.change_id));
    d.summary = typeof summary === "string" ? summary.slice(0, 500) : summary;
  }
  return { ...po, data: d };
}

// ---------------------------------------------------------------------------
// The query builder hook. PostgREST builders return `this` from every chained method, so the codec
// patches `then` on the builder instance: just before the request it encrypts an update body (it
// needs the row id from an `id=eq.<uuid>` filter) and makes sure `id` is selected; after it, it
// decrypts the returned rows.
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Columns at the top level of a PostgREST select string. */
function topLevelColumns(select: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of select) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const DECODED_TABLES = new Set<string>([...Object.keys(ENCRYPTED_COLUMNS), "equity_audit_log", "webhook_deliveries"]);
const ID_NEEDED = new Set<string>([...Object.keys(ENCRYPTED_COLUMNS), "webhook_deliveries"]);

type Builder = {
  then: (f?: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise<unknown>;
  url: URL;
  method: string;
  body: unknown;
};

/** Encrypt rows the app writes to `table` and decrypt rows it reads, for one company. */
export function attachCodec<B>(builder: B, table: string, companyId: string, op: "select" | "insert" | "upsert" | "update" | "delete"): B {
  if (!DECODED_TABLES.has(table)) return builder;
  const b = builder as unknown as Builder;
  if (typeof b.then !== "function") return builder;
  const origThen = b.then.bind(b);
  let addedId = false;
  const prepare = () => {
    // Not a PostgREST builder (a unit-test double): nothing to rewrite. A real write without its URL
    // could not be encrypted, so it is refused when encryption is on.
    if (!(b.url instanceof URL)) {
      if (op === "update" && touchesEncrypted(table, b.body) && encryptionEnabled()) throw new Error("field codec: unknown query builder");
      return;
    }
    if (op === "update" && touchesEncrypted(table, b.body)) {
      const filter = b.url.searchParams.get("id");
      const id = filter?.startsWith("eq.") ? filter.slice(3) : "";
      if (!UUID_RE.test(id)) throw new Error(`field codec: an update of encrypted ${table} columns must filter on one id (.eq("id", ...))`);
      b.body = encodeUpdateBody(table, companyId, id, b.body as Record<string, unknown>);
    }
    const sel = b.url.searchParams.get("select");
    if (sel && ID_NEEDED.has(table) && b.method !== "HEAD") {
      const cols = topLevelColumns(sel).map((c) => c.split(":").pop()!.trim());
      if (!cols.includes("*") && !cols.includes("id")) {
        b.url.searchParams.set("select", `${sel},id`);
        addedId = true;
      }
    }
  };
  const decode = (res: unknown) => {
    const r = res as { data: unknown; error: unknown };
    if (!r || r.error || r.data === null || r.data === undefined || typeof r.data !== "object") return res;
    const strip = (row: unknown) => {
      const d = decodeRow(table, companyId, row) as Record<string, unknown>;
      if (addedId && d && typeof d === "object") {
        const { id: _id, ...rest } = d;
        void _id;
        return rest;
      }
      return d;
    };
    return { ...r, data: Array.isArray(r.data) ? r.data.map(strip) : strip(r.data) };
  };
  b.then = (onF, onR) => {
    try {
      prepare();
    } catch (e) {
      return Promise.reject(e).then(onF, onR);
    }
    // Test doubles may return a plain thenable: normalise to a real Promise.
    return new Promise((resolve, reject) => {
      origThen((v) => {
        try {
          resolve(decode(v));
        } catch (e) {
          reject(e);
        }
      }, reject);
    }).then(onF, onR);
  };
  return builder;
}

/**
 * The codec for reads made with a user's own session (RLS-scoped createClient): the holder's own
 * grants and documents. Same decryption as tenantDb; `companyId` is the company the query filters on.
 */
export function codecFrom<C extends { from: (t: string) => unknown }>(client: C, companyId: string) {
  return {
    from: ((table: string) => {
      const q = client.from(table) as Record<string, (...a: unknown[]) => unknown>;
      const orig = q.select.bind(q);
      q.select = (...a: unknown[]) => attachCodec(orig(...a), table, companyId, "select");
      return q;
    }) as C["from"],
  };
}
