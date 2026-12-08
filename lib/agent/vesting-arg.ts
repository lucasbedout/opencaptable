// Vesting as the agent tools read and write it, built on lib/vesting.ts (effectiveVesting: the one
// resolver) and lib/vesting-templates.ts (the templates the admin forms offer). Pure, no I/O.
//
// Product rule: a schedule is never invented. A grant vests by its own terms or by the company's
// RECORDED default_vesting fact; otherwise its vesting is "not recorded" and no vested figure is
// given. New grants (create_grant / import_grant) must state their vesting: a template or the
// terms. Nothing is defaulted silently.
import { validateVestingTerms, type CompanyFacts, type VestingTerms } from "@/lib/company-facts";
import { defaultVestingForApi, recordedDefaultVesting } from "@/lib/vesting";
import { VESTING_TEMPLATES, describeVestingTerms, isVestingTemplateId, templateToTerms } from "@/lib/vesting-templates";
import { checkVestingBounds } from "@/lib/validation";

/** Uses the company's recorded default_vesting fact (a copy is stored on the grant). Refused when none is recorded. */
export const COMPANY_DEFAULT_TEMPLATE = "company_default";
/** "custom": the terms come from cliff_months / vesting_months / vesting_yearly_pct. */
export const VESTING_TEMPLATE_NAMES: string[] = [...VESTING_TEMPLATES.map((t) => t.id), COMPANY_DEFAULT_TEMPLATE];

export const VESTING_REQUIRED =
  "Vesting is required: pass vesting_template (standard_4y_1y_cliff, backloaded_4y_10_20_30_40, 3y_1y_cliff, no_vesting, or company_default when the company recorded one) or cliff_months + vesting_months (+ vesting_yearly_pct).";

/** company_facts.default_vesting as the tools report it: the recorded terms with their source, or "not recorded". */
export function defaultVestingReport(facts: CompanyFacts) {
  const api = defaultVestingForApi(facts);
  const p = facts.provenance?.default_vesting;
  if (!api.recorded)
    return {
      ...api,
      source:
        "not recorded: no default_vesting fact for this company. Grants without vesting terms of their own report \"Vesting not recorded\" and no vested figure. Record one with set_company_fact (key default_vesting).",
    };
  return {
    ...api,
    source: p ? { effective_date: p.effectiveDate, source_document: p.sourceDocument, recorded_by: p.createdBy } : "recorded",
  };
}

/** Company facts with default_vesting reported honestly (never a code fallback presented as recorded). */
export function factsForAgent(facts: CompanyFacts) {
  const report = defaultVestingReport(facts);
  return { ...facts, defaultVesting: report.recorded ? recordedDefaultVesting(facts) : null, default_vesting: report };
}

export interface VestingRequest {
  template?: string;
  cliffMonths?: number;
  totalMonths?: number;
  yearlyPercentages?: number[];
}

export interface NewGrantVesting extends VestingTerms {
  description: string;
}

/**
 * The vesting terms to store on a new grant. Every value is stored on the grant, so a later change
 * of the company default never changes an existing grant. Error when nothing is chosen, when the
 * terms are incomplete (and no recorded default fills them) or out of bounds.
 */
export function resolveNewGrantVesting(req: VestingRequest, facts: Pick<CompanyFacts, "defaultVesting">): NewGrantVesting | { error: string } {
  const explicit = req.cliffMonths !== undefined || req.totalMonths !== undefined || req.yearlyPercentages !== undefined;
  const def = recordedDefaultVesting(facts);
  let terms: VestingTerms;
  if (req.template !== undefined && req.template !== "custom") {
    if (explicit) return { error: "Pass either vesting_template or cliff_months / vesting_months / vesting_yearly_pct (with vesting_template custom), not both." };
    if (req.template === COMPANY_DEFAULT_TEMPLATE) {
      if (!def) return { error: "vesting_template company_default: this company has no recorded default vesting. Pick another template or pass the terms." };
      terms = def;
    } else {
      if (!isVestingTemplateId(req.template)) return { error: `vesting_template must be one of ${VESTING_TEMPLATE_NAMES.join(", ")}` };
      const r = templateToTerms(req.template);
      if ("error" in r) return { error: r.error };
      terms = r.terms;
    }
  } else {
    if (!explicit) return { error: req.template === "custom" ? "vesting_template custom: pass cliff_months and vesting_months (+ vesting_yearly_pct)." : VESTING_REQUIRED };
    const bounds = checkVestingBounds({ cliffMonths: req.cliffMonths, totalMonths: req.totalMonths, yearlyPercentages: req.yearlyPercentages });
    if (bounds) return { error: `vesting terms: ${bounds}` };
    const pct = req.yearlyPercentages;
    const totalMonths = req.totalMonths ?? (pct && pct.length > 0 ? pct.length * 12 : def?.totalMonths);
    const cliffMonths = req.cliffMonths ?? def?.cliffMonths ?? (totalMonths === 0 ? 0 : undefined);
    if (totalMonths === undefined || cliffMonths === undefined)
      return {
        error: "vesting terms incomplete: pass both cliff_months and vesting_months (or vesting_template). This company has no recorded default vesting to fill the rest.",
      };
    const yearly = pct ?? (def && def.yearlyPercentages.length * 12 === totalMonths ? def.yearlyPercentages : []);
    terms = { cliffMonths, totalMonths, yearlyPercentages: [...yearly] };
  }
  const bounds = checkVestingBounds(terms);
  if (bounds) return { error: `vesting terms: ${bounds}` };
  const e = validateVestingTerms(terms);
  if (e) return { error: `vesting terms: ${e}` };
  return { ...terms, description: describeVestingTerms(terms) };
}
