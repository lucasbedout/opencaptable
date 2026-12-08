// Vesting terms <-> OCF VestingTerms (vesting conditions). Pure, client-safe, unit-tested.
//
// Open Cap Table's model (lib/calculations.ts calculateVestedPercentage): nothing before the cliff,
// at the cliff everything accrued so far, then monthly accrual; each year's percentage accrues
// evenly over that year's 12 months (or linear when there is no yearly table). That is a start
// condition, an optional relative cliff, then runs of monthly relative conditions.
//
// Reading: the conditions are turned into a month-by-month curve, terms are derived from it, and the
// terms are accepted only when Open Cap Table's own math reproduces the same curve. Anything else
// (calendar dates, events, days, quarterly steps, share quantities) is refused with a reason:
// a schedule is never guessed.
import { calculateVestedPercentage } from "@/lib/calculations";
import { validateVestingTerms, type VestingTerms } from "@/lib/company-facts";
import { OCT_MARKER, type OcfObject } from "./types";

const DAY_OF_MONTH = "VESTING_START_DAY_OR_LAST_DAY_OF_MONTH";
export const VESTING_START_CONDITION = "vesting-start";

/** A number as an OCF Numeric string: at most 10 decimals, no exponent. */
export function ocfNum(n: number): string {
  if (!Number.isFinite(n)) throw new Error("not a finite number");
  const s = n.toFixed(10).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
}

function yearlyMode(t: VestingTerms): boolean {
  return t.yearlyPercentages.length > 0 && t.yearlyPercentages.length * 12 === t.totalMonths;
}

/** Stable id for a set of terms: "vesting-c12-m48-linear", "vesting-c12-m48-y10_20_30_40". */
export function vestingTermsId(t: VestingTerms): string {
  const shape = yearlyMode(t) ? `y${t.yearlyPercentages.map((p) => ocfNum(p).replace(".", "p")).join("_")}` : "linear";
  return `vesting-c${t.cliffMonths}-m${t.totalMonths}-${shape}`;
}

export function describeTerms(t: VestingTerms): string {
  const cliff = t.cliffMonths > 0 ? `${t.cliffMonths}-month cliff` : "no cliff";
  const shape = yearlyMode(t) ? `yearly ${t.yearlyPercentages.map(ocfNum).join("/")}%` : "linear";
  return `${t.totalMonths} months, ${cliff}, ${shape}, monthly after the cliff`;
}

/** OCF VestingTerms for one set of terms (the curve calculateVestedPercentage computes). */
export function termsToOcf(t: VestingTerms): OcfObject {
  const yearly = yearlyMode(t);
  // Increment of month m (1-based), as a fraction num/den of the grant.
  const inc = (m: number): [number, number] => (yearly ? [t.yearlyPercentages[Math.floor((m - 1) / 12)], 1200] : [1, t.totalMonths]);
  const conditions: Record<string, unknown>[] = [
    { id: VESTING_START_CONDITION, quantity: "0", trigger: { type: "VESTING_START_DATE" }, next_condition_ids: [] as string[] },
  ];
  const link = (id: string) => ((conditions[conditions.length - 1].next_condition_ids as string[]).push(id), id);
  const relative = (id: string, rel: string, length: number, occurrences: number, num: number, den: number) =>
    conditions.push({
      id: link(id),
      portion: { numerator: ocfNum(num), denominator: ocfNum(den) },
      trigger: {
        type: "VESTING_SCHEDULE_RELATIVE",
        period: { length, type: "MONTHS", occurrences, day_of_month: DAY_OF_MONTH },
        relative_to_condition_id: rel,
      },
      next_condition_ids: [],
    });
  const cliff = Math.min(t.cliffMonths, t.totalMonths);
  let prev = VESTING_START_CONDITION;
  if (cliff > 0) {
    let num = 0;
    let den = t.totalMonths;
    if (yearly) {
      den = 1200;
      t.yearlyPercentages.forEach((p, i) => (num += p * Math.min(Math.max(cliff - 12 * i, 0), 12)));
    } else num = cliff;
    relative("cliff", prev, cliff, 1, num, den);
    prev = "cliff";
  }
  let m = cliff + 1;
  let run = 0;
  while (m <= t.totalMonths) {
    const [num, den] = inc(m);
    let n = 1;
    while (m + n <= t.totalMonths && inc(m + n)[0] === num) n++;
    const id = `monthly-${++run}`;
    relative(id, prev, 1, n, num, den);
    prev = id;
    m += n;
  }
  return {
    id: vestingTermsId(t),
    object_type: "VESTING_TERMS",
    name: describeTerms(t),
    description: `${describeTerms(t)}. Nothing vests before the cliff; at the cliff everything accrued so far vests, then the rest vests monthly.`,
    allocation_type: "CUMULATIVE_ROUND_DOWN",
    vesting_conditions: conditions,
    comments: [`${OCT_MARKER}${JSON.stringify({ cliff_months: t.cliffMonths, vesting_months: t.totalMonths, yearly_percentages: t.yearlyPercentages })}`],
  };
}

/** Fraction vested after each full month 0..T, from Open Cap Table's math. */
function curveOf(t: VestingTerms): number[] {
  return Array.from({ length: t.totalMonths + 1 }, (_, m) => calculateVestedPercentage(m, t) / 100);
}

const TOL = 1e-4;
function sameCurve(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < TOL);
}

const num = (v: unknown): number | null => (typeof v === "string" && /^[+-]?[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Cumulative fraction vested after each month, or the reason the conditions cannot be read. */
export function ocfCurve(vt: OcfObject): { curve: number[] } | { problem: string } {
  const conds = Array.isArray(vt.vesting_conditions) ? (vt.vesting_conditions as unknown[]).map(obj) : [];
  if (conds.length === 0) return { problem: "no vesting conditions" };
  const byId = new Map(conds.map((c) => [String(c.id ?? ""), c]));
  const starts = conds.filter((c) => obj(c.trigger).type === "VESTING_START_DATE");
  if (starts.length !== 1) return { problem: "needs exactly one vesting start condition" };
  const end = new Map<string, number>();
  const events: [number, number][] = [];
  const portion = (c: Record<string, unknown>): number | null => {
    if (c.portion !== undefined) {
      const p = obj(c.portion);
      if (p.remainder === true) return null;
      const n = num(p.numerator);
      const d = num(p.denominator);
      return n === null || d === null || d <= 0 || n < 0 ? null : n / d;
    }
    const q = num(c.quantity);
    // A share quantity depends on the grant: only "0" (a marker condition) is portable.
    return q === 0 ? 0 : null;
  };
  let cur: Record<string, unknown> | undefined = starts[0];
  const seen = new Set<string>();
  while (cur) {
    const id = String(cur.id ?? "");
    if (seen.has(id)) return { problem: "vesting conditions loop" };
    seen.add(id);
    const trig = obj(cur.trigger);
    const share = portion(cur);
    if (share === null) return { problem: `condition "${id}" uses a share quantity or a remainder, not a fraction of the grant` };
    if (trig.type === "VESTING_START_DATE") {
      end.set(id, 0);
      if (share > 0) events.push([0, share]);
    } else if (trig.type === "VESTING_SCHEDULE_RELATIVE") {
      const period = obj(trig.period);
      if (period.type !== "MONTHS") return { problem: `condition "${id}" counts in ${String(period.type ?? "?").toLowerCase()}, not months` };
      const len = num(period.length);
      const occ = num(period.occurrences);
      const base = end.get(String(trig.relative_to_condition_id ?? ""));
      if (len === null || occ === null || !Number.isInteger(len) || !Number.isInteger(occ) || len < 0 || occ < 1) return { problem: `condition "${id}" has an invalid period` };
      if (base === undefined) return { problem: `condition "${id}" is relative to a condition that does not come before it` };
      for (let k = 1; k <= occ; k++) if (share > 0) events.push([base + len * k, share]);
      end.set(id, base + len * occ);
    } else {
      return { problem: `condition "${id}" vests on ${String(trig.type ?? "an unknown trigger").toLowerCase().replace(/_/g, " ")}, not on a schedule from the vesting start` };
    }
    const next: unknown[] = Array.isArray(cur.next_condition_ids) ? (cur.next_condition_ids as unknown[]) : [];
    if (next.length > 1) return { problem: `condition "${id}" branches into several conditions` };
    cur = next.length ? byId.get(String(next[0])) : undefined;
    if (next.length && !cur) return { problem: `condition "${id}" points to a missing condition` };
  }
  const total = Math.max(0, ...end.values(), ...events.map((e) => e[0]));
  const curve = Array.from({ length: total + 1 }, () => 0);
  for (const [m, s] of events) for (let i = m; i <= total; i++) curve[i] += s;
  const sum = curve[total];
  if (Math.abs(sum - 1) > TOL) return { problem: `conditions add up to ${Math.round(sum * 10000) / 100}%, not 100%` };
  return { curve };
}

function markerTerms(vt: OcfObject): VestingTerms | null {
  for (const c of vt.comments ?? []) {
    if (typeof c !== "string" || !c.startsWith(OCT_MARKER)) continue;
    try {
      const m = JSON.parse(c.slice(OCT_MARKER.length)) as Record<string, unknown>;
      const t = { cliffMonths: m.cliff_months, totalMonths: m.vesting_months, yearlyPercentages: m.yearly_percentages } as VestingTerms;
      if (!validateVestingTerms(t)) return t;
    } catch {
      /* not ours */
    }
  }
  return null;
}

/**
 * Open Cap Table terms for an OCF VestingTerms, or the reason it cannot be represented.
 * Our own marker is used only when it still describes the conditions in the file.
 */
export function ocfToTerms(vt: OcfObject): { terms: VestingTerms } | { problem: string } {
  const read = ocfCurve(vt);
  if ("problem" in read) return read;
  const f = read.curve;
  const T = f.length - 1;
  if (T === 0) return { problem: "fully vested at the vesting start (no schedule): set the vesting after the import" };
  const marked = markerTerms(vt);
  if (marked && marked.totalMonths === T && sameCurve(curveOf(marked), f)) return { terms: marked };

  const first = f.findIndex((v) => v > 0);
  const cliff = first > 1 ? first : 0;
  const linear: VestingTerms = { cliffMonths: cliff, totalMonths: T, yearlyPercentages: [] };
  if (sameCurve(curveOf(linear), f)) return { terms: linear };
  if (T % 12 === 0) {
    const years = T / 12;
    const p: (number | null)[] = Array.from({ length: years }, (_, i) => {
      const last = 12 * i + 12;
      return last - 1 >= cliff ? (f[last] - f[last - 1]) * 1200 : null;
    });
    const unknown = p.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
    if (unknown.length) {
      const known = p.reduce<number>((s, v, i) => s + (v ?? 0) * Math.min(Math.max(cliff - 12 * i, 0), 12), 0);
      const each = (f[cliff] * 1200 - known) / (12 * unknown.length);
      for (const i of unknown) p[i] = each;
    }
    const yearly = (p as number[]).map((v) => Math.round(v * 10000) / 10000);
    const drift = 100 - yearly.reduce((a, b) => a + b, 0);
    if (Math.abs(drift) < 0.01) yearly[years - 1] = Math.round((yearly[years - 1] + drift) * 10000) / 10000;
    const t: VestingTerms = { cliffMonths: cliff, totalMonths: T, yearlyPercentages: yearly };
    if (!validateVestingTerms(t) && sameCurve(curveOf(t), f)) return { terms: t };
  }
  return { problem: "not a cliff followed by monthly vesting, which is what Open Cap Table supports" };
}
