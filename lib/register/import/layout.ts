// Spreadsheet layout for a register migration: which sheet holds what (its role), and which column
// holds each field. Pure.
//
// IMPORTANT: no real Equify export was available while this was written. The header aliases below
// are ASSUMPTIONS (French and English labels a register export plausibly uses), not a verified
// Equify layout. Nothing is matched by substring: a header maps to a field only when its normalized
// text equals an alias. Whatever the guess, the admin sees and can change the mapping before
// anything is staged, and a mapping can be saved and reused for the next file. When a real layout
// is confirmed, record it in VERIFIED_LAYOUTS (and docs/register-import.md) with the date and the
// headers seen.
import { normalizeLabel } from "@/lib/instruments";

export const ROLES = ["accounts", "classes", "pools", "movements", "cap_table"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  accounts: "Holders (accounts)",
  classes: "Security classes",
  pools: "Pools and authorizations",
  movements: "Movements (registre des mouvements)",
  cap_table: "Cap table to reconcile against",
};

interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  /** Normalized header texts that map to this field (exact match after normalizeLabel). */
  aliases: string[];
}

const f = (key: string, label: string, aliases: string[], required = false): FieldDef => ({ key, label, required, aliases: aliases.map(normalizeLabel) });

export const FIELDS: Record<Role, FieldDef[]> = {
  accounts: [
    f("source_id", "Holder ID", ["id", "id actionnaire", "identifiant", "identifiant actionnaire", "holder id", "shareholder id", "stakeholder id", "numero de compte", "n compte", "compte"]),
    f("kind", "Individual or entity", ["type", "type de personne", "personne", "nature", "holder type", "entity type", "type d actionnaire"]),
    f("display_name", "Name", ["nom complet", "actionnaire", "titulaire", "holder", "shareholder", "stakeholder", "name", "full name", "denomination"]),
    f("first_name", "First name", ["prenom", "first name", "firstname", "given name"]),
    f("last_name", "Last name", ["nom", "nom de famille", "last name", "lastname", "surname", "family name"]),
    f("legal_name", "Company name", ["raison sociale", "societe", "company name", "legal name", "entity name"]),
    f("legal_form", "Legal form", ["forme juridique", "forme", "legal form"]),
    f("registration_number", "Registration number", ["siren", "siret", "rcs", "numero rcs", "registration number", "company number", "immatriculation"]),
    f("representative", "Representative", ["representant", "representant legal", "represented by", "representative"]),
    f("birth_date", "Birth date", ["date de naissance", "ne le", "nee le", "birth date", "date of birth", "dob"]),
    f("birth_place", "Birth place", ["lieu de naissance", "birth place", "place of birth"]),
    f("nationality", "Nationality (ISO code)", ["nationalite", "nationality", "pays", "country"]),
    f("address", "Address", ["adresse", "domicile", "siege", "siege social", "address", "registered office"]),
    f("email", "Email", ["email", "e mail", "mail", "courriel", "adresse email", "adresse e mail"]),
  ],
  classes: [
    f("source_id", "Class ID", ["id", "id titre", "id categorie", "class id", "security id"]),
    f("code", "Code", ["code", "code titre", "code categorie", "class code", "ticker", "abreviation"], true),
    f("name", "Name", ["libelle", "nom", "categorie", "categorie de titres", "class", "class name", "name", "security", "titre"]),
    f("instrument", "Instrument", ["type", "type de titre", "nature", "instrument", "security type", "type de valeur mobiliere"], true),
    f("nominal_value", "Nominal value", ["valeur nominale", "nominal", "nominal value", "par value"]),
    f("currency", "Currency", ["devise", "currency", "monnaie"]),
    f("underlying", "Underlying class (code)", ["sous jacent", "titre sous jacent", "categorie sous jacente", "underlying", "underlying class", "donne acces a"]),
    f("ratio", "Exercise ratio", ["parite", "ratio", "ratio d exercice", "parite d exercice", "exercise ratio", "conversion ratio"]),
    f("exercise_price", "Exercise price", ["prix d exercice", "prix de souscription", "strike", "strike price", "exercise price"]),
    f("attached_to", "Attached to class (code)", ["attache a", "attaches a", "attached to", "bsa attaches a"]),
    f("created_on", "Created on", ["date de creation", "date d emission", "cree le", "created on", "creation date", "issue date"], true),
    f("retired_on", "Retired on", ["date de fin", "supprime le", "retired on", "retired", "date de suppression"]),
    f("expires_on", "Expires on", ["date d expiration", "expiration", "expire le", "expires on", "expiry date"]),
    f("characteristics", "Characteristics", ["caracteristiques", "droits", "droits attaches", "characteristics", "rights", "notes"]),
  ],
  pools: [
    f("source_id", "Authorization ID", ["id", "id autorisation", "authorization id", "id plan"]),
    f("name", "Pool name", ["plan", "nom du plan", "pool", "pool name", "enveloppe", "nom"], true),
    f("class", "Right class (code)", ["code titre", "categorie", "titre", "class", "class code", "instrument"], true),
    f("quantity", "Authorized quantity", ["quantite autorisee", "nombre autorise", "autorise", "authorized", "authorized quantity", "quantite", "nombre"], true),
    f("authorized_on", "Authorized on", ["date d autorisation", "date de l ag", "date ag", "date age", "authorized on", "date", "authorization date"], true),
    f("expires_on", "Expires on", ["date d expiration", "expiration", "expires on"]),
    f("resolution", "Resolution", ["resolution", "decision", "ag", "assemblee"]),
    f("returns_lapsed", "Lapsed rights return", ["retour au pool", "returns lapsed", "lapsed return"]),
    f("declared_granted", "Granted (per source)", ["attribue", "attribues", "quantite attribuee", "granted", "issued from pool"]),
    f("declared_available", "Available (per source)", ["disponible", "disponibles", "solde", "available", "remaining"]),
  ],
  movements: [
    f("source_id", "Movement ID", ["id", "id mouvement", "id operation", "reference", "ref", "transaction id", "movement id", "operation id"]),
    f("number", "Number in source register", ["numero", "n", "no", "numero d ordre", "numero de mouvement", "n ordre", "number", "sequence"]),
    f("effective_date", "Date", ["date", "date du mouvement", "date d effet", "date de l operation", "date d operation", "effective date", "transaction date"], true),
    f("type", "Movement type", ["type", "type de mouvement", "nature", "nature du mouvement", "operation", "type d operation", "movement type", "transaction type"], true),
    f("from", "From holder", ["cedant", "de", "debit", "compte debite", "vendeur", "from", "seller", "transferor", "titulaire debite"]),
    f("to", "To holder", ["cessionnaire", "beneficiaire", "a", "credit", "compte credite", "acquereur", "souscripteur", "to", "buyer", "transferee", "holder", "titulaire", "titulaire credite"]),
    f("class", "Class (code)", ["titre", "code titre", "categorie", "categorie de titres", "class", "class code", "security"], true),
    f("quantity", "Quantity", ["quantite", "nombre", "nombre de titres", "nb titres", "quantity", "number of securities", "shares"], true),
    f("to_class", "Resulting class (code)", ["titre obtenu", "categorie obtenue", "converti en", "to class", "resulting class", "new class"]),
    f("to_quantity", "Resulting quantity", ["quantite obtenue", "nombre obtenu", "titres obtenus", "to quantity", "resulting quantity", "new quantity"]),
    f("ratio", "Ratio (split)", ["parite", "ratio", "split ratio"]),
    f("nominal_value_after", "Nominal value after", ["nouvelle valeur nominale", "new nominal value", "nominal after"]),
    f("unit_price", "Price per unit", ["prix unitaire", "prix", "prix par titre", "unit price", "price per share", "price"]),
    f("pool", "Pool", ["plan", "pool", "enveloppe"]),
    f("description", "Description", ["libelle", "description", "commentaire", "observations", "notes", "label"]),
    f("document", "Supporting document", ["justificatif", "piece", "document", "acte", "evidence", "source document"]),
  ],
  cap_table: [
    f("holder", "Holder", ["actionnaire", "titulaire", "holder", "shareholder", "stakeholder", "id actionnaire", "holder id", "nom"], true),
    f("class", "Class (code)", ["titre", "code titre", "categorie", "class", "class code", "security"], true),
    f("quantity", "Quantity held", ["quantite", "nombre", "nombre de titres", "detention", "quantity", "shares", "held"], true),
  ],
};

/** Sheet-name hints. Exact normalized names only; otherwise the role comes from the headers. */
const SHEET_NAMES_RAW: Record<Role, string[]> = {
  accounts: ["actionnaires", "titulaires", "comptes", "holders", "shareholders", "stakeholders", "accounts"],
  classes: ["titres", "categories", "categories de titres", "valeurs mobilieres", "classes", "securities", "share classes"],
  pools: ["plans", "pools", "enveloppes", "autorisations", "authorizations"],
  movements: ["mouvements", "registre", "registre des mouvements", "registre des mouvements de titres", "movements", "transactions", "ledger"],
  cap_table: ["table de capitalisation", "cap table", "captable", "capitalisation", "detention", "holdings"],
};
const SHEET_NAMES = Object.fromEntries(Object.entries(SHEET_NAMES_RAW).map(([k, v]) => [k, v.map(normalizeLabel)])) as Record<Role, string[]>;

/** Layouts confirmed against a real export (none yet). Kept so a reviewer can tell fact from guess. */
export const VERIFIED_LAYOUTS: { source: string; confirmed_on: string; sheets: Partial<Record<Role, string[]>> }[] = [];

export type ColumnMap = Record<string, number>; // field key -> column index (absent: not in the file)
export interface SheetMapping {
  role: Role | "ignore";
  columns: ColumnMap;
}

export function fieldsOf(role: Role): FieldDef[] {
  return FIELDS[role];
}

/** Field -> column, from exact alias matches. The first column wins; a column serves one field. */
export function guessColumns(role: Role, headers: string[]): ColumnMap {
  const norm = headers.map(normalizeLabel);
  const used = new Set<number>();
  const out: ColumnMap = {};
  for (const fd of FIELDS[role]) {
    // Aliases are tried in order: the first alias is the most specific.
    for (const a of fd.aliases) {
      const i = norm.findIndex((h, k) => h === a && !used.has(k));
      if (i >= 0) {
        out[fd.key] = i;
        used.add(i);
        break;
      }
    }
  }
  return out;
}

export function missingRequired(role: Role, columns: ColumnMap): string[] {
  return FIELDS[role].filter((fd) => fd.required && columns[fd.key] === undefined).map((fd) => fd.label);
}

/**
 * The role of a sheet: its name when it is one of the known names, else the role whose required
 * fields all match and which matches the most headers. "ignore" when nothing fits.
 */
export function guessRole(sheetName: string, headers: string[]): Role | "ignore" {
  const name = normalizeLabel(sheetName);
  for (const r of ROLES) if (SHEET_NAMES[r].includes(name)) return r;
  let best: { role: Role; score: number } | null = null;
  for (const r of ROLES) {
    const cols = guessColumns(r, headers);
    const score = Object.keys(cols).length;
    // Every required field, and at least two columns recognized: two stray headers are not a sheet.
    if (missingRequired(r, cols).length || score < 2) continue;
    if (!best || score > best.score) best = { role: r, score };
  }
  return best?.role ?? "ignore";
}

export function guessSheetMapping(sheetName: string, headers: string[]): SheetMapping {
  const role = guessRole(sheetName, headers);
  return { role, columns: role === "ignore" ? {} : guessColumns(role, headers) };
}

/** A stable signature of a sheet's headers, to find a saved mapping for the next file. */
export function headerSignature(headers: string[]): string {
  return headers.map(normalizeLabel).join("|");
}
