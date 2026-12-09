// Cap-table import: the checks a row must pass before it is drafted. Pure functions (no I/O), shared by
// the preview and the draft step so the preview never promises a draft that will fail.
import type { CompanyFacts } from "@/lib/company-facts";
import { getStrikePrice, parseDateOnly } from "@/lib/calculations";
import { strikeTiersConfigured, yearlyPercentagesFor } from "@/lib/vesting-defaults";
import { ALREADY_DRAFTED, type ImportRow } from "./columns";
import { bsaSubscriptionRule, checkDate, checkShareCount, nameLinkError, normalizeName } from "@/lib/validation";
import { COMPANY_DEFAULT_TEMPLATE, resolveNewGrantVesting } from "@/lib/agent/vesting-arg";
import { recordedDefaultVesting } from "@/lib/vesting";
import { VESTING_TEMPLATES } from "@/lib/vesting-templates";

export { ALREADY_DRAFTED };

export const STRIKE_REQUIRED = "Strike price required: the file has none and no strike tiers are set for this company";
export const STRIKE_ZERO = "Strike price required: the strike must be greater than 0";

/**
 * The import_grant arguments for one row, with the same vesting validation import_grant runs
 * (lib/agent/tools.ts grantFromArgs). `problems` lists what would make the draft fail.
 */
/** Templates an admin may choose at import for rows with no vesting columns (Custom needs real terms). */
export const IMPORT_VESTING_CHOICES = [COMPANY_DEFAULT_TEMPLATE, ...VESTING_TEMPLATES.map((t) => t.id).filter((id) => id !== "custom")];
export function importVestingChoice(v: unknown): string | null {
  return typeof v === "string" && IMPORT_VESTING_CHOICES.includes(v) ? v : null;
}

export function grantArgsForRow(
  row: ImportRow,
  facts: Pick<CompanyFacts, "strikeTiers" | "provenance" | "defaultVesting">,
  doc: { id: string; file_name: string },
  /** The vesting the admin chose in the preview for rows with no vesting columns (Jeremy: people choose, a template is preselected). */
  opts: { vestingTemplate?: string | null } = {}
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
  const fullName = row.full_name === null ? null : normalizeName(row.full_name);
  // import_grant refuses a name with a link or an address (it appears in invite emails).
  const linkError = nameLinkError(fullName);
  if (linkError) problems.push(`full_name: ${linkError}`);
  const args: Record<string, unknown> = {
    email: row.email,
    full_name: fullName,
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
  // R2-5: one rule for agents and the import (lib/validation.ts): a BSA needs its subscription price
  // (0 only when the file says 0); never a silent 0.
  if (row.equity_type === "BSA" || row.subscription_price !== null) {
    const sub = bsaSubscriptionRule(row.equity_type, row.subscription_price);
    if ("error" in sub) problems.push(sub.error);
    else args.subscription_price = sub.value;
  }

  // import_grant needs the vesting stated (nothing is defaulted silently). A row without any vesting
  // column follows the company's RECORDED default, named explicitly in the draft; without one the
  // row cannot be drafted.
  const ownTerms = row.cliff_months !== null || months !== null || yearly !== undefined;
  if (!ownTerms) {
    const chosen = importVestingChoice(opts.vestingTemplate);
    if (chosen === COMPANY_DEFAULT_TEMPLATE && !recordedDefaultVesting(facts))
      problems.push("The company has no recorded default vesting: choose a vesting template for rows without vesting columns");
    else if (chosen) args.vesting_template = chosen;
    else if (recordedDefaultVesting(facts)) args.vesting_template = COMPANY_DEFAULT_TEMPLATE;
    else problems.push("Vesting not recorded: choose a vesting template for rows without vesting columns, or add cliff and vesting length columns");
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


/** A grant already proposed and still pending in the approval inbox. */
export interface PendingDraft {
  email: string;
  equity_type: string;
  shares: number;
  grant_date: string;
  /** Drafted from a file with the same bytes as the one being imported. */
  sameFile: boolean;
}

/**
 * Rows that are already pending in the approval inbox, as problems on the row: the same holder, type,
 * share count and grant date as a pending draft, or the same holder, type and share count as a draft
 * made from the same file (same bytes under another name). They are left out of drafting, so the same
 * file imported twice never yields two drafts of one grant.
 */
export function pendingDuplicateProblems(rows: ImportRow[], pending: PendingDraft[]): Map<number, string> {
  const out = new Map<number, string>();
  const exact = new Set<string>();
  const fromFile = new Set<string>();
  const k3 = (email: string, type: string, shares: number) => `${email.trim().toLowerCase()}|${type}|${shares}`;
  for (const p of pending) {
    exact.add(`${k3(p.email, p.equity_type, p.shares)}|${p.grant_date}`);
    if (p.sameFile) fromFile.add(k3(p.email, p.equity_type, p.shares));
  }
  for (const r of rows) {
    if (!r.email || !r.equity_type || r.shares === null) continue;
    const k = k3(r.email, r.equity_type, r.shares);
    if (fromFile.has(k)) out.set(r.line, `${ALREADY_DRAFTED}: this file was imported before and this grant is waiting in the approval inbox`);
    else if (r.grant_date && exact.has(`${k}|${r.grant_date}`))
      out.set(r.line, `${ALREADY_DRAFTED}: the same grant (holder, type, quantity, grant date) is waiting in the approval inbox`);
  }
  return out;
}
