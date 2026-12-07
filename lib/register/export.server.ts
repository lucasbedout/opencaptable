import "server-only";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { Cell, Report, ReportTable } from "./reports";

// A Report (lib/register/reports.ts) -> .xlsx or .pdf. Both render the same tables, row for row.

export async function reportToXlsx(r: Report): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Open Cap Table";
  for (const [i, t] of r.tables.entries()) {
    const ws = wb.addWorksheet(sheetName(t.title, i));
    ws.addRow([r.title]).font = { bold: true, size: 13 };
    for (const m of r.meta) ws.addRow([m]);
    ws.addRow([]);
    ws.addRow([t.title]).font = { bold: true };
    const head = ws.addRow(t.columns.map((c) => c.label));
    head.font = { bold: true };
    head.eachCell((c) => {
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEDEDED" } };
      c.alignment = { wrapText: true, vertical: "top" };
    });
    const headerRow = head.number;
    for (const row of t.rows) {
      const added = ws.addRow(row.map((v) => (v === null ? null : v)));
      added.alignment = { wrapText: true, vertical: "top" };
    }
    for (const n of t.notes ?? []) ws.addRow([n]).font = { italic: true };
    t.columns.forEach((c, k) => {
      const col = ws.getColumn(k + 1);
      col.width = Math.min(60, Math.max(8, c.width * 2));
      if (c.numeric) col.numFmt = "#,##0.######";
    });
    ws.views = [{ state: "frozen", ySplit: headerRow }];
  }
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

const sheetName = (title: string, i: number) => `${i + 1}. ${title}`.replace(/[\\/?*[\]:]/g, " ").slice(0, 31);

// The standard PDF fonts encode WinAnsi only: anything else is replaced, never dropped silently.
const WIN_ANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
export function pdfSafe(s: string): string {
  return s.replace(/[^\x20-\x7E\xA0-\xFF]/g, (ch) => (WIN_ANSI_EXTRA.includes(ch) ? ch : ch === "\n" || ch === "\t" ? " " : "?"));
}

const fmt = (v: Cell): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") {
    const [i, d] = String(v).split(".");
    const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    return d ? `${grouped},${d}` : grouped;
  }
  return v;
};

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of pdfSafe(text).split(/\s*\n\s*/)) {
    let line = "";
    for (const word of para.split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      // A word longer than the column is cut.
      let w = word;
      while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
        let k = w.length - 1;
        while (k > 1 && font.widthOfTextAtSize(w.slice(0, k), size) > width) k--;
        out.push(w.slice(0, k));
        w = w.slice(k);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

export async function reportToPdf(r: Report): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfSafe(r.title));
  pdf.setProducer("Open Cap Table");
  pdf.setCreator("Open Cap Table");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 842, H = 595, M = 32; // A4 landscape
  const size = 7;
  const lh = size * 1.25;
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M;
  const text = (s: string, x: number, f: PDFFont, sz: number) => page.drawText(pdfSafe(s), { x, y, size: sz, font: f, color: rgb(0.1, 0.1, 0.1) });
  const newPage = () => {
    page = pdf.addPage([W, H]);
    y = H - M;
  };

  text(r.title, M, bold, 13);
  y -= 18;
  for (const m of r.meta) for (const l of wrap(m, font, 8, W - 2 * M)) {
    text(l, M, font, 8);
    y -= 10;
  }
  y -= 6;

  for (const t of r.tables) drawTable(t);

  function drawTable(t: ReportTable) {
    const total = t.columns.reduce((s, c) => s + c.width, 0);
    const widths = t.columns.map((c) => ((W - 2 * M) * c.width) / total);
    const xs = widths.map((_, i) => M + widths.slice(0, i).reduce((s, w) => s + w, 0));
    const pad = 2;
    const drawHeader = () => {
      const cells = t.columns.map((c, i) => wrap(c.label, bold, size, widths[i] - 2 * pad));
      const h = Math.max(...cells.map((c) => c.length)) * lh + 2 * pad;
      page.drawRectangle({ x: M, y: y - h, width: W - 2 * M, height: h, color: rgb(0.93, 0.93, 0.93) });
      cells.forEach((lines, i) => lines.forEach((l, k) => page.drawText(l, { x: xs[i] + pad, y: y - pad - (k + 1) * lh + 2, size, font: bold })));
      y -= h;
    };
    if (y < M + 60) newPage();
    text(t.title, M, bold, 10);
    y -= 14;
    drawHeader();
    for (const row of t.rows) {
      const cells = row.map((v, i) => wrap(fmt(v), font, size, widths[i] - 2 * pad));
      const h = Math.max(1, ...cells.map((c) => c.length)) * lh + 2 * pad;
      if (y - h < M + 14) {
        newPage();
        drawHeader();
      }
      cells.forEach((lines, i) =>
        lines.forEach((l, k) => {
          const x = t.columns[i]?.numeric ? xs[i] + widths[i] - pad - font.widthOfTextAtSize(l, size) : xs[i] + pad;
          page.drawText(l, { x, y: y - pad - (k + 1) * lh + 2, size, font });
        })
      );
      y -= h;
      page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.3, color: rgb(0.8, 0.8, 0.8) });
    }
    if (t.rows.length === 0) {
      y -= lh;
      text("(aucune ligne)", M, font, size);
    }
    // Text is drawn on its baseline: step down a line first so it clears the rule above.
    for (const n of t.notes ?? []) {
      y -= 3;
      for (const l of wrap(n, font, size, W - 2 * M)) {
        if (y - lh < M + 14) newPage();
        y -= lh;
        text(l, M, font, size);
      }
    }
    y -= 14;
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) =>
    p.drawText(pdfSafe(`${r.title} · page ${i + 1} / ${pages.length}`), { x: M, y: M / 2, size: 7, font, color: rgb(0.4, 0.4, 0.4) })
  );
  return pdf.save();
}
