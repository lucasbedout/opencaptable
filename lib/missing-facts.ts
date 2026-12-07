// Which company facts are not recorded yet, in words an admin understands. Pure, client-safe.
import { COMPANY_FACT_KEYS, type CompanyFactKey, type CompanyFacts } from "@/lib/company-facts";

export const FACT_LABELS: Record<CompanyFactKey, string> = {
  share_price: "share price",
  fmv_per_share: "fair market value per share",
  valuation: "valuation",
  fully_diluted_shares: "fully diluted shares",
  esop_pool_shares: "employee pool",
  default_vesting: "default vesting",
  strike_tiers: "strike tiers",
  funding_rounds: "funding rounds",
  projection_scenarios: "projection scenarios",
};

/** Facts with no valid row in company_facts (their value on screen would be a placeholder). */
export function missingFacts(facts: Pick<CompanyFacts, "provenance">): CompanyFactKey[] {
  return COMPANY_FACT_KEYS.filter((k) => !facts.provenance?.[k]);
}

/** "valuation, share price and fully diluted shares" */
function joinLabels(keys: CompanyFactKey[]): string {
  const labels = keys.map((k) => FACT_LABELS[k]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** Admin screen: which facts are missing and how to record them. Null when everything is recorded. */
export function missingFactsNotice(facts: Pick<CompanyFacts, "provenance">): string | null {
  const missing = missingFacts(facts);
  if (missing.length === 0) return null;
  return (
    `Not recorded yet: ${joinLabels(missing)}. ` +
    "Ask a connected agent to record them with set_company_fact and the source document (term sheet, 409A report, board minutes). " +
    "The change waits in Drafted changes until you apply it."
  );
}

/** Agent warning (get_cap_table): the missing keys by name, and the tool that records them. */
export function missingFactsWarning(facts: Pick<CompanyFacts, "provenance">): string | null {
  const missing = missingFacts(facts);
  if (missing.length === 0) return null;
  return `Not recorded yet: ${missing.join(", ")}. Until they are, calculations that depend on them use placeholder values (0 for figures). Record each one with set_company_fact and its source document.`;
}
