// Mapping between DB rows, the JSON the API returns, and the client Allocation.
import type { DbAllocation } from "@/lib/database.types";
import type { Allocation, EquityType } from "@/lib/calculations";
import { calculateAllocation, parseDateOnly, resolveTerms, todayUTC, vestedSharesAt } from "@/lib/calculations";
import type { CompanyFacts, VestingTerms } from "@/lib/company-facts";
import { pendingExerciseAmount } from "@/lib/pending-exercise";
import { effectiveVesting, grantVestingFromRow, vestingForApi, type EffectiveVesting, type VestingApi } from "@/lib/vesting";

export interface ApiAllocation {
  id: string;
  grantDate: string;
  vestingStartDate: string;
  signatureDate: string | null;
  shares: number;
  equityType: EquityType;
  strikePrice: number;
  subscriptionPrice: number;
  status: "signed" | "promised";
  grantReference: string | null;
  cliffMonths: number | null;
  vestingMonths: number | null;
  vestingYearlyPct: number[] | null;
  terminationDate: string | null;
  cancelledAt: string | null;
  sourceDocument: string | null;
  verifiedAt: string | null;
  exercisedShares: number;
  exerciseDate: string | null;
  exercisePrice: number | null;
  lapsedShares: number;
  lapsedDate: string | null;
  /** Shares committed to exercise, proof not yet on file. Not exercised and not lapsed. */
  pendingExerciseShares: number;
  /** Expected or declared exercise date. Null when unknown or when nothing is pending. */
  pendingExerciseDate: string | null;
  pendingExerciseNote: string | null;
  /** Derived: pending shares x strike price, what the holder will pay to exercise them. */
  pendingExerciseAmount: number;
  /**
   * Derived. `pending_exercise` wins over outstanding / partial states while any shares
   * are pending. A grant that is fully exercised or fully lapsed keeps that state.
   */
  exerciseState: ExerciseState;
}

export type ExerciseState =
  | "outstanding"
  | "pending_exercise"
  | "partially_exercised"
  | "exercised"
  | "partially_lapsed"
  | "lapsed";

export function exerciseState(
  shares: number,
  exercised: number,
  lapsed: number,
  pending = 0
): ExerciseState {
  if (shares > 0 && exercised >= shares) return "exercised";
  if (shares > 0 && lapsed >= shares) return "lapsed";
  if (pending > 0) return "pending_exercise";
  if (exercised > 0) return "partially_exercised";
  if (lapsed > 0) return "partially_lapsed";
  return "outstanding";
}

export function dbToApi(row: DbAllocation): ApiAllocation {
  return {
    id: row.id,
    grantDate: row.grant_date,
    vestingStartDate: row.vesting_start_date ?? row.grant_date,
    signatureDate: row.signature_date,
    shares: row.shares,
    equityType: row.equity_type,
    strikePrice: Number(row.strike_price),
    subscriptionPrice: Number(row.subscription_price ?? 0),
    status: row.status,
    grantReference: row.grant_reference,
    cliffMonths: row.cliff_months,
    vestingMonths: row.vesting_months,
    vestingYearlyPct: row.vesting_yearly_pct ? row.vesting_yearly_pct.map(Number) : null,
    terminationDate: row.termination_date,
    cancelledAt: row.cancelled_at,
    sourceDocument: row.source_document,
    verifiedAt: row.verified_at,
    exercisedShares: row.exercised_shares ?? 0,
    exerciseDate: row.exercise_date ?? null,
    exercisePrice: row.exercise_price == null ? null : Number(row.exercise_price),
    lapsedShares: row.lapsed_shares ?? 0,
    lapsedDate: row.lapsed_date ?? null,
    pendingExerciseShares: row.pending_exercise_shares ?? 0,
    pendingExerciseDate: row.pending_exercise_date ?? null,
    pendingExerciseNote: row.pending_exercise_note ?? null,
    pendingExerciseAmount: pendingExerciseAmount(row.pending_exercise_shares ?? 0, Number(row.strike_price)),
    exerciseState: exerciseState(
      row.shares,
      row.exercised_shares ?? 0,
      row.lapsed_shares ?? 0,
      row.pending_exercise_shares ?? 0
    ),
  };
}

export function apiToAllocation(a: ApiAllocation): Allocation {
  const vesting: Allocation["vesting"] = {};
  if (a.cliffMonths != null) vesting.cliffMonths = a.cliffMonths;
  if (a.vestingMonths != null) vesting.totalMonths = a.vestingMonths;
  if (a.vestingYearlyPct != null) vesting.yearlyPercentages = a.vestingYearlyPct;
  return {
    id: a.id,
    grantDate: parseDateOnly(a.grantDate),
    vestingStartDate: parseDateOnly(a.vestingStartDate ?? a.grantDate),
    shares: a.shares,
    equityType: a.equityType,
    strikePrice: a.strikePrice,
    subscriptionPrice: a.subscriptionPrice ?? 0,
    status: a.status,
    grantReference: a.grantReference ?? undefined,
    vesting,
    terminationDate: a.terminationDate ? parseDateOnly(a.terminationDate) : null,
    exercisedShares: a.exercisedShares ?? 0,
    exercisePrice: a.exercisePrice ?? null,
    lapsedShares: a.lapsedShares ?? 0,
    pendingExerciseShares: a.pendingExerciseShares ?? 0,
    pendingExerciseDate: a.pendingExerciseDate ? parseDateOnly(a.pendingExerciseDate) : null,
    pendingExerciseNote: a.pendingExerciseNote ?? null,
  };
}

// ---------------------------------------------------------------------------
// Admin display: one grant's position today, and what a departure date does to it.
// ---------------------------------------------------------------------------

/** One grant as the admin tables show it. All counts are shares. */
export interface GrantPosition {
  /** Shares on the grant letter. */
  granted: number;
  /**
   * Vested today (stops at the departure date). Exercised shares always count as vested.
   * Null when the grant's vesting is not recorded: no vested figure is invented.
   */
  vested: number | null;
  exercised: number;
  lapsed: number;
  /** Unvested shares lost at a past departure date. */
  forfeited: number;
  /** Still held and not exercised: granted - lapsed - forfeited - exercised. */
  remaining: number;
  terminationDate: string | null;
  /** How the grant vests (with its source), or not recorded. */
  vesting: EffectiveVesting;
  vestingApi: VestingApi;
}

export function grantPosition(row: DbAllocation, facts: CompanyFacts, now: Date = todayUTC()): GrantPosition {
  const calc = calculateAllocation(apiToAllocation(dbToApi(row)), facts, now);
  const vesting = effectiveVesting(grantVestingFromRow(row), facts);
  const lapsed = row.lapsed_shares ?? 0;
  const forfeited = Math.max(0, row.shares - lapsed - calc.shares);
  return {
    vesting,
    vestingApi: vestingForApi(vesting),
    granted: row.shares,
    vested: vesting.recorded ? calc.vestedShares : null,
    exercised: calc.exercisedShares,
    lapsed,
    forfeited,
    remaining: Math.max(0, calc.shares - calc.exercisedShares),
    terminationDate: row.termination_date ?? null,
  };
}

/** What setting (or clearing) a departure date does to one grant. */
export interface TerminationImpact {
  grantId: string;
  shares: number;
  terminationBefore: string | null;
  terminationAfter: string | null;
  /**
   * Vested on the departure date (all held shares when the date is cleared). Null when the grant's
   * vesting is not recorded: the forfeiture cannot be computed and no figure is invented.
   */
  vestedAtTermination: number | null;
  /** Unvested shares that stop vesting and are forfeited on that date. Null: vesting not recorded. */
  forfeited: number | null;
  /** Forfeited before the change (0 when no date was set). Null: vesting not recorded. */
  forfeitedBefore: number | null;
  /** False when the grant has no vesting terms and the company no recorded default. */
  vestingRecorded: boolean;
}

type TerminationGrant = Pick<
  DbAllocation,
  "id" | "shares" | "grant_date" | "vesting_start_date" | "cliff_months" | "vesting_months" | "vesting_yearly_pct" | "lapsed_shares" | "termination_date"
>;

function forfeitedAt(grant: TerminationGrant, date: string | null, defaults: VestingTerms | null): { vested: number; forfeited: number } {
  const held = grant.shares - (grant.lapsed_shares ?? 0);
  if (!date) return { vested: held, forfeited: 0 };
  const terms = resolveTerms(
    {
      ...(grant.cliff_months != null ? { cliffMonths: grant.cliff_months } : {}),
      ...(grant.vesting_months != null ? { totalMonths: grant.vesting_months } : {}),
      ...(grant.vesting_yearly_pct != null ? { yearlyPercentages: grant.vesting_yearly_pct.map(Number) } : {}),
    },
    defaults
  );
  const end = parseDateOnly(date);
  const vested = vestedSharesAt(
    { shares: grant.shares, vestingStartDate: parseDateOnly(grant.vesting_start_date ?? grant.grant_date), terminationDate: end, lapsedShares: grant.lapsed_shares ?? 0 },
    terms,
    end
  );
  return { vested, forfeited: Math.max(0, held - vested) };
}

export function terminationImpact(grant: TerminationGrant, terminationAfter: string | null, defaults: VestingTerms | null): TerminationImpact {
  const base = { grantId: grant.id, shares: grant.shares, terminationBefore: grant.termination_date ?? null, terminationAfter };
  // No recorded schedule: what vested on the departure date is unknown. Say so, invent nothing.
  if (!effectiveVesting(grantVestingFromRow(grant), { defaultVesting: defaults }).recorded) {
    const held = grant.shares - (grant.lapsed_shares ?? 0);
    return {
      ...base,
      vestedAtTermination: terminationAfter ? null : held,
      forfeited: terminationAfter ? null : 0,
      forfeitedBefore: grant.termination_date ? null : 0,
      vestingRecorded: false,
    };
  }
  const after = forfeitedAt(grant, terminationAfter, defaults);
  const before = forfeitedAt(grant, grant.termination_date ?? null, defaults);
  return {
    ...base,
    vestedAtTermination: after.vested,
    forfeited: after.forfeited,
    forfeitedBefore: before.forfeited,
    vestingRecorded: true,
  };
}

/** A holder's departure, from their active grants: set when every active grant carries a date. */
export interface HolderDeparture {
  terminationDate: string;
  /** "left" once the date is today or past, "leaving" before. */
  status: "left" | "leaving";
}

export function holderDeparture(
  grants: Pick<DbAllocation, "termination_date" | "cancelled_at">[],
  today: string = new Date().toISOString().slice(0, 10)
): HolderDeparture | null {
  const active = grants.filter((g) => !g.cancelled_at);
  if (!active.length || active.some((g) => !g.termination_date)) return null;
  const terminationDate = active.map((g) => g.termination_date as string).sort().at(-1)!;
  return { terminationDate, status: terminationDate <= today ? "left" : "leaving" };
}
