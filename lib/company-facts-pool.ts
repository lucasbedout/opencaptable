// Pool usage computed from the grants, next to the pool and fully diluted figures entered as
// company facts. Pure, client-safe (no company figure lives here: everything comes in as input).
//
// Model (docs/agents-mcp.md "Exercise and lapse", help "What happens when you leave"):
// - Every active (not cancelled) grant draws on the pool, whatever its type.
// - Lapsed shares leave the grant and return to the pool.
// - A leaver's unvested shares are forfeited on the departure date and return to the pool.
// - Exercised shares stay used: they were granted from the pool.
// - The fully diluted count is an entered fact (from the share register). It already includes the
//   whole pool, granted or not, so grants inside the pool do not change it. Grants beyond the pool
//   do: the register then understates the fully diluted count.
import type { CompanyFacts } from "./company-facts";
import type { DbAllocation } from "./database.types";
import { grantPosition } from "./allocations";
import { todayUTC } from "./calculations";

export interface PoolUsage {
  /** Pool size entered as a fact (esop_pool_shares). 0 when not recorded. */
  poolSize: number;
  /** Shares of active grants still drawn on the pool (granted - lapsed - forfeited). */
  used: number;
  /** poolSize - used. Negative when grants exceed the pool. */
  available: number;
  /** used / poolSize in percent, null when no pool is recorded. */
  usedPct: number | null;
  /** Granted on the letters of active grants, before lapses and forfeits. */
  granted: number;
  lapsed: number;
  /** Unvested shares of leavers, back in the pool. */
  forfeited: number;
  exercised: number;
  activeGrants: number;
  /** Fully diluted as entered (fully_diluted_shares). 0 when not recorded. */
  fullyDilutedEntered: number;
  /** Fully diluted the grants imply: entered + grants beyond the pool. */
  fullyDilutedComputed: number;
  /** Plain-language problems to show next to the figures. */
  warnings: string[];
}

export function poolUsage(rows: DbAllocation[], facts: CompanyFacts, now: Date = todayUTC()): PoolUsage {
  const active = rows.filter((r) => !r.cancelled_at);
  let used = 0;
  let granted = 0;
  let lapsed = 0;
  let forfeited = 0;
  let exercised = 0;
  for (const r of active) {
    const p = grantPosition(r, facts, now);
    granted += p.granted;
    lapsed += p.lapsed;
    forfeited += p.forfeited;
    exercised += p.exercised;
    used += p.granted - p.lapsed - p.forfeited;
  }
  const poolSize = facts.esopPoolShares > 0 ? facts.esopPoolShares : 0;
  const fullyDilutedEntered = facts.fullyDilutedShares > 0 ? facts.fullyDilutedShares : 0;
  const overrun = Math.max(0, used - poolSize);
  const warnings: string[] = [];
  if (!poolSize && used > 0) warnings.push("No pool size is recorded, so pool usage cannot be checked.");
  if (poolSize && used > poolSize) warnings.push(`Grants use ${used - poolSize} more shares than the pool holds.`);
  if (!fullyDilutedEntered && used > 0) warnings.push("No fully diluted share count is recorded.");
  if (fullyDilutedEntered && poolSize > fullyDilutedEntered) warnings.push("The pool is larger than the fully diluted share count.");
  if (fullyDilutedEntered && overrun > 0)
    warnings.push("The entered fully diluted count does not cover the grants beyond the pool.");
  return {
    poolSize,
    used,
    available: poolSize - used,
    usedPct: poolSize ? (used / poolSize) * 100 : null,
    granted,
    lapsed,
    forfeited,
    exercised,
    activeGrants: active.length,
    fullyDilutedEntered,
    fullyDilutedComputed: fullyDilutedEntered + overrun,
    warnings,
  };
}
