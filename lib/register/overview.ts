// Company overview for the admin home page: headline figures, ownership by holder group, funding
// rounds and the company-wide vesting curve. Pure (no I/O, no company figure): the server loads
// the register, the accounts, the facts and the grants' vesting terms, calls companyOverview() and
// passes the plain result to the client component. Every holding and pool figure comes from
// capTable() / poolStatus() in ./ledger.
import { addMonthsUTC, parseDateOnly, toDateOnly, vestedSharesAt } from "@/lib/calculations";
import type { FundingRound } from "@/lib/company-facts";
import { applyRatio, capTable, postedInOrder, type LedgerClass, type LedgerData } from "./ledger";

export const HOLDER_GROUPS = ["founder", "investor", "employee", "other"] as const;
export type HolderGroup = (typeof HOLDER_GROUPS)[number];
/** Ownership slices: the holder groups, plus the pools' unallocated rights (fully diluted only). */
export type OwnershipGroup = HolderGroup | "pool";

export interface OverviewAccount {
  id: string;
  display_name: string;
  holder_group: HolderGroup | null;
}

/** Terms in force for one grant line (the latest row of register_grant_vesting). */
export interface GrantVesting {
  line_id: string;
  vesting_start_date: string;
  cliff_months: number;
  total_months: number;
  /** Vesting stops on this date (the holder left); null or absent while it runs to the end of the schedule. */
  vesting_end_date?: string | null;
}

export interface OverviewInput {
  ledger: LedgerData;
  accounts: OverviewAccount[];
  rounds: FundingRound[];
  vesting: GrantVesting[];
  /** YYYY-MM-DD */
  today: string;
  /** Recorded company valuation (company_facts), used when no round has a valuation. */
  valuation?: number | null;
}

export interface OwnershipSlice {
  group: OwnershipGroup;
  shares: number;
  pct: number;
}
export interface OwnershipHolder {
  name: string;
  group: HolderGroup;
  shares: number;
  pct: number;
}
export interface OwnershipView {
  total: number;
  groups: OwnershipSlice[];
  /** The five largest holders. */
  top: OwnershipHolder[];
  /** Everyone else, together; null when there are five holders or fewer. */
  rest: { shares: number; pct: number } | null;
}

export interface RoundRow {
  name: string;
  date: string | null;
  pricePerShare: number | null;
  raised: number | null;
  postMoney: number | null;
  /** Price per share over the previous round's. */
  stepUp: number | null;
}

export interface VestingPoint {
  /** YYYY-MM-DD */
  date: string;
  granted: number;
  /** Up to today. */
  vested: number | null;
  /** From today on. */
  scheduled: number | null;
}
/** One holder's rights today: granted net of rights returned or lapsed, and vested on the recorded terms. */
export interface VestingHolder {
  name: string;
  granted: number;
  vested: number;
  /** Earliest vesting start among the holder's grants; null when no terms are recorded. */
  start: string | null;
  /** Date the last grant is fully vested, or stopped vesting when that came first; null when no terms are recorded. */
  end: string | null;
  /** True when vesting stopped before the end of the schedule (a recorded vesting end date). */
  stopped: boolean;
}
export interface VestingView {
  today: string;
  granted: number;
  vested: number;
  /** Grants with no vesting terms recorded: left out of vested. */
  grantsWithoutTerms: number;
  points: VestingPoint[];
  /** Holders with rights today, largest first. */
  holders: VestingHolder[];
}

export interface CompanyOverview {
  asOf: string;
  figures: {
    fullyDilutedShares: number;
    shareholders: number;
    postMoneyValuation: number | null;
    totalRaised: number | null;
  };
  ownership: { fullyDiluted: OwnershipView; issued: OwnershipView };
  rounds: RoundRow[];
  /** Share plans (pools) in the register: the overview links to their page when there is one. */
  planCount: number;
  vesting: VestingView | null;
}

const GROUP_ORDER: OwnershipGroup[] = ["founder", "investor", "employee", "other", "pool"];
const pct = (n: number, total: number) => (total > 0 ? (100 * n) / total : 0);

/** Shares a quantity of a class stands for: shares as is, rights at their ratio (null if set per conversion). */
function asShares(c: LedgerClass | undefined, q: number): number | null {
  if (!c) return null;
  if (c.category === "share") return q;
  return c.exercise_ratio_numerator && c.exercise_ratio_denominator ? applyRatio(q, c.exercise_ratio_numerator, c.exercise_ratio_denominator, "down") : null;
}

function ownershipView(perHolder: Map<string, number>, pool: number, accounts: Map<string, OverviewAccount>): OwnershipView {
  const holders = [...perHolder.entries()]
    .filter(([, shares]) => shares > 0)
    .map(([id, shares]) => ({ name: accounts.get(id)?.display_name ?? "Unknown holder", group: accounts.get(id)?.holder_group ?? "other", shares }))
    .sort((a, b) => b.shares - a.shares || a.name.localeCompare(b.name));
  const total = holders.reduce((s, h) => s + h.shares, 0) + pool;
  const byGroup = new Map<OwnershipGroup, number>();
  for (const h of holders) byGroup.set(h.group, (byGroup.get(h.group) ?? 0) + h.shares);
  if (pool > 0) byGroup.set("pool", pool);
  const top = holders.slice(0, 5);
  const restShares = holders.slice(5).reduce((s, h) => s + h.shares, 0);
  return {
    total,
    groups: GROUP_ORDER.filter((g) => (byGroup.get(g) ?? 0) > 0).map((g) => ({ group: g, shares: byGroup.get(g)!, pct: pct(byGroup.get(g)!, total) })),
    top: top.map((h) => ({ ...h, pct: pct(h.shares, total) })),
    rest: holders.length > 5 ? { shares: restShares, pct: pct(restShares, total) } : null,
  };
}

/** Funding rounds with the amount raised at each round's price, from the register's priced issuances. */
export function roundRows(rounds: FundingRound[], ledger: LedgerData): RoundRow[] {
  const ordered = rounds.every((r) => r.date) ? [...rounds].sort((a, b) => a.date!.localeCompare(b.date!)) : [...rounds];
  const shareClass = new Set(ledger.classes.filter((c) => c.category === "share").map((c) => c.id));
  const posted = postedInOrder(ledger.operations);
  const corrections = new Map(posted.filter((o) => o.corrects_operation_id).map((o) => [o.corrects_operation_id!, o.id]));
  const raised = new Map<number, number>();
  for (const op of posted) {
    if (op.kind !== "issuance" || !op.unit_price || op.unit_price <= 0) continue;
    const price = op.unit_price;
    const candidates = ordered.map((r, i) => ({ r, i })).filter(({ r }) => r.sharePrice > 0 && Math.abs(r.sharePrice - price) < 1e-6);
    if (candidates.length === 0) continue;
    // Two rounds at the same price: the one dated closest to the issuance.
    const distance = (d: string | null) => (d ? Math.abs(parseDateOnly(d.padEnd(10, "-01").slice(0, 10)).getTime() - parseDateOnly(op.effective_date).getTime()) : Number.MAX_SAFE_INTEGER);
    const { i } = candidates.sort((a, b) => distance(a.r.date) - distance(b.r.date))[0];
    // A corrected issuance counts with its correction (reversal and replacement lines).
    const opIds = new Set([op.id, corrections.get(op.id)].filter(Boolean) as string[]);
    const quantity = ledger.lines.filter((l) => opIds.has(l.operation_id) && shareClass.has(l.security_class_id)).reduce((s, l) => s + l.quantity, 0);
    raised.set(i, (raised.get(i) ?? 0) + Math.round(quantity * price * 100) / 100);
  }
  return ordered.map((r, i) => {
    const prev = ordered[i - 1];
    const price = r.sharePrice > 0 ? r.sharePrice : null;
    return {
      name: r.name,
      date: r.date,
      pricePerShare: price,
      raised: raised.has(i) ? raised.get(i)! : null,
      postMoney: r.valuation > 0 ? r.valuation : null,
      stepUp: price !== null && prev && prev.sharePrice > 0 ? price / prev.sharePrice : null,
    };
  });
}

const monthEnd = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));

/**
 * Rights granted (net of rights returned or forfeited) and rights vested, for all holders, month
 * by month, with a point on today. Vesting follows each grant's recorded terms (linear monthly
 * after the cliff) and stops on the grant's vesting end date when one is recorded (the holder
 * left); a holder never vests more than they were granted net. Grants without terms count as
 * granted but not as vested.
 */
export function vestingView(ledger: LedgerData, terms: GrantVesting[], today: string, names: Map<string, string> = new Map()): VestingView | null {
  const posted = new Map(postedInOrder(ledger.operations).map((o) => [o.id, o]));
  const poolLines = ledger.lines.filter((l) => posted.has(l.operation_id) && (l.pool_effect === "grant" || l.pool_effect === "return" || l.pool_effect === "forfeit"));
  const reversed = new Set(ledger.lines.filter((l) => posted.has(l.operation_id) && l.reverses_line_id).map((l) => l.reverses_line_id!));
  const grants = poolLines.filter((l) => l.pool_effect === "grant" && l.quantity > 0 && !(l.id && reversed.has(l.id)));
  if (grants.length === 0) return null;
  const termsOf = new Map(terms.map((t) => [t.line_id, t]));
  const withTerms = grants
    .filter((g) => g.id && termsOf.has(g.id))
    .map((g) => {
      const t = termsOf.get(g.id!)!;
      const start = parseDateOnly(t.vesting_start_date);
      const fullyVested = addMonthsUTC(start, t.total_months);
      const stop = t.vesting_end_date ? parseDateOnly(t.vesting_end_date) : null;
      return {
        account: g.account_id,
        shares: g.quantity,
        start,
        stop,
        // The date nothing more vests: the end of the schedule, or the vesting end date when it comes first.
        end: stop && stop < fullyVested ? stop : fullyVested,
        terms: { cliffMonths: t.cliff_months, totalMonths: t.total_months, yearlyPercentages: [] as number[] },
      };
    });
  const dateOf = (l: { operation_id: string }) => posted.get(l.operation_id)!.effective_date;

  const netGranted = (at: string) => {
    const byAccount = new Map<string, number>();
    for (const l of poolLines) if (dateOf(l) <= at) byAccount.set(l.account_id, (byAccount.get(l.account_id) ?? 0) + l.quantity);
    return byAccount;
  };
  const valuesAt = (at: string) => {
    const net = netGranted(at);
    const atDate = parseDateOnly(at);
    const vestedBy = new Map<string, number>();
    for (const g of withTerms) vestedBy.set(g.account, (vestedBy.get(g.account) ?? 0) + (g.start <= atDate ? vestedSharesAt({ shares: g.shares, vestingStartDate: g.start, terminationDate: g.stop }, g.terms, atDate) : 0));
    const perHolder = new Map<string, { granted: number; vested: number }>();
    for (const [account, n] of net) if (n > 0) perHolder.set(account, { granted: n, vested: Math.max(0, Math.min(vestedBy.get(account) ?? 0, n)) });
    let granted = 0;
    let vested = 0;
    for (const h of perHolder.values()) {
      granted += h.granted;
      vested += h.vested;
    }
    return { granted, vested, perHolder };
  };

  const starts = [...grants.map(dateOf), ...withTerms.map((g) => toDateOnly(g.start))].sort();
  const ends = [today, ...withTerms.map((g) => toDateOnly(g.end))].sort();
  const first = parseDateOnly(starts[0]);
  const last = monthEnd(parseDateOnly(ends[ends.length - 1]));
  const dates = new Set<string>();
  for (let m = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1)); m <= last; m = addMonthsUTC(m, 1)) dates.add(toDateOnly(monthEnd(m)));
  if (today >= starts[0]) dates.add(today);
  const points = [...dates].sort().map((date) => {
    const v = valuesAt(date);
    return { date, granted: v.granted, vested: date <= today ? v.vested : null, scheduled: date >= today ? v.vested : null };
  });
  const now = valuesAt(today);
  const holders = [...now.perHolder.entries()]
    .map(([account, h]) => {
      const own = withTerms.filter((g) => g.account === account);
      const startDates = own.map((g) => toDateOnly(g.start)).sort();
      const endDates = own.map((g) => toDateOnly(g.end)).sort();
      const stopped = own.some((g) => g.stop !== null && g.stop < addMonthsUTC(g.start, g.terms.totalMonths));
      return { name: names.get(account) ?? "Unknown holder", granted: h.granted, vested: h.vested, start: startDates[0] ?? null, end: endDates[endDates.length - 1] ?? null, stopped };
    })
    .sort((a, b) => b.granted - a.granted || a.name.localeCompare(b.name));
  return { today, granted: now.granted, vested: now.vested, grantsWithoutTerms: grants.length - withTerms.length, points, holders };
}

export function companyOverview(input: OverviewInput): CompanyOverview {
  const { ledger, today } = input;
  const cut = { asOf: today };
  const table = capTable(ledger, cut);
  const classOf = new Map(ledger.classes.map((c) => [c.id, c]));
  const accounts = new Map(input.accounts.map((a) => [a.id, a]));

  const issued = new Map<string, number>();
  const diluted = new Map<string, number>();
  for (const h of table.holdings) {
    const c = classOf.get(h.security_class_id);
    const s = asShares(c, h.quantity);
    if (c?.category === "share") issued.set(h.account_id, (issued.get(h.account_id) ?? 0) + h.quantity);
    if (s !== null) diluted.set(h.account_id, (diluted.get(h.account_id) ?? 0) + s);
  }
  const pool = table.pools.reduce((sum, p) => sum + (p.available > 0 ? (asShares(classOf.get(p.security_class_id), p.available) ?? 0) : 0), 0);

  const rounds = roundRows(input.rounds, ledger);
  const known = rounds.filter((r) => r.raised !== null);
  const lastValued = [...rounds].reverse().find((r) => r.postMoney !== null);

  return {
    asOf: today,
    figures: {
      fullyDilutedShares: table.fully_diluted,
      shareholders: [...issued.values()].filter((q) => q > 0).length,
      postMoneyValuation: lastValued?.postMoney ?? (input.valuation && input.valuation > 0 ? input.valuation : null),
      totalRaised: known.length ? known.reduce((s, r) => s + r.raised!, 0) : null,
    },
    ownership: {
      fullyDiluted: ownershipView(diluted, pool, accounts),
      issued: ownershipView(issued, 0, accounts),
    },
    rounds,
    planCount: ledger.pools.length,
    vesting: vestingView(ledger, input.vesting, today, new Map(input.accounts.map((a) => [a.id, a.display_name]))),
  };
}
