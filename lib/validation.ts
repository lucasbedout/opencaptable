// Shared input bounds and text normalisation for every write path: agent tools (MCP / REST),
// the cap-table import and the admin routes. Pure, client-safe, no company figure, no I/O.
//
// Why bounds: share counts are int4 columns (allocations.shares, exercised_shares, lapsed_shares,
// pending_exercise_shares). A bigger number used to pass validation and fail at apply time with a
// generic database error. Absurd dates, vesting lengths and prices were drafted as-is.
//
// Why text normalisation: names, titles and notes are shown to admins and holders. React renders
// them as text, so HTML in a name is not an XSS risk; it is still noise, and bidi overrides or
// zero-width characters can make a name look like another one. They are removed here.

/** Largest value of a Postgres integer (int4) column. */
export const INT4_MAX = 2_147_483_647;
export const MIN_DATE = "1900-01-01";
export const MAX_DATE = "2100-12-31";
/** Longest vesting or cliff, in months (10 years). Same bound as the admin forms (lib/vesting-templates.ts). */
export { MAX_VESTING_MONTHS } from "@/lib/vesting-templates";
import { MAX_VESTING_MONTHS } from "@/lib/vesting-templates";
/** Highest strike / share price / FMV accepted per share, in the company currency. */
export const MAX_PRICE_PER_SHARE = 1_000_000;
/** Highest company valuation accepted. */
export const MAX_VALUATION = 1e13;
export const MAX_NAME_LENGTH = 200;
export const MAX_TITLE_LENGTH = 300;
export const MAX_TEXT_LENGTH = 2000;

const fmt = (n: number) => n.toLocaleString("en-US");

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/**
 * A share count: a safe integer between `min` (default 1) and INT4_MAX. Returns an error message
 * or null. 9007199254740993 arrives as 9007199254740992 after JSON parsing: not a safe integer.
 */
export function checkShareCount(v: unknown, field = "shares", min = 1): string | null {
  const range = `a whole number between ${fmt(min)} and ${fmt(INT4_MAX)}`;
  if (typeof v !== "number" || !Number.isFinite(v)) return `${field} must be ${range}`;
  if (!Number.isInteger(v)) return `${field} must be ${range} (got a decimal)`;
  if (!Number.isSafeInteger(v) || v > INT4_MAX) return `${field} is too large: at most ${fmt(INT4_MAX)}`;
  if (v < min) return `${field} must be ${range}`;
  return null;
}

/**
 * A share count typed in a form or a file: a number, or a string of digits (spaces and thousands
 * separators allowed). Never a partial parse ("12abc" is refused, parseInt would read 12).
 */
export function parseShareCount(raw: unknown, field = "shares", min = 1): { value: number } | { error: string } {
  let n: number;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string") {
    const s = raw.trim().replace(/[\s\u00a0\u202f,_']/g, "");
    if (!/^-?\d+$/.test(s)) return { error: `${field} must be a whole number` };
    n = Number(s);
  } else return { error: `${field} is required` };
  const err = checkShareCount(n, field, min);
  return err ? { error: err } : { value: n };
}

/**
 * A price or amount: finite, > 0 (or >= 0 with allowZero), at most `max`. Error or null.
 */
export function checkAmount(v: unknown, field: string, opts: { max: number; allowZero?: boolean }): string | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return `${field} must be a number`;
  if (opts.allowZero ? v < 0 : v <= 0) return `${field} must be ${opts.allowZero ? "0 or more" : "greater than 0"}`;
  if (v > opts.max) return `${field} is too large: at most ${fmt(opts.max)}`;
  return null;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** A real calendar date YYYY-MM-DD between 1900-01-01 and 2100-12-31. Error or null. */
export function checkDate(v: unknown, field: string): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return `${field} must be a date in YYYY-MM-DD format`;
  const d = new Date(`${v}T00:00:00Z`);
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return `${field} must be a real date in YYYY-MM-DD format`;
  if (v < MIN_DATE || v > MAX_DATE) return `${field} must be between ${MIN_DATE} and ${MAX_DATE} (got ${v})`;
  return null;
}

/** Year, year-month or full date (funding rounds) within the same range. Error or null. */
export function checkPartialDateRange(v: string, field: string): string | null {
  const year = Number(v.slice(0, 4));
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return `${field} must be between 1900 and 2100 (got ${v})`;
  return null;
}

// ---------------------------------------------------------------------------
// Vesting
// ---------------------------------------------------------------------------

export interface VestingInput {
  cliffMonths?: number | null;
  totalMonths?: number | null;
  yearlyPercentages?: number[] | null;
}

/**
 * Sane vesting terms: months whole numbers in 0..120, cliff <= length, each yearly % in 0..100 and
 * the yearly table summing to 100. Missing parts are not checked (a grant may set only some).
 * totalMonths 0 is "no vesting" (fully vested at grant) and takes no cliff and no yearly table.
 */
export function checkVestingBounds(t: VestingInput): string | null {
  const months = (v: unknown, field: string) =>
    typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_VESTING_MONTHS
      ? `${field} must be a whole number of months between 0 and ${MAX_VESTING_MONTHS}`
      : null;
  if (t.cliffMonths != null) {
    const e = months(t.cliffMonths, "cliff_months");
    if (e) return e;
  }
  if (t.totalMonths != null) {
    const e = months(t.totalMonths, "vesting_months");
    if (e) return e;
  }
  if (t.cliffMonths != null && t.totalMonths != null && t.cliffMonths > t.totalMonths)
    return `cliff_months (${t.cliffMonths}) cannot exceed vesting_months (${t.totalMonths})`;
  if (t.yearlyPercentages != null) {
    const p = t.yearlyPercentages;
    if (!Array.isArray(p) || !p.every((x) => typeof x === "number" && Number.isFinite(x)))
      return "vesting_yearly_pct must be an array of numbers";
    if (p.some((x) => x < 0 || x > 100)) return "vesting_yearly_pct entries must each be between 0 and 100";
    if (p.length > 0) {
      const sum = p.reduce((a, b) => a + b, 0);
      if (Math.abs(sum - 100) > 0.01) return `vesting_yearly_pct must sum to 100 (got ${Math.round(sum * 100) / 100})`;
      if (t.totalMonths === 0) return "no vesting (vesting_months 0) takes no yearly percentages";
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Company facts
// ---------------------------------------------------------------------------

/**
 * Bounds on a company fact value, on top of its shape check (validateFactValue). Error or null.
 * Share counts are compared with int4 share columns, so they share the INT4_MAX bound (the facts
 * themselves are stored as jsonb).
 */
export function checkFactBounds(key: string, value: unknown): string | null {
  switch (key) {
    case "fully_diluted_shares":
    case "esop_pool_shares":
      return checkShareCount(value, key);
    case "share_price":
    case "fmv_per_share":
      return checkAmount(value, key, { max: MAX_PRICE_PER_SHARE });
    case "valuation":
      return checkAmount(value, key, { max: MAX_VALUATION });
    case "default_vesting": {
      const v = (value ?? {}) as VestingInput;
      return checkVestingBounds(v);
    }
    case "strike_tiers": {
      if (!Array.isArray(value)) return null;
      for (const [i, t] of value.entries()) {
        const tier = (t ?? {}) as { strikePrice?: unknown; beforeDate?: unknown };
        const e = checkAmount(tier.strikePrice, `strike_tiers[${i}].strikePrice`, { max: MAX_PRICE_PER_SHARE, allowZero: true });
        if (e) return e;
        if (typeof tier.beforeDate === "string") {
          const d = checkDate(tier.beforeDate, `strike_tiers[${i}].beforeDate`);
          if (d) return d;
        }
      }
      return null;
    }
    case "funding_rounds": {
      if (!Array.isArray(value)) return null;
      for (const [i, r] of value.entries()) {
        const round = (r ?? {}) as { sharePrice?: unknown; valuation?: unknown; date?: unknown };
        const p = checkAmount(round.sharePrice, `funding_rounds[${i}].sharePrice`, { max: MAX_PRICE_PER_SHARE, allowZero: true });
        if (p) return p;
        const v = checkAmount(round.valuation, `funding_rounds[${i}].valuation`, { max: MAX_VALUATION, allowZero: true });
        if (v) return v;
        if (typeof round.date === "string") {
          const d = checkPartialDateRange(round.date, `funding_rounds[${i}].date`);
          if (d) return d;
        }
      }
      return null;
    }
    case "projection_scenarios": {
      if (!Array.isArray(value)) return null;
      for (const [i, s] of value.entries()) {
        // Valuation in millions.
        const e = checkAmount((s ?? {}).valuation, `projection_scenarios[${i}].valuation`, { max: MAX_VALUATION / 1e6, allowZero: true });
        if (e) return e;
      }
      return null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Grant warnings (not blocking)
// ---------------------------------------------------------------------------

/**
 * Warnings for a new grant against the pool and the fully diluted count. Never blocks: grants can
 * legitimately sit outside the pool (founders, investors' warrants). `poolAvailable` is the pool
 * size minus the shares active grants already use (lib/company-facts-pool.ts), null when no pool
 * is recorded. `fullyDiluted` is the recorded count, 0 or null when not recorded.
 */
export function grantSizeWarnings(shares: number, ctx: { poolAvailable: number | null; fullyDiluted: number | null }): string[] {
  const out: string[] = [];
  if (ctx.poolAvailable !== null && shares > ctx.poolAvailable)
    out.push(
      `This grant (${fmt(shares)} shares) is more than the pool has left (${fmt(Math.max(0, ctx.poolAvailable))}). Check the pool size or the share count.`
    );
  if (ctx.fullyDiluted && shares > ctx.fullyDiluted)
    out.push(`This grant (${fmt(shares)} shares) is more than the recorded fully diluted share count (${fmt(ctx.fullyDiluted)}).`);
  return out;
}

// ---------------------------------------------------------------------------
// BSA subscription price (one rule for agents and the CSV import)
// ---------------------------------------------------------------------------

export const BSA_SUBSCRIPTION_REQUIRED =
  "subscription_price is required for a BSA (the price paid per warrant). Pass 0 only if the warrants were issued for free.";

/**
 * R2-5. A BSA states its subscription price: required, 0 accepted only when given explicitly.
 * Other types default to 0. `value` is what the request or the file holds (undefined / null /
 * "" = missing). Returns the price to store, or an error.
 */
export function bsaSubscriptionRule(
  equityType: string | null | undefined,
  value: unknown
): { value: number } | { error: string } {
  const missing = value === undefined || value === null || (typeof value === "string" && value.trim() === "");
  if (missing) return equityType === "BSA" ? { error: BSA_SUBSCRIPTION_REQUIRED } : { value: 0 };
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim().replace(",", ".")) : NaN;
  const err = checkAmount(n, "subscription_price", { max: MAX_PRICE_PER_SHARE, allowZero: true });
  return err ? { error: err } : { value: n };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

// Bidi embeddings / overrides (U+202A-202E) and isolates (U+2066-2069), zero-width space / joiners
// (U+200B-200D), word joiner (U+2060), BOM (U+FEFF), and the rest of the C0 / C1 controls.
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/**
 * Free text (notes, reasons, references): NFC, no control / bidi / zero-width characters,
 * whitespace collapsed to single spaces, trimmed, at most `maxLength` characters (code points).
 */
export function normalizeText(raw: unknown, maxLength = MAX_TEXT_LENGTH): string {
  if (typeof raw !== "string") return "";
  const s = raw
    .normalize("NFC")
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(s).slice(0, maxLength).join("").trim();
}

/**
 * A person's name or a short label shown in lists: normalizeText plus HTML tags removed
 * ("<b>Eve</b>" -> "Eve"). Rendering is already text-only (no XSS); this keeps the stored value clean.
 */
export function normalizeName(raw: unknown, maxLength = MAX_NAME_LENGTH): string {
  const noTags = typeof raw === "string" ? raw.replace(/<\/?[a-zA-Z][^<>]*>/g, " ").replace(/<!--[\s\S]*?-->/g, " ") : raw;
  return normalizeText(noTags, maxLength);
}

/**
 * A document title. Normalised like a name. A title that looks like a path ("../../etc/passwd.pdf",
 * "/etc/x", "C:\\x") keeps only its last component, so no title can read as a path. Slashes inside
 * a title ("AGE 13/08/2025") are kept.
 */
export function normalizeDocumentTitle(raw: unknown, maxLength = MAX_TITLE_LENGTH): string {
  let t = normalizeName(raw, Math.max(maxLength, 1000));
  const pathLike = /(^|[\\/])\.\.?([\\/]|$)/.test(t) || /^[\\/~]/.test(t) || /^[a-zA-Z]:[\\/]/.test(t);
  if (pathLike) t = (t.split(/[\\/]+/).filter((p) => p && p !== "." && p !== "..").pop() ?? "").trim();
  t = t.replace(/^\.+/, "").trim();
  return Array.from(t).slice(0, maxLength).join("").trim();
}

// ---------------------------------------------------------------------------
// No links in names
// ---------------------------------------------------------------------------
// Company names (legal and short) and people's display names appear in our emails and screens.
// Mail clients turn anything that looks like a URL, a domain or an address into a link, so a name
// must not look like one: our domain would carry someone else's link.

export const NAME_LINK_MESSAGE = "Names can't contain links or email addresses.";

// Dots that browsers and mail clients also read as a dot in a host name (ideographic, fullwidth,
// halfwidth, one dot leader). NFKC maps the fullwidth forms of "@", ":" and "/" already.
const DOT_LIKE = /[。．｡․]/g;
const LABEL = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?`;
// label(.label)*.tld where tld is 2 to 24 letters, not glued to more letters or digits.
const DOMAIN_LIKE = new RegExp(String.raw`(?:^|[^\p{L}\p{N}_-])${LABEL}(?:\.${LABEL})*\.\p{L}{2,24}(?![\p{L}\p{N}])`, "u");

/** True when the text holds a URL, an email address or a domain-like token (acme.com, www.x). */
export function containsLinkOrEmail(raw: string): boolean {
  const s = raw.normalize("NFKC").replace(INVISIBLE, "").replace(DOT_LIKE, ".");
  if (s.includes("://") || s.includes("@")) return true;
  if (/(^|[^\p{L}\p{N}])www\./iu.test(s)) return true;
  if (/\b(?:https?|mailto|ftp|javascript|data|tel|sms|file):/i.test(s)) return true;
  return DOMAIN_LIKE.test(s);
}

/** NAME_LINK_MESSAGE when a name holds a link or an email address, else null. Empty is fine here. */
export function nameLinkError(name: string | null | undefined): string | null {
  return name && containsLinkOrEmail(name) ? NAME_LINK_MESSAGE : null;
}
