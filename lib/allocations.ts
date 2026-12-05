// Mapping between DB rows, the JSON the API returns, and the client Allocation.
import type { DbAllocation } from "@/lib/database.types";
import type { Allocation, EquityType } from "@/lib/calculations";
import { parseDateOnly } from "@/lib/calculations";
import { pendingExerciseAmount } from "@/lib/pending-exercise";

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
