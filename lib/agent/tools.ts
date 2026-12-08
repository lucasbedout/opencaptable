// Agent tools: the single implementation behind /api/mcp (MCP) and /api/agent/* (REST).
//
// Tenancy (ADR-0006): every tool runs inside runInTenant(companyId) and reads the database only
// through db(), a tenantDb pinned to the token's company. There is no other way in.
//
// Writes go live immediately (live tokens). Safety comes from:
//   - scoped tokens (read / write), actor recorded on every row;
//   - source_document + reason required on every write;
//   - the DB audit trigger (before/after of every change, append-only);
//   - no hard deletes: grants are cancelled, company facts are superseded;
//   - duplicate-grant rejection and validation of every field.

import { classifyInstrument, GRANT_TYPES, grantTypeProblem } from "@/lib/instruments";
import { AsyncLocalStorage } from "node:async_hooks";
import { tenantDb, type TenantDb } from "@/lib/tenant-db";
import { AccountError, changeLoginEmail, ensureLogin } from "@/lib/accounts.server";
import { getCompanyFacts } from "@/lib/company-facts.server";
import {
  COMPANY_FACT_KEYS,
  validateFactValue,
  validateVestingTerms,
  type CompanyFactKey,
  type CompanyFacts,
} from "@/lib/company-facts";
import { calculateAllocation, getStrikePrice, parseDateOnly, resolveTerms, toDateOnly, todayUTC, vestedSharesAt } from "@/lib/calculations";
import {
  mergePendingExerciseInput,
  pendingAfterRecordedExercise,
  pendingExerciseColumns,
  pendingExerciseAmount,
  formatAmount,
  resolvePendingExercise,
  type PendingExerciseState,
} from "@/lib/pending-exercise";
import { apiToAllocation, dbToApi, type ApiAllocation } from "@/lib/allocations";
import { STRIKE_PRICE_REQUIRED } from "@/lib/vesting-defaults";
import { poolUsage, withRegister } from "@/lib/company-facts-pool";
import {
  MAX_PRICE_PER_SHARE,
  MAX_VESTING_MONTHS,
  bsaSubscriptionRule,
  checkAmount,
  checkDate,
  checkFactBounds,
  checkShareCount,
  checkVestingBounds,
  grantSizeWarnings,
  normalizeDocumentTitle,
  nameLinkError,
  normalizeName,
  normalizeText,
} from "@/lib/validation";
import { DECLINED_MESSAGE, declinedRecently, newMemberStatus } from "@/lib/invitations.server";
import { factsForAgent, resolveNewGrantVesting, VESTING_TEMPLATE_NAMES } from "./vesting-arg";
import { effectiveVesting, grantVestingFromRow } from "@/lib/vesting";
import { grantFigures, holderTotals } from "./holder-figures";
import { missingFactsWarning } from "@/lib/missing-facts";
import { grantName } from "@/lib/id-labels";
import type { DbAllocation, DbAllocationUpdate, DbDocument, DbMember, Json } from "@/lib/database.types";
import {
  DocumentError,
  MAX_INLINE_DOCUMENT_BYTES,
  finalizeUpload,
  isFolder,
  sha256Hex,
  agentDownloadUrl,
  stageDocumentBytes,
  storeDocument,
} from "@/lib/documents.server";
import { sanitizeFilename } from "@/lib/filenames";
import { randomUUID } from "node:crypto";
import { DOCUMENT_FOLDERS, FOLDER_HINTS } from "@/lib/documents";
import type { AgentIdentity, AgentScope } from "./auth";

import { ToolError, dbFail, documentFail } from "./tool-error";
import { KNOWLEDGE_TOOLS } from "./knowledge";
import { importVestingChoice } from "@/lib/import/validate";
import { EXPORT_TOOLS } from "./tools-export";
import { WEBHOOK_TOOLS } from "./tools-webhooks";
import { OCF_TOOLS } from "./tools-ocf";
import { registerTools } from "./register-tools";

export { ToolError } from "./tool-error";

export interface ToolContext {
  agent: AgentIdentity;
  /** Validate and describe the change, write nothing (approval mode). */
  dryRun?: boolean;
  /** Set when an admin applies a pending change: written to approved_by. */
  approvedBy?: string;
  /** Set when an admin applies a pending change: skips the approval gate. */
  applyingChangeId?: string;
}

/** What a write would do. Returned by a dry run, stored on the pending change. */
export interface ChangePreview {
  summary: string;
  entity:
    | "allocations"
    | "company_members"
    | "company_facts"
    | "documents"
    | "document_links"
    | "register_operations"
    | "shareholder_accounts"
    | "register_grant_vesting";
  entityId: string | null;
  before: unknown;
  after: unknown;
  /** Row version the change was computed against (updated_at / latest fact id). Stale check on apply. */
  targetVersion: string | null;
  warnings?: string[];
}

/** Thrown by a write handler in dry-run mode, right before it would write. */
export class Staged {
  constructor(public preview: ChangePreview) {}
}

function stage(ctx: ToolContext, preview: ChangePreview) {
  if (ctx.dryRun) throw new Staged(preview);
}

/** Attribution columns for profiles / allocations writes. */
function attr(ctx: ToolContext) {
  return { updated_by: ctx.agent.actor, changed_via: ctx.agent.via, approved_by: ctx.approvedBy ?? null };
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  scope: AgentScope;
  destructive?: boolean;
  /**
   * Reads the public knowledge base on opencaptable.dev, not company data. Runs outside
   * runInTenant (no database client exists while it runs) and never goes to the approval inbox.
   */
  external?: boolean;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
}

// ---------------------------------------------------------------------------
// Argument helpers
// ---------------------------------------------------------------------------

type Args = Record<string, unknown>;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EQUITY_TYPES = GRANT_TYPES;

function has(args: Args, key: string) {
  return Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;
}

function str(args: Args, key: string, required: true): string;
function str(args: Args, key: string, required?: false): string | undefined;
function str(args: Args, key: string, required = false): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new ToolError(`${key} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new ToolError(`${key} must be a string`);
  // NFC, no control / bidi override / zero-width characters, whitespace collapsed (lib/validation.ts).
  const t = normalizeText(v, Number.MAX_SAFE_INTEGER);
  if (required && t.length === 0) throw new ToolError(`${key} is required`);
  if (t.length > 2000) throw new ToolError(`${key} is too long`);
  return t;
}

function dateArg(args: Args, key: string, required: true): string;
function dateArg(args: Args, key: string, required?: false): string | undefined;
function dateArg(args: Args, key: string, required = false): string | undefined {
  const v = str(args, key, required as false);
  if (v === undefined) return undefined;
  if (!DATE_RE.test(v) || isNaN(Date.parse(v)) || toDateOnly(parseDateOnly(v)) !== v)
    throw new ToolError(`${key} must be a real date in YYYY-MM-DD format`);
  const range = checkDate(v, key);
  if (range) throw new ToolError(range);
  return v;
}

function numArg(args: Args, key: string, opts: { required?: boolean; integer?: boolean; min?: number; max?: number } = {}) {
  const v = args[key];
  if (v === undefined || v === null) {
    if (opts.required) throw new ToolError(`${key} is required`);
    return undefined;
  }
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ToolError(`${key} must be a number`);
  if (opts.integer && !Number.isInteger(v)) throw new ToolError(`${key} must be an integer`);
  if (opts.min !== undefined && v < opts.min) throw new ToolError(`${key} must be >= ${opts.min}`);
  if (opts.max !== undefined && v > opts.max) throw new ToolError(`${key} is too large: at most ${opts.max.toLocaleString("en-US")}`);
  return v;
}

/** A share count: safe integer between min and 2,147,483,647 (int4 columns). Clear message, never a DB failure. */
function sharesArg(args: Args, key: string, opts: { required?: boolean; min?: number } = {}): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) {
    if (opts.required) throw new ToolError(`${key} is required`);
    return undefined;
  }
  const err = checkShareCount(v, key, opts.min ?? 1);
  if (err) throw new ToolError(err);
  return v as number;
}

/** A price per share (exercise / subscription): finite, at most 1,000,000. */
function priceArg(args: Args, key: string, opts: { required?: boolean; allowZero?: boolean } = {}): number | undefined {
  const v = numArg(args, key, { required: opts.required });
  if (v === undefined) return undefined;
  const err = checkAmount(v, key, { max: MAX_PRICE_PER_SHARE, allowZero: opts.allowZero });
  if (err) throw new ToolError(err);
  return v;
}

/** strike_price: required and > 0. Every equity type has an exercise price; 0 is a missing strike. */
function strikeArg(args: Args): number {
  const v = numArg(args, "strike_price", { required: true, min: 0 })!;
  if (v <= 0) throw new ToolError(`${STRIKE_PRICE_REQUIRED}: strike_price must be greater than 0 (the exercise price in the document)`);
  if (v > MAX_PRICE_PER_SHARE)
    throw new ToolError(`strike_price is too large: at most ${MAX_PRICE_PER_SHARE.toLocaleString("en-US")} per share. Check the document.`);
  return v;
}

function uuidArg(args: Args, key: string): string {
  const v = str(args, key, true);
  if (!UUID_RE.test(v)) throw new ToolError(`${key} must be a UUID`);
  return v;
}

function emailArg(args: Args, key = "email"): string {
  const v = str(args, key, true).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new ToolError(`${key} must be an email address`);
  return v;
}

/** A person's name: normalised, HTML tags removed, at most 200 characters (lib/validation.ts). */
function nameArg(args: Args, key: string): string {
  const v = normalizeName(str(args, key, true));
  if (!v) throw new ToolError(`${key} is required`);
  // Names appear in invite emails and on the holder's screens: no links, no addresses.
  const linkError = nameLinkError(v);
  if (linkError) throw new ToolError(`${key}: ${linkError}`);
  return v;
}

/** R2-8: a new grant to a holder who left is flagged in the draft summary too. */
function departureNote(departure: string | null): string {
  return departure ? ` (warning: this holder left on ${departure})` : "";
}

function equityTypeArg(args: Args, key: string, required: boolean) {
  const v = str(args, key, required as false);
  if (v === undefined) return undefined;
  if (!(EQUITY_TYPES as readonly string[]).includes(v)) {
    // Exact values only. Say why a near miss ("ABSA", "BSA AIR") is refused instead of mapping it.
    const why = grantTypeProblem(classifyInstrument(v));
    throw new ToolError(`${key} must be one of ${EQUITY_TYPES.join(", ")}${why ? ` (${why})` : ""}`);
  }
  return v as (typeof EQUITY_TYPES)[number];
}

/**
 * source_document + reason, and optionally document_id (a file uploaded with attach_document).
 * With a document_id, source_document defaults to the file's title.
 */
async function provenanceArgs(args: Args, ctx: ToolContext) {
  const reason = str(args, "reason", true);
  const document_id = has(args, "document_id") ? uuidArg(args, "document_id") : null;
  let source_document = str(args, "source_document");
  if (document_id) {
    const doc = await resolveDocument(document_id, ctx);
    if (!doc) throw new ToolError(`Document ${document_id} not found. Upload it with attach_document first.`, "not_found");
    source_document ??= `${doc.title} (${doc.file_name})`;
  }
  if (!source_document) throw new ToolError("source_document is required (or pass document_id)");
  if (source_document.length < 3) throw new ToolError("source_document must identify the signed document");
  return { source_document, reason, document_id };
}

type DocumentRef = { id: string; title: string; file_name: string; superseded_at: string | null; pending: boolean };

/** The pending attach_document draft that will create document `id`, if any (approval mode). */
async function pendingUpload(id: string): Promise<{ changeId: string; title: string; file_name: string } | null> {
  const { data, error } = await db()
    .from("pending_changes")
    .select("id, args")
    .eq("tool", "attach_document")
    .eq("status", "pending")
    .eq("args->>document_id", id)
    .gt("expires_at", new Date().toISOString())
    .limit(1)
    .maybeSingle();
  if (error) throw dbFail(error);
  if (!data) return null;
  const a = (data.args ?? {}) as Args;
  const fileName = typeof a.file_name === "string" ? a.file_name : "document";
  return { changeId: data.id, title: typeof a.title === "string" && a.title ? a.title : fileName, file_name: fileName };
}

/**
 * A document by id: a stored one, or one whose upload is still a draft (approval mode). An upload
 * draft can be referenced by later drafts; when an admin applies one of them, the upload is applied
 * first (same admin), so the change always points to a real file.
 */
async function resolveDocument(id: string, ctx: ToolContext): Promise<DocumentRef | null> {
  const read = async () => {
    const { data, error } = await db().from("documents").select("id, title, file_name, superseded_at").eq("id", id).maybeSingle();
    if (error) throw dbFail(error);
    return data ? { ...data, pending: false } : null;
  };
  const stored = await read();
  if (stored) return stored;
  const upload = await pendingUpload(id);
  if (!upload) return null;
  if (ctx.dryRun) return { id, title: upload.title, file_name: upload.file_name, superseded_at: null, pending: true };
  if (!ctx.applyingChangeId)
    throw new ToolError(`Document ${id} is still a draft upload. An admin must apply it first (change ${upload.changeId}).`, "conflict");
  const { applyChange } = await import("./approvals");
  const applied = await applyChange(companyId(), upload.changeId, ctx.approvedBy ?? ctx.agent.actor);
  if (applied.status !== "applied")
    throw new ToolError(`The upload this change needs could not be applied: ${applied.decision_note ?? applied.status}`, "conflict");
  const now = await read();
  if (!now) throw new ToolError(`Document ${id} not found after applying its upload.`, "internal");
  return now;
}

type LinkTarget = { allocation_id?: string; profile_id?: string; company_fact_id?: string; shareholder_account_id?: string };

/** Link a document to a grant / holder / fact / shareholder account as part of a write. Idempotent. */
async function linkDocument(documentId: string | null, target: LinkTarget, ctx: ToolContext) {
  if (!documentId) return;
  const supabase = db();
  let q = supabase.from("document_links").select("id").eq("document_id", documentId).is("removed_at", null);
  q = target.allocation_id ? q.eq("allocation_id", target.allocation_id) : q.is("allocation_id", null);
  q = target.profile_id ? q.eq("profile_id", target.profile_id) : q.is("profile_id", null);
  q = target.company_fact_id ? q.eq("company_fact_id", target.company_fact_id) : q.is("company_fact_id", null);
  q = target.shareholder_account_id ? q.eq("shareholder_account_id", target.shareholder_account_id) : q.is("shareholder_account_id", null);
  const { data: existing } = await q.maybeSingle();
  if (existing) return;
  const { error } = await supabase
    .from("document_links")
    .insert({ document_id: documentId, ...target, created_by: ctx.agent.actor });
  if (error) throw dbFail(error, "link the document");
}

// ---------------------------------------------------------------------------
// Data access
// ---------------------------------------------------------------------------

const tenantScope = new AsyncLocalStorage<TenantDb>();

/**
 * Run fn with every db() call pinned to one company. Nested calls must name the same company.
 * The company always comes from the agent token (or the admin's session), never from tool arguments.
 */
export function runInTenant<T>(companyId: string, fn: () => Promise<T>): Promise<T> {
  const current = tenantScope.getStore();
  if (current) {
    if (current.companyId !== companyId) throw new ToolError("Company mismatch", "forbidden");
    return fn();
  }
  return tenantScope.run(tenantDb(companyId), fn);
}

/** The company-scoped service-role client of the running tool. Throws outside runInTenant. */
function db(): TenantDb {
  const t = tenantScope.getStore();
  if (!t) throw new ToolError("No company in scope", "internal");
  return t;
}

/** An account error: a 409 is a message for the caller; anything else is logged and generic. */
function accountFail(e: AccountError): ToolError {
  if (e.status === 409) return new ToolError(e.message, "conflict");
  if (e.status < 500) return new ToolError(e.message, "invalid_input");
  console.error("[agent] account operation failed:", e.message);
  return new ToolError("Could not update the login. Try again; if it keeps failing, contact an admin.", "internal");
}

function companyId(): string {
  return db().companyId;
}

/** A holder is a member of the company. `id` is the person's user id (what grants point to). */
export type Holder = Omit<DbMember, "id"> & { id: string; membership_id: string };

function toHolder(m: DbMember): Holder {
  const { id: membershipId, ...rest } = m;
  return { ...rest, id: m.user_id, membership_id: membershipId };
}

/** search_documents scans at most this many of the newest documents when filtering by text. */
const SEARCH_SCAN_LIMIT = 2000;

/** Case- and accent-insensitive "contains" on a document's title and file name. Pure. */
export function matchesDocumentText(d: { title: string; file_name: string }, query: string): boolean {
  const norm = (v: string) => v.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const q = norm(query.trim());
  if (!q) return true;
  return norm(d.title).includes(q) || norm(d.file_name).includes(q);
}

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/** A shareholder account of this company by its register number, or not_found. */
async function requireAccount(accountNumber: number): Promise<{ id: string; account_number: number; display_name: string }> {
  const { data, error } = await db()
    .from("shareholder_accounts")
    .select("id, account_number, display_name")
    .eq("account_number", accountNumber)
    .maybeSingle();
  if (error) throw dbFail(error);
  if (!data) throw new ToolError(`No shareholder account number ${accountNumber}`, "not_found");
  return data;
}

async function findHolder(email: string): Promise<Holder | null> {
  const { data, error } = await db().from("company_members").select("*").ilike("email", escapeLike(email)).maybeSingle();
  if (error) throw dbFail(error);
  return data ? toHolder(data as DbMember) : null;
}

async function requireHolder(email: string): Promise<Holder> {
  const holder = await findHolder(email);
  if (!holder) throw new ToolError(`No holder with email ${email}. Call upsert_holder first.`, "not_found");
  return holder;
}

type Attribution = {
  updated_by: string;
  changed_via: string;
  approved_by: string | null;
  change_reason: string | null;
  source_document: string | null;
  document_id: string | null;
};

/**
 * Add a person to this company as a holder. Their login is shared with any other company they
 * belong to (created when missing, no email sent); nothing from another company is read or returned.
 * Hosted: the membership starts as 'invited' (the person accepts it after signing in); an address that
 * declined an invitation from this company less than 30 days ago is refused.
 */
async function addHolder(email: string, fullName: string, attribution: Attribution, ctx: ToolContext, linkDoc = true): Promise<Holder> {
  if (await declinedRecently(db(), email).catch((e) => {
    console.error("[agent] declined check:", e instanceof Error ? e.message : e);
    throw new ToolError("Could not check this address. Try again.", "internal");
  }))
    throw new ToolError(DECLINED_MESSAGE, "conflict");
  let userId: string;
  try {
    userId = (await ensureLogin(email, fullName, ctx.agent.actor)).userId;
  } catch (e) {
    if (e instanceof AccountError) throw accountFail(e);
    throw e;
  }
  const { data, error } = await db()
    .from("company_members")
    .insert({ user_id: userId, role: "holder", status: newMemberStatus(), email, full_name: fullName, ...attribution })
    .select()
    .single();
  if (error) throw dbFail(error, "add the holder");
  if (linkDoc) await linkDocument(attribution.document_id, { profile_id: userId }, ctx);
  return toHolder(data as DbMember);
}

async function rejectDuplicate(userId: string, equityType: "BSPCE" | "BSA" | "SO", shares: number) {
  const { data: rows, error } = await db()
    .from("allocations")
    .select("id, grant_reference, grant_date, shares")
    .eq("user_id", userId)
    .eq("equity_type", equityType)
    .is("cancelled_at", null);
  if (error) throw dbFail(error);
  // shares is encrypted: compared after decryption, never in SQL.
  const existing = (rows ?? []).filter((r) => Number(r.shares) === shares).map(({ shares: _s, ...r }) => (void _s, r));
  if (existing.length > 0)
    throw new ToolError(
      "Holder already has an active grant with the same type and share count. Update it with update_grant, or pass allow_duplicate: true if this is a genuinely separate grant.",
      "conflict",
      { existing }
    );
}

/**
 * import_grant, defence in depth (R2-3): the same file imported twice must never record one grant
 * twice. An active grant of this holder with the same type, quantity and grant date that cites the
 * same source document was created by another draft of that file: refused, even with
 * allow_duplicate (a genuinely separate grant does not come from the same row of the same file).
 */
async function rejectSameFileDuplicate(
  userId: string,
  row: { equity_type: "BSPCE" | "BSA" | "SO"; shares: number; grant_date: string; document_id: string | null }
) {
  if (!row.document_id) return;
  const { data: rows, error } = await db()
    .from("allocations")
    .select("id, shares")
    .eq("user_id", userId)
    .eq("equity_type", row.equity_type)
    .eq("grant_date", row.grant_date)
    .eq("document_id", row.document_id)
    .is("cancelled_at", null);
  if (error) throw dbFail(error);
  const same = (rows ?? []).filter((r) => Number(r.shares) === row.shares).map((r) => ({ id: r.id }));
  if (same.length > 0)
    throw new ToolError(
      "This grant was already recorded from the same import file (same holder, type, quantity and grant date). Reject this draft.",
      "conflict",
      { existing: same }
    );
}

/** Validate the grant fields of create_grant / import_grant. Returns the row to insert (without user_id). */
async function grantFromArgs(args: Args, ctx: ToolContext) {
  const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
  const shares = sharesArg(args, "shares", { required: true })!;
  const equity_type = equityTypeArg(args, "equity_type", true)!;
  const grant_date = dateArg(args, "grant_date", true);
  const vesting_start_date = dateArg(args, "vesting_start_date") ?? grant_date;
  const signature_date = dateArg(args, "signature_date") ?? null;
  const strike_price = strikeArg(args);
  if (has(args, "subscription_price") && args.subscription_price !== null && typeof args.subscription_price !== "number")
    throw new ToolError("subscription_price must be a number");
  // R2-5: one rule for agents and the CSV import (lib/validation.ts bsaSubscriptionRule).
  const subscription = bsaSubscriptionRule(equity_type, args.subscription_price);
  if ("error" in subscription) throw new ToolError(subscription.error);
  const status = (str(args, "status") ?? "signed") as "signed" | "promised";
  if (status !== "signed" && status !== "promised") throw new ToolError("status must be signed or promised");
  const grant_reference = has(args, "grant_reference") ? normalizeName(str(args, "grant_reference")) || null : null;

  const facts = await getCompanyFacts(companyId());
  // A new grant states its vesting: terms or a template. Nothing is defaulted silently.
  const terms = vestingTermsFromArgs(args);
  const vesting = resolveNewGrantVesting(
    { template: str(args, "vesting_template"), cliffMonths: terms.cliffMonths, totalMonths: terms.totalMonths, yearlyPercentages: terms.yearlyPercentages },
    facts
  );
  if ("error" in vesting) throw new ToolError(vesting.error);

  const row = {
    shares,
    equity_type,
    grant_date,
    vesting_start_date,
    signature_date,
    strike_price,
    subscription_price: subscription.value,
    status,
    grant_reference,
    cliff_months: vesting.cliffMonths,
    vesting_months: vesting.totalMonths,
    vesting_yearly_pct: vesting.yearlyPercentages,
    source_document,
    change_reason: reason,
    verified_at: status === "signed" ? new Date().toISOString() : null,
    document_id,
    ...attr(ctx),
  };

  const warnings: string[] = [];
  const tier = getStrikePrice(parseDateOnly(grant_date), facts.strikeTiers);
  // No tiers recorded yet (only the neutral zero fallback): nothing to compare with.
  if (strikeTiersRecorded(facts) && Math.abs(tier.price - strike_price) > 0.005)
    warnings.push(`strike_price ${strike_price} differs from the ${tier.roundName} tier (${tier.price}) for ${grant_date}.`);
  const label = `${shares.toLocaleString("en-US")} ${equity_type} (${status}, grant date ${grant_date}, strike ${strike_price}, vesting: ${vesting.description})`;
  return { row, warnings, label, facts };
}

/**
 * Warnings for a new grant, never blocking: more than the pool has left or than the recorded fully
 * diluted count (pool math shared with the admin screen, lib/company-facts-pool.ts), and a holder
 * who already left (R2-8). `departure` is the holder's latest departure date, for the summary.
 */
async function newGrantChecks(holderId: string | null, shares: number, facts: CompanyFacts): Promise<{ warnings: string[]; departure: string | null }> {
  const { data, error } = await db().from("allocations").select("*").is("cancelled_at", null);
  if (error) throw dbFail(error);
  const rows = (data ?? []) as DbAllocation[];
  const { registerPoolFigures } = await import("@/lib/register/grants.server");
  const pool = withRegister(poolUsage(rows, facts), await registerPoolFigures(db()));
  const warnings = grantSizeWarnings(shares, {
    poolAvailable: pool.poolSize > 0 ? pool.available : null,
    fullyDiluted: (pool.source === "register" ? pool.fullyDilutedComputed : pool.fullyDilutedEntered) || null,
  });
  const departures = holderId
    ? rows.filter((r) => r.user_id === holderId && r.termination_date).map((r) => r.termination_date as string).sort()
    : [];
  const departure = departures.length ? departures[departures.length - 1] : null;
  if (departure)
    warnings.push(
      `This holder left the company on ${departure} (departure date set on their grants). Check that a new grant is intended: it vests normally unless you set its termination_date too.`
    );
  return { warnings, departure };
}

async function getGrant(id: string): Promise<DbAllocation> {
  const { data, error } = await db().from("allocations").select("*").eq("id", id).maybeSingle();
  if (error) throw dbFail(error);
  if (!data) throw new ToolError(`Grant ${id} not found`, "not_found");
  return data as DbAllocation;
}

function pendingPosition(row: DbAllocation): PendingExerciseState & {
  shares: number;
  exercisedShares: number;
  lapsedShares: number;
} {
  return {
    shares: row.shares,
    exercisedShares: row.exercised_shares ?? 0,
    lapsedShares: row.lapsed_shares ?? 0,
    pendingExerciseShares: row.pending_exercise_shares ?? 0,
    pendingExerciseDate: row.pending_exercise_date,
    pendingExerciseNote: row.pending_exercise_note,
  };
}

/** "Alice Martin's 1,200 BSPCE (BSPCE 2025-1)": for change summaries an admin can read at a glance. */
async function grantLabel(g: DbAllocation): Promise<string> {
  const { data } = await db().from("company_members").select("full_name, email").eq("user_id", g.user_id).maybeSingle();
  const who = data?.full_name || data?.email || "unknown holder";
  return `${who}'s ${g.shares.toLocaleString("en-US")} ${g.equity_type}${g.grant_reference ? ` (${g.grant_reference})` : ""}`;
}

/**
 * One holder: totals and per-grant figures from lib/agent/holder-figures.ts (the same helpers as the
 * admin screen and the pool), so get_holder, list_holders and get_cap_table agree. A grant whose
 * vesting is not recorded reports vestedShares null and vesting "not recorded".
 */
function summarizeHolder(profile: Pick<Holder, "id" | "email" | "full_name">, rows: DbAllocation[], facts: CompanyFacts) {
  const totals = holderTotals(rows, facts);
  const now = todayUTC();
  let next: Date | null = null;
  const grants = rows.map((r) => {
    const api = dbToApi(r);
    if (r.cancelled_at) return { ...api, vestedShares: 0, vesting: null, position: null };
    const f = grantFigures(r, facts, now);
    // lib/vesting.ts: recorded terms with their source, or { recorded: false }. Never a code fallback.
    if (!f.vesting_recorded)
      return { ...api, vestedShares: null, vesting: f.vesting, position: f, effectiveTerms: null, cliffDate: null, vestingEndDate: null };
    const c = calculateAllocation(apiToAllocation(api), facts, now);
    if (c.nextVestingMilestone && (!next || c.nextVestingMilestone < next)) next = c.nextVestingMilestone;
    return {
      ...api,
      vestedShares: f.vested,
      vesting: f.vesting,
      position: f,
      effectiveTerms: c.terms,
      cliffDate: toDateOnly(c.cliffDate),
      vestingEndDate: toDateOnly(c.vestingEndDate),
    };
  });
  const fd = facts.fullyDilutedShares > 0 ? facts.fullyDilutedShares : 0;
  return {
    email: profile.email,
    full_name: profile.full_name,
    holder_id: profile.id,
    ...totals,
    vested_pct: totals.vested_shares === null ? null : totals.total_shares > 0 ? Math.round((totals.vested_shares / totals.total_shares) * 10000) / 100 : 0,
    ownership_pct: fd ? Math.round((totals.total_shares / fd) * 1000000) / 10000 : null,
    next_vesting: next ? toDateOnly(next) : null,
    grants,
  };
}

export const VESTING_UNKNOWN_FOR_EXERCISE =
  "Vesting not recorded for this grant: the shares could not be checked against what was vested. Set it first with update_grant (cliff_months, vesting_months, vesting_yearly_pct).";

/** Shares of a grant vested on a date, or null when its vesting is not recorded (never a code default). */
function vestedOn(row: DbAllocation, facts: CompanyFacts, at: Date): number | null {
  const v = effectiveVesting(grantVestingFromRow(row), facts);
  if (!v.recorded) return null;
  return vestedSharesAt(apiToAllocation(dbToApi(row)), v.terms, at);
}

function duplicateKey(g: Pick<ApiAllocation, "equityType" | "shares">, userId: string) {
  return `${userId}|${g.equityType}|${g.shares}`;
}

// ---------------------------------------------------------------------------
// Shared schema fragments
// ---------------------------------------------------------------------------

const PROVENANCE_PROPS = {
  source_document: {
    type: "string",
    description:
      "The signed document this change comes from, precise enough to find it again (file name / Drive URL / e-signature ID, and page if useful). Required unless document_id is given.",
  },
  document_id: {
    type: "string",
    description:
      "ID of the file uploaded with attach_document that proves this change. Preferred over a text reference: the file is linked to the grant / holder / fact and opens from the audit log.",
  },
  reason: { type: "string", description: "Why this change is being made, in one sentence. Required." },
};

const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };

const GRANT_FIELDS = {
  shares: { type: "integer", minimum: 1, maximum: 2147483647, description: "Number of shares / warrants / options (1 to 2,147,483,647)." },
  equity_type: { type: "string", enum: [...EQUITY_TYPES] },
  grant_date: { ...DATE, description: "Board / grant date (decides the strike tier)." },
  vesting_start_date: { ...DATE, description: "Date vesting counts from. Defaults to grant_date." },
  signature_date: { ...DATE, description: "Date the holder signed." },
  strike_price: { type: "number", exclusiveMinimum: 0, maximum: 1000000, description: "Exercise price per share in EUR, as written in the document. Must be greater than 0." },
  subscription_price: {
    type: "number",
    minimum: 0,
    maximum: 1000000,
    description: "Price paid per warrant to subscribe. Required for a BSA (pass 0 only if the warrants were issued for free). Defaults to 0 for BSPCE / SO.",
  },
  status: { type: "string", enum: ["signed", "promised"], description: "signed = executed document; promised = committed, not yet signed." },
  grant_reference: { type: "string", description: "Tranche / plan name, e.g. 'BSA 2026-2'." },
  cliff_months: { type: "integer", minimum: 0, maximum: MAX_VESTING_MONTHS, description: "Cliff in months (0 to 120, at most vesting_months)." },
  vesting_months: { type: "integer", minimum: 0, maximum: MAX_VESTING_MONTHS, description: "Total vesting length in months (0 to 120; 0 = no vesting, fully vested at grant, cliff 0)." },
  vesting_yearly_pct: {
    type: "array",
    items: { type: "number", minimum: 0, maximum: 100 },
    description: "Per-year vesting %, e.g. [10,20,30,40], summing to 100; [] = linear.",
  },
};

/** create_grant / import_grant only: a new grant states its vesting. */
const NEW_GRANT_VESTING = {
  vesting_template: {
    type: "string",
    enum: VESTING_TEMPLATE_NAMES,
    description:
      "Vesting of the grant, as an alternative to cliff_months / vesting_months / vesting_yearly_pct: standard_4y_1y_cliff (4 years, 1-year cliff, linear; the most common), backloaded_4y_10_20_30_40, 3y_1y_cliff, no_vesting (fully vested at grant), custom (with cliff_months / vesting_months / vesting_yearly_pct), company_default (the company's recorded default_vesting). " +
      "Required unless the terms are passed: nothing is defaulted.",
  },
};

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** Write tools that always draft, whatever the token's mode: their description says so. */
const DRAFT_ONLY_TOOLS = new Set(["import_grant", "import_cap_table", "attach_document"]);
export const WRITE_MODE_NOTE =
  "In approval mode (default) this creates a draft for an admin to apply; in live mode it applies immediately.";

const TOOL_DEFS: ToolDef[] = [
  {
    name: "get_cap_table",
    title: "Get cap table",
    scope: "read",
    description:
      "Full equity picture: company facts in effect (with source), every holder with their grants and vesting, pool usage, and data-quality warnings (unverified grants, likely duplicates, pool overrun, strike mismatches). Start here.",
    inputSchema: {
      type: "object",
      properties: { include_cancelled: { type: "boolean", description: "Include cancelled grants (default false)." } },
      additionalProperties: false,
    },
    handler: async (args) => {
      const includeCancelled = args.include_cancelled === true;
      const supabase = db();
      const [facts, profilesRes, allocRes] = await Promise.all([
        getCompanyFacts(companyId()),
        supabase.from("company_members").select("user_id, email, full_name"),
        supabase.from("allocations").select("*").order("grant_date", { ascending: true }),
      ]);
      if (profilesRes.error) throw dbFail(profilesRes.error);
      if (allocRes.error) throw dbFail(allocRes.error);

      // select("*") is typed {} by supabase-js with the hand-written types: cast.
      const rows = allocRes.data as DbAllocation[];
      const byUser = new Map<string, DbAllocation[]>();
      for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);

      const people = profilesRes.data.map((m) => ({ id: m.user_id, email: m.email, full_name: m.full_name }));
      const holders = people
        .filter((p) => byUser.has(p.id))
        .map((p) => {
          const s = summarizeHolder(p, byUser.get(p.id)!, facts);
          return includeCancelled ? s : { ...s, grants: s.grants.filter((g) => !g.cancelledAt) };
        })
        .sort((a, b) => b.total_shares - a.total_shares);

      const active = rows.filter((r) => !r.cancelled_at).map((r) => ({ row: r, api: dbToApi(r) }));
      // Pool and per-grant figures from the same helpers as the admin screen: lapsed shares and a
      // leaver's forfeited unvested shares return to the pool, exercised shares stay used.
      const { registerPoolFigures } = await import("@/lib/register/grants.server");
      const grantPool = poolUsage(rows, facts);
      const pool = withRegister(grantPool, await registerPoolFigures(db()));
      const figures = new Map(active.map((g) => [g.api.id, grantFigures(g.row, facts)]));
      const held = (g: { api: ApiAllocation }) => figures.get(g.api.id)?.held ?? 0;
      const signed = active.filter((g) => g.api.status === "signed").reduce((s, g) => s + held(g), 0);
      const pendingExercise = active.reduce((s, g) => s + g.api.pendingExerciseShares, 0);
      const pendingExerciseAmountTotal =
        Math.round(active.reduce((s, g) => s + g.api.pendingExerciseAmount, 0) * 100) / 100;
      const byType = Object.fromEntries(
        EQUITY_TYPES.map((t) => [t, active.filter((g) => g.api.equityType === t).reduce((s, g) => s + held(g), 0)])
      );

      const warnings: string[] = [];
      const missingWarning = missingFactsWarning(facts);
      if (missingWarning) warnings.push(missingWarning);
      for (const [key, p] of Object.entries(facts.provenance)) {
        if (!p.sourceDocument) warnings.push(`Company fact '${key}' has no source document (legacy import).`);
      }
      const unverified = active.filter((g) => !g.api.verifiedAt);
      if (unverified.length)
        warnings.push(`${unverified.length} active grant(s) never verified against a signed document: ${unverified.map((g) => g.api.id).join(", ")}`);
      const noVesting = active.filter((g) => !figures.get(g.api.id)?.vesting_recorded);
      if (noVesting.length)
        warnings.push(
          `${noVesting.length} grant(s) have no vesting recorded (no terms of their own and no recorded company default): set it with update_grant (cliff_months, vesting_months, vesting_yearly_pct) or record default_vesting. No vested figure is shown for them: ${noVesting.map((g) => g.api.id).join(", ")}`
        );

      const dupes = new Map<string, string[]>();
      for (const g of active) {
        const k = duplicateKey(g.api, g.row.user_id);
        dupes.set(k, [...(dupes.get(k) ?? []), g.api.id]);
      }
      for (const ids of dupes.values()) {
        if (ids.length > 1) warnings.push(`Possible duplicate grants (same holder, type and share count): ${ids.join(", ")}`);
      }
      warnings.push(...pool.warnings);
      for (const g of strikeTiersRecorded(facts) ? active : []) {
        const expected = getStrikePrice(parseDateOnly(g.api.grantDate), facts.strikeTiers).price;
        if (Math.abs(expected - g.api.strikePrice) > 0.005)
          warnings.push(
            `Grant ${g.api.id}: strike ${g.api.strikePrice} differs from the tier for grant_date ${g.api.grantDate} (${expected}). Check the document; legacy rows store the vesting date in grant_date.`
          );
      }
      const orphan = rows.filter((r) => !people.some((p) => p.id === r.user_id));
      if (orphan.length) warnings.push(`${orphan.length} grant(s) belong to no profile.`);
      for (const h of holders) {
        for (const g of h.grants) {
          if (g.cancelledAt || g.pendingExerciseShares <= 0 || g.vestedShares === null) continue;
          if (g.pendingExerciseShares > g.vestedShares)
            warnings.push(
              `Grant ${g.id}: ${g.pendingExerciseShares} shares are pending exercise but only ${g.vestedShares} are vested.`
            );
        }
      }

      return {
        as_of: toDateOnly(new Date()),
        company_facts: factsForAgent(facts),
        totals: {
          /** Shares on the letters of active grants, before lapses and forfeits. */
          granted_shares: pool.granted,
          /** Held: granted - lapsed - forfeited (what the pool counts as used). */
          active_granted_shares: grantPool.used,
          signed_shares: signed,
          promised_shares: grantPool.used - signed,
          exercised_shares: pool.exercised,
          lapsed_shares: pool.lapsed,
          forfeited_shares: pool.forfeited,
          pending_exercise_shares: pendingExercise,
          pending_exercise_amount: pendingExerciseAmountTotal,
          by_type: byType,
          esop_pool_shares: pool.poolSize,
          pool_used: pool.used,
          pool_remaining: pool.available,
          pool_used_pct: pool.usedPct === null ? null : Math.round(pool.usedPct * 100) / 100,
          fully_diluted_shares: pool.source === "register" ? pool.fullyDilutedComputed : pool.fullyDilutedEntered,
          fully_diluted_computed: pool.fullyDilutedComputed,
          /** "register": pool and fully diluted come from the share register; "facts": from the entered figures. */
          pool_figures_source: pool.source,
          grants_without_vesting: noVesting.length,
          holders: holders.length,
        },
        holders,
        warnings,
      };
    },
  },
  {
    name: "get_holder",
    title: "Get one holder",
    scope: "read",
    description: "One holder by email: profile, every grant (including cancelled), vesting per grant, next vesting date.",
    inputSchema: {
      type: "object",
      properties: { email: { type: "string" } },
      required: ["email"],
      additionalProperties: false,
    },
    handler: async (args) => {
      const holder = await requireHolder(emailArg(args));
      const [facts, res] = await Promise.all([
        getCompanyFacts(companyId()),
        db().from("allocations").select("*").eq("user_id", holder.id).order("grant_date"),
      ]);
      if (res.error) throw dbFail(res.error);
      return summarizeHolder(holder, res.data as DbAllocation[], facts);
    },
  },
  {
    name: "list_holders",
    title: "List holders",
    scope: "read",
    description:
      "Every profile (people who can log in or hold equity) with their share counts: active_shares is held today (granted minus lapsed minus a leaver's forfeited unvested shares), the same figure as get_holder total_shares. vested_shares is null when a grant's vesting is not recorded.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    handler: async () => {
      const supabase = db();
      const [p, a, facts] = await Promise.all([
        supabase.from("company_members").select("user_id, email, full_name, role").order("email"),
        supabase.from("allocations").select("*").is("cancelled_at", null),
        getCompanyFacts(companyId()),
      ]);
      if (p.error) throw dbFail(p.error);
      if (a.error) throw dbFail(a.error);
      const rows = (a.data ?? []) as DbAllocation[];
      // Same figures as get_holder (lib/agent/holder-figures.ts): a leaver's forfeited shares are not held.
      return p.data.map((h) => {
        const t = holderTotals(rows.filter((x) => x.user_id === h.user_id), facts);
        return {
          email: h.email,
          full_name: h.full_name,
          role: h.role,
          active_grants: t.active_grants,
          active_shares: t.total_shares,
          granted_shares: t.granted_shares,
          vested_shares: t.vested_shares,
          exercised_shares: t.exercised_shares,
          lapsed_shares: t.lapsed_shares,
          forfeited_shares: t.forfeited_shares,
          remaining_shares: t.remaining_shares,
          grants_without_vesting: t.grants_without_vesting,
          vesting: t.vesting_note,
        };
      });
    },
  },
  {
    name: "get_company_facts",
    title: "Get company facts",
    scope: "read",
    description:
      "Company facts in effect today (share price, 409A FMV, valuation, fully diluted shares, ESOP pool, default vesting, strike tiers, funding rounds, projection scenarios), with provenance. include_history returns every row ever written.",
    inputSchema: {
      type: "object",
      properties: { include_history: { type: "boolean" } },
      additionalProperties: false,
    },
    handler: async (args) => {
      // default_vesting says "not recorded" unless the company recorded one: the code fallback is
      // never presented as the company's vesting.
      const facts = factsForAgent(await getCompanyFacts(companyId()));
      if (args.include_history !== true) return facts;
      const { data, error } = await db().from("company_facts").select("*").order("key").order("effective_date", { ascending: false });
      if (error) throw dbFail(error);
      return { current: facts, history: data };
    },
  },
  {
    name: "get_audit_log",
    title: "Get audit log",
    scope: "read",
    description:
      "Change history, newest first. Each entry has kind: \"write\" (a change that was written, with before/after, via, approved_by, document_id) " +
      "or \"draft\" (a change an agent proposed in approval mode, with its status pending / applied / rejected / expired / failed, who proposed it, via which client, and who decided). " +
      "Agent token events (created, revoked, mode changed) are writes on entity agent_tokens. " +
      "Filter by entity_id (grant, fact or document id) or actor. include_drafts: false returns writes only.",
    inputSchema: {
      type: "object",
      properties: {
        entity_id: { type: "string" },
        actor: { type: "string", description: "e.g. agent:legal-bot or admin:someone@company.com. Matches the writer, or the proposer / decider of a draft." },
        include_drafts: { type: "boolean", description: "Include proposed changes (default true)." },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const limit = Math.min(numArg(args, "limit", { integer: true, min: 1 }) ?? 50, 500);
      const entityId = str(args, "entity_id");
      const actor = str(args, "actor");
      const includeDrafts = args.include_drafts !== false;
      let q = db().from("equity_audit_log").select("*").order("id", { ascending: false }).limit(limit);
      if (entityId) q = q.eq("entity_id", entityId);
      if (actor) q = q.eq("actor", actor);
      const { data, error } = await q;
      if (error) throw dbFail(error);
      const writes = (data ?? []).map((r) => ({ kind: "write" as const, ...r }));
      if (!includeDrafts) return writes;

      let dq = db()
        .from("pending_changes")
        .select("id, tool, summary, status, target_entity, target_id, proposed_by, proposed_via, created_at, decided_by, decided_at, decision_note, source_document, document_id, reason")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (entityId) dq = dq.eq("target_id", entityId);
      const { data: drafts, error: dErr } = await dq;
      if (dErr) throw dbFail(dErr);
      const draftEntries = (drafts ?? [])
        .filter((c) => !actor || c.proposed_by === actor || c.decided_by === actor)
        .map(draftAuditEntry);
      return mergeAuditEntries(writes, draftEntries, limit);
    },
  },

  {
    name: "search_documents",
    title: "Search documents",
    scope: "read",
    description:
      "Find documents in the store by text (title, file name), folder, grant, holder or shareholder account. Returns metadata, newest first. " +
      "account_number (register account) finds the documents linked to that account, the account's own document and its register evidence. " +
      "Filters combine (a document must match all of them). Superseded versions are excluded unless include_superseded; archived documents are excluded unless include_archived.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        folder: { type: "string", enum: [...DOCUMENT_FOLDERS] },
        grant_id: { type: "string" },
        holder_email: { type: "string" },
        account_number: { type: "integer", minimum: 1, description: "Shareholder account number in the register." },
        include_superseded: { type: "boolean" },
        include_archived: { type: "boolean", description: "Include documents an owner archived (default false)." },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const supabase = db();
      let ids: string[] | null = null;
      const accountNumber = numArg(args, "account_number", { integer: true, min: 1 });
      if (has(args, "grant_id") || has(args, "holder_email")) {
        let lq = supabase.from("document_links").select("document_id").is("removed_at", null);
        if (has(args, "grant_id")) lq = lq.eq("allocation_id", uuidArg(args, "grant_id"));
        if (has(args, "holder_email")) {
          const h = await requireHolder(emailArg(args, "holder_email"));
          const { data: grants } = await supabase.from("allocations").select("id").eq("user_id", h.id);
          const grantIds = (grants ?? []).map((g) => g.id);
          lq = lq.or([`profile_id.eq.${h.id}`, ...grantIds.map((g) => `allocation_id.eq.${g}`)].join(","));
        }
        const { data, error } = await lq;
        if (error) throw dbFail(error);
        ids = [...new Set((data ?? []).map((l) => l.document_id))];
        if (ids.length === 0) return [];
      }
      if (accountNumber !== undefined) {
        const account = await requireAccount(accountNumber);
        const [{ data: links, error: lErr }, { data: own, error: oErr }, { data: evidence, error: eErr }] = await Promise.all([
          supabase.from("document_links").select("document_id").eq("shareholder_account_id", account.id).is("removed_at", null),
          supabase.from("shareholder_accounts").select("document_id").eq("id", account.id).maybeSingle(),
          supabase.from("register_evidence").select("document_id").eq("entity", "account").eq("entity_id", account.id).is("removed_at", null),
        ]);
        if (lErr || oErr || eErr) throw dbFail((lErr ?? oErr ?? eErr)!);
        const forAccount = new Set([...(links ?? []), ...(evidence ?? [])].map((l) => l.document_id));
        if (own?.document_id) forAccount.add(own.document_id);
        ids = ids ? ids.filter((id) => forAccount.has(id)) : [...forAccount];
        if (ids.length === 0) return [];
      }
      const limit = Math.min(numArg(args, "limit", { integer: true, min: 1 }) ?? 50, 200);
      const text = str(args, "query");
      // The text never goes into a database filter: it is matched here, on the company's latest
      // documents. No PostgREST filter syntax to escape, and nothing for an upstream firewall to
      // mistake for an attack (`' OR 1=1 --` is just text that matches no title).
      let q = supabase.from("documents").select("*").order("created_at", { ascending: false });
      q = q.limit(text ? SEARCH_SCAN_LIMIT : limit);
      if (ids) q = q.in("id", ids);
      const folder = str(args, "folder");
      if (folder) {
        if (!isFolder(folder)) throw new ToolError(`folder must be one of ${DOCUMENT_FOLDERS.join(", ")}`);
        q = q.eq("folder", folder);
      }
      if (args.include_superseded !== true) q = q.is("superseded_at", null);
      if (args.include_archived !== true) q = q.is("archived_at", null);
      const { data, error } = await q;
      if (error) throw dbFail(error);
      const docs = data as DbDocument[];
      return (text ? docs.filter((d) => matchesDocumentText(d, text)) : docs).slice(0, limit).map(describeDocument);
    },
  },
  {
    name: "get_document",
    title: "Get a document",
    scope: "read",
    description:
      "One document: metadata, what it is linked to, its version history, and a download URL valid for 2 minutes.",
    inputSchema: {
      type: "object",
      properties: { document_id: { type: "string" } },
      required: ["document_id"],
      additionalProperties: false,
    },
    handler: async (args) => {
      const id = uuidArg(args, "document_id");
      const supabase = db();
      const { data: doc, error } = await supabase.from("documents").select("*").eq("id", id).maybeSingle();
      if (error) throw dbFail(error);
      if (!doc) throw new ToolError(`Document ${id} not found`, "not_found");
      const [{ data: links }, { data: newer }] = await Promise.all([
        supabase.from("document_links").select("allocation_id, profile_id, company_fact_id, shareholder_account_id, created_by, created_at").eq("document_id", id).is("removed_at", null),
        supabase.from("documents").select("id, created_at").eq("replaces_id", id).maybeSingle(),
      ]);
      return {
        ...describeDocument(doc as DbDocument),
        links: links ?? [],
        replaced_by: newer?.id ?? null,
        download_url: await agentDownloadUrl(db(), doc),
        download_url_expires_in_seconds: 120,
      };
    },
  },

  // --------------------------- approval inbox ------------------------------
  {
    name: "list_pending_changes",
    title: "List proposed changes",
    scope: "read",
    description:
      "Changes this server is holding for admin approval (status pending), or the decided ones (status history: applied, rejected, expired, failed) with the admin's note.",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: ["pending", "history"] } },
      additionalProperties: false,
    },
    handler: async (args) => {
      const { listChanges } = await import("./approvals");
      const status = str(args, "status") === "history" ? "history" : "pending";
      return (await listChanges(companyId(), status, 100)).map(describeChange);
    },
  },
  {
    name: "get_change",
    title: "Get a proposed change",
    scope: "read",
    description: "One proposed change with its before/after preview and, once decided, its status, the admin's note and the result.",
    inputSchema: {
      type: "object",
      properties: { change_id: { type: "string" } },
      required: ["change_id"],
      additionalProperties: false,
    },
    handler: async (args) => {
      const id = uuidArg(args, "change_id");
      const { data, error } = await db().from("pending_changes").select("*").eq("id", id).maybeSingle();
      if (error) throw dbFail(error);
      if (!data) throw new ToolError(`Change ${id} not found`, "not_found");
      return { ...describeChange(data), args: data.args, preview: data.preview, result: data.result };
    },
  },

  // ------------------------------- writes ---------------------------------
  {
    name: "upsert_holder",
    title: "Create or rename a holder",
    scope: "write",
    description:
      "Add a holder to this company (no email is sent; they can sign in with a magic link) or update their full name as this company records it. Never changes roles. Needed before create_grant for someone new.",
    inputSchema: {
      type: "object",
      properties: { email: { type: "string" }, full_name: { type: "string" }, ...PROVENANCE_PROPS },
      required: ["email", "full_name", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const email = emailArg(args);
      const fullName = nameArg(args, "full_name");
      const reason = str(args, "reason", true);
      const hasProvenance = has(args, "source_document") || has(args, "document_id");
      const prov = hasProvenance ? await provenanceArgs(args, ctx) : null;
      const attribution = {
        ...attr(ctx),
        change_reason: reason,
        source_document: prov?.source_document ?? null,
        document_id: prov?.document_id ?? null,
      };
      const existing = await findHolder(email);
      if (existing) {
        if (existing.full_name === fullName) return { created: false, holder: existing };
        stage(ctx, {
          summary: `Rename holder ${email}: "${existing.full_name ?? ""}" to "${fullName}"`,
          entity: "company_members",
          entityId: existing.membership_id,
          before: { full_name: existing.full_name },
          after: { full_name: fullName },
          targetVersion: existing.updated_at,
        });
        const { data, error } = await db()
          .from("company_members")
          .update({ full_name: fullName, ...attribution })
          .eq("user_id", existing.id)
          .select()
          .single();
        if (error) throw dbFail(error);
        await linkDocument(attribution.document_id, { profile_id: existing.id }, ctx);
        return { created: false, updated: true, holder: toHolder(data as DbMember) };
      }

      stage(ctx, {
        summary: `Add holder ${fullName} <${email}> (no email is sent)`,
        entity: "company_members",
        entityId: null,
        before: null,
        after: { email, full_name: fullName, role: "holder" },
        targetVersion: null,
      });
      const holder = await addHolder(email, fullName, attribution, ctx);
      return { created: true, holder };
    },
  },
  {
    name: "change_holder_email",
    title: "Change a holder's email",
    scope: "write",
    description:
      "Move a holder to a new email address: their login and their record in this company change together and every grant stays attached. Refused when the person also belongs to another company (they change it themselves). Audited.",
    inputSchema: {
      type: "object",
      properties: { email: { type: "string", description: "Current email." }, new_email: { type: "string" }, ...PROVENANCE_PROPS },
      required: ["email", "new_email", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const holder = await requireHolder(emailArg(args));
      const newEmail = emailArg(args, "new_email");
      const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
      if (newEmail.toLowerCase() === holder.email.toLowerCase()) return { changed: false, holder };
      if (await findHolder(newEmail)) throw new ToolError(`${newEmail} already belongs to another holder`, "conflict");

      stage(ctx, {
        summary: `Change ${holder.full_name ?? holder.email}'s email from ${holder.email} to ${newEmail}`,
        entity: "company_members",
        entityId: holder.membership_id,
        before: { email: holder.email },
        after: { email: newEmail },
        targetVersion: holder.updated_at,
      });
      try {
        await changeLoginEmail(holder.id, holder.email, newEmail);
      } catch (e) {
        if (e instanceof AccountError) throw accountFail(e);
        throw e;
      }
      // The login email follows into the membership (trigger); record who changed it and why.
      const { data, error } = await db()
        .from("company_members")
        .update({ email: newEmail, ...attr(ctx), change_reason: reason, source_document, document_id })
        .eq("user_id", holder.id)
        .select()
        .single();
      if (error) throw dbFail(error, "update the holder");
      await linkDocument(document_id, { profile_id: holder.id }, ctx);
      return { changed: true, before: { email: holder.email }, holder: toHolder(data as DbMember) };
    },
  },
  {
    name: "create_grant",
    title: "Record a grant",
    scope: "write",
    description:
      "Record a grant from a signed (or promised) document. Once applied it shows on the holder's dashboard. Rejected if the holder already has an active grant with the same type and share count unless allow_duplicate is true.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string" },
        ...GRANT_FIELDS,
        ...NEW_GRANT_VESTING,
        allow_duplicate: { type: "boolean" },
        ...PROVENANCE_PROPS,
      },
      required: ["email", "shares", "equity_type", "grant_date", "strike_price", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const holder = await requireHolder(emailArg(args));
      const { row, warnings, label, facts } = await grantFromArgs(args, ctx);
      if (args.allow_duplicate !== true) await rejectDuplicate(holder.id, row.equity_type, row.shares);
      const checks = await newGrantChecks(holder.id, row.shares, facts);
      warnings.push(...checks.warnings);
      stage(ctx, {
        summary: `Grant ${label} to ${holder.full_name ?? holder.email}${departureNote(checks.departure)}`,
        entity: "allocations",
        entityId: null,
        before: null,
        after: { ...row, user_id: holder.id },
        targetVersion: null,
        warnings,
      });
      const { data, error } = await db().from("allocations").insert({ ...row, user_id: holder.id }).select().single();
      if (error) throw dbFail(error);
      await linkDocument(row.document_id, { allocation_id: (data as DbAllocation).id }, ctx);
      return { grant: dbToApi(data as DbAllocation), warnings };
    },
  },
  {
    name: "import_grant",
    title: "Import one grant (holder + grant)",
    scope: "write",
    description:
      "One row of a cap-table import: adds the holder to this company if needed, then records the grant. ALWAYS drafted for an admin's approval, whatever the token's mode. Prefer import_cap_table for a whole file.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string" },
        full_name: { type: "string" },
        ...GRANT_FIELDS,
        ...NEW_GRANT_VESTING,
        allow_duplicate: { type: "boolean" },
        ...PROVENANCE_PROPS,
      },
      required: ["email", "full_name", "shares", "equity_type", "grant_date", "strike_price", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const email = emailArg(args);
      const fullName = nameArg(args, "full_name");
      const { row, warnings, label, facts } = await grantFromArgs(args, ctx);
      const existing = await findHolder(email);
      if (existing) await rejectSameFileDuplicate(existing.id, row);
      if (existing && args.allow_duplicate !== true) await rejectDuplicate(existing.id, row.equity_type, row.shares);
      const checks = await newGrantChecks(existing?.id ?? null, row.shares, facts);
      warnings.push(...checks.warnings);
      stage(ctx, {
        summary: `${existing ? "" : `Add holder ${fullName} <${email}>, then grant`}${existing ? "Grant" : ""} ${label} to ${existing?.full_name ?? fullName}${departureNote(checks.departure)}`,
        entity: "allocations",
        entityId: null,
        before: null,
        after: { holder: { email, full_name: fullName, new: !existing }, grant: row },
        // Creates rows only: no existing row to go stale.
        targetVersion: null,
        warnings,
      });
      const holder =
        existing ??
        (await addHolder(
          email,
          fullName,
          { ...attr(ctx), change_reason: row.change_reason, source_document: row.source_document, document_id: row.document_id },
          ctx,
          false
        ));
      if (!existing && args.allow_duplicate !== true) await rejectDuplicate(holder.id, row.equity_type, row.shares);
      const { data, error } = await db().from("allocations").insert({ ...row, user_id: holder.id }).select().single();
      if (error) throw dbFail(error);
      await linkDocument(row.document_id, { allocation_id: (data as DbAllocation).id }, ctx);
      return { holder: { email: holder.email, full_name: holder.full_name }, grant: dbToApi(data as DbAllocation), warnings };
    },
  },
  {
    name: "update_grant",
    title: "Correct or amend a grant",
    scope: "write",
    description:
      "Change fields of an existing grant (correction or amendment). Pass only the fields that change; null clears an optional field. The previous values are kept in the audit log.",
    inputSchema: {
      type: "object",
      properties: {
        grant_id: { type: "string" },
        changes: {
          type: "object",
          description: "Only the fields that change. Fields already at the requested value are ignored; if nothing changes the call fails with \"No change\".",
          properties: {
            ...GRANT_FIELDS,
            // These accept null (clear the field / back to the company default), as the handler does.
            signature_date: { ...GRANT_FIELDS.signature_date, type: ["string", "null"], description: "Date the holder signed. null clears." },
            grant_reference: { ...GRANT_FIELDS.grant_reference, type: ["string", "null"], description: "Tranche / plan name. null clears." },
            cliff_months: { ...GRANT_FIELDS.cliff_months, type: ["integer", "null"], description: "Per-grant cliff. null = company default." },
            vesting_months: { ...GRANT_FIELDS.vesting_months, type: ["integer", "null"], description: "Per-grant vesting length (0 to 120; 0 = no vesting). null = company default." },
            vesting_yearly_pct: { ...GRANT_FIELDS.vesting_yearly_pct, type: ["array", "null"], description: "Per-year vesting %; [] = linear; null = company default." },
            termination_date: { ...DATE, type: ["string", "null"], description: "Vesting stops at this date. null clears." },
          },
          additionalProperties: false,
        },
        ...PROVENANCE_PROPS,
      },
      required: ["grant_id", "changes", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const id = uuidArg(args, "grant_id");
      const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
      const changes = args.changes;
      if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new ToolError("changes must be an object");
      const c = changes as Args;
      const current = await getGrant(id);
      if (current.cancelled_at) throw new ToolError("Grant is cancelled. Create a new grant instead.", "conflict");

      const patch: DbAllocationUpdate = {};
      if (has(c, "shares")) patch.shares = sharesArg(c, "shares", { required: true });
      if (has(c, "equity_type")) patch.equity_type = equityTypeArg(c, "equity_type", true);
      if (has(c, "grant_date")) patch.grant_date = dateArg(c, "grant_date", true);
      if (has(c, "vesting_start_date")) patch.vesting_start_date = dateArg(c, "vesting_start_date", true);
      if (has(c, "signature_date")) patch.signature_date = c.signature_date === null ? null : dateArg(c, "signature_date", true);
      if (has(c, "strike_price")) patch.strike_price = strikeArg(c);
      if (has(c, "subscription_price")) patch.subscription_price = priceArg(c, "subscription_price", { required: true, allowZero: true });
      if (has(c, "status")) {
        const s = str(c, "status", true);
        if (s !== "signed" && s !== "promised") throw new ToolError("status must be signed or promised");
        patch.status = s;
      }
      if (has(c, "grant_reference")) patch.grant_reference = c.grant_reference === null ? null : normalizeName(str(c, "grant_reference", true)) || null;
      if (has(c, "termination_date")) patch.termination_date = c.termination_date === null ? null : dateArg(c, "termination_date", true);
      for (const [argKey, col] of [
        ["cliff_months", "cliff_months"],
        ["vesting_months", "vesting_months"],
      ] as const) {
        if (has(c, argKey))
          patch[col] = c[argKey] === null ? null : numArg(c, argKey, { required: true, integer: true, min: 0, max: MAX_VESTING_MONTHS });
      }
      if (has(c, "vesting_yearly_pct") && Array.isArray(c.vesting_yearly_pct)) {
        const bounds = checkVestingBounds({ yearlyPercentages: c.vesting_yearly_pct as number[] });
        if (bounds) throw new ToolError(`vesting terms: ${bounds}`);
      }
      if (has(c, "vesting_yearly_pct")) patch.vesting_yearly_pct = c.vesting_yearly_pct === null ? null : vestingTermsFromArgs(c).yearlyPercentages;

      if (Object.keys(patch).length === 0) throw new ToolError("changes is empty");
      // Fields already at the requested value are not changes. Nothing left: refuse, no draft.
      const unchanged = unchangedFields(current as unknown as Record<string, unknown>, patch as Record<string, unknown>);
      for (const k of unchanged) delete (patch as Record<string, unknown>)[k];
      if (Object.keys(patch).length === 0)
        throw new ToolError(
          `No change: ${unchanged.map((k) => `${k} is already ${formatFieldValue(current[k as keyof DbAllocation])}`).join("; ")}.`,
          "invalid_input"
        );

      const facts = await getCompanyFacts(companyId());
      // A new vesting length can leave the kept yearly percentages the wrong size (QA: 48 -> 24
      // months with [10,20,30,40]). Unless the caller set them, drop them for the company default,
      // or linear when the default does not fit either. The preview shows the change.
      if (has(c, "vesting_months") && !has(c, "vesting_yearly_pct")) {
        const fix = yearlyPctForNewLength(current, patch, facts.defaultVesting);
        if (fix !== undefined) patch.vesting_yearly_pct = fix;
      }
      const merged = { ...current, ...patch } as DbAllocation;
      const settled =
        (current.exercised_shares ?? 0) + (current.lapsed_shares ?? 0) + (current.pending_exercise_shares ?? 0);
      if (merged.shares < settled)
        throw new ToolError(
          `shares (${merged.shares}) cannot be below exercised + lapsed + pending exercise (${settled}). Fix them with record_exercise or set_pending_exercise first.`
        );
      const termsError = validateVestingTerms(
        resolveTerms(
          {
            cliffMonths: merged.cliff_months ?? undefined,
            totalMonths: merged.vesting_months ?? undefined,
            yearlyPercentages: merged.vesting_yearly_pct?.map(Number) ?? undefined,
          },
          facts.defaultVesting
        )
      );
      if (termsError) throw new ToolError(`vesting terms: ${termsError}`);

      const changed = Object.keys(patch) as (keyof DbAllocationUpdate)[];
      stage(ctx, {
        summary: `Update ${await grantLabel(current)}: ${changed.join(", ")}`,
        entity: "allocations",
        entityId: id,
        before: Object.fromEntries(changed.map((k) => [k, current[k as keyof DbAllocation]])),
        after: patch,
        targetVersion: current.updated_at,
      });

      const { data, error } = await db()
        .from("allocations")
        .update({
          ...patch,
          source_document,
          document_id,
          change_reason: reason,
          verified_at: merged.status === "signed" ? new Date().toISOString() : null,
          ...attr(ctx),
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();
      if (error) throw dbFail(error);
      await linkDocument(document_id, { allocation_id: id }, ctx);
      return { before: dbToApi(current), after: dbToApi(data as DbAllocation) };
    },
  },
  {
    name: "cancel_grant",
    title: "Cancel a grant",
    scope: "write",
    destructive: true,
    description:
      "Cancel a grant (never deleted: it disappears from every total and dashboard but stays in history). Use for duplicates, grants that were never signed, or forfeitures.",
    inputSchema: {
      type: "object",
      properties: {
        grant_id: { type: "string" },
        cancelled_at: { ...DATE, description: "Effective date. Defaults to today." },
        ...PROVENANCE_PROPS,
      },
      required: ["grant_id", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const id = uuidArg(args, "grant_id");
      const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
      const cancelled_at = dateArg(args, "cancelled_at") ?? toDateOnly(new Date());
      const current = await getGrant(id);
      if (current.cancelled_at) return { already_cancelled: true, grant: dbToApi(current) };
      stage(ctx, {
        summary: `Cancel ${await grantLabel(current)}, effective ${cancelled_at}`,
        entity: "allocations",
        entityId: id,
        before: { cancelled_at: null },
        after: { cancelled_at },
        targetVersion: current.updated_at,
      });
      const { data, error } = await db()
        .from("allocations")
        .update({
          cancelled_at,
          source_document,
          document_id,
          change_reason: reason,
          ...attr(ctx),
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();
      if (error) throw dbFail(error);
      await linkDocument(document_id, { allocation_id: id }, ctx);
      return { grant: dbToApi(data as DbAllocation) };
    },
  },
  {
    name: "set_termination",
    title: "Set a holder's departure date",
    scope: "write",
    description:
      "Record that a holder left: vesting stops at termination_date on all their active grants and unvested shares are forfeited. Pass null to clear.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string" },
        termination_date: { ...DATE, type: ["string", "null"] },
        ...PROVENANCE_PROPS,
      },
      required: ["email", "termination_date", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const holder = await requireHolder(emailArg(args));
      const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
      if (!has(args, "termination_date")) throw new ToolError("termination_date is required (date or null)");
      const termination_date = args.termination_date === null ? null : dateArg(args, "termination_date", true);
      const { data: grants, error: readError } = await db()
        .from("allocations")
        .select("*")
        .eq("user_id", holder.id)
        .is("cancelled_at", null);
      if (readError) throw dbFail(readError);
      const rows = grants as DbAllocation[];
      stage(ctx, {
        summary: termination_date
          ? `${holder.full_name ?? holder.email} leaves on ${termination_date}: vesting stops on ${rows.length} active grant(s)`
          : `Clear ${holder.full_name ?? holder.email}'s departure date on ${rows.length} active grant(s)`,
        entity: "allocations",
        entityId: null,
        before: rows.map((r) => ({ id: r.id, termination_date: r.termination_date })),
        after: rows.map((r) => ({ id: r.id, termination_date })),
        targetVersion: rows.map((r) => `${r.id}@${r.updated_at}`).sort().join(","),
      });
      // One update per grant: encrypted columns (source_document, change_reason) are bound to their row.
      const data: DbAllocation[] = [];
      for (const g of rows) {
        const { data: updated, error } = await db()
          .from("allocations")
          .update({
            termination_date,
            source_document,
            document_id,
            change_reason: reason,
            ...attr(ctx),
            updated_at: new Date().toISOString(),
          })
          .eq("id", g.id)
          .eq("user_id", holder.id)
          .is("cancelled_at", null)
          .select();
        if (error) throw dbFail(error);
        data.push(...((updated ?? []) as DbAllocation[]));
      }
      for (const r of data) await linkDocument(document_id, { allocation_id: r.id }, ctx);
      return { updated_grants: data.length, grants: (data as DbAllocation[]).map(dbToApi) };
    },
  },
  {
    name: "record_exercise",
    title: "Record an exercise or a lapse",
    scope: "write",
    description:
      "Record that shares of a grant were exercised and/or lapsed. Values are TOTALS for the grant, not increments: calling again with the same values changes nothing. " +
      "Exercised shares stay in the holder's total and count as owned. Lapsed shares (exercise window expired, forfeited) leave the holder's total and return to the pool. " +
      "exercised_shares + lapsed_shares can never exceed the grant's shares. Example: 200 BSPCE, 40 exercised and the other 160 lapsed -> exercised_shares 40, lapsed_shares 160. " +
      "Recording an exercise (exercised_shares > 0) clears a pending exercise on the same grant. A lapse-only update leaves the pending exercise in place when it still fits.",
    inputSchema: {
      type: "object",
      properties: {
        grant_id: { type: "string" },
        exercised_shares: { type: "integer", minimum: 0, description: "Total shares exercised on this grant." },
        exercise_date: { ...DATE, description: "Date of the exercise. Required when exercised_shares > 0." },
        exercise_price: { type: "number", minimum: 0, description: "Price per share actually paid. Defaults to the grant's strike." },
        lapsed_shares: { type: "integer", minimum: 0, description: "Total shares that lapsed and can no longer be exercised." },
        lapsed_date: { ...DATE, description: "Date they lapsed (end of the exercise window). Required when lapsed_shares > 0." },
        ...PROVENANCE_PROPS,
      },
      required: ["grant_id", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const id = uuidArg(args, "grant_id");
      const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
      if (!has(args, "exercised_shares") && !has(args, "lapsed_shares"))
        throw new ToolError("Pass exercised_shares and/or lapsed_shares");
      const current = await getGrant(id);
      if (current.cancelled_at) throw new ToolError("Grant is cancelled.", "conflict");

      const exercised = has(args, "exercised_shares")
        ? sharesArg(args, "exercised_shares", { required: true, min: 0 })!
        : current.exercised_shares ?? 0;
      const lapsed = has(args, "lapsed_shares")
        ? sharesArg(args, "lapsed_shares", { required: true, min: 0 })!
        : current.lapsed_shares ?? 0;
      if (exercised + lapsed > current.shares)
        throw new ToolError(
          `exercised_shares (${exercised}) + lapsed_shares (${lapsed}) exceeds the grant's ${current.shares} shares`
        );
      const exercise_date = exercised > 0 ? dateArg(args, "exercise_date") ?? current.exercise_date : null;
      if (exercised > 0 && !exercise_date) throw new ToolError("exercise_date is required when exercised_shares > 0");
      const lapsed_date = lapsed > 0 ? dateArg(args, "lapsed_date") ?? current.lapsed_date : null;
      if (lapsed > 0 && !lapsed_date) throw new ToolError("lapsed_date is required when lapsed_shares > 0");
      const exercise_price =
        exercised > 0
          ? priceArg(args, "exercise_price", { allowZero: true }) ?? (current.exercise_price != null ? Number(current.exercise_price) : Number(current.strike_price))
          : null;

      const pendingResult = pendingAfterRecordedExercise(pendingPosition(current), { exercisedShares: exercised, lapsedShares: lapsed });
      if (pendingResult.error) throw new ToolError(pendingResult.error);
      const pendingCols = pendingExerciseColumns(pendingResult.state);

      // Exercising more than was vested at that date is unusual (early exercise): allowed, but flagged.
      const warnings: string[] = [];
      if (exercised > 0 && exercise_date) {
        const vestedThen = vestedOn(current, await getCompanyFacts(companyId()), parseDateOnly(exercise_date));
        if (vestedThen === null) warnings.push(VESTING_UNKNOWN_FOR_EXERCISE);
        else if (exercised > vestedThen)
          warnings.push(`${exercised} exercised but only ${vestedThen} were vested on ${exercise_date}. Check the document (early exercise?).`);
      }

      const clearedPending = (current.pending_exercise_shares ?? 0) > 0 && pendingResult.state.pendingExerciseShares === 0;
      const after = {
        exercised_shares: exercised,
        exercise_date,
        exercise_price,
        lapsed_shares: lapsed,
        lapsed_date,
        ...pendingCols,
      };
      stage(ctx, {
        summary: `${await grantLabel(current)}: ${exercised.toLocaleString("en-US")} exercised, ${lapsed.toLocaleString("en-US")} lapsed${clearedPending ? "; pending exercise cleared" : ""}`,
        entity: "allocations",
        entityId: id,
        before: {
          exercised_shares: current.exercised_shares,
          exercise_date: current.exercise_date,
          exercise_price: current.exercise_price,
          lapsed_shares: current.lapsed_shares,
          lapsed_date: current.lapsed_date,
          ...pendingExerciseColumns(pendingPosition(current)),
        },
        after,
        targetVersion: current.updated_at,
        warnings,
      });
      const { data, error } = await db()
        .from("allocations")
        .update({
          ...after,
          source_document,
          document_id,
          change_reason: reason,
          ...attr(ctx),
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();
      if (error) throw dbFail(error);
      await linkDocument(document_id, { allocation_id: id }, ctx);
      return { before: dbToApi(current), after: dbToApi(data as DbAllocation), warnings };
    },
  },
  {
    name: "set_pending_exercise",
    title: "Mark shares pending exercise",
    scope: "write",
    description:
      "Record that a holder has committed to exercise some shares of a grant while the proof (signed subscription form, strike payment) is not on file yet. " +
      "pending_shares is the TOTAL still pending, not an increment; pass 0 to clear the commitment (date and note clear with it). " +
      "Pending shares stay outstanding: they are not exercised, not lapsed, and vesting totals do not change. " +
      "They cannot exceed the shares still outstanding (granted minus exercised minus lapsed). " +
      "expected_date and note are optional, and only allowed while pending_shares > 0. Omit either one to keep its current value. " +
      "Recording the exercise later with record_exercise (exercised_shares > 0) clears this state. " +
      "Example: 200 BSPCE, 80 committed and not yet proved -> pending_shares 80.",
    inputSchema: {
      type: "object",
      properties: {
        grant_id: { type: "string" },
        pending_shares: {
          type: "integer",
          minimum: 0,
          description: "Total shares committed to exercise and still waiting on proof. 0 clears the pending exercise.",
        },
        expected_date: {
          ...DATE,
          type: ["string", "null"],
          description: "Expected or declared exercise date. Optional. null clears it. Omit to keep the current date.",
        },
        note: {
          type: ["string", "null"],
          description: "What was promised and what proof is still missing, up to 500 characters. null clears it. Omit to keep the current note.",
        },
        ...PROVENANCE_PROPS,
      },
      required: ["grant_id", "pending_shares", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const id = uuidArg(args, "grant_id");
      const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
      if (!has(args, "pending_shares")) throw new ToolError("pending_shares is required");
      const pendingShares = sharesArg(args, "pending_shares", { required: true, min: 0 })!;
      const current = await getGrant(id);
      if (current.cancelled_at) throw new ToolError("Grant is cancelled.", "conflict");

      const position = pendingPosition(current);
      let expectedDate: string | null | undefined;
      if (!has(args, "expected_date")) expectedDate = undefined;
      else if (args.expected_date === null) expectedDate = null;
      else expectedDate = dateArg(args, "expected_date", true);
      let note: string | null | undefined;
      if (!has(args, "note")) note = undefined;
      else if (args.note === null) note = null;
      else note = str(args, "note", true);

      const merged = mergePendingExerciseInput(position, { pendingShares, expectedDate, note });
      const resolved = resolvePendingExercise(position, {
        pendingShares,
        expectedDate: merged.expectedDate,
        note: merged.note,
      });
      if (resolved.error) throw new ToolError(resolved.error);

      const before = pendingExerciseColumns(position);
      const after = pendingExerciseColumns(resolved.state);
      if (
        before.pending_exercise_shares === after.pending_exercise_shares &&
        before.pending_exercise_date === after.pending_exercise_date &&
        before.pending_exercise_note === after.pending_exercise_note
      ) {
        return { unchanged: true, grant: dbToApi(current) };
      }

      const warnings: string[] = [];
      if (resolved.state.pendingExerciseShares > 0) {
        const asOf = resolved.state.pendingExerciseDate ? parseDateOnly(resolved.state.pendingExerciseDate) : todayUTC();
        const vestedThen = vestedOn(current, await getCompanyFacts(companyId()), asOf);
        if (vestedThen === null) warnings.push(VESTING_UNKNOWN_FOR_EXERCISE);
        else if (resolved.state.pendingExerciseShares > vestedThen) {
          warnings.push(
            `${resolved.state.pendingExerciseShares} shares are pending exercise but only ${vestedThen} were vested on ${toDateOnly(asOf)}. Check the document.`
          );
        }
      }

      const label = await grantLabel(current);
      const summary =
        after.pending_exercise_shares === 0
          ? `Clear the pending exercise on ${label}`
          : `${label}: ${after.pending_exercise_shares.toLocaleString("en-US")} shares pending exercise (${formatAmount(pendingExerciseAmount(after.pending_exercise_shares, Number(current.strike_price)))} to pay)${after.pending_exercise_date ? `, expected ${after.pending_exercise_date}` : ""}`;
      stage(ctx, {
        summary,
        entity: "allocations",
        entityId: id,
        before,
        after,
        targetVersion: current.updated_at,
        warnings,
      });
      const { data, error } = await db()
        .from("allocations")
        .update({
          ...after,
          source_document,
          document_id,
          change_reason: reason,
          ...attr(ctx),
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();
      if (error) throw dbFail(error);
      await linkDocument(document_id, { allocation_id: id }, ctx);
      return { before: dbToApi(current), after: dbToApi(data as DbAllocation), warnings };
    },
  },
  {
    name: "set_company_fact",
    title: "Set a company fact",
    scope: "write",
    description:
      "Record a company-level fact effective from a date (new round price, 409A FMV, fully diluted share count, ESOP pool size, default vesting, strike tiers, funding rounds, projection scenarios). Facts are append-only: the newest row with effective_date <= today is used, older rows stay as history. Changes every dashboard at once.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", enum: [...COMPANY_FACT_KEYS] },
        value: {
          description:
            "share_price / fmv_per_share / valuation: number (EUR). fully_diluted_shares / esop_pool_shares: integer. default_vesting: {cliffMonths, totalMonths, yearlyPercentages}. strike_tiers: [{beforeDate: 'YYYY-MM-DD' | null (last), strikePrice, roundName}]. funding_rounds: [{name, date: 'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY' | null (only as precise as the document), sharePrice, valuation, description}]. projection_scenarios: [{label, valuation (EUR M), dilutionFromCurrent, company, companyLogo, companyNote, emoji, color}].",
        },
        effective_date: DATE,
        ...PROVENANCE_PROPS,
      },
      required: ["key", "value", "effective_date", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const key = str(args, "key", true) as CompanyFactKey;
      if (!(COMPANY_FACT_KEYS as readonly string[]).includes(key)) throw new ToolError(`key must be one of ${COMPANY_FACT_KEYS.join(", ")}`);
      const { source_document, reason, document_id } = await provenanceArgs(args, ctx);
      const effective_date = dateArg(args, "effective_date", true);
      const err = validateFactValue(key, args.value) ?? checkFactBounds(key, args.value);
      if (err) throw new ToolError(err);
      const { data: latest, error: latestError } = await db()
        .from("company_facts")
        .select("id, value, effective_date")
        .eq("key", key)
        .order("effective_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestError) throw dbFail(latestError);
      stage(ctx, {
        summary: `Set company fact ${key}, effective ${effective_date}`,
        entity: "company_facts",
        entityId: null,
        before: latest ? { value: latest.value, effective_date: latest.effective_date } : null,
        after: { value: args.value, effective_date },
        targetVersion: latest?.id ?? null,
      });
      const { data, error } = await db()
        .from("company_facts")
        .insert({
          key,
          value: args.value as Json,
          effective_date,
          source_document,
          document_id,
          note: reason,
          created_by: ctx.agent.actor,
          changed_via: ctx.agent.via,
          approved_by: ctx.approvedBy ?? null,
        })
        .select()
        .single();
      if (error) throw dbFail(error);
      await linkDocument(document_id, { company_fact_id: data.id }, ctx);
      return { fact: data, now_in_effect: factsForAgent(await getCompanyFacts(companyId())) };
    },
  },
  // ------------------------------ documents --------------------------------
  {
    name: "attach_document",
    title: "Upload a document",
    scope: "write",
    description:
      "Upload a signed document (PDF, PNG, JPEG, DOCX, XLSX; max 3 MB inline) to the private document store. " +
      "The file name is cleaned (no folders, no control characters) and never used as a storage path. " +
      "In approval mode (default) the bytes are stored but the document is a draft: an admin applies it before anyone can open it. The answer carries the future document_id; pass it to create_grant / update_grant / set_company_fact / link_document now, and applying those applies the upload first. " +
      "In live mode the document is stored at once, visible to admins only until it is linked. " +
      "The same file (same SHA-256) is not stored twice: the existing document is returned. To upload a corrected version, pass replaces_document_id.",
    inputSchema: {
      type: "object",
      properties: {
        file_name: { type: "string", description: "Original file name with its extension, e.g. 'PV AGE 2025-08-13.pdf'." },
        content_base64: { type: "string", description: "The file content, base64-encoded." },
        folder: {
          type: "string",
          enum: [...DOCUMENT_FOLDERS],
          description: DOCUMENT_FOLDERS.map((f) => `${f}: ${FOLDER_HINTS[f]}`).join("; "),
        },
        title: { type: "string", description: "Human title, e.g. 'AGE 13 Aug 2025: Seed capital increase'. Defaults to the cleaned file name. Never a path: a path-like title keeps only its last part." },
        note: { type: "string", description: "Where the file came from (Drive path, email subject). Admin-only." },
        replaces_document_id: { type: "string", description: "Upload a new version of this document." },
        reason: { type: "string" },
      },
      required: ["file_name", "content_base64", "folder", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      // A draft created by draftUpload (approval mode): the bytes are already in storage.
      if (has(args, "staged_path")) {
        if (!ctx.dryRun && !ctx.applyingChangeId) throw new ToolError("staged_path is internal", "forbidden");
        return applyStagedUpload(args, ctx);
      }
      const input = uploadInput(args);
      if (!input.replacesId) {
        const same = await sameStoredFile(sha256Hex(input.bytes));
        if (same) return { document: describeDocument(same), already_stored: true };
      }
      try {
        const doc = await storeDocument(db(), {
          bytes: input.bytes,
          fileName: input.fileName,
          title: input.title,
          folder: input.folder,
          note: input.note,
          createdBy: ctx.agent.actor,
          via: ctx.agent.via,
          replacesId: input.replacesId,
        });
        return { document: describeDocument(doc), already_stored: false };
      } catch (e) {
        if (e instanceof DocumentError) throw documentFail(e);
        throw e;
      }
    },
  },
  {
    name: "link_document",
    title: "Link a document",
    scope: "write",
    description:
      "Attach an uploaded document to a grant (grant_id), a holder (holder_email), a company fact (company_fact_id) or a shareholder account of the register (account_number). " +
      "A holder sees the documents linked to their own grants and profile on their dashboard, so link only what concerns them. " +
      "A document linked to a shareholder account is for admins only: the account's holder does not see it through that link.",
    inputSchema: {
      type: "object",
      properties: {
        document_id: { type: "string" },
        grant_id: { type: "string" },
        holder_email: { type: "string" },
        company_fact_id: { type: "string" },
        account_number: { type: "integer", minimum: 1, description: "Shareholder account number in the register." },
        reason: { type: "string" },
      },
      required: ["document_id", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const documentId = uuidArg(args, "document_id");
      str(args, "reason", true);
      const targets = ["grant_id", "holder_email", "company_fact_id", "account_number"].filter((k) => has(args, k));
      if (targets.length !== 1) throw new ToolError("Pass exactly one of grant_id, holder_email, company_fact_id, account_number");
      const doc = await resolveDocument(documentId, { ...ctx, dryRun: true });
      if (!doc) throw new ToolError(`Document ${documentId} not found`, "not_found");
      if (doc.superseded_at) throw new ToolError("This document was replaced by a newer version. Link the latest version.", "conflict");

      let target: LinkTarget;
      let label: string;
      if (has(args, "grant_id")) {
        const g = await getGrant(uuidArg(args, "grant_id"));
        const { data: owner } = await db().from("company_members").select("email, full_name").eq("user_id", g.user_id).maybeSingle();
        target = { allocation_id: g.id };
        // Names only: this summary is shown to admins in Drafted changes and Activity.
        label = `grant ${grantName({ holder: owner?.full_name ?? owner?.email ?? null, equity_type: g.equity_type, shares: g.shares, grant_reference: g.grant_reference })}`;
      } else if (has(args, "holder_email")) {
        const h = await requireHolder(emailArg(args, "holder_email"));
        target = { profile_id: h.id };
        label = `holder ${h.full_name ?? h.email}`;
      } else if (has(args, "account_number")) {
        const account = await requireAccount(numArg(args, "account_number", { required: true, integer: true, min: 1 })!);
        target = { shareholder_account_id: account.id };
        label = `shareholder account ${account.account_number} (${account.display_name})`;
      } else {
        const factId = uuidArg(args, "company_fact_id");
        const { data: fact } = await db().from("company_facts").select("id, key, effective_date").eq("id", factId).maybeSingle();
        if (!fact) throw new ToolError(`Company fact ${factId} not found`, "not_found");
        target = { company_fact_id: fact.id };
        label = `company fact ${fact.key} (${fact.effective_date})`;
      }
      stage(ctx, {
        summary: `Link "${doc.title}"${doc.pending ? " (upload waiting for approval)" : ""} to ${label}`,
        entity: "document_links",
        entityId: null,
        before: null,
        after: { document_id: documentId, ...target },
        targetVersion: null,
      });
      // Applying: a draft upload is applied first, so the link points to a stored file.
      if (doc.pending) await resolveDocument(documentId, ctx);
      await linkDocument(documentId, target, ctx);
      return { linked: true, document_id: documentId, target };
    },
  },
  {
    name: "import_cap_table",
    title: "Import a cap table (spreadsheet or grant letters)",
    scope: "write",
    description:
      "Onboard a whole cap table from one file: .xlsx / .csv (columns mapped automatically, or pass `mapping`: field -> column header) or a PDF grant letter (read by an AI model). " +
      "The file is stored in this company's documents and EVERY row becomes a draft (import_grant) in the approval inbox, linked to the file, whatever the token's mode. Nothing is live until an admin applies the drafts. " +
      "Returns the batch id, the drafts, the rows skipped with their problems, and totals (shares by type; compares with a Total line in the file or expected_total_shares). Max 3 MB inline, 500 rows.",
    inputSchema: {
      type: "object",
      properties: {
        file_name: { type: "string", description: "With its extension: .xlsx, .csv or .pdf" },
        content_base64: { type: "string" },
        sheet: { type: "string", description: "Sheet name (xlsx). Default: the first sheet with a table." },
        mapping: {
          type: "object",
          description: "Optional: field -> column header, e.g. {\"email\": \"Work email\", \"shares\": \"Nb BSPCE\"}. Fields: email, full_name, shares, equity_type, grant_date, strike_price, vesting_start_date, grant_reference, status, cliff_months, vesting_months, vesting_schedule (yearly split: 10/20/30/40, back-loaded or linear), subscription_price.",
        },
        default_equity_type: { type: "string", enum: [...EQUITY_TYPES], description: "Type for rows without a type column." },
        expected_total_shares: { type: "integer", description: "Total the drafts must add up to (checked, reported)." },
        vesting_template: {
          type: "string",
          enum: ["company_default", "standard_4y_1y_cliff", "backloaded_4y_10_20_30_40", "3y_1y_cliff", "no_vesting"],
          description: "Vesting for rows that have no vesting columns. Without it, such rows use the company's recorded default, or are skipped if none is recorded. Nothing is defaulted silently.",
        },
        reason: { type: "string" },
      },
      required: ["file_name", "content_base64", "reason"],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      if (ctx.dryRun) throw new ToolError("import_cap_table cannot be previewed: it only drafts.", "invalid_input");
      const fileName = str(args, "file_name", true);
      str(args, "reason", true);
      const raw = args.content_base64;
      if (typeof raw !== "string" || raw.length === 0) throw new ToolError("content_base64 is required");
      if (raw.length > Math.ceil((MAX_INLINE_DOCUMENT_BYTES * 4) / 3) + 8) throw new ToolError("File too large to send inline (max 3 MB).");
      const clean = raw.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new ToolError("content_base64 is not valid base64");
      const bytes = new Uint8Array(Buffer.from(clean, "base64"));
      const defaultType = equityTypeArg(args, "default_equity_type", false) ?? null;
      const expected = sharesArg(args, "expected_total_shares", { min: 0 }) ?? null;
      const vestingTemplate = has(args, "vesting_template") ? str(args, "vesting_template") ?? null : null;
      if (vestingTemplate !== null && !importVestingChoice(vestingTemplate))
        throw new ToolError("vesting_template must be one of company_default, standard_4y_1y_cliff, backloaded_4y_10_20_30_40, 3y_1y_cliff, no_vesting");
      let mapping: Record<string, string> | null = null;
      if (has(args, "mapping")) {
        if (!args.mapping || typeof args.mapping !== "object" || Array.isArray(args.mapping)) throw new ToolError("mapping must be an object");
        mapping = Object.fromEntries(Object.entries(args.mapping as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
      }

      const imp = await import("@/lib/import/import.server");
      const importer = { db: db(), actor: ctx.agent.actor, via: ctx.agent.via };
      try {
        const src = { fileName, bytes };
        if (!imp.fileKind(fileName)) throw new imp.ImportError("Upload an .xlsx, .csv or .pdf file.");
        if (imp.fileKind(fileName) === "pdf") {
          const r = await imp.pdfRows(importer.db, src);
          const doc = await imp.storeImportFile(importer, fileName, bytes);
          const result = await imp.draftRows(importer, { id: doc.id, file_name: fileName }, r.rows, { ...r.totals, matches: expected === null ? null : expected === r.totals.shares }, { vestingTemplate });
          return { document_id: doc.id, kind: "pdf", model: r.model, notes: r.notes, ...result, next: "An admin reviews and applies the drafts in /admin -> Drafted changes." };
        }
        const r = await imp.sheetRows(importer.db, src, { sheet: str(args, "sheet") ?? null, mapping: mapping as never, defaultType, expectedTotal: expected, vestingTemplate });
        // The file becomes a document once it parsed; the drafts cite it.
        const doc = await imp.storeImportFile(importer, fileName, bytes);
        const result = await imp.draftRows(importer, { id: doc.id, file_name: fileName }, r.rows, r.totals, { vestingTemplate });
        return { document_id: doc.id, kind: "spreadsheet", sheet: r.sheet, mapping: r.mapping, ...result, next: "An admin reviews and applies the drafts in /admin -> Drafted changes." };
      } catch (e) {
        if (e instanceof DocumentError) throw documentFail(e);
        if (e instanceof imp.ImportError) throw new ToolError(e.message, e.status === 429 ? "conflict" : "invalid_input");
        throw e;
      }
    },
  },
  // Shareholder register: read it, import into it (ADR-0007).
  ...registerTools({ db: () => db(), stage }),
  // Public knowledge base (rules, benchmarks, resources). Read-only, no company data.
  ...KNOWLEDGE_TOOLS,
  ...EXPORT_TOOLS,
  ...WEBHOOK_TOOLS,
  ...OCF_TOOLS,
];

/** Every tool, with the approval / live note on each write tool's description. */
export const TOOLS: ToolDef[] = TOOL_DEFS.map((t) =>
  t.scope === "write" && !DRAFT_ONLY_TOOLS.has(t.name) ? { ...t, description: `${t.description} ${WRITE_MODE_NOTE}` } : t
);

// ---------------------------------------------------------------------------
// attach_document: live upload, draft upload (approval mode), applying a draft
// ---------------------------------------------------------------------------

/** Validated attach_document arguments. The file name is sanitized: it never builds a path. */
function uploadInput(args: Args) {
  const fileName = sanitizeFilename(str(args, "file_name", true));
  const folder = str(args, "folder", true);
  if (!isFolder(folder)) throw new ToolError(`folder must be one of ${DOCUMENT_FOLDERS.join(", ")}`);
  const reason = str(args, "reason", true);
  const raw = args.content_base64;
  if (typeof raw !== "string" || raw.length === 0) throw new ToolError("content_base64 is required");
  if (raw.length > Math.ceil((MAX_INLINE_DOCUMENT_BYTES * 4) / 3) + 8)
    throw new ToolError("File too large to send inline (max 3 MB). Ask an admin to upload it from /admin.");
  const clean = raw.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new ToolError("content_base64 is not valid base64");
  const bytes = new Uint8Array(Buffer.from(clean, "base64"));
  const replacesId = has(args, "replaces_document_id") ? uuidArg(args, "replaces_document_id") : null;
  // The title is display data like the file name: normalised, never path-like, defaults to the clean name.
  const title = normalizeDocumentTitle(str(args, "title")) || fileName;
  return { fileName, folder, reason, bytes, replacesId, title, note: str(args, "note") ?? null };
}

/** The live document with these bytes, if already stored (same SHA-256 is not stored twice). */
async function sameStoredFile(hash: string): Promise<DbDocument | null> {
  const { data, error } = await db().from("documents").select("*").eq("sha256", hash).is("superseded_at", null).limit(1).maybeSingle();
  if (error) throw dbFail(error);
  return (data as DbDocument | null) ?? null;
}

/**
 * Approval mode: put the bytes in storage (no documents row, so nobody can open them), then draft
 * the registration for an admin. The document id is chosen now and returned, so later drafts can
 * point to it; applying any of them applies the upload first.
 */
async function draftUpload(args: Args, ctx: ToolContext) {
  const input = uploadInput(args);
  const hash = sha256Hex(input.bytes);
  if (!input.replacesId) {
    const same = await sameStoredFile(hash);
    if (same) return { document: describeDocument(same), already_stored: true };
  } else {
    const { data: old, error } = await db().from("documents").select("id, superseded_at").eq("id", input.replacesId).maybeSingle();
    if (error) throw dbFail(error);
    if (!old) throw new ToolError("The document to replace does not exist.", "not_found");
    if (old.superseded_at) throw new ToolError("That document was already replaced. Replace its latest version.", "conflict");
  }
  const documentId = randomUUID();
  let staged: Awaited<ReturnType<typeof stageDocumentBytes>>;
  try {
    staged = await stageDocumentBytes(db(), { bytes: input.bytes, fileName: input.fileName, folder: input.folder, id: documentId });
  } catch (e) {
    if (e instanceof DocumentError) throw documentFail(e);
    throw e;
  }
  const draftArgs: Args = {
    document_id: documentId,
    file_name: input.fileName,
    folder: input.folder,
    ...(input.title ? { title: input.title } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.replacesId ? { replaces_document_id: input.replacesId } : {}),
    reason: input.reason,
    staged_path: staged.storagePath,
    sha256: staged.sha256,
    size_bytes: staged.size,
  };
  const { proposeChange } = await import("./approvals");
  const proposed = await proposeChange("attach_document", draftArgs, ctx.agent);
  return {
    ...proposed,
    document_id: documentId,
    message:
      "The file is stored but not registered: an admin must apply this upload before anyone can open it. " +
      "You can already pass this document_id to other writes: they are drafted against it, and applying one applies the upload first. " +
      "Pending changes expire after 7 days. Check the status with get_change.",
  };
}

/** Dry run or apply of an upload draft. Only reachable from the approval inbox (staged_path is not in the schema). */
async function applyStagedUpload(args: Args, ctx: ToolContext) {
  const documentId = uuidArg(args, "document_id");
  const fileName = sanitizeFilename(str(args, "file_name", true));
  const folder = str(args, "folder", true);
  if (!isFolder(folder)) throw new ToolError(`folder must be one of ${DOCUMENT_FOLDERS.join(", ")}`);
  const storagePath = str(args, "staged_path", true);
  if (!storagePath.startsWith(`${companyId()}/${folder}/`) || storagePath.includes(".."))
    throw new ToolError("Staged file is outside this company", "forbidden");
  const sha256 = str(args, "sha256", true);
  const title = normalizeDocumentTitle(str(args, "title")) || fileName;
  const replacesId = has(args, "replaces_document_id") ? uuidArg(args, "replaces_document_id") : null;
  const size = typeof args.size_bytes === "number" ? args.size_bytes : null;

  const { data: existing, error } = await db().from("documents").select("*").eq("id", documentId).maybeSingle();
  if (error) throw dbFail(error);
  stage(ctx, {
    summary: `Upload "${title ?? fileName}" (${fileName}${size ? `, ${Math.max(1, Math.round(size / 1024))} KB` : ""}) to ${folder}${replacesId ? " as a new version" : ""}`,
    entity: "documents",
    entityId: null,
    before: replacesId ? { replaces_document_id: replacesId } : null,
    after: { document_id: documentId, file_name: fileName, title: title ?? fileName, folder, sha256, size_bytes: size },
    targetVersion: null,
  });
  if (existing) return { document: describeDocument(existing as DbDocument), already_stored: true };
  try {
    const doc = await finalizeUpload(db(), {
      id: documentId,
      storagePath,
      fileName,
      title,
      folder,
      note: str(args, "note") ?? null,
      createdBy: ctx.agent.actor,
      via: ctx.agent.via,
      replacesId,
      expectedSha256: sha256,
    });
    return { document: describeDocument(doc), already_stored: false };
  } catch (e) {
    if (e instanceof DocumentError) throw documentFail(e);
    throw e;
  }
}

type DraftRow = {
  id: string;
  tool: string;
  summary: string;
  status: string;
  target_entity: string | null;
  target_id: string | null;
  proposed_by: string;
  proposed_via: string | null;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  source_document: string | null;
  document_id: string | null;
  reason: string | null;
};

/** A proposed change as a get_audit_log entry. Pure. */
export function draftAuditEntry(c: DraftRow) {
  return {
    kind: "draft" as const,
    change_id: c.id,
    created_at: c.created_at,
    actor: c.proposed_by,
    action: "PROPOSE",
    via: c.proposed_via,
    tool: c.tool,
    entity: c.target_entity,
    entity_id: c.target_id,
    summary: c.summary,
    status: c.status,
    decided_by: c.decided_by,
    decided_at: c.decided_at,
    decision_note: c.decision_note,
    source_document: c.source_document,
    document_id: c.document_id,
    reason: c.reason,
  };
}

/** Writes and drafts in one list, newest first, at most `limit`. Pure. */
export function mergeAuditEntries<A extends { created_at: string }, B extends { created_at: string }>(
  writes: A[],
  drafts: B[],
  limit: number
): (A | B)[] {
  return [...writes, ...drafts]
    .sort((x, y) => (Date.parse(y.created_at) || 0) - (Date.parse(x.created_at) || 0))
    .slice(0, limit);
}

function describeDocument(d: DbDocument) {
  return {
    id: d.id,
    title: d.title,
    file_name: d.file_name,
    folder: d.folder,
    mime_type: d.mime_type,
    size_bytes: d.size_bytes,
    sha256: d.sha256,
    uploaded_by: d.created_by,
    uploaded_via: d.changed_via,
    uploaded_at: d.created_at,
    replaces_id: d.replaces_id,
    superseded_at: d.superseded_at,
    archived_at: d.archived_at ?? null,
    note: d.note,
  };
}

function describeChange(c: {
  id: string;
  tool: string;
  summary: string;
  status: string;
  proposed_by: string;
  proposed_via: string | null;
  created_at: string;
  expires_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
}) {
  return {
    change_id: c.id,
    tool: c.tool,
    summary: c.summary,
    status: c.status,
    proposed_by: c.proposed_by,
    proposed_via: c.proposed_via,
    proposed_at: c.created_at,
    expires_at: c.expires_at,
    decided_by: c.decided_by,
    decided_at: c.decided_at,
    decision_note: c.decision_note,
  };
}

/**
 * Strike tiers recorded with a real price. Without them the fallback tier is "Not recorded yet" at
 * 0 and every grant would be flagged. (B's lib/vesting-defaults.ts exports strikeTiersConfigured
 * for the same rule; wire it here after both branches merge.)
 */
function strikeTiersRecorded(facts: CompanyFacts): boolean {
  return facts.strikeTiers.some((t) => Number(t.strikePrice) > 0);
}

/**
 * update_grant changes vesting_months but not vesting_yearly_pct: the yearly % to store, or
 * undefined to keep the current value. Pure.
 */
export function yearlyPctForNewLength(
  current: Pick<DbAllocation, "cliff_months" | "vesting_months" | "vesting_yearly_pct">,
  patch: { cliff_months?: number | null; vesting_months?: number | null },
  defaults: CompanyFacts["defaultVesting"]
): number[] | null | undefined {
  const cliff = patch.cliff_months !== undefined ? patch.cliff_months : current.cliff_months;
  const months = patch.vesting_months ?? undefined;
  const check = (pct: number[] | undefined) =>
    validateVestingTerms(resolveTerms({ cliffMonths: cliff ?? undefined, totalMonths: months, yearlyPercentages: pct }, defaults)) === null;
  const kept = current.vesting_yearly_pct?.map(Number) ?? undefined;
  if (check(kept)) return undefined;
  if (kept !== undefined && check(undefined)) return null;
  return [];
}

/** Same value for a grant column? Numbers compare as numbers (numeric columns come back as strings), arrays element-wise. Pure. */
export function sameFieldValue(a: unknown, b: unknown): boolean {
  const empty = (v: unknown) => v === null || v === undefined;
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => sameFieldValue(x, b[i]));
  }
  if (typeof a === "number" || typeof b === "number") {
    const x = Number(a);
    const y = Number(b);
    return Number.isFinite(x) && Number.isFinite(y) && x === y;
  }
  return String(a) === String(b);
}

/** Keys of `patch` whose value equals the current row's. Pure. */
export function unchangedFields(current: Record<string, unknown>, patch: Record<string, unknown>): string[] {
  return Object.keys(patch).filter((k) => sameFieldValue(current[k], patch[k]));
}

function formatFieldValue(v: unknown): string {
  if (v === null || v === undefined) return "empty";
  if (Array.isArray(v)) return v.length ? `[${v.join(", ")}]` : "[] (linear)";
  return String(v);
}

function vestingTermsFromArgs(args: Args) {
  const out: { cliffMonths?: number; totalMonths?: number; yearlyPercentages?: number[] } = {};
  const cliff = numArg(args, "cliff_months", { integer: true, min: 0, max: MAX_VESTING_MONTHS });
  const total = numArg(args, "vesting_months", { integer: true, min: 0, max: MAX_VESTING_MONTHS });
  if (cliff !== undefined) out.cliffMonths = cliff;
  if (total !== undefined) out.totalMonths = total;
  if (has(args, "vesting_yearly_pct") && args.vesting_yearly_pct !== null) {
    const v = args.vesting_yearly_pct;
    if (!Array.isArray(v) || !v.every((n) => typeof n === "number" && Number.isFinite(n)))
      throw new ToolError("vesting_yearly_pct must be an array of numbers");
    out.yearlyPercentages = v as number[];
  }
  return out;
}

/** Tools whose writes always wait for an admin, whatever the token's mode. */
const ALWAYS_DRAFT = new Set(["import_grant"]);

export function findTool(name: string): ToolDef | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** Run a tool with scope check. Throws ToolError. */
export async function runTool(name: string, args: unknown, ctx: ToolContext): Promise<unknown> {
  const tool = findTool(name);
  if (!tool) throw new ToolError(`Unknown tool: ${name}`, "not_found");
  if (!ctx.agent.scopes.includes(tool.scope))
    throw new ToolError(`This token lacks the '${tool.scope}' scope required by ${name}`, "forbidden");
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args)))
    throw new ToolError("arguments must be an object");
  const a = (args ?? {}) as Args;
  // additionalProperties: false is enforced, not just advertised. In particular no tool takes a
  // company id: the company is the token's.
  const known = Object.keys((tool.inputSchema.properties as Record<string, unknown> | undefined) ?? {});
  const unknown = Object.keys(a).filter((k) => !known.includes(k));
  if (unknown.length) throw new ToolError(`Unknown argument(s) for ${name}: ${unknown.join(", ")}`);
  // Knowledge base tools read a public API, never company data: no tenant scope, no approval.
  if (tool.external) {
    if (tool.scope !== "read") throw new ToolError(`${name} is misconfigured`, "internal");
    return tool.handler(a, ctx);
  }
  return runInTenant(ctx.agent.companyId, async () => {
    // Approval mode: every write becomes a pending change. An upload stores the bytes first (not
    // registered, so nobody can open them) and drafts the registration. Imports always draft.
    if (tool.name === "attach_document" && ctx.agent.mode === "approval" && !ctx.applyingChangeId) {
      return draftUpload(a, ctx);
    }
    if (
      tool.scope === "write" &&
      (ctx.agent.mode === "approval" || ALWAYS_DRAFT.has(tool.name)) &&
      !ctx.applyingChangeId &&
      tool.name !== "import_cap_table"
    ) {
      const { proposeChange } = await import("./approvals");
      return proposeChange(tool.name, a, ctx.agent);
    }
    return tool.handler(a, ctx);
  });
}
