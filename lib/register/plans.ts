// Share plans for the admin plans pages: the list of the register's pools, and one plan with its
// holders, their movements and their documents. Pure (no I/O, no company figure): the server loads
// the register, the accounts, the vesting terms and the documents (plans.server.ts), calls these
// and passes the plain result to the page. Every pool figure comes from poolStatus() in ./ledger.
import { parseDateOnly, vestedSharesAt } from "@/lib/calculations";
import type { InstrumentKind } from "@/lib/instruments";
import { postedInOrder, poolStatus, termsAt, type LedgerData, type PoolStatus } from "./ledger";
import type { GrantVesting } from "./overview";

/** One share plan (a register pool): what was authorized, where the rights went, and who holds them. */
export interface PlanRow {
  id: string;
  name: string;
  /** Kind of the plan's instrument (bspce, bsa, stock_option, free_share...). */
  kind: InstrumentKind | null;
  /** First authorization of the plan; null when none is recorded. */
  authorizedOn: string | null;
  authorized: number;
  /** Rights granted since the start, net of corrections. */
  granted: number;
  /** Rights exercised into shares. */
  exercised: number;
  /** Rights given back by holders: returned to the plan or forfeited. */
  cancelled: number;
  /** Rights held today: granted - exercised - cancelled. */
  outstanding: number;
  /** Holders with rights from the plan today. */
  holders: number;
  /** Rights that can still be granted today. */
  available: number;
  /** Rights never granted whose authorization has expired. */
  expired: number;
  /** Exercise price per right in force today; null when the class has none. */
  exercisePrice: number | null;
}

export interface PlanDocument {
  id: string;
  title: string;
  /** Upload instant (ISO). */
  date: string;
}

/** One line of the plan on a holder's account: a grant, or rights given back or exercised. */
export interface PlanMovement {
  date: string;
  operationNumber: number | null;
  kind: "grant" | "return" | "forfeit" | "exercise";
  /** Signed: a grant adds, the others take away (a correction's reversal of a grant is negative). */
  quantity: number;
  /** A grant's vesting terms in force; null when none are recorded, or for another kind of line. */
  vesting: { start: string; cliffMonths: number; totalMonths: number; end: string | null } | null;
}

export interface PlanHolder {
  accountId: string;
  accountNumber: number | null;
  name: string;
  /** Rights granted to the holder from this plan, net of corrections. */
  granted: number;
  /** Rights from this plan the holder has today. */
  held: number;
  /** Vested today on the recorded terms, never above what is held; null when a grant has no terms. */
  vested: number | null;
  movements: PlanMovement[];
  /** Documents linked to the holder's account, newest first. */
  documents: PlanDocument[];
}

export interface PlanDetail {
  plan: PlanRow;
  /** Name of the plan's instrument class in the register. */
  className: string | null;
  /** Holders with rights today first (largest first), then those who have none left. */
  holders: PlanHolder[];
  /** Evidence of the plan's operations (decisions, minutes), newest first. */
  documents: PlanDocument[];
}

export interface PlanDetailInput {
  ledger: LedgerData;
  poolId: string;
  /** YYYY-MM-DD */
  today: string;
  accounts: { id: string; account_number: number; display_name: string }[];
  vesting: GrantVesting[];
  /** Documents that can be shown (current, not archived). */
  documents: PlanDocument[];
  accountDocuments: { account_id: string; document_id: string }[];
  operationDocuments: { operation_id: string; document_id: string }[];
}

function planRow(ledger: LedgerData, p: PoolStatus, today: string): PlanRow {
  const posted = new Map(postedInOrder(ledger.operations).map((o) => [o.id, o]));
  const held = new Map<string, number>();
  for (const l of ledger.lines) {
    const op = posted.get(l.operation_id);
    if (l.pool_id !== p.pool_id || !l.pool_effect || !op || op.effective_date > today) continue;
    held.set(l.account_id, (held.get(l.account_id) ?? 0) + l.quantity);
  }
  const firstAuth = ledger.authorizations
    .filter((a) => a.pool_id === p.pool_id && a.quantity > 0 && a.authorized_on <= today)
    .map((a) => a.authorized_on)
    .sort()[0];
  return {
    id: p.pool_id,
    name: p.name,
    kind: ledger.classes.find((c) => c.id === p.security_class_id)?.kind ?? null,
    authorizedOn: firstAuth ?? null,
    authorized: p.authorized,
    granted: p.granted,
    exercised: p.exercised,
    cancelled: p.returned + p.forfeited,
    outstanding: p.outstanding,
    holders: [...held.values()].filter((q) => q > 0).length,
    available: p.available,
    expired: p.lapsed,
    exercisePrice: termsAt(ledger, p.security_class_id, today)?.exercise_price ?? null,
  };
}

/** The register's pools as share plans on `today`, the largest authorization first. */
export function planRows(ledger: LedgerData, today: string): PlanRow[] {
  return poolStatus(ledger, { asOf: today })
    .map((p) => planRow(ledger, p, today))
    .sort((a, b) => b.authorized - a.authorized || a.name.localeCompare(b.name));
}

const newestFirst = (a: PlanDocument, b: PlanDocument) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title);

/** One plan with its holders, their movements and their documents; null when the register has no such pool. */
export function planDetail(input: PlanDetailInput): PlanDetail | null {
  const { ledger, poolId, today } = input;
  const status = poolStatus(ledger, { asOf: today }).find((p) => p.pool_id === poolId);
  if (!status) return null;
  const posted = new Map(postedInOrder(ledger.operations).map((o) => [o.id, o]));
  const terms = new Map(input.vesting.map((t) => [t.line_id, t]));
  const docs = new Map(input.documents.map((d) => [d.id, d]));
  const accounts = new Map(input.accounts.map((a) => [a.id, a]));
  const atDate = parseDateOnly(today);

  const lines = ledger.lines
    .filter((l) => l.pool_id === poolId && l.pool_effect && posted.has(l.operation_id) && posted.get(l.operation_id)!.effective_date <= today)
    .map((l) => ({ line: l, op: posted.get(l.operation_id)! }))
    .sort((a, b) => a.op.effective_date.localeCompare(b.op.effective_date) || (a.op.operation_number ?? 0) - (b.op.operation_number ?? 0) || a.line.line_no - b.line.line_no);
  const reversed = new Set(ledger.lines.filter((l) => posted.has(l.operation_id) && l.reverses_line_id).map((l) => l.reverses_line_id!));

  const byAccount = new Map<string, typeof lines>();
  for (const x of lines) byAccount.set(x.line.account_id, [...(byAccount.get(x.line.account_id) ?? []), x]);

  const documentsOf = (ids: string[]) =>
    [...new Set(ids)]
      .map((id) => docs.get(id))
      .filter((d): d is PlanDocument => !!d)
      .sort(newestFirst);

  const holders: PlanHolder[] = [...byAccount.entries()].map(([accountId, own]) => {
    const account = accounts.get(accountId);
    const granted = own.filter((x) => x.line.pool_effect === "grant").reduce((s, x) => s + x.line.quantity, 0);
    const held = own.reduce((s, x) => s + x.line.quantity, 0);
    // Vesting counts the grants still standing (a grant a correction reversed is left out).
    const standing = own.filter((x) => x.line.pool_effect === "grant" && x.line.quantity > 0 && !(x.line.id && reversed.has(x.line.id)));
    const allTerms = standing.length > 0 && standing.every((x) => x.line.id && terms.has(x.line.id));
    const vested = allTerms
      ? Math.max(
          0,
          Math.min(
            held,
            standing.reduce((s, x) => {
              const t = terms.get(x.line.id!)!;
              const start = parseDateOnly(t.vesting_start_date);
              if (start > atDate) return s;
              return s + vestedSharesAt(
                { shares: x.line.quantity, vestingStartDate: start, terminationDate: t.vesting_end_date ? parseDateOnly(t.vesting_end_date) : null },
                { cliffMonths: t.cliff_months, totalMonths: t.total_months, yearlyPercentages: [] },
                atDate
              );
            }, 0)
          )
        )
      : null;
    return {
      accountId,
      accountNumber: account?.account_number ?? null,
      name: account?.display_name ?? "Unknown holder",
      granted,
      held,
      vested,
      movements: own.map(({ line, op }) => {
        const t = line.pool_effect === "grant" && line.id ? terms.get(line.id) : undefined;
        return {
          date: op.effective_date,
          operationNumber: op.operation_number,
          kind: line.pool_effect!,
          quantity: line.quantity,
          vesting: t ? { start: t.vesting_start_date, cliffMonths: t.cliff_months, totalMonths: t.total_months, end: t.vesting_end_date ?? null } : null,
        };
      }),
      documents: documentsOf(input.accountDocuments.filter((d) => d.account_id === accountId).map((d) => d.document_id)),
    };
  });
  holders.sort((a, b) => Number(b.held > 0) - Number(a.held > 0) || b.held - a.held || b.granted - a.granted || a.name.localeCompare(b.name));

  const planOps = new Set(lines.map((x) => x.op.id));
  return {
    plan: planRow(ledger, status, today),
    className: ledger.classes.find((c) => c.id === status.security_class_id)?.name ?? null,
    holders,
    documents: documentsOf(input.operationDocuments.filter((d) => planOps.has(d.operation_id)).map((d) => d.document_id)),
  };
}
