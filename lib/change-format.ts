// Human Before / After for drafted changes (admin Drafted changes tab). Pure, client-safe.
//
// A pending change stores the tool's dry-run preview: raw rows with ids, numbers and JSON. The
// admin API resolves the ids to names inside the company (ChangeRefs) and, for departures, computes
// what the date does to each grant (TerminationImpact). This module turns all of it into rows a
// reviewer can read: names instead of UUIDs, 1,000,000 instead of 1000000, money with a currency,
// strike tiers as a small table.
import type { StrikeTier } from "./company-facts";
import type { TerminationImpact } from "./allocations";
import { humanizeIds, unknownItem, uuidsInText } from "./id-labels";

export interface ChangeRefs {
  /** user id -> name (company_members of this company) */
  people: Record<string, string>;
  /** allocation id -> "Alice Martin: 1,200 BSPCE (BSPCE-2024-1)" */
  grants: Record<string, string>;
  /** document id -> title */
  documents: Record<string, string>;
  /** company fact id -> "share_price, effective Mar 1, 2026" */
  facts: Record<string, string>;
  /** Any other id found in stored text (summaries, reasons, notes): drafts, import batches... */
  names?: Record<string, string>;
}

export const EMPTY_REFS: ChangeRefs = { people: {}, grants: {}, documents: {}, facts: {}, names: {} };

/**
 * A change as the inbox shows it: summary, reason, source, decision note and preview warnings with
 * every id replaced by its name (stored text written by agents or older code can hold raw ids).
 */
export function humanizeChange<
  T extends { summary: string; reason?: string | null; decision_note?: string | null; source_document?: string | null; preview?: unknown },
>(c: T, refs: ChangeRefs): T {
  const p = isObj(c.preview) ? c.preview : null;
  return {
    ...c,
    summary: humanizeText(c.summary, refs),
    ...(c.reason ? { reason: humanizeText(c.reason, refs) } : {}),
    ...(c.decision_note ? { decision_note: humanizeText(c.decision_note, refs) } : {}),
    ...(c.source_document ? { source_document: humanizeText(c.source_document, refs) } : {}),
    ...(p && Array.isArray(p.warnings)
      ? { preview: { ...p, warnings: p.warnings.map((w) => (typeof w === "string" ? humanizeText(w, refs) : w)) } }
      : {}),
  };
}

/** Free text from a draft (summary, reason, note, warning) with every id replaced by its name. */
export function humanizeText(text: string | null | undefined, refs: ChangeRefs): string {
  if (!text) return "";
  return humanizeIds(text, refs.people, refs.grants, refs.documents, refs.facts, refs.names ?? {});
}

export interface ValueFormat {
  money: (n: number) => string;
  num: (n: number) => string;
  date: (isoDate: string) => string;
}

export interface DiffRow {
  label: string;
  /** null = the row did not exist before (creation). */
  before: string | null;
  after: string | null;
  changed: boolean;
}

export interface FormattedChange {
  rows: DiffRow[];
  /** Strike tiers before / after, for a table. */
  tiers?: { before: StrikeTier[] | null; after: StrikeTier[] };
}

export interface ChangeInput {
  tool: string;
  args?: unknown;
  preview?: unknown;
  /** set_termination: one entry per grant, computed by the admin API. */
  impact?: TerminationImpact[] | null;
}

type Row = Record<string, unknown>;
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Attribution and bookkeeping columns: shown elsewhere (reason, source) or meaningless to a reviewer. */
const IGNORED = new Set([
  "updated_by",
  "changed_via",
  "approved_by",
  "change_reason",
  "source_document",
  "verified_at",
  "updated_at",
  "created_at",
  "created_by",
  "company_id",
  // The row's own id: the summary already names it.
  "id",
]);

const PEOPLE_KEYS = new Set(["user_id", "profile_id", "holder_id"]);
const GRANT_KEYS = new Set(["allocation_id", "grant_id"]);
const SHARE_KEYS = new Set([
  "shares",
  "exercised_shares",
  "lapsed_shares",
  "pending_exercise_shares",
  "fully_diluted_shares",
  "esop_pool_shares",
]);
const MONEY_KEYS = new Set(["strike_price", "subscription_price", "exercise_price", "share_price", "fmv_per_share", "valuation", "sharePrice", "strikePrice"]);

const LABELS: Record<string, string> = {
  shares: "Shares",
  equity_type: "Type",
  grant_date: "Grant date",
  vesting_start_date: "Vesting start",
  vesting_end_date: "Vesting end",
  signature_date: "Signature date",
  strike_price: "Strike price",
  subscription_price: "Subscription price",
  status: "Status",
  grant_reference: "Grant reference",
  cliff_months: "Cliff",
  vesting_months: "Vesting length",
  vesting_yearly_pct: "Yearly vesting",
  user_id: "Holder",
  profile_id: "Person",
  allocation_id: "Grant",
  company_fact_id: "Company fact",
  document_id: "Document",
  termination_date: "Departure date",
  cancelled_at: "Cancelled on",
  exercised_shares: "Exercised",
  exercise_date: "Exercise date",
  exercise_price: "Exercise price",
  lapsed_shares: "Lapsed",
  lapsed_date: "Lapsed on",
  pending_exercise_shares: "Pending exercise",
  pending_exercise_date: "Expected exercise date",
  pending_exercise_note: "Pending exercise note",
  full_name: "Name",
  email: "Email",
  role: "Role",
  effective_date: "Effective date",
};

export const FACT_LABELS: Record<string, string> = {
  share_price: "Price per share",
  fmv_per_share: "Fair market value per share",
  valuation: "Valuation",
  fully_diluted_shares: "Fully diluted shares",
  esop_pool_shares: "Employee pool",
  default_vesting: "Default vesting",
  strike_tiers: "Strike tiers",
  funding_rounds: "Funding rounds",
  projection_scenarios: "Projection scenarios",
};

export function fieldLabel(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const s = key.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function shortId(id: string): string {
  return `#${id.slice(0, 8)}`;
}

/** One value as text. `key` decides how: names for ids, separators for shares, currency for prices. */
export function formatValue(key: string, value: unknown, refs: ChangeRefs, fmt: ValueFormat): string {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "string") {
    if (PEOPLE_KEYS.has(key)) return refs.people[value] ?? `unknown person ${shortId(value)}`;
    if (GRANT_KEYS.has(key)) return refs.grants[value] ?? `unknown grant ${shortId(value)}`;
    if (key === "document_id") return refs.documents[value] ?? `unknown document ${shortId(value)}`;
    if (key === "company_fact_id") return refs.facts[value] ?? `unknown company fact ${shortId(value)}`;
    if ((key.endsWith("_date") || key.endsWith("_at") || key === "beforeDate") && /^\d{4}-\d{2}-\d{2}/.test(value)) return fmt.date(value);
    if (UUID_RE.test(value))
      return refs.people[value] ?? refs.grants[value] ?? refs.documents[value] ?? refs.facts[value] ?? refs.names?.[value] ?? unknownItem(value);
    if (uuidsInText(value).length) return humanizeText(value, refs);
    if (SHARE_KEYS.has(key) || MONEY_KEYS.has(key)) {
      const n = Number(value);
      if (Number.isFinite(n)) return formatValue(key, n, refs, fmt);
    }
    return value;
  }
  if (typeof value === "number") {
    if (MONEY_KEYS.has(key)) return fmt.money(value);
    if (key === "cliff_months" || key === "vesting_months") return `${fmt.num(value)} months`;
    return fmt.num(value);
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value)) {
    if (key === "vesting_yearly_pct" || value.every((v) => typeof v === "number")) {
      if (value.length === 0) return key === "vesting_yearly_pct" ? "linear" : "none";
      return key === "vesting_yearly_pct" ? `${value.join(" / ")}%` : value.map((v) => fmt.num(v as number)).join(", ");
    }
    return value.map((v) => formatValue(key, v, refs, fmt)).join("; ");
  }
  if (isObj(value)) {
    return Object.entries(value)
      .filter(([k]) => !IGNORED.has(k))
      .map(([k, v]) => `${fieldLabel(k)}: ${formatValue(k, v, refs, fmt)}`)
      .join(", ");
  }
  return String(value);
}

/** A company fact value as text, by fact key. */
export function formatFactValue(factKey: string, value: unknown, fmt: ValueFormat): string {
  if (value === null || value === undefined) return "not recorded";
  switch (factKey) {
    case "share_price":
    case "fmv_per_share":
    case "valuation":
      return typeof value === "number" ? fmt.money(value) : String(value);
    case "fully_diluted_shares":
    case "esop_pool_shares":
      return typeof value === "number" ? fmt.num(value) : String(value);
    case "default_vesting": {
      if (!isObj(value)) break;
      const pct = Array.isArray(value.yearlyPercentages) ? (value.yearlyPercentages as number[]) : [];
      return `${fmt.num(Number(value.totalMonths))} months, ${fmt.num(Number(value.cliffMonths))}-month cliff, ${pct.length ? `${pct.join(" / ")}% a year` : "linear"}`;
    }
    case "strike_tiers":
      if (Array.isArray(value)) return `${value.length} tier${value.length === 1 ? "" : "s"} (table below)`;
      break;
    case "funding_rounds":
      if (Array.isArray(value))
        return (
          value
            .filter(isObj)
            .map((r) => `${String(r.name)} (${r.date ? fmt.date(String(r.date)) : "date unknown"}, ${fmt.money(Number(r.sharePrice))} a share, ${fmt.money(Number(r.valuation))} valuation)`)
            .join("; ") || "none"
        );
      break;
    case "projection_scenarios":
      if (Array.isArray(value)) return value.filter(isObj).map((s) => String(s.label)).join(", ") || "none";
      break;
  }
  return formatValue(factKey, value, EMPTY_REFS, fmt);
}

function row(label: string, before: string | null, after: string | null): DiffRow {
  return { label, before, after, changed: before !== after };
}

function objectRows(before: Row | null, after: Row | null, refs: ChangeRefs, fmt: ValueFormat): DiffRow[] {
  const keys = [...new Set([...Object.keys(after ?? {}), ...Object.keys(before ?? {})])].filter((k) => !IGNORED.has(k));
  return keys.map((k) =>
    row(
      fieldLabel(k),
      before ? formatValue(k, before[k], refs, fmt) : null,
      after ? formatValue(k, after[k], refs, fmt) : null
    )
  );
}

function asTiers(v: unknown): StrikeTier[] | null {
  return Array.isArray(v) ? (v.filter(isObj) as unknown as StrikeTier[]) : null;
}

function terminationRows(input: ChangeInput, refs: ChangeRefs, fmt: ValueFormat): DiffRow[] {
  const p = isObj(input.preview) ? input.preview : {};
  const args = isObj(input.args) ? input.args : {};
  const afterDate = typeof args.termination_date === "string" ? args.termination_date : null;
  const date = (d: string | null) => (d ? fmt.date(d) : "none");
  const rows: DiffRow[] = [];

  if (input.impact && input.impact.length) {
    const befores = [...new Set(input.impact.map((i) => i.terminationBefore ?? ""))];
    rows.push(row("Departure date", befores.length === 1 ? date(befores[0] || null) : "differs by grant", date(afterDate)));
    rows.push(row("Leaver type", "not recorded", "not recorded"));
    // A grant whose vesting is not recorded: the forfeiture cannot be computed (null), never invented.
    const unknown = "cannot be computed: vesting not recorded";
    const n = (v: number | null) => (v === null ? unknown : fmt.num(v));
    for (const i of input.impact) {
      const g = refs.grants[i.grantId] ?? `unknown grant ${shortId(i.grantId)}`;
      rows.push(
        row(
          `${g}: unvested forfeited`,
          n(i.forfeitedBefore),
          afterDate ? (i.forfeited === null ? unknown : `${fmt.num(i.forfeited)} of ${fmt.num(i.shares)}`) : fmt.num(0)
        )
      );
      if (afterDate) rows.push(row(`${g}: vested at departure`, null, n(i.vestedAtTermination)));
    }
    const sum = (vals: (number | null)[]) => (vals.some((v) => v === null) ? null : vals.reduce<number>((s, v) => s + (v ?? 0), 0));
    const total = sum(input.impact.map((i) => (afterDate ? i.forfeited : 0)));
    const totalBefore = sum(input.impact.map((i) => i.forfeitedBefore));
    rows.push(row("Total unvested forfeited (back to the pool)", n(totalBefore), n(total)));
    return rows;
  }

  // No impact computed (grants gone since): fall back to the stored preview.
  const before = Array.isArray(p.before) ? p.before.filter(isObj) : [];
  rows.push(row("Leaver type", "not recorded", "not recorded"));
  for (const b of before) {
    const id = String(b.id ?? "");
    rows.push(row(`${refs.grants[id] ?? `unknown grant ${shortId(id)}`}: departure date`, date((b.termination_date as string) ?? null), date(afterDate)));
  }
  if (!before.length) rows.push(row("Departure date", null, date(afterDate)));
  return rows;
}

/** Before / After rows for one drafted change. Every tool gets rows; unknown shapes fall back to field by field. */
export function formatChange(input: ChangeInput, refs: ChangeRefs, fmt: ValueFormat): FormattedChange {
  const p = isObj(input.preview) ? input.preview : {};
  const args = isObj(input.args) ? input.args : {};
  const before = p.before;
  const after = p.after;

  switch (input.tool) {
    case "set_termination":
      return { rows: terminationRows(input, refs, fmt) };

    case "set_company_fact": {
      const key = typeof args.key === "string" ? args.key : "value";
      const b = isObj(before) ? before : null;
      const a = isObj(after) ? after : {};
      const rows = [
        row(FACT_LABELS[key] ?? fieldLabel(key), b ? formatFactValue(key, b.value, fmt) : "not recorded", formatFactValue(key, a.value, fmt)),
        row(
          "Effective date",
          b && typeof b.effective_date === "string" ? fmt.date(b.effective_date) : null,
          typeof a.effective_date === "string" ? fmt.date(a.effective_date) : "none"
        ),
      ];
      const out: FormattedChange = { rows };
      if (key === "strike_tiers") out.tiers = { before: b ? asTiers(b.value) : null, after: asTiers(a.value) ?? [] };
      return out;
    }

    case "import_grant": {
      const a = isObj(after) ? after : {};
      const holder = isObj(a.holder) ? a.holder : {};
      const grant = isObj(a.grant) ? a.grant : {};
      const who = `${String(holder.full_name ?? "")} <${String(holder.email ?? "")}>${holder.new ? " (new holder)" : ""}`.trim();
      return { rows: [row("Holder", null, who), ...objectRows(null, grant, refs, fmt)] };
    }

    case "link_document": {
      const a = isObj(after) ? after : {};
      const targetKey = ["allocation_id", "profile_id", "company_fact_id"].find((k) => typeof a[k] === "string");
      return {
        rows: [
          row("Document", null, formatValue("document_id", a.document_id, refs, fmt)),
          row("Linked to", null, targetKey ? formatValue(targetKey, a[targetKey], refs, fmt) : "none"),
        ],
      };
    }
  }

  if (Array.isArray(before) || Array.isArray(after)) {
    const a = Array.isArray(after) ? after : [];
    const b = Array.isArray(before) ? before : [];
    const n = Math.max(a.length, b.length);
    const rows: DiffRow[] = [];
    for (let i = 0; i < n; i++) {
      rows.push(...objectRows(isObj(b[i]) ? (b[i] as Row) : null, isObj(a[i]) ? (a[i] as Row) : null, refs, fmt));
    }
    return { rows };
  }
  return { rows: objectRows(isObj(before) ? before : null, isObj(after) ? after : null, refs, fmt) };
}

/** Ids a list of changes mentions, by kind, for the admin API to resolve within the company. */
export function collectRefIds(
  changes: { tool: string; args?: unknown; preview?: unknown; target_entity?: string | null; target_id?: string | null; document_id?: string | null }[]
): { people: string[]; grants: string[]; documents: string[]; facts: string[]; other: string[] } {
  const people = new Set<string>();
  const grants = new Set<string>();
  const documents = new Set<string>();
  const facts = new Set<string>();
  const other = new Set<string>();
  const add = (set: Set<string>, v: unknown) => {
    if (typeof v === "string" && UUID_RE.test(v)) set.add(v);
  };
  const walk = (v: unknown, depth = 0) => {
    if (depth > 4) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (PEOPLE_KEYS.has(k)) add(people, x);
      else if (GRANT_KEYS.has(k)) add(grants, x);
      else if (k === "document_id") add(documents, x);
      else if (k === "company_fact_id") add(facts, x);
      else if (typeof x === "object") walk(x, depth + 1);
      else if (typeof x === "string") for (const id of uuidsInText(x)) other.add(id);
    }
  };
  for (const c of changes as (typeof changes[number] & { summary?: string | null; reason?: string | null; decision_note?: string | null; source_document?: string | null })[]) {
    const p = isObj(c.preview) ? c.preview : {};
    const warnings = Array.isArray(p.warnings) ? p.warnings.filter((w): w is string => typeof w === "string") : [];
    for (const id of uuidsInText(c.summary, c.reason, c.decision_note, c.source_document, ...warnings)) other.add(id);
    walk(p.before);
    walk(p.after);
    walk(c.args);
    add(documents, c.document_id);
    if (c.target_entity === "allocations") add(grants, c.target_id);
    if (c.tool === "set_termination") {
      for (const side of [p.before, p.after]) if (Array.isArray(side)) side.forEach((r) => isObj(r) && add(grants, r.id));
    }
  }
  const known = new Set([...people, ...grants, ...documents, ...facts]);
  return { people: [...people], grants: [...grants], documents: [...documents], facts: [...facts], other: [...other].filter((id) => !known.has(id)) };
}
