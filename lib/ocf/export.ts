// One company's cap table as an OCF v1.2.0 package (manifest + one file per object list).
// Pure: the caller loads the rows (tenant-scoped) and passes them in; nothing here reads a database.
// The mapping, and what does not map, is documented in docs/ocf.md.
import { createHash } from "node:crypto";
import { resolveTerms } from "@/lib/calculations";
import { validateVestingTerms, type CompanyFacts, type VestingTerms } from "@/lib/company-facts";
import type { DbAllocation } from "@/lib/database.types";
import { OCF_VERSION, OCT_MARKER, type OcfFileList, type OcfManifest, type OcfObject } from "./types";
import { ocfNum, termsToOcf, vestingTermsId, VESTING_START_CONDITION } from "./vesting";

export interface OcfExportInput {
  company: { id: string; name: string; short_name?: string | null; currency: string; country: string | null; createdAt?: string | null };
  members: { user_id: string; email: string; full_name: string | null }[];
  allocations: DbAllocation[];
  facts: CompanyFacts;
  /** "YYYY-MM-DD" */
  asOf: string;
  /** ISO timestamp */
  generatedAt: string;
}

export interface OcfExport {
  /** File name -> JSON content. Includes "Manifest.ocf.json". */
  files: Record<string, unknown>;
  counts: { stakeholders: number; issuances: number; exercises: number; cancellations: number };
}

export const MANIFEST_FILE = "Manifest.ocf.json";
const FILE_NAMES: Record<Exclude<OcfFileList, "financings_files" | "documents_files">, [string, string]> = {
  stakeholders_files: ["Stakeholders.ocf.json", "OCF_STAKEHOLDERS_FILE"],
  stock_classes_files: ["StockClasses.ocf.json", "OCF_STOCK_CLASSES_FILE"],
  stock_plans_files: ["StockPlans.ocf.json", "OCF_STOCK_PLANS_FILE"],
  vesting_terms_files: ["VestingTerms.ocf.json", "OCF_VESTING_TERMS_FILE"],
  valuations_files: ["Valuations.ocf.json", "OCF_VALUATIONS_FILE"],
  transactions_files: ["Transactions.ocf.json", "OCF_TRANSACTIONS_FILE"],
  stock_legend_templates_files: ["StockLegendTemplates.ocf.json", "OCF_STOCK_LEGEND_TEMPLATES_FILE"],
};

export const COMMON_CLASS_ID = "common";
export const POOL_PLAN_ID = "equity-pool";

const money = (amount: number, currency: string) => ({ amount: ocfNum(amount), currency });
const marker = (v: Record<string, unknown>) => `${OCT_MARKER}${JSON.stringify(v)}`;
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
/** Serialized exactly as written in the package (the manifest hashes these bytes). */
export const serialize = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** The grant's vesting terms, or null when none is recorded (no own terms, no company default). */
export function grantVestingTerms(a: DbAllocation, facts: CompanyFacts): VestingTerms | null {
  const own = a.cliff_months !== null || a.vesting_months !== null || a.vesting_yearly_pct !== null;
  if (!own && !facts.provenance?.default_vesting) return null;
  const t = resolveTerms(
    {
      ...(a.cliff_months !== null ? { cliffMonths: a.cliff_months } : {}),
      ...(a.vesting_months !== null ? { totalMonths: a.vesting_months } : {}),
      ...(a.vesting_yearly_pct !== null ? { yearlyPercentages: a.vesting_yearly_pct.map(Number) } : {}),
    },
    facts.defaultVesting
  );
  return validateVestingTerms(t) ? null : t;
}

export function buildOcfExport(input: OcfExportInput): OcfExport {
  const { company, facts } = input;
  const cur = (company.currency || "EUR").toUpperCase();
  const members = new Map(input.members.map((m) => [m.user_id, m]));
  // Only this company's rows: the caller already scoped them; this is a second lock.
  const grants = input.allocations
    .filter((a) => a.company_id === company.id && members.has(a.user_id))
    .sort((a, b) => a.grant_date.localeCompare(b.grant_date) || a.id.localeCompare(b.id));

  const holders = [...new Set(grants.map((g) => g.user_id))].map((id) => members.get(id)!);
  const stakeholders: OcfObject[] = holders.map((m) => ({
    id: m.user_id,
    object_type: "STAKEHOLDER",
    name: { legal_name: m.full_name?.trim() || m.email },
    stakeholder_type: "INDIVIDUAL",
    issuer_assigned_id: m.user_id,
    contact_info: { emails: [{ email_type: "BUSINESS", email_address: m.email }] },
  }));

  const stockClass: OcfObject = {
    id: COMMON_CLASS_ID,
    object_type: "STOCK_CLASS",
    name: "Ordinary shares",
    class_type: "COMMON",
    default_id_prefix: "ORD-",
    initial_shares_authorized: "NOT APPLICABLE",
    votes_per_share: "1",
    seniority: "1",
    ...(facts.sharePrice > 0 ? { price_per_share: money(facts.sharePrice, cur) } : {}),
    comments: [
      "Open Cap Table does not record share classes, authorized shares or par value: one ordinary class stands for the shares the grants convert into.",
      ...(facts.fullyDilutedShares > 0 ? [`Fully diluted shares: ${facts.fullyDilutedShares}`] : []),
    ],
  };

  const plans: OcfObject[] =
    facts.esopPoolShares > 0
      ? [
          {
            id: POOL_PLAN_ID,
            object_type: "STOCK_PLAN",
            plan_name: "Employee equity pool",
            initial_shares_reserved: ocfNum(facts.esopPoolShares),
            stock_class_ids: [COMMON_CLASS_ID],
            comments: ["Open Cap Table counts BSPCE, stock options and BSA against this pool."],
          },
        ]
      : [];

  const valuations: OcfObject[] =
    facts.fmvPerShare > 0
      ? [
          {
            id: "fmv",
            object_type: "VALUATION",
            price_per_share: money(facts.fmvPerShare, cur),
            effective_date: facts.provenance?.fmv_per_share?.effectiveDate?.slice(0, 10) ?? input.asOf,
            valuation_type: "409A",
            stock_class_id: COMMON_CLASS_ID,
            comments: ["Fair market value per share recorded in Open Cap Table (fmv_per_share)."],
          },
        ]
      : [];

  const terms = new Map<string, OcfObject>();
  const txs: OcfObject[] = [];
  const counts = { stakeholders: stakeholders.length, issuances: 0, exercises: 0, cancellations: 0 };
  for (const g of grants) {
    const sec = g.id;
    const t = grantVestingTerms(g, facts);
    if (t && !terms.has(vestingTermsId(t))) terms.set(vestingTermsId(t), termsToOcf(t));
    const note: Record<string, unknown> = { equity_type: g.equity_type, status: g.status };
    if (g.termination_date) note.termination_date = g.termination_date;
    if (g.cancelled_at) note.cancelled = true;
    if (!g.grant_reference?.trim()) note.no_reference = true;
    if (g.equity_type === "BSA") note.subscription_price = Number(g.subscription_price ?? 0);
    const comments = [marker(note)];
    if (!t) comments.push("Vesting not recorded in Open Cap Table.");
    if (g.pending_exercise_shares > 0) comments.push(`Pending exercise (not yet exercised): ${g.pending_exercise_shares} shares.`);
    const base = {
      id: `issuance-${sec}`,
      security_id: sec,
      date: g.grant_date,
      stakeholder_id: g.user_id,
      custom_id: g.grant_reference?.trim() || `OCT-${sec.slice(0, 8)}`,
      security_law_exemptions: [],
      quantity: ocfNum(g.shares),
      exercise_price: money(Number(g.strike_price), cur),
      ...(t ? { vesting_terms_id: vestingTermsId(t) } : {}),
      comments,
    };
    if (g.equity_type === "BSA") {
      const sub = Number(g.subscription_price ?? 0);
      txs.push({
        ...base,
        object_type: "TX_WARRANT_ISSUANCE",
        quantity_source: "INSTRUMENT_FIXED",
        // OCF wants the total paid for the warrants; Open Cap Table stores the price per BSA.
        purchase_price: money(Math.round(sub * g.shares * 1e6) / 1e6, cur),
        exercise_triggers: [
          {
            trigger_id: `${sec}-exercise`,
            nickname: "Exercise at will once vested",
            type: "ELECTIVE_AT_WILL",
            conversion_right: {
              type: "WARRANT_CONVERSION_RIGHT",
              conversion_mechanism: { type: "FIXED_AMOUNT_CONVERSION", converts_to_quantity: ocfNum(g.shares) },
              converts_to_stock_class_id: COMMON_CLASS_ID,
            },
          },
        ],
      });
    } else {
      txs.push({
        ...base,
        object_type: "TX_EQUITY_COMPENSATION_ISSUANCE",
        compensation_type: "OPTION",
        ...(g.equity_type === "BSPCE" ? { option_grant_type: "INTL" } : {}),
        ...(facts.esopPoolShares > 0 ? { stock_plan_id: POOL_PLAN_ID } : {}),
        stock_class_id: COMMON_CLASS_ID,
        expiration_date: null,
        termination_exercise_windows: [],
      });
    }
    counts.issuances++;
    if (g.vesting_start_date) {
      txs.push({ id: `vesting-start-${sec}`, object_type: "TX_VESTING_START", security_id: sec, date: g.vesting_start_date, vesting_condition_id: VESTING_START_CONDITION });
    }
    if (g.exercised_shares > 0) {
      const date = g.exercise_date ?? input.asOf;
      const price = Number(g.exercise_price ?? g.strike_price);
      const stockSec = `${sec}-exercised`;
      txs.push({
        id: `stock-issuance-${stockSec}`,
        object_type: "TX_STOCK_ISSUANCE",
        security_id: stockSec,
        date,
        stakeholder_id: g.user_id,
        custom_id: `${base.custom_id}-EX`,
        security_law_exemptions: [],
        stock_class_id: COMMON_CLASS_ID,
        share_price: money(price, cur),
        quantity: ocfNum(g.exercised_shares),
        stock_legend_ids: [],
        comments: [`Shares received on exercise of ${base.custom_id}.`],
      });
      const ex = { id: `exercise-${sec}`, security_id: sec, date, resulting_security_ids: [stockSec], consideration_text: `${ocfNum(price)} ${cur} per share` };
      txs.push(
        g.equity_type === "BSA"
          ? { ...ex, object_type: "TX_WARRANT_EXERCISE", trigger_id: `${sec}-exercise`, comments: [marker({ quantity: g.exercised_shares })] }
          : { ...ex, object_type: "TX_EQUITY_COMPENSATION_EXERCISE", quantity: ocfNum(g.exercised_shares) }
      );
      counts.exercises++;
    }
    const cancelType = g.equity_type === "BSA" ? "TX_WARRANT_CANCELLATION" : "TX_EQUITY_COMPENSATION_CANCELLATION";
    if (g.lapsed_shares > 0) {
      txs.push({
        id: `lapse-${sec}`,
        object_type: cancelType,
        security_id: sec,
        date: g.lapsed_date ?? g.termination_date ?? input.asOf,
        quantity: ocfNum(g.lapsed_shares),
        reason_text: "Lapsed: forfeited or not exercised in time (for example after the holder left).",
      });
      counts.cancellations++;
    }
    const remaining = g.shares - g.exercised_shares - g.lapsed_shares;
    if (g.cancelled_at && remaining > 0) {
      txs.push({
        id: `cancel-${sec}`,
        object_type: cancelType,
        security_id: sec,
        date: g.cancelled_at.slice(0, 10),
        quantity: ocfNum(remaining),
        reason_text: g.change_reason?.trim() || "Cancelled in Open Cap Table.",
      });
      counts.cancellations++;
    }
  }

  const lists: Record<keyof typeof FILE_NAMES, OcfObject[]> = {
    stakeholders_files: stakeholders,
    stock_classes_files: [stockClass],
    stock_plans_files: plans,
    vesting_terms_files: [...terms.values()],
    valuations_files: valuations,
    transactions_files: txs,
    stock_legend_templates_files: [],
  };
  const files: Record<string, unknown> = {};
  const refs = {} as Record<keyof typeof FILE_NAMES, { filepath: string; md5: string }[]>;
  for (const [key, [name, fileType]] of Object.entries(FILE_NAMES) as [keyof typeof FILE_NAMES, [string, string]][]) {
    const content = { file_type: fileType, items: lists[key] };
    files[name] = content;
    refs[key] = [{ filepath: `./${name}`, md5: md5(serialize(content)) }];
  }

  const notRecorded: string[] = [];
  if (!company.createdAt) notRecorded.push("formation date");
  if (!company.country) notRecorded.push("country of formation");
  const manifest: OcfManifest = {
    ocf_version: OCF_VERSION,
    file_type: "OCF_MANIFEST_FILE",
    issuer: {
      id: company.id,
      object_type: "ISSUER",
      legal_name: company.name,
      ...(company.short_name && company.short_name !== company.name ? { dba: company.short_name } : {}),
      // Open Cap Table does not record the incorporation date: the date the company was created in
      // the app stands in for it (said in the comments).
      formation_date: (company.createdAt ?? input.asOf).slice(0, 10),
      // ZZ: ISO 3166 code for an unknown country.
      country_of_formation: company.country && /^[A-Z]{2}$/.test(company.country) ? company.country : "ZZ",
      comments: [
        "formation_date is the date this company was created in Open Cap Table, not its incorporation date.",
        ...(notRecorded.length ? [`Not recorded in Open Cap Table: ${notRecorded.join(", ")}.`] : []),
      ],
    },
    as_of: input.asOf,
    generated_at: input.generatedAt,
    comments: [
      `Exported by Open Cap Table (https://opencaptable.dev). Amounts in ${cur}.`,
      ...(facts.valuation > 0 ? [`Company valuation recorded in Open Cap Table: ${ocfNum(facts.valuation)} ${cur}.`] : []),
      ...(facts.fullyDilutedShares > 0 ? [`Fully diluted shares: ${facts.fullyDilutedShares}.`] : []),
      "Not exported (no OCF field): strike price tiers, funding rounds, projection scenarios, pending exercises, signed documents.",
    ],
    ...refs,
  };
  files[MANIFEST_FILE] = manifest;
  return { files, counts };
}
