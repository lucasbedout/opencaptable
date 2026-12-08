// Cap-table import: the checks a row must pass before it is drafted. Pure functions (no I/O), shared by
// the preview and the draft step so the preview never promises a draft that will fail.
import type { CompanyFacts } from "@/lib/company-facts";
import { getStrikePrice, parseDateOnly } from "@/lib/calculations";
import { strikeTiersConfigured, yearlyPercentagesFor } from "@/lib/vesting-defaults";
import type { ImportRow } from "./columns";
import { checkDate, checkShareCount, normalizeName } from "@/lib/validation";
import { COMPANY_DEFAULT_TEMPLATE, resolveNewGrantVesting } from "@/lib/agent/vesting-arg";
import { recordedDefaultVesting } from "@/lib/vesting";

export const STRIKE_REQUIRED = "Strike price required: the file has none and no strike tiers are set for this company";
export const STRIKE_ZERO = "Strike price required: the strike must be greater than 0";

/**
 * The import_grant arguments for one row, with the same vesting validation import_grant runs
 * (lib/agent/tools.ts grantFromArgs). `problems` lists what would make the draft fail.
 */
export function grantArgsForRow(
  row: ImportRow,
  facts: Pick<CompanyFacts, "strikeTiers" | "provenance" | "defaultVesting">,
  doc: { id: string; file_name: string }
): { args: Record<string, unknown>; problems: string[] } {
  const problems: string[] = [];
  let strike = row.strike_price;
  if (strike === null && row.grant_date) {
    // No strike in the file: the company's strike tier for that date, when tiers are set.
    if (strikeTiersConfigured(facts)) strike = getStrikePrice(parseDateOnly(row.grant_date), facts.strikeTiers).price;
    else problems.push(STRIKE_REQUIRED);
  }
  // import_grant refuses a strike of 0 (every equity type has an exercise price).
  if (strike !== null && strike <= 0) problems.push(STRIKE_ZERO);
  // Same bounds as import_grant (lib/validation.ts): never a draft that fails at apply time.
  if (row.shares !== null) {
    const e = checkShareCount(row.shares, "shares");
    if (e) problems.push(e);
  }
  for (const [field, v] of [["grant_date", row.grant_date], ["vesting_start_date", row.vesting_start_date]] as const) {
    if (v) {
      const e = checkDate(v, field);
      if (e) problems.push(e);
    }
  }
  const args: Record<string, unknown> = {
    email: row.email,
    full_name: row.full_name === null ? null : normalizeName(row.full_name),
    shares: row.shares,
    equity_type: row.equity_type,
    grant_date: row.grant_date,
    strike_price: strike,
    status: row.status,
    document_id: doc.id,
    reason: `Imported from ${doc.file_name}, line ${row.line}`,
  };
  if (row.vesting_start_date) args.vesting_start_date = row.vesting_start_date;
  if (row.grant_reference) args.grant_reference = normalizeName(row.grant_reference) || null;
  if (row.cliff_months !== null) args.cliff_months = row.cliff_months;
  let months = row.vesting_months !== null && row.vesting_months > 0 ? row.vesting_months : null;
  // A yearly table with no length in the file: one year per entry.
  if (months === null && row.yearly_percentages && row.yearly_percentages.length > 0) months = row.yearly_percentages.length * 12;
  if (months !== null) args.vesting_months = months;
  const yearly = yearlyPercentagesFor(months, row.yearly_percentages, facts.defaultVesting);
  if (yearly !== undefined) args.vesting_yearly_pct = yearly;
  if (row.equity_type === "BSA" || row.subscription_price !== null) args.subscription_price = row.subscription_price ?? 0;

  // import_grant needs the vesting stated (nothing is defaulted silently). A row without any vesting
  // column follows the company's RECORDED default, named explicitly in the draft; without one the
  // row cannot be drafted.
  const ownTerms = row.cliff_months !== null || months !== null || yearly !== undefined;
  if (!ownTerms) {
    if (recordedDefaultVesting(facts)) args.vesting_template = COMPANY_DEFAULT_TEMPLATE;
    else problems.push("Vesting not recorded: add cliff and vesting length columns, or record the company's default vesting first");
  } else {
    const v = resolveNewGrantVesting(
      {
        cliffMonths: row.cliff_months ?? undefined,
        totalMonths: months ?? undefined,
        yearlyPercentages: yearly,
      },
      facts
    );
    if ("error" in v) problems.push(v.error);
  }
  return { args, problems };
}

export interface ExistingGrant {
  email: string;
  equity_type: string;
  shares: number;
  grant_date: string;
}

/**
 * Duplicates, as problems on the row: the same holder, type and share count as an earlier row of the
 * file or an active grant of the company. import_grant rejects those when applied, so they are flagged
 * here rather than drafted and failed later.
 */
export function duplicateProblems(rows: ImportRow[], existing: ExistingGrant[]): Map<number, string> {
  const out = new Map<number, string>();
  const key = (email: string, type: string, shares: number) => `${email.toLowerCase()}|${type}|${shares}`;
  const known = new Map<string, ExistingGrant>();
  for (const g of existing) known.set(key(g.email, g.equity_type, g.shares), g);
  const seen = new Map<string, ImportRow>();
  for (const r of rows) {
    if (!r.email || !r.equity_type || r.shares === null) continue;
    const k = key(r.email, r.equity_type, r.shares);
    const prev = seen.get(k);
    const old = known.get(k);
    if (prev) {
      out.set(
        r.line,
        prev.grant_date === r.grant_date
          ? `duplicate of line ${prev.line} (same holder, grant date, quantity and type)`
          : `same holder, type and quantity as line ${prev.line}: applying both is rejected as a duplicate`
      );
    } else if (old) {
      out.set(r.line, `duplicate: ${r.email} already has an active grant of ${old.shares} ${old.equity_type} (grant date ${old.grant_date})`);
    }
    if (!prev) seen.set(k, r);
  }
  return out;
}
