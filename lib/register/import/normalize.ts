// Cells -> staged records, one per spreadsheet row, with the problems found on that row. Pure.
// Nothing here guesses a value: a cell that cannot be read is left empty and reported.
import { createHash } from "node:crypto";
import { classifyInstrument, INSTRUMENT_KINDS, normalizeLabel, type InstrumentKind } from "@/lib/instruments";
import { parseDate, parseNumber } from "@/lib/import/columns";
import type { ColumnMap, Role } from "./fields";
import type { OperationKind } from "../ledger";

export interface RowIssue {
  code: string;
  message: string;
}

export interface StagedRow {
  /** Where the row came from: the file's index in the batch, its sheet, its 1-based row number. */
  file: number;
  sheet: string;
  row: number;
  role: Role;
  /** The source's own id for the record (namespaced later), or one derived from the row's content. */
  source_id: string;
  source_id_derived: boolean;
  data: Record<string, unknown>;
  issues: RowIssue[];
}

export interface SheetRows {
  name: string;
  /** Data rows with their real row number in the sheet (header and blank lines excluded). */
  rows: { n: number; cells: unknown[] }[];
}

const text = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = (v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).trim();
  return s === "" ? null : s;
};

/** "2:1", "2/1", "2 pour 1", "2 for 1", "x2", "2" -> {num, den}; null when unreadable. */
export function parseRatio(v: unknown): { num: number; den: number } | null {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? { num: v, den: 1 } : null;
  const s = normalizeLabel(v).replace(/^x /, "");
  if (!s) return null;
  const m = /^(\d+) (?:pour |for |sur |to )?(\d+)$/.exec(s) ?? /^(\d+)$/.exec(s);
  if (!m) return null;
  const num = Number(m[1]);
  const den = m[2] === undefined ? 1 : Number(m[2]);
  return num > 0 && den > 0 ? { num, den } : null;
}

export const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

const PERSON_KIND: Record<string, "individual" | "legal_entity"> = Object.fromEntries([
  ...["personne physique", "physique", "pp", "individual", "individu", "person", "natural person"].map((k) => [normalizeLabel(k), "individual" as const]),
  ...["personne morale", "morale", "pm", "entity", "legal entity", "company", "societe", "entreprise", "fonds", "fund", "organisation"].map((k) => [normalizeLabel(k), "legal_entity" as const]),
]);

const COUNTRY: Record<string, string> = { france: "FR", francaise: "FR", francais: "FR", french: "FR", belgique: "BE", belge: "BE", allemagne: "DE", espagne: "ES", italie: "IT", suisse: "CH", "royaume uni": "GB", "etats unis": "US", usa: "US", luxembourg: "LU", "pays bas": "NL" };

const MOVEMENT_ALIASES: [OperationKind, string[]][] = [
  ["issuance", ["emission", "souscription", "augmentation de capital", "attribution", "creation", "constitution", "apport", "issuance", "issue", "subscription", "grant", "incorporation"]],
  ["transfer", ["cession", "transfert", "vente", "donation", "succession", "transfer", "sale", "secondary"]],
  ["conversion", ["conversion", "convert", "converted"]],
  ["exercise", ["exercice", "exercise", "exercised"]],
  ["split", ["division", "division du nominal", "regroupement", "split", "stock split", "reverse split"]],
  ["cancellation", ["annulation", "rachat", "reduction de capital", "caducite", "caduc", "renonciation", "cancellation", "cancel", "forfeiture", "forfeit", "lapse", "lapsed", "repurchase", "buyback", "expiry"]],
];
const MOVE_WORDS = MOVEMENT_ALIASES.map(([k, al]) => [k, al.map((a) => normalizeLabel(a).split(" "))] as const);

/** A movement label -> one kind, by whole-word phrases; anything else (none or several) is null. */
export function classifyMovement(label: unknown): OperationKind | null {
  const words = normalizeLabel(label).split(" ").filter(Boolean);
  const found = new Set<OperationKind>();
  for (const [kind, phrases] of MOVE_WORDS)
    for (const p of phrases) for (let i = 0; i + p.length <= words.length; i++) if (p.every((w, k) => words[i + k] === w)) found.add(kind);
  // "augmentation de capital par conversion" is a conversion; "souscription" alone an issuance.
  if (found.size === 2 && found.has("issuance")) found.delete("issuance");
  return found.size === 1 ? [...found][0] : null;
}

function rowHash(cells: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(cells.map((c) => text(c) ?? ""))).digest("hex").slice(0, 16);
}

/** Normalize one sheet's rows for a role. Ids missing from the file are derived from content. */
export function normalizeSheet(file: number, sheet: SheetRows, role: Role, columns: ColumnMap): StagedRow[] {
  const seen = new Map<string, number>();
  return sheet.rows.map(({ n, cells }) => {
    const get = (k: string) => (columns[k] === undefined ? null : cells[columns[k]] ?? null);
    const issues: RowIssue[] = [];
    const data = NORMALIZE[role](get, issues);
    let source_id = text(get("source_id"));
    const derived = source_id === null;
    if (derived) {
      const h = rowHash(cells);
      const k = (seen.get(h) ?? 0) + 1;
      seen.set(h, k);
      source_id = `row-${h}${k > 1 ? `-${k}` : ""}`;
    }
    return { file, sheet: sheet.name, row: n, role, source_id: source_id!, source_id_derived: derived, data, issues };
  });
}

type Getter = (k: string) => unknown;
const NORMALIZE: Record<Role, (get: Getter, issues: RowIssue[]) => Record<string, unknown>> = {
  accounts(get, issues) {
    const kindText = text(get("kind"));
    let kind: "individual" | "legal_entity" | null = kindText ? PERSON_KIND[normalizeLabel(kindText)] ?? null : null;
    if (kindText && !kind) issues.push({ code: "account_kind", message: `"${kindText}" is neither an individual nor a legal entity` });
    const legal_name = text(get("legal_name"));
    if (!kind) kind = legal_name || text(get("legal_form")) || text(get("registration_number")) ? "legal_entity" : "individual";
    const first_name = text(get("first_name"));
    const last_name = text(get("last_name"));
    const display_name =
      text(get("display_name")) ?? (kind === "legal_entity" ? legal_name : [first_name, last_name].filter(Boolean).join(" ") || null) ?? legal_name;
    if (!display_name) issues.push({ code: "account_name", message: "no name" });
    const birthRaw = get("birth_date");
    const birth_date = text(birthRaw) ? parseDate(birthRaw) : null;
    if (text(birthRaw) && !birth_date) issues.push({ code: "account_birth_date", message: `birth date "${text(birthRaw)}" is not a date (left empty)` });
    const natRaw = text(get("nationality"));
    const nationality = natRaw ? (/^[A-Za-z]{2}$/.test(natRaw) ? natRaw.toUpperCase() : COUNTRY[normalizeLabel(natRaw)] ?? null) : null;
    if (natRaw && !nationality) issues.push({ code: "account_nationality", message: `nationality "${natRaw}" is not an ISO country code (left empty)` });
    const emailRaw = text(get("email"));
    const email = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw.toLowerCase() : null;
    if (emailRaw && !email) issues.push({ code: "account_email", message: "email is not valid (left empty)" });
    return {
      kind,
      display_name,
      first_name: kind === "individual" ? first_name : null,
      last_name: kind === "individual" ? last_name : null,
      birth_date: kind === "individual" ? birth_date : null,
      birth_place: kind === "individual" ? text(get("birth_place")) : null,
      nationality,
      legal_name: kind === "legal_entity" ? legal_name ?? display_name : null,
      legal_form: kind === "legal_entity" ? text(get("legal_form")) : null,
      registration_number: kind === "legal_entity" ? text(get("registration_number")) : null,
      representative: kind === "legal_entity" ? text(get("representative")) : null,
      address: text(get("address")),
      email,
    };
  },
  classes(get, issues) {
    const code = text(get("code"));
    if (!code) issues.push({ code: "class_code", message: "no class code" });
    else if (!/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$/.test(code)) issues.push({ code: "class_code", message: `class code "${code}" has characters a register code cannot have` });
    const label = text(get("instrument"));
    // A kind's own name (e.g. "bsa_air") is that kind; anything else is read as a label.
    const exact = (INSTRUMENT_KINDS as readonly string[]).includes(label ?? "") ? (label as InstrumentKind) : null;
    const m = classifyInstrument(label);
    const kind: InstrumentKind | null = exact ?? (m.status === "matched" ? m.kind : null);
    const instrument_status = exact ? "matched" : m.status;
    const created_on = parseDate(get("created_on"));
    if (!created_on) issues.push({ code: "class_created_on", message: "no creation date" });
    const ratioRaw = get("ratio");
    const ratio = text(ratioRaw) ? parseRatio(ratioRaw) : null;
    if (text(ratioRaw) && !ratio) issues.push({ code: "class_ratio", message: `ratio "${text(ratioRaw)}" is not readable (e.g. 1:1)` });
    const num = (k: string) => {
      const raw = get(k);
      if (!text(raw)) return null;
      const n = parseNumber(raw);
      if (n === null || n < 0) issues.push({ code: `class_${k}`, message: `${k.replace("_", " ")} "${text(raw)}" is not a number` });
      return n;
    };
    const date = (k: string) => {
      const raw = get(k);
      if (!text(raw)) return null;
      const d = parseDate(raw);
      if (!d) issues.push({ code: `class_${k}`, message: `${k.replace("_", " ")} "${text(raw)}" is not a date` });
      return d;
    };
    return {
      code,
      name: text(get("name")) ?? label ?? code,
      instrument_label: label,
      instrument_status,
      instrument_candidates: m.status === "ambiguous" ? m.candidates : [],
      kind,
      nominal_value: num("nominal_value"),
      currency: (text(get("currency")) ?? "EUR").toUpperCase(),
      underlying: text(get("underlying")),
      ratio,
      exercise_price: num("exercise_price"),
      attached_to: text(get("attached_to")),
      created_on,
      retired_on: date("retired_on"),
      expires_on: date("expires_on"),
      characteristics: text(get("characteristics")),
    };
  },
  pools(get, issues) {
    const name = text(get("name"));
    if (!name) issues.push({ code: "pool_name", message: "no pool name" });
    const cls = text(get("class"));
    if (!cls) issues.push({ code: "pool_class", message: "no class" });
    const quantity = parseNumber(get("quantity"), { integer: true });
    if (quantity === null || !Number.isInteger(quantity) || quantity === 0) issues.push({ code: "pool_quantity", message: "authorized quantity is missing or not a whole number" });
    const authorized_on = parseDate(get("authorized_on"));
    if (!authorized_on) issues.push({ code: "pool_date", message: "no authorization date" });
    const lapsed = normalizeLabel(get("returns_lapsed"));
    return {
      name,
      class: cls,
      quantity,
      authorized_on,
      expires_on: parseDate(get("expires_on")),
      resolution: text(get("resolution")),
      returns_lapsed: ["non", "no", "false", "0"].includes(lapsed) ? false : true,
      declared_granted: parseNumber(get("declared_granted"), { integer: true }),
      declared_available: parseNumber(get("declared_available"), { integer: true }),
    };
  },
  movements(get, issues) {
    const typeText = text(get("type"));
    const kind = classifyMovement(typeText);
    if (!typeText) issues.push({ code: "movement_type", message: "no movement type" });
    else if (!kind) issues.push({ code: "movement_type", message: `movement type "${typeText}" is not one the register knows (issuance, transfer, conversion, exercise, split, cancellation)` });
    const effective_date = parseDate(get("effective_date"));
    if (!effective_date) issues.push({ code: "movement_date", message: "no date" });
    // When the source has it: the date the movement was written in the account (L228-1).
    const inscRaw = get("inscription_date");
    const inscription_date = text(inscRaw) ? parseDate(inscRaw) : null;
    if (text(inscRaw) && !inscription_date) issues.push({ code: "movement_inscription_date", message: `inscription date "${text(inscRaw)}" is not a date` });
    if (inscription_date && effective_date && inscription_date < effective_date)
      issues.push({ code: "movement_inscription_date", message: `inscription date ${inscription_date} is before the movement's date ${effective_date}` });
    const qRaw = parseNumber(get("quantity"), { integer: true });
    const quantity = qRaw === null ? null : Math.abs(qRaw);
    const toqRaw = parseNumber(get("to_quantity"), { integer: true });
    const ratioRaw = get("ratio");
    const ratio = text(ratioRaw) ? parseRatio(ratioRaw) : null;
    const from = text(get("from"));
    const to = text(get("to"));
    const cls = text(get("class"));
    const need = (ok: unknown, what: string) => {
      if (!ok) issues.push({ code: "movement_incomplete", message: `${kind ?? "movement"} without ${what}` });
    };
    if (kind && kind !== "split") need(quantity !== null && quantity > 0 && Number.isInteger(quantity), "a whole positive quantity");
    need(cls, "a class");
    if (kind === "issuance") need(to, "a receiving holder");
    if (kind === "transfer") {
      need(from, "a transferring holder");
      need(to, "a receiving holder");
    }
    if (kind === "cancellation") need(from ?? to, "a holder");
    if (kind === "conversion" || kind === "exercise") {
      need(from ?? to, "a holder");
      if (kind === "conversion") need(text(get("to_class")), "a resulting class");
      need(toqRaw !== null || ratio, "a resulting quantity or a ratio");
    }
    if (kind === "split") need(ratio, "a ratio (e.g. 2:1)");
    const unit = parseNumber(get("unit_price"));
    const nominal = parseNumber(get("nominal_value_after"));
    const numRaw = parseNumber(get("number"), { integer: true });
    return {
      kind,
      type_label: typeText,
      effective_date,
      inscription_date,
      number: numRaw !== null && Number.isInteger(numRaw) && numRaw > 0 ? numRaw : null,
      from,
      to,
      class: cls,
      quantity,
      to_class: text(get("to_class")),
      to_quantity: toqRaw === null ? null : Math.abs(toqRaw),
      ratio,
      nominal_value_after: nominal !== null && nominal >= 0 ? nominal : null,
      unit_price: unit !== null && unit >= 0 ? unit : null,
      pool: text(get("pool")),
      description: text(get("description")),
      document: text(get("document")),
    };
  },
  cap_table(get, issues) {
    const holder = text(get("holder"));
    const cls = text(get("class"));
    const quantity = parseNumber(get("quantity"), { integer: true });
    // The source's own total line: not a holding (the reconciliation adds up the holdings itself).
    if (normalizeLabel(holder).startsWith("total")) return { holder, class: cls, quantity, total: true };
    if (!holder) issues.push({ code: "cap_holder", message: "no holder" });
    if (!cls) issues.push({ code: "cap_class", message: "no class" });
    if (quantity === null || !Number.isInteger(quantity)) issues.push({ code: "cap_quantity", message: "quantity is not a whole number" });
    return { holder, class: cls, quantity };
  },
};
