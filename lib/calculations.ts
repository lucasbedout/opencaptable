// Equity math. Pure functions, client-safe.
//
// Every company-level number (share price, fully diluted shares, default vesting,
// strike tiers) comes in through a CompanyFacts object loaded from the database
// (ADR-0003). Nothing here hard-codes an equity value.
//
// Dates: grants are calendar dates ("YYYY-MM-DD") parsed to UTC midnight. All date
// math below uses UTC components, so the result is identical for a viewer in Paris,
// Miami or Buenos Aires.

import type { CompanyFacts, VestingTerms, StrikeTier } from "./company-facts";
import { pendingExerciseAmount } from "./pending-exercise";
import { effectiveVesting, type EffectiveVesting } from "./vesting";

export type EquityType = "BSPCE" | "BSA" | "SO";

// Single allocation (grant)
export interface Allocation {
  id: string;
  /** Board / grant date. Legacy rows: same as vestingStartDate. */
  grantDate: Date;
  /** Vesting is counted from this date. */
  vestingStartDate: Date;
  shares: number;
  equityType: EquityType;
  strikePrice: number;
  /** Price paid per share to subscribe (BSA). 0 for BSPCE / SO. */
  subscriptionPrice: number;
  status: "signed" | "promised";
  grantReference?: string;
  /** Per-grant terms; missing fields come from the company's RECORDED default (lib/vesting.ts). */
  vesting?: Partial<VestingTerms>;
  /** Vesting stops at this date (leaver). */
  terminationDate?: Date | null;
  /** Shares already exercised (owned outright). */
  exercisedShares?: number;
  /** Price per share actually paid at exercise. Defaults to strikePrice. */
  exercisePrice?: number | null;
  /** Shares that can no longer be exercised (window expired / forfeited). */
  lapsedShares?: number;
  /**
   * Shares the holder has committed to exercise, proof not yet on file.
   * Still outstanding: not included in exercisedShares or lapsedShares.
   */
  pendingExerciseShares?: number;
  /** Expected or declared exercise date. */
  pendingExerciseDate?: Date | null;
  pendingExerciseNote?: string | null;
  /**
   * False forces "not recorded". Missing: decided by effectiveVesting (own terms, else the
   * company's recorded default_vesting, else not recorded). A grant whose vesting is not recorded
   * is still shown, but no vesting is computed or charted for it.
   */
  scheduleRecorded?: boolean;
}

export interface EquityData {
  allocations: Allocation[];
}

// Legacy single-allocation format (localStorage migration)
export interface LegacyEquityData {
  joinDate: Date;
  totalShares: number;
  equityType: EquityType;
}

export interface AllocationCalculations {
  id: string;
  grantDate: Date;
  vestingStartDate: Date;
  shares: number;
  equityType: EquityType;
  status: "signed" | "promised";
  grantReference?: string;
  /** Terms used for the math. Meaningless when scheduleRecorded is false: read `vesting`. */
  terms: VestingTerms;
  /** How this grant vests, with its source, or { recorded: false }. */
  vesting: EffectiveVesting;
  terminationDate: Date | null;
  strikePrice: string;
  strikePriceValue: number;
  subscriptionPrice: number;
  /** All shares at the last-round price. */
  currentValue: number;
  /** Vested shares at the last-round price. */
  vestedValue: number;
  /** shares * (strike + subscription) */
  exerciseCost: number;
  /** The part of exerciseCost that buys the vested shares. */
  vestedExerciseCost: number;
  netValue: number;
  vestedShares: number;
  /** Shares exercised (subset of shares). */
  exercisedShares: number;
  /** Shares that lapsed; already removed from shares. */
  lapsedShares: number;
  /** Committed to exercise, still outstanding. Not part of exercised or lapsed. */
  pendingExerciseShares: number;
  /** Pending shares x strike price: what the holder will pay to exercise them. */
  pendingExerciseAmount: number;
  pendingExerciseDate: Date | null;
  pendingExerciseNote: string | null;
  unvestedShares: number;
  vestingPercentage: number;
  monthsVested: number;
  isCliffMet: boolean;
  cliffDate: Date;
  vestingEndDate: Date;
  nextVestingMilestone: Date | null;
  /** See Allocation.scheduleRecorded. False: vested counts only exercised shares. */
  scheduleRecorded: boolean;
}

export interface EquityCalculations {
  totalShares: number;
  totalVestedShares: number;
  totalUnvestedShares: number;
  totalCurrentValue: number;
  totalVestedValue: number;
  totalExerciseCost: number;
  /** Exercise cost of the vested shares only. */
  totalVestedExerciseCost: number;
  totalNetValue: number;
  percentageOwnership: number;
  combinedVestingPercentage: number;

  /** Earliest vesting start across grants. */
  firstJoinDate: Date;
  /** Full months since the earliest vesting start (tenure). */
  monthsEmployed: number;
  isCliffMet: boolean;
  /** True when at least one grant has a known vesting schedule (chart and cliff are meaningful). */
  anyScheduleRecorded: boolean;
  /** True when every grant has a known vesting schedule. */
  allSchedulesRecorded: boolean;

  // Aliases kept for existing components
  currentValue: number;
  totalGain: number;
  vestedShares: number;
  unvestedShares: number;
  vestingPercentage: number;
  nextVestingMilestone: Date | null;
  exerciseCost: number;
  netValueAtExit: number;
  /** Share-weighted average strike across grants. */
  averageStrikePrice: number;
  /** Share-weighted average subscription price across grants. */
  averageSubscriptionPrice: number;

  allocations: AllocationCalculations[];
}

export function generateAllocationId(): string {
  return `alloc_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

// ---------------------------------------------------------------------------
// Date helpers (UTC, calendar-month aware)
// ---------------------------------------------------------------------------

/** Parse "YYYY-MM-DD" (or a full ISO string) to a UTC-midnight Date. */
export function parseDateOnly(value: string): Date {
  // Tolerate a missing value from old rows: an Invalid Date never throws in the math below.
  return new Date(`${String(value ?? "").slice(0, 10)}T00:00:00Z`);
}

export function toDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Add calendar months in UTC, clamping to the last day of the target month. */
export function addMonthsUTC(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const targetYear = y + Math.floor(m / 12);
  const targetMonth = ((m % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(date.getUTCDate(), lastDay)));
}

/**
 * Number of full calendar months elapsed from `start` to `at`.
 * 2024-07-22 -> 2025-07-21 is 11 months; -> 2025-07-22 is 12.
 */
export function fullMonthsBetween(start: Date, at: Date): number {
  if (at < start) return 0;
  let months =
    (at.getUTCFullYear() - start.getUTCFullYear()) * 12 + (at.getUTCMonth() - start.getUTCMonth());
  if (addMonthsUTC(start, months) > at) months -= 1;
  return Math.max(0, months);
}

/** Today at UTC midnight (so "today" vests the same for every viewer). */
export function todayUTC(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

// ---------------------------------------------------------------------------
// Strike and vesting
// ---------------------------------------------------------------------------

export function getStrikePrice(
  grantDate: Date,
  tiers: StrikeTier[]
): { price: number; roundName: string } {
  // No tier recorded yet (fresh company) or no usable date: strike unknown, never a crash.
  if (!tiers || tiers.length === 0 || isNaN(grantDate.getTime())) {
    const only = tiers?.length === 1 ? tiers[0] : null;
    return only ? { price: only.strikePrice, roundName: only.roundName } : { price: 0, roundName: "Not recorded yet" };
  }
  const iso = toDateOnly(grantDate);
  for (const tier of tiers) {
    if (tier.beforeDate === null || iso < tier.beforeDate) {
      return { price: tier.strikePrice, roundName: tier.roundName };
    }
  }
  const last = tiers[tiers.length - 1];
  return { price: last.strikePrice, roundName: last.roundName };
}

/** Name of the strike tier a price belongs to (for display). */
export function strikeTierName(strike: number, tiers: StrikeTier[]): string {
  return tiers.find((t) => Math.abs(t.strikePrice - strike) < 0.005)?.roundName ?? "Custom strike";
}

/**
 * Fill used by resolveTerms when the company has no recorded default. Only for completing partial
 * terms in validation or internal math: it is NEVER shown as a grant's schedule (display goes
 * through effectiveVesting, which reports "not recorded" instead).
 */
const UNRECORDED_FILL: VestingTerms = { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] };

/** Complete partial terms with the defaults. Null-safe: defaults may be null (not recorded). */
export function resolveTerms(partial: Partial<VestingTerms> | undefined, defaults: VestingTerms | null | undefined): VestingTerms {
  const d = defaults ?? UNRECORDED_FILL;
  return {
    cliffMonths: partial?.cliffMonths ?? d.cliffMonths,
    totalMonths: partial?.totalMonths ?? d.totalMonths,
    yearlyPercentages: partial?.yearlyPercentages ?? d.yearlyPercentages ?? [],
  };
}

/** The effective vesting of an Allocation (its partial terms + the company's recorded default). */
export function allocationVesting(allocation: Pick<Allocation, "vesting" | "scheduleRecorded">, facts: Pick<CompanyFacts, "defaultVesting">): EffectiveVesting {
  if (allocation.scheduleRecorded === false) return { recorded: false };
  const v = allocation.vesting;
  return effectiveVesting(
    { cliffMonths: v?.cliffMonths ?? null, vestingMonths: v?.totalMonths ?? null, vestingYearlyPct: v?.yearlyPercentages ?? null },
    facts
  );
}

/**
 * Percent vested after `months` full months.
 * Each year's percentage accrues monthly over that year; nothing vests before the
 * cliff, everything accrued so far vests at the cliff. With [] percentages, or when
 * the yearly table does not cover totalMonths, vesting is linear.
 */
export function calculateVestedPercentage(months: number, terms: VestingTerms): number {
  const { cliffMonths, totalMonths, yearlyPercentages } = terms;
  if (months < cliffMonths) return 0;
  if (months >= totalMonths) return 100;

  if (yearlyPercentages.length === 0 || yearlyPercentages.length * 12 !== totalMonths) {
    return (months / totalMonths) * 100;
  }

  let pct = 0;
  yearlyPercentages.forEach((yearPct, i) => {
    const monthsInYear = Math.min(Math.max(months - 12 * i, 0), 12);
    pct += (yearPct * monthsInYear) / 12;
  });
  return Math.min(100, pct);
}

/** Vested shares of one grant at a date (respects termination). */
export function vestedSharesAt(
  allocation: Pick<Allocation, "shares" | "vestingStartDate" | "terminationDate" | "lapsedShares">,
  terms: VestingTerms,
  at: Date
): number {
  const effective =
    allocation.terminationDate && allocation.terminationDate < at ? allocation.terminationDate : at;
  const months = fullMonthsBetween(allocation.vestingStartDate, effective);
  // The percentage is a float: 2,400 x (1/48 as a percent) comes out just under 50. The tolerance keeps
  // a whole number of shares whole, and is far below the smallest real fraction of a share.
  const raw = Math.floor((allocation.shares * calculateVestedPercentage(months, terms)) / 100 + 1e-6);
  return Math.min(raw, allocation.shares - (allocation.lapsedShares ?? 0));
}

export function getNextVestingMilestone(
  vestingStartDate: Date,
  monthsVested: number,
  terms: VestingTerms,
  terminationDate?: Date | null
): Date | null {
  if (monthsVested >= terms.totalMonths) return null;
  const next =
    monthsVested < terms.cliffMonths
      ? addMonthsUTC(vestingStartDate, terms.cliffMonths)
      : addMonthsUTC(vestingStartDate, monthsVested + 1);
  if (terminationDate && next > terminationDate) return null;
  return next;
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

export function calculateAllocation(
  allocation: Allocation,
  facts: CompanyFacts,
  now: Date = todayUTC()
): AllocationCalculations {
  const vesting = allocationVesting(allocation, facts);
  const scheduleRecorded = vesting.recorded;
  const terms = vesting.recorded ? vesting.terms : resolveTerms(allocation.vesting, null);
  const terminationDate = allocation.terminationDate ?? null;
  const effective = terminationDate && terminationDate < now ? terminationDate : now;
  const monthsVested = fullMonthsBetween(allocation.vestingStartDate, effective);
  // Unknown schedule: nothing is assumed vested (only exercised shares, below), nothing forfeited.
  const scheduledPct = scheduleRecorded ? calculateVestedPercentage(monthsVested, terms) : 0;
  const vestedRaw = Math.floor((allocation.shares * scheduledPct) / 100);
  // A terminated grant forfeits its unvested shares; lapsed shares are gone too.
  const lapsedShares = allocation.lapsedShares ?? 0;
  const base = scheduleRecorded && terminationDate && terminationDate < now ? vestedRaw : allocation.shares;
  const shares = Math.max(0, Math.min(base, allocation.shares - lapsedShares));
  // Exercised shares are owned outright, so they always count as vested.
  const exercisedShares = Math.min(allocation.exercisedShares ?? 0, shares);
  const vestedShares = Math.max(Math.min(vestedRaw, shares), exercisedShares);
  const unvestedShares = shares - vestedShares;
  const vestingPercentage = scheduleRecorded ? scheduledPct : shares > 0 ? (vestedShares / shares) * 100 : 0;

  const strikePriceValue = allocation.strikePrice;
  const currentValue = shares * facts.sharePrice;
  const vestedValue = vestedShares * facts.sharePrice;
  const paidPrice = allocation.exercisePrice ?? strikePriceValue;
  // Total cost of the shares held: what was paid for exercised ones, what is still due for the rest.
  const exerciseCost =
    exercisedShares * (paidPrice + allocation.subscriptionPrice) +
    (shares - exercisedShares) * (strikePriceValue + allocation.subscriptionPrice);
  const vestedExerciseCost =
    exercisedShares * (paidPrice + allocation.subscriptionPrice) +
    (vestedShares - exercisedShares) * (strikePriceValue + allocation.subscriptionPrice);

  return {
    id: allocation.id,
    grantDate: allocation.grantDate,
    vestingStartDate: allocation.vestingStartDate,
    shares,
    equityType: allocation.equityType,
    status: allocation.status,
    grantReference: allocation.grantReference,
    terms,
    vesting,
    terminationDate,
    strikePrice: strikeTierName(strikePriceValue, facts.strikeTiers),
    strikePriceValue,
    subscriptionPrice: allocation.subscriptionPrice,
    currentValue,
    vestedValue,
    exerciseCost,
    vestedExerciseCost,
    netValue: currentValue - exerciseCost,
    vestedShares,
    exercisedShares,
    lapsedShares,
    pendingExerciseShares: allocation.pendingExerciseShares ?? 0,
    pendingExerciseAmount: pendingExerciseAmount(allocation.pendingExerciseShares ?? 0, strikePriceValue),
    pendingExerciseDate: allocation.pendingExerciseDate ?? null,
    pendingExerciseNote: allocation.pendingExerciseNote ?? null,
    unvestedShares,
    vestingPercentage,
    monthsVested,
    isCliffMet: scheduleRecorded && monthsVested >= terms.cliffMonths,
    cliffDate: addMonthsUTC(allocation.vestingStartDate, scheduleRecorded ? terms.cliffMonths : 0),
    vestingEndDate: addMonthsUTC(allocation.vestingStartDate, scheduleRecorded ? terms.totalMonths : 0),
    nextVestingMilestone: scheduleRecorded
      ? getNextVestingMilestone(allocation.vestingStartDate, monthsVested, terms, terminationDate)
      : null,
    scheduleRecorded,
  };
}

export function calculateEquity(
  data: EquityData,
  facts: CompanyFacts,
  now: Date = todayUTC()
): EquityCalculations {
  const { allocations } = data;
  if (allocations.length === 0) throw new Error("No allocations found");

  const calcs = allocations.map((a) => calculateAllocation(a, facts, now));
  const first = [...calcs].sort((a, b) => a.vestingStartDate.getTime() - b.vestingStartDate.getTime())[0];

  const sum = (f: (a: AllocationCalculations) => number) => calcs.reduce((s, a) => s + f(a), 0);
  const totalShares = sum((a) => a.shares);
  const totalVestedShares = sum((a) => a.vestedShares);
  const totalUnvestedShares = sum((a) => a.unvestedShares);
  const totalCurrentValue = sum((a) => a.currentValue);
  const totalVestedValue = sum((a) => a.vestedValue);
  const totalExerciseCost = sum((a) => a.exerciseCost);
  const totalVestedExerciseCost = sum((a) => a.vestedExerciseCost);
  const totalNetValue = totalCurrentValue - totalExerciseCost;
  const combinedVestingPercentage = totalShares > 0 ? (totalVestedShares / totalShares) * 100 : 0;

  const nextVestingMilestone =
    calcs
      .map((a) => a.nextVestingMilestone)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

  const weighted = (f: (a: AllocationCalculations) => number) =>
    totalShares > 0 ? sum((a) => f(a) * a.shares) / totalShares : 0;

  return {
    totalShares,
    totalVestedShares,
    totalUnvestedShares,
    totalCurrentValue,
    totalVestedValue,
    totalExerciseCost,
    totalVestedExerciseCost,
    totalNetValue,
    // No fully diluted count recorded yet: ownership is unknown, show 0 rather than Infinity.
    percentageOwnership: facts.fullyDilutedShares > 0 ? (totalShares / facts.fullyDilutedShares) * 100 : 0,
    combinedVestingPercentage,

    firstJoinDate: first.vestingStartDate,
    monthsEmployed: fullMonthsBetween(first.vestingStartDate, now),
    isCliffMet: calcs.some((a) => a.isCliffMet),
    anyScheduleRecorded: calcs.some((a) => a.scheduleRecorded),
    allSchedulesRecorded: calcs.every((a) => a.scheduleRecorded),

    currentValue: totalCurrentValue,
    totalGain: totalNetValue,
    vestedShares: totalVestedShares,
    unvestedShares: totalUnvestedShares,
    vestingPercentage: combinedVestingPercentage,
    nextVestingMilestone,
    exerciseCost: totalExerciseCost,
    netValueAtExit: totalNetValue,
    averageStrikePrice: weighted((a) => a.strikePriceValue),
    averageSubscriptionPrice: weighted((a) => a.subscriptionPrice),

    allocations: calcs,
  };
}

export function projectValueAtValuation(
  totalShares: number,
  targetValuationMillions: number,
  facts: CompanyFacts
): number {
  if (!(facts.valuation > 0)) return 0;
  const multiplier = targetValuationMillions / (facts.valuation / 1_000_000);
  return totalShares * facts.sharePrice * multiplier;
}

export interface SchedulePoint {
  month: number;
  date: Date;
  vestedPercent: number;
  linearPercent: number;
  vestedShares: number;
  year: number;
}

/**
 * Month-by-month vested shares summed over every grant, each on its own start
 * date and terms. Month 0 = earliest vesting start.
 */
export function calculateCombinedVestingScheduleData(
  all: Allocation[],
  facts: CompanyFacts
): SchedulePoint[] {
  // Grants without a recorded schedule have no curve to draw. Each grant uses its effective terms.
  const allocations = all
    .map((a) => ({ a, v: allocationVesting(a, facts) }))
    .filter((x) => x.v.recorded)
    .map(({ a, v }) => ({ ...a, vesting: (v as Extract<EffectiveVesting, { recorded: true }>).terms }));
  if (allocations.length === 0) return [];
  const start = allocations.reduce(
    (min, a) => (a.vestingStartDate < min ? a.vestingStartDate : min),
    allocations[0].vestingStartDate
  );
  const end = allocations.reduce((max, a) => {
    const e = addMonthsUTC(a.vestingStartDate, resolveTerms(a.vesting, null).totalMonths);
    return e > max ? e : max;
  }, start);
  const span = Math.max(1, fullMonthsBetween(start, end));
  const totalShares = allocations.reduce((s, a) => s + a.shares - (a.lapsedShares ?? 0), 0);

  const points: SchedulePoint[] = [];
  for (let month = 0; month <= span; month++) {
    const date = addMonthsUTC(start, month);
    const vested = allocations.reduce(
      (s, a) => s + vestedSharesAt(a, resolveTerms(a.vesting, null), date),
      0
    );
    points.push({
      month,
      date,
      vestedPercent: totalShares > 0 ? Math.round((vested / totalShares) * 10000) / 100 : 0,
      linearPercent: Math.round((month / span) * 10000) / 100,
      vestedShares: vested,
      year: Math.floor(month / 12) + 1,
    });
  }
  return points;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/**
 * Format a calendar date in UTC so it never shifts a day for viewers west of UTC. Pass the app
 * locale (useBrand().locale) so the whole app prints dates the same way (see lib/date-only.ts).
 */
export function formatDateUTC(d: Date, style: "long" | "monthYear" | "shortMonthYear" = "long", locale: string = "en-US"): string {
  const opts: Intl.DateTimeFormatOptions =
    style === "monthYear"
      ? { year: "numeric", month: "long" }
      : style === "shortMonthYear"
        ? { year: "numeric", month: "short" }
        : { year: "numeric", month: "long", day: "numeric" };
  let loc = locale;
  try {
    if (!Intl.DateTimeFormat.supportedLocalesOf([locale]).length) loc = "en-US";
  } catch {
    loc = "en-US";
  }
  return new Intl.DateTimeFormat(loc, { ...opts, timeZone: "UTC" }).format(d);
}

export function formatCurrency(value: number, currency = "€"): string {
  if (value >= 1_000_000) return `${currency}${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${currency}${(value / 1_000).toFixed(1)}K`;
  return `${currency}${value.toFixed(2)}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatPercentage(value: number, decimals = 2): string {
  return `${value.toFixed(decimals)}%`;
}
