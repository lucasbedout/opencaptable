import "server-only";
import { readAll } from "./read-all.server";
// Shareholder register set-up through the company-scoped client. Every write is attributed
// (created_by / updated_by, changed_via, approved_by) and audited by the database. Nothing here
// creates a login or sends an email: an account is a line in the legal register, not an invite.
import type { TenantDb } from "@/lib/tenant-db";
import type { DbPoolAuthorization, DbSecurityClass, DbShareholderAccount, DbSharePool } from "@/lib/database.types";
import { AccountInput, AccountPatch, AuthorizationInput, ClassInput, ClassPatch, PoolInput, issuesText } from "./setup";

export class RegisterError extends Error {
  constructor(
    message: string,
    public status = 400,
    /** A stable code (lib/register/errors.ts, lib/register/validate.ts). */
    public code: string = status >= 500 ? "internal" : "invalid",
    /** Validation details for the admin who asked (never stored or logged). */
    public issues?: unknown[]
  ) {
    super(message);
  }
}

export interface Attribution {
  actor: string;
  via: string;
  reason?: string | null;
}

type PgError = { code?: string; message: string; details?: string | null } | null;

/** Database errors -> an API status and a message without row data (the database's text is never passed on). */
export function dbError(error: NonNullable<PgError>, what: string): RegisterError {
  if (error.code === "23505") {
    const which = /code_key/.test(error.message) ? "a class with this code" : /name_key/.test(error.message) ? "a pool with this name" : /source/.test(error.message) ? "a record with this source id" : /user/.test(error.message) ? "an account for this member" : "it";
    return new RegisterError(`${what}: ${which} already exists`, 409, "duplicate");
  }
  if (error.code === "23503") return new RegisterError(`${what}: refers to something that is not in this company`, 400, "foreign_key");
  if (error.code === "OC400") return new RegisterError(`${what}: ${error.message.replace(/^register: /, "")}`, 400, "invalid");
  if (error.code === "OC409" || error.code === "23514" || error.code === "P0001") return new RegisterError(`${what}: not possible in its current state`, 409, "state_conflict");
  if (error.code === "OC403") return new RegisterError(`${what}: not allowed`, 403, "forbidden");
  return new RegisterError(`${what} failed`, 500, "internal");
}

function parse<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: import("zod").ZodError } }, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) throw new RegisterError(issuesText(r.error), 400);
  return r.data;
}

const stamp = (a: Attribution) => ({ changed_via: a.via, approved_by: a.actor, change_reason: a.reason ?? null });

export async function listSetup(db: TenantDb) {
  // Paged: a migrated register can have more accounts than one response returns.
  try {
    // Codes and names are encrypted: sorted here, after decryption.
    const [accounts, classes, pools, authorizations] = await Promise.all([
      readAll((a, b) => db.from("shareholder_accounts").select("*").order("account_number").range(a, b)),
      readAll((a, b) => db.from("security_classes").select("*").order("created_on").order("id").range(a, b)),
      readAll((a, b) => db.from("share_pools").select("*").order("id").range(a, b)),
      readAll((a, b) => db.from("pool_authorizations").select("*").order("authorized_on").order("id").range(a, b)),
    ]);
    const byText = (k: string) => (x: Record<string, unknown>, y: Record<string, unknown>) => String(x[k] ?? "").localeCompare(String(y[k] ?? ""));
    return {
      accounts: accounts as DbShareholderAccount[],
      classes: (classes as DbSecurityClass[]).sort((x, y) => x.created_on.localeCompare(y.created_on) || byText("code")(x as never, y as never)),
      pools: (pools as DbSharePool[]).sort(byText("name") as never),
      authorizations: authorizations as DbPoolAuthorization[],
    };
  } catch {
    throw new RegisterError("could not read the register", 500);
  }
}

async function assertMember(db: TenantDb, userId: string | null | undefined) {
  if (!userId) return;
  const { data } = await db.from("company_members").select("user_id").eq("user_id", userId).maybeSingle();
  if (!data) throw new RegisterError("user_id is not a member of this company", 404);
}

export async function createAccount(db: TenantDb, input: unknown, a: Attribution): Promise<DbShareholderAccount> {
  const v = parse(AccountInput, input);
  await assertMember(db, v.user_id);
  const { data, error } = await db
    .from("shareholder_accounts")
    .insert({ ...v, created_by: a.actor, updated_by: a.actor, ...stamp(a) })
    .select("*")
    .single();
  if (error) throw dbError(error, "account");
  return data as DbShareholderAccount;
}

export async function updateAccount(db: TenantDb, id: string, patch: unknown, a: Attribution): Promise<DbShareholderAccount> {
  const v = parse(AccountPatch, patch);
  if (Object.keys(v).length === 0) throw new RegisterError("nothing to change");
  await assertMember(db, v.user_id);
  const { data, error } = await db
    .from("shareholder_accounts")
    .update({ ...v, updated_by: a.actor, ...stamp(a) })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) throw dbError(error, "account");
  if (!data) throw new RegisterError("account not found", 404);
  return data as DbShareholderAccount;
}

/** Archive hides an account from pickers; its history stays in every report. */
export async function setAccountArchived(db: TenantDb, id: string, archived: boolean, a: Attribution) {
  const { data, error } = await db
    .from("shareholder_accounts")
    .update({ archived_at: archived ? new Date().toISOString() : null, updated_by: a.actor, ...stamp(a) })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) throw dbError(error, "account");
  if (!data) throw new RegisterError("account not found", 404);
  return data as DbShareholderAccount;
}

export async function createClass(db: TenantDb, input: unknown, a: Attribution, defaultCurrency = "EUR"): Promise<DbSecurityClass> {
  const v = parse(ClassInput, input);
  const { data, error } = await db
    .from("security_classes")
    .insert({ ...v, currency: v.currency ?? defaultCurrency, created_by: a.actor, updated_by: a.actor, ...stamp(a) })
    .select("*")
    .single();
  if (error) throw dbError(error, "security class");
  return data as DbSecurityClass;
}

/**
 * Name, characteristics, expiry and document change in place (audited). Retirement changes what may
 * be posted: it goes through the register writer, validated against the ledger.
 */
export async function updateClass(db: TenantDb, id: string, patch: unknown, a: Attribution): Promise<DbSecurityClass> {
  const v = parse(ClassPatch, patch);
  if (Object.keys(v).length === 0) throw new RegisterError("nothing to change");
  const { retired_on, ...rest } = v;
  if (retired_on !== undefined) {
    const { data: cur } = await db.from("security_classes").select("id, retired_on").eq("id", id).maybeSingle();
    if (!cur) throw new RegisterError("security class not found", 404);
    if ((cur.retired_on ?? null) !== (retired_on ?? null)) {
      const { setClassRetired } = await import("./ledger.server");
      await setClassRetired(db, id, retired_on ?? null, a);
    }
  }
  if (Object.keys(rest).length) {
    const { error } = await db
      .from("security_classes")
      .update({ ...rest, updated_by: a.actor, ...stamp(a) })
      .eq("id", id);
    if (error) throw dbError(error, "security class");
  }
  const { data } = await db.from("security_classes").select("*").eq("id", id).maybeSingle();
  if (!data) throw new RegisterError("security class not found", 404);
  return data as DbSecurityClass;
}

export async function createPool(db: TenantDb, input: unknown, a: Attribution): Promise<DbSharePool> {
  const v = parse(PoolInput, input);
  const { data, error } = await db
    .from("share_pools")
    .insert({ ...v, created_by: a.actor, updated_by: a.actor, ...stamp(a) })
    .select("*")
    .single();
  if (error) throw dbError(error, "pool");
  return data as DbSharePool;
}

/** Through the register writer: a reduction may not leave a grant uncovered on any date. */
export async function addAuthorization(db: TenantDb, input: unknown, a: Attribution): Promise<DbPoolAuthorization> {
  const v = parse(AuthorizationInput, input);
  const { writeAuthorization } = await import("./ledger.server");
  const r = await writeAuthorization(db, v, a);
  const { data } = await db.from("pool_authorizations").select("*").eq("id", r.id).maybeSingle();
  if (!data) throw new RegisterError("pool authorization failed", 500);
  return data as DbPoolAuthorization;
}
