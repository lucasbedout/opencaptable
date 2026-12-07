// A parsed file -> its sheets' mappings (guessed, saved, or chosen by the admin) and staged rows.
import { guessSheetMapping, headerSignature, missingRequired, type SheetMapping } from "./layout";
import { normalizeSheet, type SheetRows, type StagedRow } from "./normalize";

export interface SheetSummary {
  name: string;
  headers: string[];
  header_row: number;
  rows: number;
  signature: string;
  mapping: SheetMapping;
  /** Where the mapping came from. */
  mapping_from: "guess" | "saved" | "admin";
  /** Required fields the mapping lacks: the sheet is not staged until they are mapped. */
  missing: string[];
}

export function stageSheets(
  file: number,
  sheets: (SheetRows & { headers: string[]; header_row: number })[],
  chosen: Record<string, SheetMapping> = {},
  saved: Record<string, SheetMapping> = {}
): { sheets: SheetSummary[]; rows: StagedRow[] } {
  const out: SheetSummary[] = [];
  const rows: StagedRow[] = [];
  for (const s of sheets) {
    const signature = headerSignature(s.headers);
    const from = chosen[s.name] ? "admin" : saved[signature] ? "saved" : "guess";
    const mapping = chosen[s.name] ?? saved[signature] ?? guessSheetMapping(s.name, s.headers);
    const missing = mapping.role === "ignore" ? [] : missingRequired(mapping.role, mapping.columns);
    out.push({ name: s.name, headers: s.headers, header_row: s.header_row, rows: s.rows.length, signature, mapping, mapping_from: from, missing });
    if (mapping.role !== "ignore" && missing.length === 0) rows.push(...normalizeSheet(file, s, mapping.role, mapping.columns));
  }
  return { sheets: out, rows };
}
