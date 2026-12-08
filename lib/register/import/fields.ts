// The fields of a register import, per role: what an agent sends to check_register_import and
// import_register (lib/agent/tools.ts), one object per record. Pure.
//
// Values are read by normalize.ts: dates as YYYY-MM-DD (or DD/MM/YYYY), numbers as numbers or
// French/English text, kinds and movement types as words (see FIELD_HELP).

export const ROLES = ["accounts", "classes", "pools", "movements", "cap_table"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  accounts: "Holders (accounts)",
  classes: "Security classes",
  pools: "Pools and authorizations",
  movements: "Movements (registre des mouvements)",
  cap_table: "Cap table to reconcile against",
};

export interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
}

const f = (key: string, label: string, required = false): FieldDef => ({ key, label, required });

export const FIELDS: Record<Role, FieldDef[]> = {
  accounts: [
    f("source_id", "Holder ID"),
    f("kind", "Individual or entity"),
    f("display_name", "Name"),
    f("first_name", "First name"),
    f("last_name", "Last name"),
    f("legal_name", "Company name"),
    f("legal_form", "Legal form"),
    f("registration_number", "Registration number"),
    f("representative", "Representative"),
    f("birth_date", "Birth date"),
    f("birth_place", "Birth place"),
    f("nationality", "Nationality (ISO code)"),
    f("address", "Address"),
    f("email", "Email"),
  ],
  classes: [
    f("source_id", "Class ID"),
    f("code", "Code", true),
    f("name", "Name"),
    f("instrument", "Instrument", true),
    f("nominal_value", "Nominal value"),
    f("currency", "Currency"),
    f("underlying", "Underlying class (code)"),
    f("ratio", "Exercise ratio"),
    f("exercise_price", "Exercise price"),
    f("attached_to", "Attached to class (code)"),
    f("created_on", "Created on", true),
    f("retired_on", "Retired on"),
    f("expires_on", "Expires on"),
    f("characteristics", "Characteristics"),
  ],
  pools: [
    f("source_id", "Authorization ID"),
    f("name", "Pool name", true),
    f("class", "Right class (code)", true),
    f("quantity", "Authorized quantity", true),
    f("authorized_on", "Authorized on", true),
    f("expires_on", "Expires on"),
    f("resolution", "Resolution"),
    f("returns_lapsed", "Lapsed rights return"),
    f("declared_granted", "Granted (per source)"),
    f("declared_available", "Available (per source)"),
  ],
  movements: [
    f("source_id", "Movement ID"),
    f("number", "Number in source register"),
    f("effective_date", "Date", true),
    f("inscription_date", "Inscription date (in the account)"),
    f("type", "Movement type", true),
    f("from", "From holder"),
    f("to", "To holder"),
    f("class", "Class (code)", true),
    f("quantity", "Quantity", true),
    f("to_class", "Resulting class (code)"),
    f("to_quantity", "Resulting quantity"),
    f("ratio", "Ratio (split)"),
    f("nominal_value_after", "Nominal value after"),
    f("unit_price", "Price per unit"),
    f("pool", "Pool"),
    f("description", "Description"),
    f("document", "Supporting document"),
  ],
  cap_table: [
    f("holder", "Holder", true),
    f("class", "Class (code)", true),
    f("quantity", "Quantity held", true),
  ],
};

/** Field key -> its position in a record's cells (normalize.ts reads records as rows). */
export type ColumnMap = Record<string, number>;

export function fieldsOf(role: Role): FieldDef[] {
  return FIELDS[role];
}

export function missingRequired(role: Role, columns: ColumnMap): string[] {
  return FIELDS[role].filter((fd) => fd.required && columns[fd.key] === undefined).map((fd) => fd.label);
}
