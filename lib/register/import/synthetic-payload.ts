// A SYNTHETIC register import payload, for tests and demos only. Every name, number and date is
// invented. It is what an agent sends to check_register_import / import_register after reading a
// company's export, whatever product it came from.
//
// The default content is the acceptance scenario: 100 ordinary shares to one holder, 1 BSA AIR to
// another, a 2:1 split of the ordinary shares, the BSA AIR converted into 30 preference shares, and
// a 20-BSPCE pool not yet granted (230 shares issued, 250 fully diluted).
import type { RegisterPayload } from "./payload";

type Rec = Record<string, string | number | boolean | null>;

export interface SyntheticOptions {
  /** Extra movements. */
  extraMovements?: Rec[];
  /** Replace the source's cap table. */
  capTable?: Rec[];
  /** Add a class whose instrument the register does not know. */
  unknownInstrument?: boolean;
  /** Add a second holder with the same name as the first (a namesake to decide). */
  namesake?: boolean;
  /** Send the movements without their source ids (ids derived from content). */
  withoutIds?: boolean;
  /** A label: the same records with another label are different bytes (another export). */
  label?: string;
  decisions?: RegisterPayload["decisions"];
}

export function syntheticPayload(o: SyntheticOptions = {}): RegisterPayload {
  const id = (s: string): Rec => (o.withoutIds ? {} : { source_id: s });
  return {
    source: "demo",
    ...(o.label ? { label: o.label } : {}),
    accounts: [
      { source_id: "H-001", kind: "individual", first_name: "Ana", last_name: "Fictive", birth_date: "1990-05-17", nationality: "FR", address: "1 rue Imaginaire, 75000 Paris", email: "ana@example.invalid" },
      { source_id: "H-002", kind: "legal_entity", legal_name: "Fonds Imaginaire SAS", legal_form: "SAS", registration_number: "000000000", nationality: "FR", address: "2 avenue Inventée, 69000 Lyon" },
      ...(o.namesake ? [{ source_id: "H-003", kind: "individual", first_name: "Ana", last_name: "Fictive", birth_date: "1985-01-02", nationality: "FR", address: "3 impasse Fictive, 13000 Marseille" }] : []),
    ],
    classes: [
      { source_id: "AO", code: "AO", name: "Actions ordinaires", instrument: "ordinary_share", nominal_value: 1, created_on: "2024-01-01", characteristics: "1 voix par action (fictif)" },
      { source_id: "ADP-A", code: "ADP-A", name: "Actions de préférence A", instrument: "preference_share", nominal_value: 1, created_on: "2024-01-01", characteristics: "Préférence 1x (fictif)" },
      { source_id: "BSA-AIR-24", code: "BSA-AIR-24", name: "BSA AIR 2024", instrument: "bsa_air", underlying: "ADP-A", created_on: "2024-01-01" },
      { source_id: "BSPCE-24", code: "BSPCE-24", name: "BSPCE 2024", instrument: "bspce", underlying: "AO", ratio: "1:1", exercise_price: 1, created_on: "2024-01-01" },
      ...(o.unknownInstrument ? [{ source_id: "OC-24", code: "OC-24", name: "Obligations convertibles 2024", instrument: "Obligations convertibles", created_on: "2024-01-01" }] : []),
    ],
    pools: [{ source_id: "AUT-1", name: "Plan BSPCE 2024", class: "BSPCE-24", quantity: 20, authorized_on: "2024-01-15", resolution: "AGE du 15/01/2024, 3e résolution (fictive)", declared_available: 20 }],
    movements: [
      { ...id("MV-1"), number: 1, effective_date: "2024-02-01", type: "issuance", to: "H-001", class: "AO", quantity: 100, unit_price: 1, document: "PV AGE 01/02/2024 (fictif)" },
      { ...id("MV-2"), number: 2, effective_date: "2024-03-01", type: "issuance", to: "H-002", class: "BSA-AIR-24", quantity: 1, unit_price: 50000, document: "Contrat BSA AIR (fictif)" },
      { ...id("MV-3"), number: 3, effective_date: "2024-04-01", type: "split", class: "AO", ratio: "2:1", nominal_value_after: 0.5, document: "PV AGE 01/04/2024 (fictif)" },
      { ...id("MV-4"), number: 4, effective_date: "2024-05-01", type: "conversion", from: "H-002", class: "BSA-AIR-24", quantity: 1, to_class: "ADP-A", to_quantity: 30, document: "PV conversion (fictif)" },
      ...(o.extraMovements ?? []),
    ],
    cap_table: o.capTable ?? [
      { holder: "H-001", class: "AO", quantity: 200 },
      { holder: "H-002", class: "ADP-A", quantity: 30 },
    ],
    ...(o.decisions ? { decisions: o.decisions } : {}),
  };
}
