// Per-grant and per-holder figures for the agent tools. ONE source for get_cap_table, get_holder
// and list_holders, and the same helpers as the admin screen (grantPosition for a grant,
// poolUsage for the pool), so the MCP, the REST mirror and the UI always agree. Pure.
import type { CompanyFacts } from "@/lib/company-facts";
import type { DbAllocation } from "@/lib/database.types";
import { grantPosition } from "@/lib/allocations";
import { todayUTC } from "@/lib/calculations";
import { describeEffectiveVesting, type VestingApi } from "@/lib/vesting";

export interface GrantFigures {
  /** Shares on the grant letter. */
  granted: number;
  /** Vested today. Null when the grant's vesting is not recorded: no figure is invented. */
  vested: number | null;
  exercised: number;
  lapsed: number;
  /** Unvested shares lost at a past departure date (back in the pool). */
  forfeited: number;
  /** Held and not exercised: granted - lapsed - forfeited - exercised. */
  remaining: number;
  /** Held: granted - lapsed - forfeited (exercised shares stay held). */
  held: number;
  vesting_recorded: boolean;
  /** "4 years, 1-year cliff, linear" or "Vesting not recorded". */
  vesting_label: string;
  vesting: VestingApi;
}

export function grantFigures(row: DbAllocation, facts: CompanyFacts, now: Date = todayUTC()): GrantFigures {
  const p = grantPosition(row, facts, now);
  return {
    granted: p.granted,
    vested: p.vesting.recorded ? p.vested : null,
    exercised: p.exercised,
    lapsed: p.lapsed,
    forfeited: p.forfeited,
    remaining: p.remaining,
    held: p.granted - p.lapsed - p.forfeited,
    vesting_recorded: p.vesting.recorded,
    vesting_label: describeEffectiveVesting(p.vesting),
    vesting: p.vestingApi,
  };
}

export interface HolderTotals {
  active_grants: number;
  granted_shares: number;
  /** Held today across active grants (what the holder's dashboard counts). */
  total_shares: number;
  /** Null when any active grant has no recorded vesting. */
  vested_shares: number | null;
  exercised_shares: number;
  lapsed_shares: number;
  forfeited_shares: number;
  remaining_shares: number;
  /** Active grants whose vesting is not recorded. */
  grants_without_vesting: number;
  /** "Vesting not recorded on N grant(s)", or null when every active grant's vesting is recorded. */
  vesting_note: string | null;
}

/** Totals of a holder's ACTIVE (not cancelled) grants. */
export function holderTotals(rows: DbAllocation[], facts: CompanyFacts, now: Date = todayUTC()): HolderTotals {
  const active = rows.filter((r) => !r.cancelled_at).map((r) => grantFigures(r, facts, now));
  const sum = (f: (g: GrantFigures) => number) => active.reduce((s, g) => s + f(g), 0);
  const missing = active.filter((g) => !g.vesting_recorded).length;
  return {
    active_grants: active.length,
    granted_shares: sum((g) => g.granted),
    total_shares: sum((g) => g.held),
    vested_shares: missing ? null : sum((g) => g.vested ?? 0),
    exercised_shares: sum((g) => g.exercised),
    lapsed_shares: sum((g) => g.lapsed),
    forfeited_shares: sum((g) => g.forfeited),
    remaining_shares: sum((g) => g.remaining),
    grants_without_vesting: missing,
    vesting_note: missing ? `Vesting not recorded on ${missing} grant(s)` : null,
  };
}
