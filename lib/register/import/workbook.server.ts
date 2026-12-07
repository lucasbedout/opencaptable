import "server-only";
import ExcelJS from "exceljs";
import Papa from "papaparse";
import { isBlankRow } from "@/lib/import/columns";
import type { SheetRows } from "./normalize";

// .xlsx and .csv -> sheets with their header row and their data rows, each with its real row
// number in the file (so every staged record points back at file, sheet and row). No AI: the
// register import never sends a cell to a model.

export const MAX_REGISTER_IMPORT_ROWS = 20000;

export interface ParsedSheet extends SheetRows {
  headers: string[];
  header_row: number;
}

function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v !== "object") return v;
  if ("result" in v) return cellValue((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
  if ("richText" in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join("");
  if ("text" in v) return (v as ExcelJS.CellHyperlinkValue).text;
  if ("error" in v) return null;
  return String(v);
}

/** The header is the first row with at least two non-empty cells. */
function split(name: string, grid: unknown[][]): ParsedSheet | null {
  const start = grid.findIndex((r) => (r ?? []).filter((c) => String(c ?? "").trim() !== "").length >= 2);
  if (start < 0) return null;
  const width = Math.max(...grid.slice(start, start + 50).map((r) => (r ?? []).length));
  const headers = Array.from({ length: width }, (_, i) => String(grid[start][i] ?? "").trim());
  const rows: ParsedSheet["rows"] = [];
  for (let i = start + 1; i < grid.length; i++) {
    const r = grid[i] ?? [];
    if (isBlankRow(r)) continue;
    rows.push({ n: i + 1, cells: Array.from({ length: width }, (_, k) => r[k] ?? null) });
  }
  return { name, headers, header_row: start + 1, rows };
}

export async function readWorkbook(fileName: string, bytes: Uint8Array): Promise<ParsedSheet[]> {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "csv") {
    const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false, delimiter: "" });
    const s = split(fileName.replace(/\.csv$/i, ""), parsed.data as unknown[][]);
    return s ? [s] : [];
  }
  if (ext !== "xlsx") throw new Error("Use .xlsx or .csv");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const out: ParsedSheet[] = [];
  wb.eachSheet((ws) => {
    const grid: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      grid[n - 1] = (row.values as ExcelJS.CellValue[]).slice(1).map(cellValue);
    });
    const s = split(ws.name, Array.from(grid, (r) => r ?? []));
    if (s) out.push(s);
  });
  return out;
}
