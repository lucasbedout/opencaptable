import "server-only";
// Loads holders' equity from the register.
//   loadOwnEquity     the signed-in person's own account: only the rows of that account are read
//   loadHolders       every holder of rights, for an admin
//   loadHolder        one holder with their unlinked documents, for an admin
//   loadAccess        accounts and the logins they match, for an admin
//   recordGrant       posts a grant, its vesting terms and, when given, its signed document
//   signGrant         links the signed document of a grant
import { z } from "zod";
import { getCompanyFacts } from "@/lib/company-facts.server";
import type { CompanyFacts } from "@/lib/company-facts";
import type { CompanyContext } from "@/lib/tenant";
import type { TenantDb } from "@/lib/tenant-db";
import { NotAdminError } from "@/lib/documents-by-person.server";
import { holderAccess, type AccessMember, type HolderAccess } from "./holder-access";
import { holderEquity, type GrantDocument, type HolderEquity, type HolderEquityInput, type SignedDocument } from "./holder-equity";
import type { LedgerData } from "./ledger";
import { loadLedger, postOperation, todayUTC } from "./ledger.server";
import { loadGrantVesting } from "./overview.server";
import { planRows } from "./plans";
import { readAll } from "./read-all.server";
import { linkEvidence } from "./reports.server";
import { issuesText } from "./setup";
import { RegisterError, type Attribution } from "./setup.server";

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const recordedPrice = (f: CompanyFacts) => (f.provenance.share_price && f.sharePrice > 0 ? f.sharePrice : null);

/** Rows by id, 200 per request (URL length). */
async function byIds<T>(ids: string[], page: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 200) out.push(...(await readAll<T>((a, b) => page(ids.slice(i, i + 200), a, b))));
  return out;
}

/** Signed originals of grants. An archived document no longer counts, and the grant is pending again. */
async function loadSigned(db: TenantDb, lineIds?: string[]): Promise<SignedDocument[]> {
  type Row = { entity_id: string; document_id: string; signed_on: string | null };
  const base = () => db.from("register_evidence").select("entity_id, document_id, signed_on").eq("entity", "grant").eq("role", "signed_original").is("removed_at", null);
  const rows = lineIds ? await byIds<Row>(lineIds, (ids, a, b) => base().in("entity_id", ids).order("id").range(a, b)) : await readAll<Row>((a, b) => base().order("id").range(a, b));
  const docs = await byIds<{ id: string; title: string }>([...new Set(rows.map((r) => r.document_id))], (ids, a, b) =>
    db.from("documents").select("id, title").in("id", ids).is("archived_at", null).order("id").range(a, b)
  );
  const title = new Map(docs.map((d) => [d.id, d.title]));
  return rows.filter((r) => title.has(r.document_id)).map((r) => ({ id: r.document_id, title: title.get(r.document_id)!, line_id: r.entity_id, signed_on: r.signed_on }));
}

/** The part of the register one account needs: its own lines and their operations, never another holder's. */
async function loadAccountLedger(db: TenantDb, accountId: string): Promise<HolderEquityInput["ledger"]> {
  const lines = await readAll((a, b) =>
    db.from("register_lines").select("id, operation_id, line_no, account_id, security_class_id, quantity, pool_id, pool_effect, reverses_line_id").eq("account_id", accountId).order("id").range(a, b)
  );
  const [operations, classes, pools, terms] = await Promise.all([
    byIds([...new Set(lines.map((l) => l.operation_id as string))], (ids, a, b) =>
      db
        .from("register_operations")
        .select("id, operation_number, kind, status, effective_date, inscription_date, posted_at, security_class_id, ratio_numerator, ratio_denominator, rounding, nominal_value_after, corrects_operation_id")
        .in("id", ids)
        .order("id")
        .range(a, b)
    ),
    readAll((a, b) => db.from("security_classes").select("id, code, name, kind, category, nominal_value, currency, underlying_class_id, exercise_ratio_numerator, exercise_ratio_denominator, exercise_price, characteristics, created_on, retired_on").order("id").range(a, b)),
    readAll((a, b) => db.from("share_pools").select("id, name, security_class_id").order("id").range(a, b)),
    readAll((a, b) => db.from("security_class_terms").select("id, security_class_id, effective_date, ratio_numerator, ratio_denominator, exercise_price").order("id").range(a, b)),
  ]);
  return {
    lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity) })) as LedgerData["lines"],
    operations: operations.map((o) => ({ ...o, ratio_numerator: num(o.ratio_numerator), ratio_denominator: num(o.ratio_denominator), nominal_value_after: num(o.nominal_value_after) })) as LedgerData["operations"],
    classes: classes.map((c) => ({
      ...c,
      nominal_value: num(c.nominal_value),
      exercise_ratio_numerator: num(c.exercise_ratio_numerator),
      exercise_ratio_denominator: num(c.exercise_ratio_denominator),
      exercise_price: num(c.exercise_price),
    })) as LedgerData["classes"],
    pools: pools as LedgerData["pools"],
    terms: terms.map((t) => ({ ...t, ratio_numerator: num(t.ratio_numerator), ratio_denominator: num(t.ratio_denominator), exercise_price: num(t.exercise_price) })) as LedgerData["terms"],
  };
}

export interface OwnEquity {
  accountId: string;
  equity: HolderEquity;
}

/**
 * The signed-in person's equity, from the account linked to their login. Null when there is no such
 * account, when it holds nothing, or when some of their portal grants are not in the register: the
 * dashboard then shows the portal grants as before, and nothing goes missing. A failed read throws:
 * an error page, never "no grants".
 */
export async function loadOwnEquity(ctx: Pick<CompanyContext, "db" | "user" | "companyId">, today: string = todayUTC()): Promise<OwnEquity | null> {
  const db = ctx.db;
  const [{ data: account, error }, { data: portal, error: pErr }] = await Promise.all([
    db.from("shareholder_accounts").select("id").eq("user_id", ctx.user.id).maybeSingle(),
    db.from("allocations").select("id").eq("user_id", ctx.user.id).is("cancelled_at", null),
  ]);
  if (error || pErr) throw new Error("could not read the holder's account");
  if (!account) return null;
  if (portal?.length) {
    const { data: links, error: lErr } = await db.from("register_grant_links").select("allocation_id").is("removed_at", null).in("allocation_id", portal.map((p) => p.id));
    if (lErr) throw new Error("could not read the holder's grant links");
    const recorded = new Set((links ?? []).map((l) => l.allocation_id));
    if (portal.some((p) => !recorded.has(p.id))) return null;
  }
  const ledger = await loadAccountLedger(db, account.id);
  if (ledger.lines.length === 0) return null;
  const grantLines = ledger.lines.filter((l) => l.pool_effect === "grant" && l.id).map((l) => l.id!);
  const [vesting, signed, facts] = await Promise.all([loadGrantVesting(db, grantLines), loadSigned(db, grantLines), getCompanyFacts(ctx.companyId)]);
  const equity = holderEquity({ ledger, accountId: account.id, vesting, signed, today, sharePrice: recordedPrice(facts) });
  return equity.grants.length > 0 || equity.shares.length > 0 ? { accountId: account.id, equity } : null;
}

export interface HolderRow {
  accountId: string;
  name: string;
  held: number;
  vested: number;
  pendingSignature: number;
  access: HolderAccess;
}

type AccountRow = { id: string; account_number: number; display_name: string; kind: string; email: string | null; user_id: string | null; archived_at: string | null };
type AdminScope = Pick<CompanyContext, "db" | "isAdmin" | "companyId">;

async function loadPeople(db: TenantDb) {
  const [accounts, members] = await Promise.all([
    readAll<AccountRow>((a, b) => db.from("shareholder_accounts").select("id, account_number, display_name, kind, email, user_id, archived_at").order("account_number").range(a, b)),
    readAll<AccessMember>((a, b) => db.from("company_members").select("user_id, email, full_name, status").order("user_id").range(a, b)),
  ]);
  return { accounts, members, linked: new Set(accounts.map((a) => a.user_id).filter((x): x is string => !!x)) };
}

async function loadAll(ctx: AdminScope) {
  if (!ctx.isAdmin) throw new NotAdminError();
  const db = ctx.db;
  const [ledger, people, vesting, signed, facts] = await Promise.all([
    loadLedger(db),
    loadPeople(db),
    loadGrantVesting(db),
    loadSigned(db),
    getCompanyFacts(ctx.companyId),
  ]);
  return { ledger, ...people, vesting, signed, facts };
}

/** Plans a grant can be recorded in, with what is left. */
export interface GrantPlan {
  id: string;
  name: string;
  available: number;
}

export interface HoldersPage {
  holders: HolderRow[];
  plans: GrantPlan[];
  /** Every open individual account, to grant rights to. */
  accounts: { id: string; name: string }[];
  defaultVesting: { cliffMonths: number; totalMonths: number } | null;
}

const formOptions = (d: Awaited<ReturnType<typeof loadAll>>, today: string) => ({
  plans: planRows(d.ledger, today).map((p) => ({ id: p.id, name: p.name, available: p.available })),
  accounts: d.accounts
    .filter((a) => a.kind === "individual" && !a.archived_at)
    .map((a) => ({ id: a.id, name: a.display_name }))
    .sort((a, b) => a.name.localeCompare(b.name)),
  defaultVesting: d.facts.defaultVesting ? { cliffMonths: d.facts.defaultVesting.cliffMonths, totalMonths: d.facts.defaultVesting.totalMonths } : null,
});

export async function loadHolders(ctx: AdminScope, today: string = todayUTC()): Promise<HoldersPage> {
  const d = await loadAll(ctx);
  const withRights = new Set(d.ledger.lines.filter((l) => l.pool_effect === "grant").map((l) => l.account_id));
  const holders = d.accounts
    .filter((a) => withRights.has(a.id))
    .map((a) => {
      const e = holderEquity({ ledger: d.ledger, accountId: a.id, vesting: d.vesting, signed: d.signed, today, sharePrice: null });
      return { accountId: a.id, name: a.display_name, held: e.held, vested: e.vested, pendingSignature: e.pendingSignature, access: holderAccess(a, d.members, d.linked) };
    })
    .sort((a, b) => Number(b.held > 0) - Number(a.held > 0) || b.held - a.held || a.name.localeCompare(b.name));
  return { holders, ...formOptions(d, today) };
}

export interface HolderPage extends Omit<HoldersPage, "holders"> {
  accountId: string;
  name: string;
  email: string | null;
  access: HolderAccess;
  equity: HolderEquity;
  /** Documents filed on the account. One letter may cover several grants, so linked ones stay in the list. */
  documents: GrantDocument[];
}

export async function loadHolder(ctx: AdminScope, accountId: string, today: string = todayUTC()): Promise<HolderPage | null> {
  const d = await loadAll(ctx);
  const account = d.accounts.find((a) => a.id === accountId);
  if (!account) return null;
  const db = ctx.db;
  const [links, evidence] = await Promise.all([
    readAll<{ document_id: string }>((a, b) => db.from("document_links").select("document_id").eq("shareholder_account_id", accountId).is("removed_at", null).order("id").range(a, b)),
    readAll<{ document_id: string }>((a, b) => db.from("register_evidence").select("document_id").eq("entity", "account").eq("entity_id", accountId).is("removed_at", null).order("id").range(a, b)),
  ]);
  const ids = [...new Set([...links, ...evidence].map((x) => x.document_id))];
  const documents = await byIds<GrantDocument>(ids, (chunk, a, b) =>
    db.from("documents").select("id, title").in("id", chunk).is("archived_at", null).is("superseded_at", null).neq("folder", "import_source").order("id").range(a, b)
  );
  return {
    accountId,
    name: account.display_name,
    email: account.email,
    access: holderAccess(account, d.members, d.linked),
    equity: holderEquity({ ledger: d.ledger, accountId, vesting: d.vesting, signed: d.signed, today, sharePrice: recordedPrice(d.facts) }),
    documents: documents.sort((a, b) => a.title.localeCompare(b.title)),
    ...formOptions(d, today),
  };
}

export interface AccessRow {
  accountId: string;
  accountNumber: number;
  name: string;
  email: string | null;
  access: HolderAccess;
}

/** Every open individual account and the login it is, or could be, linked to. */
export async function loadAccess(ctx: AdminScope): Promise<{ rows: AccessRow[]; members: AccessMember[] }> {
  if (!ctx.isAdmin) throw new NotAdminError();
  const { accounts, members, linked } = await loadPeople(ctx.db);
  return {
    rows: accounts
      .filter((a) => a.kind === "individual" && !a.archived_at)
      .map((a) => ({ accountId: a.id, accountNumber: a.account_number, name: a.display_name, email: a.email, access: holderAccess(a, members, linked) })),
    members: members.filter((m) => !linked.has(m.user_id) && m.status !== "declined"),
  };
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "must be a UUID");
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "not a real date");
const months = z.number().int().min(0).max(600);
const pastDate = isoDate.refine((s) => s <= todayUTC(), "cannot be in the future");

export const SignInput = z.object({ lineId: uuid, documentId: uuid, signedOn: pastDate }).strict();

export const GrantInput = z
  .object({
    /** Made by the form once: sending the same grant twice records it once. */
    requestId: uuid,
    accountId: uuid,
    poolId: uuid,
    quantity: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    grantedOn: isoDate,
    vestingStart: isoDate,
    cliffMonths: months,
    totalMonths: months,
    document: z.object({ documentId: uuid, signedOn: pastDate }).strict().nullish(),
  })
  .strict()
  .refine((g) => g.cliffMonths <= g.totalMonths, { message: "the cliff is longer than the vesting", path: ["cliffMonths"] });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new RegisterError(issuesText(r.error), 400, "invalid");
  return r.data;
}

export async function signGrant(db: TenantDb, input: unknown, a: Attribution) {
  const v = parse(SignInput, input);
  return linkEvidence(db, { entity: "grant", entity_id: v.lineId, document_id: v.documentId, role: "signed_original", signed_on: v.signedOn }, a);
}

export async function recordGrant(db: TenantDb, input: unknown, a: Attribution): Promise<{ lineId: string }> {
  const v = parse(GrantInput, input);
  const { data: pool } = await db.from("share_pools").select("id, security_class_id").eq("id", v.poolId).maybeSingle();
  if (!pool) throw new RegisterError("plan not found", 404, "not_found");
  const op = await postOperation(
    db,
    {
      kind: "issuance",
      effective_date: v.grantedOn,
      source_id: `admin-ui:grant:${v.requestId}`,
      lines: [{ account_id: v.accountId, security_class_id: pool.security_class_id, quantity: v.quantity, pool_id: v.poolId }],
    },
    a
  );
  const { data: line } = await db.from("register_lines").select("id").eq("operation_id", op.id).eq("pool_effect", "grant").maybeSingle();
  if (!line) throw new RegisterError("the grant is recorded, but could not be read back: reload the page", 500);
  // A second send of the same request finishes what the first one left.
  const { data: terms } = await db.from("register_grant_vesting").select("id").eq("line_id", line.id).limit(1);
  if (!terms?.length) {
    const { error } = await db.from("register_grant_vesting").insert({
      line_id: line.id,
      vesting_start_date: v.vestingStart,
      cliff_months: v.cliffMonths,
      total_months: v.totalMonths,
      created_by: a.actor,
      changed_via: a.via,
      approved_by: a.actor,
      change_reason: a.reason ?? null,
    });
    if (error && error.code !== "23505") throw new RegisterError("the grant is recorded, but its vesting terms could not be: send it again", 500, "internal");
  }
  if (v.document) {
    try {
      await signGrant(db, { lineId: line.id, ...v.document }, a);
    } catch (e) {
      if (!(op.duplicate && e instanceof RegisterError && e.status === 409)) throw new RegisterError("the grant is recorded, but its document could not be linked: add it from the holder's page", 500, "internal");
    }
  }
  return { lineId: line.id };
}
