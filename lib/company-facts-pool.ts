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
// - Once the company keeps its share register here (any posted operation), the register is the
//   source of truth (decision 2 of the encryption review): pool size, pool usage and fully diluted
//   come from it (withRegister), labelled "from the share register". The entered facts stay as a
//   fallback for companies without a register, and a mismatch with them is a warning. Grants are
//   the employee-facing view; a grant is never added on top of the register's figures, so a right
//   is never counted twice.
import type { CompanyFacts } from "./company-facts";
import type { DbAllocation } from "./database.types";
import { grantPosition } from "./allocations";
import { todayUTC } from "./calculations";

/** The register's pool and fully diluted figures on a date (lib/register/grants.server.ts). */
export interface RegisterPoolFigures {
  date: string;
  /** Authorized under authorizations still usable or already used: authorized - lapsed. */
  poolSize: number;
  /** Rights granted from the pools, net of rights returned to them. */
  used: number;
  available: number;
  fullyDiluted: number;
  issuedShares: number;
}

export interface PoolUsage {
  /** Where poolSize, used, available and fully diluted come from. */
  source?: "register" | "facts";
  /** The register's own figures, when the company keeps its register here. */
  register?: RegisterPoolFigures | null;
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

/**
 * The pool and fully diluted figures once a register exists: from the register, not from the
 * grants or the entered facts (those become a cross-check). Without a register: unchanged.
 */
export function withRegister(base: PoolUsage, register: RegisterPoolFigures | null): PoolUsage {
  if (!register) return { ...base, source: "facts", register: null };
  const warnings: string[] = [];
  if (base.poolSize > 0 && base.poolSize !== register.poolSize)
    warnings.push(`The entered pool size (${base.poolSize}) differs from the share register (${register.poolSize}): the register's figure is used.`);
  if (base.fullyDilutedEntered > 0 && base.fullyDilutedEntered !== register.fullyDiluted)
    warnings.push(`The entered fully diluted count (${base.fullyDilutedEntered}) differs from the share register (${register.fullyDiluted}): the register's figure is used.`);
  if (base.used !== register.used)
    warnings.push(`Grants use ${base.used} rights; the share register records ${register.used} granted from its pools. Link each grant to its register issuance to find the difference.`);
  if (register.available < 0) warnings.push(`The register's pools are over-granted by ${-register.available}.`);
  return {
    ...base,
    source: "register",
    register,
    poolSize: register.poolSize,
    used: register.used,
    available: register.available,
    usedPct: register.poolSize ? (register.used / register.poolSize) * 100 : null,
    // The register already counts every right once: no grant is added on top.
    fullyDilutedComputed: register.fullyDiluted,
    warnings,
  };
}
