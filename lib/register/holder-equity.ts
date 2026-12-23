// One holder's equity from the register: each grant with its terms and signed document, what is
// vested, and the vesting curve. Pure (no I/O, no company figure): the server loads the rows
// (holder-equity.server.ts) for the holder themself or for an admin, and both see the same figures.
//
// Rules:
//   - a grant counts as soon as it is posted. Without its signed document it is "pending signature";
//   - vesting follows the grant's recorded terms, never an invented schedule;
//   - per plan, a holder never vests more than they were granted net of rights given back.
import { addMonthsUTC, parseDateOnly, toDateOnly, vestedSharesAt } from "@/lib/calculations";
import type { InstrumentKind } from "@/lib/instruments";
import { holdings, postedInOrder, termsAt, type LedgerData } from "./ledger";
import type { GrantVesting } from "./overview";

export interface GrantDocument {
  id: string;
  title: string;
}

/** An active signed original linked to a grant line, its document readable (not archived). */
export interface SignedDocument extends GrantDocument {
  line_id: string;
  signed_on: string | null;
}

export interface HolderGrant {
  lineId: string;
  plan: string;
  kind: InstrumentKind | null;
  grantedOn: string;
  quantity: number;
  exercisePrice: number | null;
  /** Null when no terms are recorded. */
  vesting: { start: string; cliffMonths: number; totalMonths: number; firstVesting: string; fullyVested: string; stoppedOn: string | null } | null;
  /** Vested today on the recorded terms, never more than its plan has left; null when there are none. */
  vested: number | null;
  /** Every right of its plan was given back: nothing is left to vest or to sign. */
  returned: boolean;
  signed: boolean;
  signedOn: string | null;
  documents: GrantDocument[];
}

export interface HolderMovement {
  date: string;
  plan: string;
  kind: "return" | "forfeit" | "exercise";
  quantity: number;
}

export interface HolderEquity {
  today: string;
  /** Granted, net of rights given back. */
  granted: number;
  /** Rights held today: granted net, less exercised. */
  held: number;
  exercised: number;
  vested: number;
  /** Granted without a signed document, net of rights given back. */
  pendingSignature: number;
  next: { date: string; quantity: number } | null;
  /** Vested rights not exercised, at the company's share price less the exercise price. Null when a price is missing. */
  gain: { value: number; sharePrice: number } | null;
  /** Newest first. */
  grants: HolderGrant[];
  movements: HolderMovement[];
  /** Vested total on each date it can change, from the first grant to the end of the last schedule. */
  curve: { date: string; vested: number }[];
  /** Shares held (not rights), by class. */
  shares: { name: string; quantity: number }[];
}

export interface HolderEquityInput {
  ledger: Pick<LedgerData, "classes" | "operations" | "lines" | "pools" | "terms">;
  accountId: string;
  vesting: GrantVesting[];
  signed: SignedDocument[];
  /** YYYY-MM-DD */
  today: string;
  /** The company's recorded share price; null when none is recorded. */
  sharePrice: number | null;
}

export function holderEquity(input: HolderEquityInput): HolderEquity {
  const { ledger, accountId, today } = input;
  const posted = new Map(postedInOrder(ledger.operations).map((o) => [o.id, o]));
  const own = ledger.lines.filter((l) => l.account_id === accountId && posted.has(l.operation_id));
  const dateOf = (l: { operation_id: string }) => posted.get(l.operation_id)!.effective_date;
  const reversed = new Set(own.map((l) => l.reverses_line_id).filter(Boolean));
  const pools = new Map(ledger.pools.map((p) => [p.id, p]));
  const classes = new Map(ledger.classes.map((c) => [c.id, c]));
  const terms = new Map(input.vesting.map((v) => [v.line_id, v]));
  const signedBy = new Map<string, SignedDocument[]>();
  for (const s of input.signed) signedBy.set(s.line_id, [...(signedBy.get(s.line_id) ?? []), s]);

  const poolLines = own.filter((l) => l.pool_id && l.pool_effect && dateOf(l) <= today);
  // A grant a correction reversed is left out: its replacement line is the grant.
  const standing = poolLines.filter((l) => l.pool_effect === "grant" && l.quantity > 0 && l.id && !reversed.has(l.id));

  const vestedAt = (lineId: string, quantity: number, at: string): number => {
    const t = terms.get(lineId);
    if (!t || t.vesting_start_date > at) return 0;
    return vestedSharesAt(
      { shares: quantity, vestingStartDate: parseDateOnly(t.vesting_start_date), terminationDate: t.vesting_end_date ? parseDateOnly(t.vesting_end_date) : null },
      { cliffMonths: t.cliff_months, totalMonths: t.total_months, yearlyPercentages: [] },
      parseDateOnly(at)
    );
  };
  const sum = (ls: typeof poolLines) => ls.reduce((s, l) => s + l.quantity, 0);
  const isNet = (l: (typeof poolLines)[number]) => l.pool_effect !== "exercise";
  const poolIds = [...new Set(poolLines.map((l) => l.pool_id!))];
  const vestedByPool = (at: string) =>
    new Map(
      poolIds.map((id) => {
        const net = sum(poolLines.filter((l) => l.pool_id === id && isNet(l) && dateOf(l) <= at));
        const vested = standing.filter((l) => l.pool_id === id && dateOf(l) <= at).reduce((s, l) => s + vestedAt(l.id!, l.quantity, at), 0);
        return [id, Math.max(0, Math.min(net, vested))];
      })
    );
  const nowByPool = vestedByPool(today);
  const total = (at: string) => [...vestedByPool(at).values()].reduce((s, v) => s + v, 0);

  const grants: HolderGrant[] = standing
    .map((l) => {
      const t = terms.get(l.id!);
      const start = t ? parseDateOnly(t.vesting_start_date) : null;
      const docs = signedBy.get(l.id!) ?? [];
      const end = t && start ? toDateOnly(addMonthsUTC(start, t.total_months)) : null;
      return {
        lineId: l.id!,
        plan: pools.get(l.pool_id!)?.name ?? classes.get(l.security_class_id)?.name ?? "",
        kind: classes.get(l.security_class_id)?.kind ?? null,
        grantedOn: dateOf(l),
        quantity: l.quantity,
        exercisePrice: termsAt(ledger, l.security_class_id, today)?.exercise_price ?? null,
        vesting:
          t && start && end
            ? {
                start: t.vesting_start_date,
                cliffMonths: t.cliff_months,
                totalMonths: t.total_months,
                firstVesting: toDateOnly(addMonthsUTC(start, t.total_months === 0 ? 0 : Math.max(1, t.cliff_months))),
                fullyVested: end,
                stoppedOn: t.vesting_end_date && t.vesting_end_date < end ? t.vesting_end_date : null,
              }
            : null,
        vested: t ? Math.min(vestedAt(l.id!, l.quantity, today), nowByPool.get(l.pool_id!)!) : null,
        returned: sum(poolLines.filter((x) => x.pool_id === l.pool_id && isNet(x))) <= 0,
        signed: docs.length > 0,
        signedOn: docs.map((d) => d.signed_on).filter((d): d is string => !!d).sort().at(-1) ?? null,
        documents: docs.map((d) => ({ id: d.id, title: d.title })),
      };
    })
    .sort((a, b) => b.grantedOn.localeCompare(a.grantedOn) || b.quantity - a.quantity);

  // Every date the total can move: each month of each schedule, each movement, today.
  const dates = new Set<string>([today, ...poolLines.map(dateOf)]);
  for (const g of grants) {
    if (!g.vesting) continue;
    dates.add(g.vesting.start);
    const start = parseDateOnly(g.vesting.start);
    for (let m = Math.max(1, g.vesting.cliffMonths); m <= g.vesting.totalMonths; m++) {
      const d = toDateOnly(addMonthsUTC(start, m));
      if (g.vesting.stoppedOn && d > g.vesting.stoppedOn) break;
      dates.add(d);
    }
  }
  const curve = grants.some((g) => g.vesting) ? [...dates].sort().map((date) => ({ date, vested: total(date) })) : [];

  const vested = [...nowByPool.values()].reduce((s, v) => s + v, 0);
  const upcoming = curve.find((p) => p.date > today && p.vested > vested);
  const exercised = 0 - sum(poolLines.filter((l) => l.pool_effect === "exercise"));
  const granted = sum(poolLines.filter(isNet));

  // Per plan, no more than what is left of it: rights given back wait for no signature.
  const pending = poolIds.reduce((s, id) => {
    const unsigned = sum(standing.filter((l) => l.pool_id === id && !signedBy.has(l.id!)));
    return s + Math.max(0, Math.min(unsigned, sum(poolLines.filter((l) => l.pool_id === id && isNet(l)))));
  }, 0);

  let gain: HolderEquity["gain"] = input.sharePrice && input.sharePrice > 0 && grants.length > 0 ? { value: 0, sharePrice: input.sharePrice } : null;
  for (const id of poolIds) {
    if (!gain) break;
    // An exercise price is per underlying share (validate.ts splits it with the share).
    const t = termsAt(ledger, pools.get(id)?.security_class_id ?? "", today);
    const used = 0 - sum(poolLines.filter((l) => l.pool_id === id && l.pool_effect === "exercise"));
    const open = Math.max(0, nowByPool.get(id)! - used);
    if (open === 0) continue;
    if (!t || t.exercise_price === null || !t.ratio_numerator || !t.ratio_denominator) gain = null;
    else gain.value += Math.max(0, ((open * t.ratio_numerator) / t.ratio_denominator) * (gain.sharePrice - t.exercise_price));
  }

  const shares = [...(holdings(ledger, { asOf: today }).get(accountId) ?? new Map<string, number>())]
    .filter(([c, q]) => q > 0 && classes.get(c)?.category === "share")
    .map(([c, q]) => ({ name: classes.get(c)!.name, quantity: q }))
    .sort((a, b) => b.quantity - a.quantity);

  return {
    today,
    granted,
    held: granted - exercised,
    exercised,
    vested,
    pendingSignature: pending,
    next: upcoming ? { date: upcoming.date, quantity: upcoming.vested - vested } : null,
    gain,
    grants,
    movements: poolLines
      .filter((l) => l.pool_effect !== "grant")
      .map((l) => ({ date: dateOf(l), plan: pools.get(l.pool_id!)?.name ?? "", kind: l.pool_effect as HolderMovement["kind"], quantity: l.quantity }))
      .sort((a, b) => b.date.localeCompare(a.date)),
    curve,
    shares,
  };
}
