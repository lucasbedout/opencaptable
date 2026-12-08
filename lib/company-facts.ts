// Company-level equity facts (share price, FMV, vesting default, strike tiers...).
//
// Source of truth is the `company_facts` table (ADR-0003). This module is client-safe:
// it only holds the TYPES, the parser that turns DB rows into a CompanyFacts object,
// and the legacy fallback used while the migration has not been applied.
// The server loader lives in lib/company-facts.server.ts. The legacy fallback values live in
// lib/legacy-facts.server.ts (server-only) so no company figure ships in public JavaScript.
import { formatYearMonth } from "./date-only";

export interface VestingTerms {
  cliffMonths: number;
  totalMonths: number;
  /** Percent vesting in each year; must sum to 100 and have totalMonths/12 entries. */
  yearlyPercentages: number[];
}

export interface StrikeTier {
  /** ISO date; grants strictly before it get this strike. null = open-ended (last tier). */
  beforeDate: string | null;
  strikePrice: number;
  roundName: string;
}

export interface FundingRound {
  name: string;
  /** "YYYY-MM-DD", "YYYY-MM" or "YYYY" (as precise as the source document), or null if unknown. */
  date: string | null;
  sharePrice: number;
  valuation: number;
  description: string;
}

export interface ProjectionScenario {
  label: string;
  /** EUR millions */
  valuation: number;
  dilutionFromCurrent: number;
  company: string | null;
  companyLogo: string | null;
  companyNote: string;
  emoji: string;
  color: string;
}

export const COMPANY_FACT_KEYS = [
  "share_price",
  "fmv_per_share",
  "valuation",
  "fully_diluted_shares",
  "esop_pool_shares",
  "default_vesting",
  "strike_tiers",
  "funding_rounds",
  "projection_scenarios",
] as const;
export type CompanyFactKey = (typeof COMPANY_FACT_KEYS)[number];

export interface FactProvenance {
  effectiveDate: string;
  sourceDocument: string | null;
  createdBy: string;
}

export interface CompanyFacts {
  sharePrice: number;
  fmvPerShare: number;
  valuation: number;
  fullyDilutedShares: number;
  esopPoolShares: number;
  /**
   * The company's recorded default vesting, or null when none is recorded. Never a code fallback:
   * a grant without its own terms and without this default has no known schedule
   * (see effectiveVesting in lib/vesting.ts).
   */
  defaultVesting: VestingTerms | null;
  strikeTiers: StrikeTier[];
  fundingRounds: FundingRound[];
  projectionScenarios: ProjectionScenario[];
  /** "database" in normal operation; "code-fallback" if company_facts is missing/empty. */
  source: "database" | "code-fallback";
  provenance: Partial<Record<CompanyFactKey, FactProvenance>>;
}

export interface CompanyFactRow {
  key: string;
  value: unknown;
  effective_date: string;
  source_document: string | null;
  created_by: string;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Validation (shared by the DB parser and the agent write API)
// ---------------------------------------------------------------------------

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isIsoDate = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
/** Year, year-month or full date. */
export const isPartialDate = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}(-(0[1-9]|1[0-2])(-\d{2})?)?$/.test(v) &&
  // Full dates must exist on the calendar (Date.parse accepts 2025-02-30).
  (v.length < 10 || (isIsoDate(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v));


/** Show a round date only as precisely as it is known: "August 2023", "2023", "Date unknown". */
export function formatRoundDate(date: string | null, style: "long" | "short" = "long", locale?: string | null): string {
  return formatYearMonth(date, locale, style);
}

export function validateVestingTerms(v: unknown): string | null {
  if (!v || typeof v !== "object") return "must be an object {cliffMonths, totalMonths, yearlyPercentages}";
  const t = v as Partial<VestingTerms>;
  if (!isNum(t.cliffMonths) || t.cliffMonths < 0) return "cliffMonths must be a number >= 0";
  if (!isNum(t.totalMonths) || t.totalMonths < 0) return "totalMonths must be a number >= 0 (0 = no vesting, fully vested at grant)";
  if (t.cliffMonths > t.totalMonths) return "cliffMonths cannot exceed totalMonths";
  if (!Array.isArray(t.yearlyPercentages) || !t.yearlyPercentages.every(isNum))
    return "yearlyPercentages must be an array of numbers";
  if (t.totalMonths === 0 && t.yearlyPercentages.length > 0) return "no vesting (totalMonths 0) takes no yearlyPercentages";
  if (t.yearlyPercentages.length > 0) {
    const sum = t.yearlyPercentages.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 100) > 0.01) return `yearlyPercentages must sum to 100 (got ${sum})`;
    if (t.yearlyPercentages.length * 12 !== t.totalMonths)
      return "yearlyPercentages needs one entry per 12 months of totalMonths (or pass [] for linear vesting)";
  }
  return null;
}

/** Returns an error message, or null when `value` is valid for `key`. */
export function validateFactValue(key: CompanyFactKey, value: unknown): string | null {
  switch (key) {
    case "share_price":
    case "fmv_per_share":
    case "valuation":
      return isNum(value) && value > 0 ? null : `${key} must be a positive number`;
    case "fully_diluted_shares":
    case "esop_pool_shares":
      return Number.isInteger(value) && (value as number) > 0 ? null : `${key} must be a positive integer`;
    case "default_vesting":
      return validateVestingTerms(value);
    case "strike_tiers": {
      if (!Array.isArray(value) || value.length === 0) return "strike_tiers must be a non-empty array";
      for (const [i, t] of value.entries()) {
        if (!t || typeof t !== "object") return `strike_tiers[${i}] must be an object`;
        const tier = t as Partial<StrikeTier>;
        if (!isNum(tier.strikePrice) || tier.strikePrice < 0) return `strike_tiers[${i}].strikePrice must be >= 0`;
        if (typeof tier.roundName !== "string" || !tier.roundName) return `strike_tiers[${i}].roundName required`;
        const last = i === value.length - 1;
        if (last ? tier.beforeDate !== null : !isIsoDate(tier.beforeDate))
          return last
            ? "the last strike tier must have beforeDate: null"
            : `strike_tiers[${i}].beforeDate must be YYYY-MM-DD`;
        if (i > 0 && !last && (tier.beforeDate as string) <= (value[i - 1] as StrikeTier).beforeDate!)
          return "strike_tiers must be ordered by ascending beforeDate";
      }
      return null;
    }
    case "funding_rounds": {
      if (!Array.isArray(value)) return "funding_rounds must be an array";
      for (const [i, r] of value.entries()) {
        const round = r as Partial<FundingRound>;
        if (
          typeof round?.name !== "string" ||
          !(round.date === null || isPartialDate(round.date)) ||
          !isNum(round.sharePrice) ||
          !isNum(round.valuation)
        )
          return `funding_rounds[${i}] needs name, date (YYYY-MM-DD, YYYY-MM, YYYY or null), sharePrice, valuation`;
      }
      return null;
    }
    case "projection_scenarios": {
      if (!Array.isArray(value)) return "projection_scenarios must be an array";
      for (const [i, s] of value.entries()) {
        const sc = s as Partial<ProjectionScenario>;
        if (typeof sc?.label !== "string" || !isNum(sc.valuation) || !isNum(sc.dilutionFromCurrent))
          return `projection_scenarios[${i}] needs label, valuation (EUR M), dilutionFromCurrent`;
        if (sc.dilutionFromCurrent < 0 || sc.dilutionFromCurrent >= 1)
          return `projection_scenarios[${i}].dilutionFromCurrent must be in [0, 1)`;
      }
      return null;
    }
  }
}

/**
 * Build CompanyFacts from DB rows. For each key, the row with the latest
 * effective_date <= asOf wins (ties: latest created_at). Missing or invalid keys
 * fall back to the default value and the result is flagged "code-fallback".
 */
export function factsFromRows(rows: CompanyFactRow[], fallback: CompanyFacts, asOf: Date = new Date()): CompanyFacts {
  if (rows.length === 0) return fallback;

  const asOfIso = asOf.toISOString().slice(0, 10);
  const latest = new Map<string, CompanyFactRow>();
  for (const row of rows) {
    if (row.effective_date > asOfIso) continue;
    const cur = latest.get(row.key);
    if (
      !cur ||
      row.effective_date > cur.effective_date ||
      (row.effective_date === cur.effective_date && row.created_at > cur.created_at)
    ) {
      latest.set(row.key, row);
    }
  }

  let usedFallback = false;
  const provenance: CompanyFacts["provenance"] = {};
  const pick = <T,>(key: CompanyFactKey, fb: T): T => {
    const row = latest.get(key);
    if (!row || validateFactValue(key, row.value) !== null) {
      usedFallback = true;
      return fb;
    }
    provenance[key] = {
      effectiveDate: row.effective_date,
      sourceDocument: row.source_document,
      createdBy: row.created_by,
    };
    return row.value as T;
  };

  const facts: CompanyFacts = {
    sharePrice: pick("share_price", fallback.sharePrice),
    fmvPerShare: pick("fmv_per_share", fallback.fmvPerShare),
    valuation: pick("valuation", fallback.valuation),
    fullyDilutedShares: pick("fully_diluted_shares", fallback.fullyDilutedShares),
    esopPoolShares: pick("esop_pool_shares", fallback.esopPoolShares),
    defaultVesting: pick<VestingTerms | null>("default_vesting", fallback.defaultVesting),
    strikeTiers: pick("strike_tiers", fallback.strikeTiers),
    fundingRounds: pick("funding_rounds", fallback.fundingRounds),
    projectionScenarios: pick("projection_scenarios", fallback.projectionScenarios),
    source: "database",
    provenance,
  };
  if (usedFallback) facts.source = "code-fallback";
  return facts;
}

// ---------------------------------------------------------------------------
// Derived values
// ---------------------------------------------------------------------------

export function esopPercentage(f: CompanyFacts): number {
  return (f.esopPoolShares / f.fullyDilutedShares) * 100;
}

/** Share price growth from the first funding round to the current price. */
export function growthMultiple(f: CompanyFacts): number | null {
  const first = f.fundingRounds[0];
  if (!first || first.sharePrice <= 0) return null;
  return f.sharePrice / first.sharePrice;
}

/** Shares outstanding and price per share for a projection scenario. */
export function scenarioShares(f: CompanyFacts, s: ProjectionScenario) {
  const totalShares = Math.round(f.fullyDilutedShares / (1 - s.dilutionFromCurrent));
  const sharePrice = (s.valuation * 1_000_000) / totalShares;
  return { totalShares, sharePrice };
}
