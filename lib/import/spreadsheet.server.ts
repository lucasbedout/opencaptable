import "server-only";
import ExcelJS from "exceljs";
import Papa from "papaparse";
import {
  computeTotals,
  guessMapping,
  isBlankRow,
  isTotalRow,
  normalizeRow,
  parseNumber,
  type ColumnMapping,
  type ImportRow,
  type ImportTotals,
} from "./columns";

// Spreadsheets are parsed on the server, with no AI: SheetJS-like parsing with exceljs (.xlsx) and
// papaparse (.csv). The header row is the first row with at least two non-empty cells.

export const MAX_IMPORT_ROWS = 500;

export interface ParsedSheet {
  name: string;
  headers: string[];
  /** Data rows (cells as primitives / Dates), header and blank lines excluded. Never truncated: the row limit is checked by the importer. */
  rows: unknown[][];
}

function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v !== "object") return v;
  if ("result" in v) return cellValue((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
  if ("richText" in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join("");
  if ("text" in v) return (v as ExcelJS.CellHyperlinkValue).text;
  return String(v);
}

function splitHeader(name: string, grid: unknown[][]): ParsedSheet {
  const start = grid.findIndex((r) => r.filter((c) => String(c ?? "").trim() !== "").length >= 2);
  if (start < 0) return { name, headers: [], rows: [] };
  const width = Math.max(...grid.slice(start, start + 50).map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) => String(grid[start][i] ?? "").trim());
  const rows = grid
    .slice(start + 1)
    .filter((r) => !isBlankRow(r))
    .map((r) => Array.from({ length: width }, (_, i) => r[i] ?? null));
  return { name, headers, rows };
}

export async function parseSpreadsheet(fileName: string, bytes: Uint8Array): Promise<ParsedSheet[]> {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "csv") {
    const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: true, delimiter: "" });
    return [splitHeader("CSV", parsed.data as unknown[][])];
  }
  if (ext !== "xlsx") throw new Error("Use .xlsx or .csv");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const sheets: ParsedSheet[] = [];
  wb.eachSheet((ws) => {
    const grid: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const values = row.values as ExcelJS.CellValue[]; // 1-based
      grid[n - 1] = values.slice(1).map(cellValue);
    });
    sheets.push(splitHeader(ws.name, Array.from(grid, (r) => r ?? [])));
  });
  return sheets.filter((s) => s.headers.length > 0);
}

/** Apply a column mapping: normalized rows, plus the file's own Total line when it has one. */
export function rowsFromSheet(
  sheet: ParsedSheet,
  mapping: ColumnMapping,
  defaults: { equityType: "BSPCE" | "BSA" | "SO" | null },
  expectedTotal: number | null = null
): { rows: ImportRow[]; totals: ImportTotals; rowCount: number } {
  let declared: number | null = null;
  const rows: ImportRow[] = [];
  /** Grant rows in the sheet (Total lines excluded), including any past MAX_IMPORT_ROWS. */
  let rowCount = 0;
  sheet.rows.forEach((cells, i) => {
    if (isTotalRow(cells)) {
      const n = mapping.shares >= 0 ? parseNumber(cells[mapping.shares], { integer: true }) : null;
      if (n !== null) declared = n;
      return;
    }
    rowCount += 1;
    // Past the limit only the count matters: the importer refuses the file and says how many rows it has.
    if (rows.length >= MAX_IMPORT_ROWS) return;
    rows.push(normalizeRow(i + 2, (f) => (mapping[f] >= 0 ? cells[mapping[f]] : undefined), defaults));
  });
  return { rows, totals: computeTotals(rows, declared, expectedTotal), rowCount };
}

export { guessMapping };
