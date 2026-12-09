// Cap-table import: target fields, header auto-guess, value normalization, totals.
// Pure functions (no I/O): used by the server parser, the MCP tool and the mapping UI, and unit-tested.
import { classifyInstrument, grantTypeProblem, type GrantType, type InstrumentMatch } from "@/lib/instruments";

export const IMPORT_FIELDS = [
  "email",
  "full_name",
  "shares",
  "equity_type",
  "grant_date",
  "strike_price",
  "vesting_start_date",
  "grant_reference",
  "status",
  "cliff_months",
  "vesting_months",
  "subscription_price",
  "vesting_schedule",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export const REQUIRED_FIELDS: ImportField[] = ["email", "full_name", "shares", "grant_date"];

export const FIELD_LABELS: Record<ImportField, string> = {
  email: "Email",
  full_name: "Full name",
  shares: "Shares / options",
  equity_type: "Type (BSPCE, BSA, SO; other instruments are flagged for review)",
  grant_date: "Grant date",
  strike_price: "Strike price",
  vesting_start_date: "Vesting start",
  grant_reference: "Plan / tranche",
  status: "Status (signed / promised)",
  cliff_months: "Cliff (months)",
  vesting_months: "Vesting (months)",
  subscription_price: "Subscription price (BSA)",
  vesting_schedule: "Vesting schedule (10/20/30/40, linear)",
};

/** Column index per field, or -1. */
export type ColumnMapping = Record<ImportField, number>;

const SYNONYMS: Record<ImportField, string[]> = {
  email: ["email", "e-mail", "mail", "courriel", "adresse email", "email address"],
  full_name: ["full name", "name", "holder", "beneficiary", "beneficiaire", "nom", "nom complet", "employee", "salarie", "titulaire", "shareholder", "porteur"],
  shares: ["shares", "number of shares", "nb shares", "options", "quantity", "quantite", "nombre", "nombre de bspce", "nb", "warrants", "number", "bspce", "amount of shares", "granted"],
  equity_type: ["type", "instrument", "security", "equity type", "titre", "nature"],
  grant_date: ["grant date", "date of grant", "date d'attribution", "date attribution", "attribution", "board date", "date"],
  strike_price: ["strike", "strike price", "exercise price", "prix d'exercice", "prix exercice", "prix"],
  vesting_start_date: ["vesting start", "vesting start date", "vesting commencement", "debut vesting", "date de debut", "start date"],
  grant_reference: ["plan", "tranche", "reference", "ref", "grant reference", "plan name"],
  status: ["status", "statut", "state"],
  cliff_months: ["cliff", "cliff months", "cliff (months)"],
  vesting_months: ["vesting months", "vesting period", "vesting (months)", "duree vesting", "vesting duration"],
  subscription_price: ["subscription price", "prix de souscription", "souscription", "issue price"],
  vesting_schedule: ["vesting schedule", "schedule", "yearly percentages", "yearly vesting", "vesting %", "vesting pct", "calendrier de vesting", "echeancier", "rythme de vesting"],
};

export function normHeader(h: unknown): string {
  return String(h ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_\-.:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Best guess of which column holds which field: exact synonym first, then "contains". */
export function guessMapping(headers: unknown[]): ColumnMapping {
  const norm = headers.map(normHeader);
  const used = new Set<number>();
  const mapping = Object.fromEntries(IMPORT_FIELDS.map((f) => [f, -1])) as ColumnMapping;
  for (const pass of ["exact", "contains"] as const) {
    for (const field of IMPORT_FIELDS) {
      if (mapping[field] >= 0) continue;
      const idx = norm.findIndex(
        (h, i) => !used.has(i) && h !== "" && SYNONYMS[field].some((s) => (pass === "exact" ? h === s : h.includes(s)))
      );
      if (idx >= 0) {
        mapping[field] = idx;
        used.add(idx);
      }
    }
  }
  return mapping;
}

/** "1 200", "1,200", "1.200" (thousands), 1200 -> 1200. Decimal comma for prices: "0,25" -> 0.25. */
export function parseNumber(v: unknown, { integer = false } = {}): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v === null || v === undefined) return null;
  let s = String(v).replace(/[\s  €$£]/g, "").trim();
  if (!s) return null;
  if (integer) s = s.replace(/[.,'](?=\d{3}(\D|$))/g, "");
  else if (/^\d{1,3}([.,]\d{3})+([.,]\d+)?$/.test(s) && /[.,]\d{3}[.,]/.test(s)) s = s.replace(/[.,](?=\d{3}[.,])/g, "");
  s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Date objects, ISO, dd/mm/yyyy (day first: French), and Excel serial numbers -> "YYYY-MM-DD". */
export function parseDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === "number" && v > 20000 && v < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return parseDate(d);
  }
  const s = String(v ?? "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
  if (m) return valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  return null;
}

function valid(y: number, mo: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/**
 * The grant type of a type cell, through the explicit alias table in lib/instruments.ts. An empty
 * cell takes the fallback; anything that is not exactly a BSPCE, BSA or stock option (ABSA, BSA AIR,
 * shares, unknown or ambiguous labels) is null: never a guess.
 */
export function parseEquityType(v: unknown, fallback: GrantType | null): GrantType | null {
  const m = classifyInstrument(v);
  if (m.status === "empty") return fallback;
  return m.status === "matched" ? m.grantType : null;
}

export interface ImportRow {
  /** 1-based line in the source (spreadsheet row, or extraction order for PDFs). */
  line: number;
  email: string | null;
  full_name: string | null;
  shares: number | null;
  equity_type: GrantType | null;
  /** The type cell as written, when it could not post as a grant: shown for review. */
  type_review: { label: string; reason: string } | null;
  grant_date: string | null;
  strike_price: number | null;
  vesting_start_date: string | null;
  grant_reference: string | null;
  status: "signed" | "promised";
  cliff_months: number | null;
  vesting_months: number | null;
  subscription_price: number | null;
  /** Yearly vesting percentages from the file: null = not given (company default), [] = linear. */
  yearly_percentages: number[] | null;
  problems: string[];
}

/** The usual back-loaded schedule over 4 years. */
export const BACK_LOADED = [10, 20, 30, 40];

/**
 * A vesting schedule cell: "10/20/30/40", "10,20,30,40", "10%-20%-30%-40%", "linear", "back-loaded".
 * Returns the yearly percentages (null when the cell is empty, [] for linear) or a problem.
 */
export function parseVestingSchedule(v: unknown, vestingMonths: number | null): { value: number[] | null; problem?: string } {
  if (Array.isArray(v)) {
    if (v.length === 0) return { value: [] };
    v = v.join("/");
  }
  const raw = String(v ?? "").trim();
  if (!raw) return { value: null };
  const s = normHeader(raw);
  if (/^(linear|lineaire|monthly|mensuel|equal|standard)$/.test(s)) return { value: [] };
  if (/^back ?loaded$/.test(s)) {
    if (vestingMonths !== null && vestingMonths !== 48) return { value: null, problem: `"${raw}" means 10/20/30/40 over 48 months, but vesting is ${vestingMonths} months: give the yearly percentages` };
    return { value: [...BACK_LOADED] };
  }
  // Explicit separators first, so a decimal comma ("12,5/37,5/50") stays a decimal.
  const parts = /[/;|]/.test(raw) ? raw.split(/[/;|]/) : /\d\s*%?\s*-\s*\d/.test(raw) ? raw.split("-") : raw.split(/[,\s]+/);
  const nums = parts.map((p) => p.replace(/%/g, "").trim()).filter((p) => p !== "").map((p) => parseNumber(p));
  if (nums.length === 0 || nums.some((n) => n === null || n < 0)) return { value: null, problem: `vesting schedule "${raw}" is unreadable (use 10/20/30/40 or linear)` };
  const value = nums as number[];
  const sum = value.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.01) return { value: null, problem: `vesting schedule "${raw}" adds up to ${Math.round(sum * 100) / 100}%, not 100%` };
  return { value };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** One normalized row with its problems listed (a row with problems is not drafted). */
export function normalizeRow(
  line: number,
  get: (f: ImportField) => unknown,
  defaults: { equityType: GrantType | null }
): ImportRow {
  const problems: string[] = [];
  const email = String(get("email") ?? "").trim().toLowerCase() || null;
  if (!email) problems.push("email missing");
  else if (!EMAIL_RE.test(email)) problems.push(`email "${email}" is not valid`);
  const full_name = String(get("full_name") ?? "").trim() || null;
  if (!full_name) problems.push("name missing");
  const shares = parseNumber(get("shares"), { integer: true });
  if (shares === null || !Number.isInteger(shares) || shares <= 0) problems.push("shares must be a whole number above 0");
  const typeMatch: InstrumentMatch = classifyInstrument(get("equity_type"));
  const equity_type = typeMatch.status === "empty" ? defaults.equityType : typeMatch.status === "matched" ? typeMatch.grantType : null;
  const typeProblem = grantTypeProblem(typeMatch);
  if (typeProblem) problems.push(typeProblem);
  else if (!equity_type) problems.push("type missing (choose a default type)");
  const grant_date = parseDate(get("grant_date"));
  if (!grant_date) problems.push("grant date missing or unreadable");
  const strikeRaw = get("strike_price");
  const strike_price = strikeRaw === undefined || strikeRaw === null || strikeRaw === "" ? null : parseNumber(strikeRaw);
  if (strike_price !== null && strike_price < 0) problems.push("strike price below 0");
  const vsRaw = get("vesting_start_date");
  const vesting_start_date = vsRaw ? parseDate(vsRaw) : null;
  if (vsRaw && !vesting_start_date) problems.push("vesting start unreadable");
  const st = normHeader(get("status"));
  const status = st.startsWith("promis") || st.startsWith("pending") || st.startsWith("a signer") ? "promised" : "signed";
  const int = (f: ImportField) => {
    const n = parseNumber(get(f), { integer: true });
    return n !== null && Number.isInteger(n) && n >= 0 ? n : null;
  };
  const subRaw = get("subscription_price");
  const vesting_months = int("vesting_months");
  const schedule = parseVestingSchedule(get("vesting_schedule"), vesting_months);
  if (schedule.problem) problems.push(schedule.problem);
  return {
    line,
    email,
    full_name,
    shares: shares !== null && Number.isInteger(shares) ? shares : null,
    equity_type,
    type_review: typeProblem ? { label: typeMatch.label, reason: typeProblem } : null,
    grant_date,
    strike_price,
    vesting_start_date,
    grant_reference: String(get("grant_reference") ?? "").trim().slice(0, 200) || null,
    status,
    cliff_months: int("cliff_months"),
    vesting_months,
    subscription_price: subRaw === undefined || subRaw === null || subRaw === "" ? null : parseNumber(subRaw),
    yearly_percentages: schedule.value,
    problems,
  };
}

/** A "Total" line: its shares are the sheet's declared total, it is not a grant. */
export function isTotalRow(cells: unknown[]): boolean {
  return cells.some((c) => /^(total|totaux|sum|somme)\b/i.test(String(c ?? "").trim()));
}

export function isBlankRow(cells: unknown[]): boolean {
  return cells.every((c) => String(c ?? "").trim() === "");
}

export interface ImportTotals {
  rows: number;
  valid: number;
  shares: number;
  byType: Record<GrantType, number>;
  /** Type labels that cannot post as grants, grouped: each blocks its rows until reviewed. */
  review: { label: string; reason: string; rows: number; lines: number[] }[];
  holders: number;
  /** From a Total line in the file, when there is one. */
  declaredTotal: number | null;
  /** The total checked against: the expected total the admin typed, else declaredTotal. */
  target: number | null;
  /** target matches the sum of valid rows. */
  matches: boolean | null;
  /** Rows left out because the same grant is already waiting in the approval inbox. */
  alreadyDrafted: number;
}

/** Start of the problem text for a row already waiting in the approval inbox (R2-3). */
export const ALREADY_DRAFTED = "already drafted";

/** Rows left out because they are already pending in the approval inbox. */
export function countAlreadyDrafted(rows: Pick<ImportRow, "problems">[]): number {
  return rows.filter((r) => r.problems.some((p) => p.startsWith(ALREADY_DRAFTED))).length;
}

export function computeTotals(rows: ImportRow[], declaredTotal: number | null, expected: number | null = null): ImportTotals {
  const ok = rows.filter((r) => r.problems.length === 0);
  const byType = { BSPCE: 0, BSA: 0, SO: 0 };
  for (const r of ok) byType[r.equity_type!] += r.shares!;
  const shares = ok.reduce((s, r) => s + r.shares!, 0);
  const target = expected ?? declaredTotal;
  const review = new Map<string, { label: string; reason: string; rows: number; lines: number[] }>();
  for (const r of rows) {
    if (!r.type_review) continue;
    const g = review.get(r.type_review.label) ?? { ...r.type_review, rows: 0, lines: [] };
    g.rows += 1;
    g.lines.push(r.line);
    review.set(r.type_review.label, g);
  }
  return {
    rows: rows.length,
    valid: ok.length,
    shares,
    byType,
    review: [...review.values()],
    holders: new Set(ok.map((r) => r.email)).size,
    declaredTotal,
    target,
    matches: target === null ? null : target === shares,
    alreadyDrafted: countAlreadyDrafted(rows),
  };
}

/** "Create 8 drafts (1 row with problems left out)", "Create 0 drafts (3 already drafted)". */
export function createLabel(totals: (Pick<ImportTotals, "valid" | "rows"> & { alreadyDrafted?: number }) | undefined): string {
  const valid = totals?.valid ?? 0;
  const drafted = totals?.alreadyDrafted ?? 0;
  const left = (totals?.rows ?? 0) - valid - drafted;
  const parts = [
    ...(drafted > 0 ? [`${drafted} already drafted`] : []),
    ...(left > 0 ? [`${left} row${left === 1 ? "" : "s"} with problems left out`] : []),
  ];
  return `Create ${valid} draft${valid === 1 ? "" : "s"}${parts.length ? ` (${parts.join(", ")})` : ""}`;
}

/** "8 of 9 rows created ..., 1 failed: <reason>": never fewer drafts than rows without saying so. */
export function draftOutcome(d: { drafted: unknown[]; skipped: { line: number; problems: string[] }[] }): string {
  const total = d.drafted.length + d.skipped.length;
  const created = `${d.drafted.length} of ${total} row${total === 1 ? "" : "s"} created as drafts in the approval inbox, linked to your file`;
  if (d.skipped.length === 0) return `${created}.`;
  const first = d.skipped[0];
  return `${created}. ${d.skipped.length} failed: line ${first.line}: ${first.problems.join("; ")}${d.skipped.length > 1 ? " (all listed below)" : ""}.`;
}
