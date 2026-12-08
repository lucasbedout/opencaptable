// Vesting as the agent tools read and write it. Pure, no I/O.
//
// Product rule: a schedule is never invented. A grant vests by its own terms or by the company's
// RECORDED default_vesting fact (provenance present). The code fallback default is not a recorded
// default: a grant with no terms of its own and no recorded default reports "vesting not recorded"
// and no vested figure.
//
// New grants (create_grant / import_grant) must state their vesting: explicit terms, or a template
// name. Nothing is defaulted silently.
//
// TODO(merge with fix/r3-vesting-employee): lib/vesting.ts (effectiveVesting) and
// lib/vesting-templates.ts (VESTING_TEMPLATES) replace recordedDefaultVesting / grantVestingRecorded
// / the template table below. The template names accepted here include that module's ids as aliases.
import { validateVestingTerms, type CompanyFacts, type VestingTerms } from "@/lib/company-facts";
import { checkVestingBounds } from "@/lib/validation";

export const VESTING_TEMPLATES_FOR_AGENTS = {
  standard_4y_1y: { label: "Standard: 4 years, 1-year cliff, linear", terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] } },
  backloaded_10_20_30_40: {
    label: "Back-loaded 10/20/30/40 (4 years, 1-year cliff)",
    terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
  },
  "3y_1y": { label: "3 years, 1-year cliff, linear", terms: { cliffMonths: 12, totalMonths: 36, yearlyPercentages: [] } },
  none: { label: "No vesting (fully vested at grant)", terms: { cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] } },
} as const satisfies Record<string, { label: string; terms: VestingTerms }>;

export type AgentVestingTemplate = keyof typeof VESTING_TEMPLATES_FOR_AGENTS;
/** Uses the company's recorded default_vesting fact. Refused when none is recorded. */
export const COMPANY_DEFAULT_TEMPLATE = "company_default";
export const VESTING_TEMPLATE_NAMES = [...Object.keys(VESTING_TEMPLATES_FOR_AGENTS), COMPANY_DEFAULT_TEMPLATE] as string[];

/** Ids used by the admin forms (lib/vesting-templates.ts), accepted as the same templates. */
const ALIASES: Record<string, AgentVestingTemplate> = {
  standard_4y_1y_cliff: "standard_4y_1y",
  backloaded_4y_10_20_30_40: "backloaded_10_20_30_40",
  "3y_1y_cliff": "3y_1y",
  no_vesting: "none",
};

export const VESTING_REQUIRED =
  "Vesting is required: pass vesting_template (standard_4y_1y, backloaded_10_20_30_40, 3y_1y, none, or company_default when the company recorded one) or cliff_months + vesting_months (+ vesting_yearly_pct).";

type FactsLike = Pick<CompanyFacts, "defaultVesting" | "provenance">;

/** The company's recorded default vesting, or null when only the code fallback exists. */
export function recordedDefaultVesting(facts: FactsLike | null | undefined): VestingTerms | null {
  if (!facts?.provenance?.default_vesting) return null;
  const d = facts.defaultVesting as VestingTerms | null | undefined;
  if (!d || validateVestingTerms(d) !== null) return null;
  return { cliffMonths: d.cliffMonths, totalMonths: d.totalMonths, yearlyPercentages: [...d.yearlyPercentages].map(Number) };
}

type GrantVestingCols = { cliff_months: number | null; vesting_months: number | null; vesting_yearly_pct: (number | string)[] | null };

export function grantHasOwnVesting(row: GrantVestingCols): boolean {
  return row.cliff_months != null || row.vesting_months != null || row.vesting_yearly_pct != null;
}

/**
 * True when the grant's schedule is known: its own terms are complete (length and cliff), or the
 * parts it lacks come from a recorded company default.
 */
export function grantVestingRecorded(row: GrantVestingCols, facts: FactsLike | null | undefined): boolean {
  const def = recordedDefaultVesting(facts);
  if (!grantHasOwnVesting(row)) return def !== null;
  if (def) return true;
  const pct = row.vesting_yearly_pct;
  const months = row.vesting_months ?? (pct && pct.length > 0 ? pct.length * 12 : null);
  const cliff = row.cliff_months ?? (months === 0 ? 0 : null);
  return months !== null && cliff !== null;
}

/** "4 years, 1-year cliff, linear", "No vesting (fully vested at grant)". */
export function describeVesting(t: VestingTerms): string {
  if (t.totalMonths === 0) return "No vesting (fully vested at grant)";
  const length = t.totalMonths % 12 === 0 ? `${t.totalMonths / 12} year${t.totalMonths === 12 ? "" : "s"}` : `${t.totalMonths} months`;
  const cliff =
    t.cliffMonths === 0 ? "no cliff" : t.cliffMonths % 12 === 0 ? `${t.cliffMonths / 12}-year cliff` : `${t.cliffMonths}-month cliff`;
  const how = t.yearlyPercentages.length ? `${t.yearlyPercentages.join("/")}%` : "linear";
  return `${length}, ${cliff}, ${how}`;
}

/** The vesting to report for a grant: its terms in plain words, or "not recorded". */
export function grantVestingLabel(row: GrantVestingCols, facts: FactsLike): string {
  if (!grantVestingRecorded(row, facts)) return "not recorded";
  const def = recordedDefaultVesting(facts);
  const pct = row.vesting_yearly_pct ? row.vesting_yearly_pct.map(Number) : null;
  const totalMonths = row.vesting_months ?? (pct && pct.length ? pct.length * 12 : def?.totalMonths ?? 0);
  const cliffMonths = row.cliff_months ?? def?.cliffMonths ?? 0;
  const yearly = pct ?? (def && def.yearlyPercentages.length * 12 === totalMonths ? def.yearlyPercentages : []);
  const own = grantHasOwnVesting(row);
  return `${describeVesting({ cliffMonths, totalMonths, yearlyPercentages: yearly })}${own ? "" : " (company default)"}`;
}

/** company_facts.default_vesting as the tools report it: recorded terms with their source, or "not recorded". */
export function defaultVestingReport(facts: CompanyFacts) {
  const def = recordedDefaultVesting(facts);
  if (!def)
    return {
      recorded: false as const,
      value: null,
      description: "not recorded",
      source:
        "No default_vesting fact is recorded for this company. Grants without vesting terms of their own report \"vesting not recorded\" and no vested figure. Record one with set_company_fact (key default_vesting).",
    };
  const p = facts.provenance.default_vesting!;
  return {
    recorded: true as const,
    value: def,
    description: describeVesting(def),
    source: { effective_date: p.effectiveDate, source_document: p.sourceDocument, recorded_by: p.createdBy },
  };
}

/** Company facts with default_vesting reported honestly (never the code fallback presented as recorded). */
export function factsForAgent(facts: CompanyFacts) {
  const report = defaultVestingReport(facts);
  return { ...facts, defaultVesting: report.value, default_vesting: report };
}

export interface VestingRequest {
  template?: string;
  cliffMonths?: number;
  totalMonths?: number;
  yearlyPercentages?: number[];
}

export interface NewGrantVesting {
  cliffMonths: number;
  totalMonths: number;
  yearlyPercentages: number[];
  description: string;
}

/**
 * The vesting terms to store on a new grant. Every value is stored on the grant, so a later change
 * of the company default never changes an existing grant. Error when nothing is chosen, when the
 * terms are incomplete (and no recorded default fills them) or out of bounds.
 */
export function resolveNewGrantVesting(req: VestingRequest, facts: FactsLike): NewGrantVesting | { error: string } {
  const explicit = req.cliffMonths !== undefined || req.totalMonths !== undefined || req.yearlyPercentages !== undefined;
  const def = recordedDefaultVesting(facts);
  let terms: VestingTerms;
  if (req.template !== undefined) {
    if (explicit) return { error: "Pass either vesting_template or cliff_months / vesting_months / vesting_yearly_pct, not both." };
    if (req.template === COMPANY_DEFAULT_TEMPLATE) {
      if (!def) return { error: "vesting_template company_default: this company has no recorded default vesting. Pick another template or pass the terms." };
      terms = def;
    } else {
      const id = (ALIASES[req.template] ?? req.template) as AgentVestingTemplate;
      const tpl = VESTING_TEMPLATES_FOR_AGENTS[id];
      if (!tpl) return { error: `vesting_template must be one of ${VESTING_TEMPLATE_NAMES.join(", ")}` };
      terms = { ...tpl.terms, yearlyPercentages: [...tpl.terms.yearlyPercentages] };
    }
  } else {
    if (!explicit) return { error: VESTING_REQUIRED };
    const bounds = checkVestingBounds({ cliffMonths: req.cliffMonths, totalMonths: req.totalMonths, yearlyPercentages: req.yearlyPercentages });
    if (bounds) return { error: `vesting terms: ${bounds}` };
    const pct = req.yearlyPercentages;
    const totalMonths = req.totalMonths ?? (pct && pct.length > 0 ? pct.length * 12 : def?.totalMonths);
    const cliffMonths = req.cliffMonths ?? def?.cliffMonths ?? (totalMonths === 0 ? 0 : undefined);
    if (totalMonths === undefined || cliffMonths === undefined)
      return {
        error: `vesting terms incomplete: pass both cliff_months and vesting_months (or vesting_template). This company has no recorded default vesting to fill the rest.`,
      };
    const yearly = pct ?? (def && def.yearlyPercentages.length * 12 === totalMonths ? def.yearlyPercentages : []);
    terms = { cliffMonths, totalMonths, yearlyPercentages: [...yearly] };
  }
  const bounds = checkVestingBounds(terms);
  if (bounds) return { error: `vesting terms: ${bounds}` };
  if (terms.totalMonths === 0) {
    if (terms.cliffMonths !== 0) return { error: "vesting terms: no vesting (vesting_months 0) takes no cliff" };
  } else {
    const e = validateVestingTerms(terms);
    if (e) return { error: `vesting terms: ${e}` };
  }
  return { ...terms, description: describeVesting(terms) };
}
