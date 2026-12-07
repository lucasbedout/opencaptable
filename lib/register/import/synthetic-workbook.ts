// A SYNTHETIC register export, for tests and demos only. Every name, number and date is invented.
// Its layout follows the ASSUMED headers in layout.ts (French labels): it shows what the importer
// reads, it is not a copy of any real Equify file.
//
// The default content is the acceptance scenario: 100 ordinary shares to one holder, 1 BSA AIR to
// another, a 2:1 split of the ordinary shares, the BSA AIR converted into 30 preference shares, and
// a 20-BSPCE pool not yet granted (230 shares issued, 250 fully diluted).
import ExcelJS from "exceljs";

export interface SyntheticOptions {
  /** Extra movement rows (same columns as the Mouvements sheet). */
  extraMovements?: (string | number | Date | null)[][];
  /** Replace the cap table rows. */
  capTable?: (string | number)[][];
  /** Add a class whose instrument label the register does not know. */
  unknownInstrument?: boolean;
  /** Add a second holder with the same name as the first (a namesake to review). */
  namesake?: boolean;
  /** Write the movements without their source ids (ids derived from content). */
  withoutIds?: boolean;
  /** An extra, ignored sheet: another export of the same content (different bytes). */
  note?: string;
}

export const SYNTHETIC_HEADERS = {
  Actionnaires: ["ID actionnaire", "Type de personne", "Prénom", "Nom", "Raison sociale", "Forme juridique", "SIREN", "Date de naissance", "Nationalité", "Adresse", "Email"],
  Titres: ["Code", "Libellé", "Type de titre", "Valeur nominale", "Sous-jacent", "Parité", "Prix d'exercice", "Date de création", "Caractéristiques"],
  Plans: ["ID autorisation", "Plan", "Code titre", "Quantité autorisée", "Date d'autorisation", "Résolution", "Disponible"],
  Mouvements: ["ID mouvement", "Numéro", "Date", "Type de mouvement", "Cédant", "Bénéficiaire", "Titre", "Quantité", "Titre obtenu", "Quantité obtenue", "Parité", "Nouvelle valeur nominale", "Prix unitaire", "Plan", "Justificatif"],
  "Table de capitalisation": ["Actionnaire", "Titre", "Quantité"],
};

export async function syntheticWorkbook(o: SyntheticOptions = {}): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const add = (name: keyof typeof SYNTHETIC_HEADERS, rows: unknown[][], title?: string) => {
    const ws = wb.addWorksheet(name);
    if (title) {
      ws.addRow([title]);
      ws.addRow([]);
    }
    ws.addRow(SYNTHETIC_HEADERS[name]);
    for (const r of rows) ws.addRow(r);
  };
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  add(
    "Actionnaires",
    [
      ["H-001", "Personne physique", "Ana", "Fictive", null, null, null, d("1990-05-17"), "Française", "1 rue Imaginaire, 75000 Paris", "ana@example.invalid"],
      ["H-002", "Personne morale", null, null, "Fonds Imaginaire SAS", "SAS", "000000000", null, "FR", "2 avenue Inventée, 69000 Lyon", null],
      ...(o.namesake ? [["H-003", "Personne physique", "Ana", "Fictive", null, null, null, d("1985-01-02"), "FR", "3 impasse Fictive, 13000 Marseille", null]] : []),
    ],
    "Registre des actionnaires (données fictives)"
  );
  add("Titres", [
    ["AO", "Actions ordinaires", "Actions ordinaires", 1, null, null, null, "01/01/2024", "1 voix par action (fictif)"],
    ["ADP-A", "Actions de préférence A", "Actions de préférence", 1, null, null, null, "01/01/2024", "Préférence 1x (fictif)"],
    ["BSA-AIR-24", "BSA AIR 2024", "BSA AIR", null, "ADP-A", null, null, "01/01/2024", null],
    ["BSPCE-24", "BSPCE 2024", "BSPCE", null, "AO", "1:1", "1,00", "01/01/2024", null],
    ...(o.unknownInstrument ? [["OC-24", "Obligations convertibles 2024", "Obligations convertibles", null, null, null, null, "01/01/2024", null]] : []),
  ]);
  add("Plans", [["AUT-1", "Plan BSPCE 2024", "BSPCE-24", 20, "15/01/2024", "AGE du 15/01/2024, 3e résolution (fictive)", 20]]);
  const id = (s: string) => (o.withoutIds ? null : s);
  add("Mouvements", [
    [id("MV-1"), 1, "01/02/2024", "Souscription", null, "H-001", "AO", 100, null, null, null, null, 1, null, "PV AGE 01/02/2024 (fictif)"],
    [id("MV-2"), 2, "01/03/2024", "Souscription", null, "H-002", "BSA-AIR-24", 1, null, null, null, null, 50000, null, "Contrat BSA AIR (fictif)"],
    [id("MV-3"), 3, "01/04/2024", "Division du nominal", null, null, "AO", null, null, null, "2:1", "0,50", null, null, "PV AGE 01/04/2024 (fictif)"],
    [id("MV-4"), 4, "01/05/2024", "Conversion", "H-002", null, "BSA-AIR-24", 1, "ADP-A", 30, null, null, null, null, "PV conversion (fictif)"],
    ...(o.extraMovements ?? []),
  ]);
  add(
    "Table de capitalisation",
    o.capTable ?? [
      ["H-001", "AO", 200],
      ["H-002", "ADP-A", 30],
      ["Total", "", 230],
    ]
  );
  if (o.note) wb.addWorksheet("Notes").addRow([o.note]);
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}
