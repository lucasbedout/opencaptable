// What the employee dashboard headline and the BSPCE notice show. Pure, client-safe, unit-tested.
import { addMonthsUTC, fullMonthsBetween, type AllocationCalculations, type EquityCalculations } from "@/lib/calculations";

export type VestingCoverage = "all" | "some" | "none";

export interface ValueSummary {
  /** Which grants have a recorded vesting schedule. */
  coverage: VestingCoverage;
  /** Grants without recorded vesting. */
  unrecordedGrants: number;
  /** The share price is recorded (> 0). */
  priceKnown: boolean;
  vestedShares: number;
  /** Vested shares at the last-round price. */
  vestedValue: number;
  /** vestedValue minus what the vested shares cost to exercise. */
  vestedGain: number;
  vestedCost: number;
  /** Every held share at the last-round price ("if fully vested"). */
  fullValue: number;
  fullGain: number;
  fullCost: number;
}

export function valueSummary(calc: Pick<EquityCalculations, "allocations" | "totalShares">, sharePrice: number): ValueSummary {
  const recorded = calc.allocations.filter((a) => a.scheduleRecorded);
  const coverage: VestingCoverage =
    recorded.length === calc.allocations.length ? "all" : recorded.length === 0 ? "none" : "some";
  const sum = (list: AllocationCalculations[], f: (a: AllocationCalculations) => number) => list.reduce((s, a) => s + f(a), 0);
  // Vested: grants with a recorded schedule, plus shares already exercised on the others (owned outright).
  const vestedShares = sum(calc.allocations, (a) => a.vestedShares);
  const vestedCost = sum(calc.allocations, (a) => a.vestedExerciseCost);
  const fullCost = sum(calc.allocations, (a) => a.exerciseCost);
  const price = sharePrice > 0 ? sharePrice : 0;
  const vestedValue = vestedShares * price;
  const fullValue = calc.totalShares * price;
  return {
    coverage,
    unrecordedGrants: calc.allocations.length - recorded.length,
    priceKnown: price > 0,
    vestedShares,
    vestedValue,
    vestedGain: vestedValue - vestedCost,
    vestedCost,
    fullValue,
    fullGain: fullValue - fullCost,
    fullCost,
  };
}

/**
 * "+42% on the exercise cost", or null when there is no meaningful basis (no cost, no value, or a
 * rounded 0% that would contradict a non-zero gain).
 */
export function returnLabel(gain: number, cost: number, value: number): string | null {
  if (!(cost > 0) || !(value > 0) || !Number.isFinite(gain)) return null;
  const pct = (gain / cost) * 100;
  if (!Number.isFinite(pct)) return null;
  const rounded = Math.abs(pct) >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10;
  if (rounded === 0) return null;
  return `${rounded > 0 ? "+" : ""}${rounded}% on the exercise cost`;
}

export interface BspceSeniorityNotice {
  /** Earliest grant or vesting start among the BSPCE grants (proxy for the start at the company). */
  since: Date;
  /** The 3-year mark counted from `since`. */
  reachedOn: Date;
  monthsLeft: number;
}

/**
 * French BSPCE: the tax on the gain can be lower once the holder has 3 years at the company.
 * Shown only for BSPCE grants whose vesting is recorded, counted from their real dates, and only
 * before the 3-year mark. Null otherwise.
 */
export function bspceSeniorityNotice(allocations: AllocationCalculations[], now: Date): BspceSeniorityNotice | null {
  const bspce = allocations.filter((a) => a.equityType === "BSPCE" && a.scheduleRecorded);
  if (bspce.length === 0) return null;
  const since = bspce
    .flatMap((a) => [a.grantDate, a.vestingStartDate])
    .filter((d) => d instanceof Date && !isNaN(d.getTime()))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (!since) return null;
  const reachedOn = addMonthsUTC(since, 36);
  if (now >= reachedOn) return null;
  return { since, reachedOn, monthsLeft: Math.max(0, 36 - fullMonthsBetween(since, now)) };
}
