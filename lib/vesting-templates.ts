// Vesting templates: the choices offered whenever a grant is created or its vesting is set.
// One module for every entry point (admin forms, Company tab default, CSV import, MCP create_grant)
// so they all store the same terms. Pure, client-safe, no company figure.
//
// Product rule: a schedule is never invented at display time. Whoever creates a grant picks one of
// these (the most standard one is preselected, or the company's recorded default).
import { validateVestingTerms, type VestingTerms } from "@/lib/company-facts";

export type VestingTemplateId = "standard_4y_1y_cliff" | "backloaded_4y_10_20_30_40" | "3y_1y_cliff" | "no_vesting" | "custom";

export interface VestingTemplate {
  id: VestingTemplateId;
  label: string;
  /** Null for "custom": the terms come from the form. */
  terms: VestingTerms | null;
}

/** Longest vesting a form accepts (10 years). Longer values are almost always a typo. */
export const MAX_VESTING_MONTHS = 120;

export const VESTING_TEMPLATES: readonly VestingTemplate[] = [
  {
    id: "standard_4y_1y_cliff",
    label: "Standard: 4 years, 1-year cliff, linear",
    terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [] },
  },
  {
    id: "backloaded_4y_10_20_30_40",
    label: "Back-loaded 10/20/30/40 (4 years, 1-year cliff)",
    terms: { cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] },
  },
  {
    id: "3y_1y_cliff",
    label: "3 years, 1-year cliff, linear",
    terms: { cliffMonths: 12, totalMonths: 36, yearlyPercentages: [] },
  },
  {
    id: "no_vesting",
    label: "No vesting (fully vested at grant)",
    terms: { cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] },
  },
  { id: "custom", label: "Custom", terms: null },
] as const;

export const STANDARD_TEMPLATE_ID: VestingTemplateId = "standard_4y_1y_cliff";

export function isVestingTemplateId(v: unknown): v is VestingTemplateId {
  return typeof v === "string" && VESTING_TEMPLATES.some((t) => t.id === v);
}

export interface CustomVestingInput {
  cliffMonths?: unknown;
  totalMonths?: unknown;
  /** Yearly split, e.g. [10, 20, 30, 40]. Empty or missing: linear. */
  yearlyPercentages?: unknown;
}

const intIn = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** Parse "10/20/30/40", "10, 20, 30, 40" or an array. Empty: [] (linear). Null when malformed. */
export function parseYearlyPercentages(v: unknown): number[] | null {
  if (v === undefined || v === null) return [];
  const parts = Array.isArray(v)
    ? v
    : typeof v === "string"
      ? v.split(/[\s,/;]+/).filter((s) => s.trim() !== "")
      : null;
  if (!parts) return null;
  const nums = parts.map((p) => (typeof p === "string" ? Number(p) : p));
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100)) return null;
  return nums as number[];
}

/** The terms a template stands for, or an error the form can show. */
export function templateToTerms(id: VestingTemplateId, custom?: CustomVestingInput): { terms: VestingTerms } | { error: string } {
  const tpl = VESTING_TEMPLATES.find((t) => t.id === id);
  if (!tpl) return { error: "Unknown vesting template" };
  if (tpl.terms) return { terms: { ...tpl.terms, yearlyPercentages: [...tpl.terms.yearlyPercentages] } };
  const totalMonths = intIn(custom?.totalMonths, 0, MAX_VESTING_MONTHS);
  if (totalMonths === null) return { error: `Vesting length must be a whole number of months between 0 and ${MAX_VESTING_MONTHS}` };
  const cliffMonths = intIn(custom?.cliffMonths ?? 0, 0, MAX_VESTING_MONTHS);
  if (cliffMonths === null) return { error: "Cliff must be a whole number of months, 0 or more" };
  const yearlyPercentages = parseYearlyPercentages(custom?.yearlyPercentages);
  if (yearlyPercentages === null) return { error: "Yearly percentages must be numbers between 0 and 100, e.g. 10/20/30/40" };
  const terms: VestingTerms = { cliffMonths, totalMonths, yearlyPercentages };
  const err = validateVestingTerms(terms);
  return err ? { error: `Vesting: ${err}` } : { terms };
}

const sameTerms = (a: VestingTerms, b: VestingTerms) =>
  a.cliffMonths === b.cliffMonths &&
  a.totalMonths === b.totalMonths &&
  a.yearlyPercentages.length === b.yearlyPercentages.length &&
  a.yearlyPercentages.every((p, i) => Math.abs(p - b.yearlyPercentages[i]) < 0.005);

/** The template that stores exactly these terms, else "custom". 4 x 25% counts as linear. */
export function templateForTerms(terms: VestingTerms): VestingTemplateId {
  const linear =
    terms.yearlyPercentages.length > 0 &&
    terms.yearlyPercentages.every((p) => Math.abs(p - terms.yearlyPercentages[0]) < 0.005)
      ? { ...terms, yearlyPercentages: [] }
      : terms;
  return VESTING_TEMPLATES.find((t) => t.terms && (sameTerms(t.terms, terms) || sameTerms(t.terms, linear)))?.id ?? "custom";
}

/** What a grant form preselects: the company's recorded default, else the standard template. */
export function preselectedVesting(recordedDefault: VestingTerms | null | undefined): {
  templateId: VestingTemplateId;
  custom: { cliffMonths: string; totalMonths: string; yearlyPercentages: string };
} {
  const blank = { cliffMonths: "12", totalMonths: "48", yearlyPercentages: "" };
  if (!recordedDefault || validateVestingTerms(recordedDefault) !== null) return { templateId: STANDARD_TEMPLATE_ID, custom: blank };
  const templateId = templateForTerms(recordedDefault);
  return {
    templateId,
    custom:
      templateId === "custom"
        ? {
            cliffMonths: String(recordedDefault.cliffMonths),
            totalMonths: String(recordedDefault.totalMonths),
            yearlyPercentages: recordedDefault.yearlyPercentages.join("/"),
          }
        : blank,
  };
}

/** "4 years, 1-year cliff, linear" / "No vesting (fully vested at grant)" / "30 months, no cliff, 10/20/30/40%". */
export function describeVestingTerms(t: VestingTerms): string {
  if (t.totalMonths === 0) return "No vesting (fully vested at grant)";
  const length = t.totalMonths % 12 === 0 ? `${t.totalMonths / 12} year${t.totalMonths === 12 ? "" : "s"}` : `${t.totalMonths} months`;
  const cliff =
    t.cliffMonths === 0
      ? "no cliff"
      : t.cliffMonths % 12 === 0
        ? `${t.cliffMonths / 12}-year cliff`
        : `${t.cliffMonths}-month cliff`;
  const how = t.yearlyPercentages.length ? `${t.yearlyPercentages.join("/")}%` : "linear";
  return `${length}, ${cliff}, ${how}`;
}

/**
 * Server side: the vesting a request asks for. Accepts { template, cliffMonths?, totalMonths?,
 * yearlyPercentages? }. Missing or unknown template: an error (a grant must state its vesting).
 */
export function vestingFromRequest(input: unknown): { terms: VestingTerms; templateId: VestingTemplateId } | { error: string } {
  if (!input || typeof input !== "object") return { error: "vesting is required: pick a vesting template (or No vesting)" };
  const v = input as Record<string, unknown>;
  if (!isVestingTemplateId(v.template)) return { error: "vesting.template must be one of " + VESTING_TEMPLATES.map((t) => t.id).join(", ") };
  const r = templateToTerms(v.template, v as CustomVestingInput);
  return "error" in r ? r : { terms: r.terms, templateId: v.template };
}
