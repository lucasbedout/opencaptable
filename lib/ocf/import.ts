// OCF package -> the same normalized rows the spreadsheet importer produces (lib/import/columns.ts).
// Pure. Every grant becomes one row; the rows then go through the importer's checks and become
// drafts in the approval inbox. Nothing the package holds is dropped silently: what does not become
// a row is listed in `warnings`, and a grant that cannot be read faithfully carries a problem.
import { normalizeRow, type ImportField, type ImportRow } from "@/lib/import/columns";
import type { VestingTerms } from "@/lib/company-facts";
import { OCT_MARKER, type OcfObject, type OcfPackage } from "./types";
import { ocfToTerms } from "./vesting";

type EquityType = "BSPCE" | "BSA" | "SO";

export interface OcfImportOptions {
  /** The importing company's currency: prices in another currency are not converted. */
  currency: string;
  /** The importing company's name: a package for another issuer is flagged. */
  companyName?: string | null;
  /** What OCF options without our marker become (OCF has no BSPCE). Default SO. */
  optionType?: "SO" | "BSPCE";
}

export interface OcfImportResult {
  issuer: { name: string; asOf: string };
  rows: ImportRow[];
  warnings: string[];
}

const ISSUANCES = new Set(["TX_EQUITY_COMPENSATION_ISSUANCE", "TX_PLAN_SECURITY_ISSUANCE", "TX_WARRANT_ISSUANCE"]);
const EXERCISES = new Set(["TX_EQUITY_COMPENSATION_EXERCISE", "TX_PLAN_SECURITY_EXERCISE", "TX_WARRANT_EXERCISE"]);
const CANCELLATIONS = new Set(["TX_EQUITY_COMPENSATION_CANCELLATION", "TX_PLAN_SECURITY_CANCELLATION", "TX_WARRANT_CANCELLATION"]);
const OPTION_TYPES = new Set(["OPTION", "OPTION_ISO", "OPTION_NSO"]);

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number | null => (typeof v === "string" && /^[+-]?[0-9]+(\.[0-9]+)?$/.test(v.trim()) ? Number(v) : null);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Our own marker comment on an object, if any. */
export function octMarker(o: OcfObject): Record<string, unknown> {
  for (const c of o.comments ?? []) {
    if (typeof c === "string" && c.startsWith(OCT_MARKER)) {
      try {
        return obj(JSON.parse(c.slice(OCT_MARKER.length)));
      } catch {
        return {};
      }
    }
  }
  return {};
}

function emailOf(s: OcfObject | undefined): string | null {
  if (!s) return null;
  for (const c of [obj(s.contact_info), obj(s.primary_contact)]) {
    const list = Array.isArray(c.emails) ? c.emails.map(obj) : [];
    const pick = list.find((e) => e.email_type === "BUSINESS") ?? list[0];
    if (pick && str(pick.email_address)) return str(pick.email_address);
  }
  return null;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function ocfToRows(pkg: OcfPackage, opts: OcfImportOptions): OcfImportResult {
  const warnings: string[] = [];
  const cur = opts.currency.toUpperCase();
  const issuerName = str(pkg.manifest.issuer?.legal_name);
  if (opts.companyName && issuerName && issuerName.toLowerCase() !== opts.companyName.trim().toLowerCase())
    warnings.push(`This package is for "${issuerName}"; you are importing into "${opts.companyName}".`);

  const stakeholders = new Map(pkg.objects.stakeholders_files.map((s) => [str(s.id), s]));
  const terms = new Map(pkg.objects.vesting_terms_files.map((t) => [str(t.id), t]));
  const termCache = new Map<string, { terms: VestingTerms } | { problem: string }>();
  const termsFor = (id: string) => {
    if (!termCache.has(id)) {
      const t = terms.get(id);
      termCache.set(id, t ? ocfToTerms(t) : { problem: `vesting terms "${id}" are not in the package` });
    }
    return termCache.get(id)!;
  };

  const txs = pkg.objects.transactions_files;
  const bySecurity = new Map<string, OcfObject[]>();
  for (const t of txs) {
    const sec = str(t.security_id);
    if (sec) bySecurity.set(sec, [...(bySecurity.get(sec) ?? []), t]);
  }
  const exerciseResults = new Set<string>();
  for (const t of txs) if (EXERCISES.has(t.object_type) && Array.isArray(t.resulting_security_ids)) for (const r of t.resulting_security_ids) exerciseResults.add(String(r));

  const rows: ImportRow[] = [];
  const unsupported = new Map<string, number>();
  const note = (k: string) => unsupported.set(k, (unsupported.get(k) ?? 0) + 1);
  let line = 0;
  for (const t of txs) {
    const type = t.object_type;
    if (type === "TX_VESTING_START" || EXERCISES.has(type) || CANCELLATIONS.has(type)) continue; // read with their issuance
    if (type === "TX_STOCK_ISSUANCE" && exerciseResults.has(str(t.security_id))) continue; // shares received on an exercise
    if (!ISSUANCES.has(type)) {
      note(type);
      continue;
    }
    line++;
    const mark = octMarker(t);
    const sec = str(t.security_id);
    const label = str(t.custom_id) || sec || `issuance ${line}`;
    const holder = stakeholders.get(str(t.stakeholder_id));
    const extra: string[] = [];

    let equityType: EquityType | null = null;
    if (mark.equity_type === "BSPCE" || mark.equity_type === "SO" || mark.equity_type === "BSA") equityType = mark.equity_type;
    else if (type === "TX_WARRANT_ISSUANCE") equityType = "BSA";
    else if (OPTION_TYPES.has(str(t.compensation_type))) equityType = opts.optionType ?? "SO";
    else extra.push(`${str(t.compensation_type) || "unknown"} awards are not supported (options, BSPCE and BSA only)`);

    const quantity = num(t.quantity) ?? (type === "TX_WARRANT_ISSUANCE" ? num(obj(obj(obj((t.exercise_triggers as unknown[] | undefined)?.[0]).conversion_right).conversion_mechanism).converts_to_quantity) : null);
    const price = obj(t.exercise_price);
    let strike: number | null = null;
    if (t.exercise_price !== undefined) {
      if (str(price.currency).toUpperCase() !== cur) extra.push(`exercise price in ${str(price.currency) || "an unknown currency"}, the company uses ${cur}: not converted`);
      else strike = num(price.amount);
    }
    let subscription: number | null = null;
    if (type === "TX_WARRANT_ISSUANCE") {
      if (typeof mark.subscription_price === "number") subscription = mark.subscription_price;
      else {
        const pp = obj(t.purchase_price);
        const total = num(pp.amount);
        if (total !== null && str(pp.currency).toUpperCase() !== cur) extra.push(`warrant purchase price in ${str(pp.currency)}, the company uses ${cur}: not converted`);
        else if (total !== null && quantity) subscription = Math.round((total / quantity) * 1e6) / 1e6;
      }
    }

    let vesting: VestingTerms | null = null;
    const termsId = str(t.vesting_terms_id);
    if (termsId) {
      const r = termsFor(termsId);
      if ("terms" in r) vesting = r.terms;
      else extra.push(`vesting terms "${termsId}": ${r.problem}`);
    } else if (Array.isArray(t.vestings) && t.vestings.length) {
      extra.push("vesting given as a list of dates (vestings), not as vesting terms: not supported");
    }

    const related = bySecurity.get(sec) ?? [];
    const vestingStart = related.find((x) => x.object_type === "TX_VESTING_START");
    const exercised = related.filter((x) => EXERCISES.has(x.object_type));
    const cancelled = related.filter((x) => CANCELLATIONS.has(x.object_type));
    const exercisedQty = exercised.reduce((s, x) => s + (num(x.quantity) ?? num(octMarker(x).quantity) ?? 0), 0);
    const cancelledQty = cancelled.reduce((s, x) => s + (num(x.quantity) ?? 0), 0);

    // A grant cancelled in full (nothing exercised) is history, not a live grant: not drafted.
    if (mark.cancelled === true || (quantity !== null && cancelled.length > 0 && exercisedQty === 0 && cancelledQty >= quantity)) {
      warnings.push(`${label}: cancelled in the package, not imported.`);
      line--;
      continue;
    }
    if (exercised.length) warnings.push(`${label}: ${exercisedQty} exercised in the package. Record the exercise on the grant once the draft is applied.`);
    if (cancelled.length) warnings.push(`${label}: ${cancelledQty} cancelled or lapsed in the package. Record the lapse on the grant once the draft is applied.`);
    if (typeof mark.termination_date === "string") warnings.push(`${label}: the holder left on ${mark.termination_date}. Record it on the grant once the draft is applied.`);

    const values: Record<ImportField, unknown> = {
      email: emailOf(holder),
      full_name: holder ? str(obj(holder.name).legal_name) : null,
      shares: quantity,
      equity_type: equityType,
      grant_date: str(t.date),
      strike_price: strike,
      vesting_start_date: vestingStart ? str(vestingStart.date) : null,
      grant_reference: mark.no_reference === true ? null : str(t.custom_id) || null,
      status: mark.status === "promised" ? "promised" : "signed",
      cliff_months: vesting?.cliffMonths ?? null,
      vesting_months: vesting?.totalMonths ?? null,
      subscription_price: subscription,
      vesting_schedule: vesting ? vesting.yearlyPercentages : null,
    };
    const row = normalizeRow(line, (f) => values[f], { equityType: null });
    if (!holder) row.problems.push(`stakeholder "${str(t.stakeholder_id)}" is not in the package`);
    row.problems.push(...extra);
    rows.push(row);
  }

  for (const [type, n] of unsupported) warnings.push(`${plural(n, type)}: not imported (Open Cap Table tracks options, BSPCE and BSA grants only).`);
  const o = pkg.objects;
  if (o.stock_classes_files.length) warnings.push(`${plural(o.stock_classes_files.length, "stock class")}: not imported (Open Cap Table has no share classes).`);
  for (const p of o.stock_plans_files) warnings.push(`Stock plan "${str(p.plan_name) || p.id}" (${str(p.initial_shares_reserved)} shares reserved): not imported. Set the pool in Company facts (esop_pool_shares).`);
  for (const v of o.valuations_files) warnings.push(`Valuation of ${str(obj(v.price_per_share).amount)} ${str(obj(v.price_per_share).currency)} per share (${str(v.effective_date)}): not imported. Set it in Company facts.`);
  if (o.financings_files.length) warnings.push(`${plural(o.financings_files.length, "financing")}: not imported.`);
  if (o.documents_files.length) warnings.push(`${plural(o.documents_files.length, "document reference")}: not imported (the files are not in an OCF package).`);
  if (o.stock_legend_templates_files.length) warnings.push(`${plural(o.stock_legend_templates_files.length, "stock legend")}: not imported.`);
  const used = new Set(txs.map((t) => str(t.stakeholder_id)));
  const idle = o.stakeholders_files.filter((s) => !used.has(str(s.id))).length;
  if (idle) warnings.push(`${plural(idle, "stakeholder")} without any grant: not imported.`);

  return { issuer: { name: issuerName, asOf: str(pkg.manifest.as_of) }, rows, warnings };
}
