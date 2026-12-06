// Fictional import files for the e2e tests, written to a temp folder at run time.
// Every name and email is invented (acmetest.test / globextest.test).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";

type Person = [name: string, email: string, shares: number, date: [number, number, number], strike: number, plan: string];

async function xlsx(path: string, title: string, people: Person[]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Cap table");
  ws.addRow([title]);
  ws.addRow([]);
  ws.addRow(["Nom", "E-mail", "Nombre de BSPCE", "Date d'attribution", "Prix d'exercice", "Plan"]);
  let total = 0;
  for (const p of people) {
    ws.addRow([p[0], p[1], p[2], new Date(Date.UTC(...p[3])), p[4], p[5]]);
    total += p[2];
  }
  ws.addRow(["Total", "", total]);
  await wb.xlsx.writeFile(path);
}

/** A one-page text PDF built by hand (Helvetica, no images). */
export function textPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => "\\" + m);
  const content = "BT /F1 11 Tf 60 780 Td 15 TL " + lines.map((l) => `(${esc(l)}) Tj T*`).join(" ") + " ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** `tag` makes the emails unique per run (name+tag@...), so reruns do not hit per-email rate limits. */
export function buildFixtures(tag = "") {
  const e = (local: string, domain: string) => `${local}${tag ? `+${tag}` : ""}@${domain}`;
  const dir = mkdtempSync(join(tmpdir(), "oct-fixtures-"));
  const acmeXlsx = join(dir, "acme-test-sas-cap-table.xlsx");
  const globexXlsx = join(dir, "globex-test-cap-table.xlsx");
  const pdf = join(dir, "acme-test-grant-letter.pdf");
  writeFileSync(
    pdf,
    textPdf([
      "ACME TEST SAS - fictional company for software testing",
      "Lettre d'attribution de BSPCE / BSPCE grant letter",
      "",
      "Beneficiary: Hana Moreau",
      "Email: hana.moreau@acmetest.test",
      "By decision of the President dated 2 June 2025, the Company grants to the",
      "beneficiary 350 (three hundred fifty) BSPCE under the plan BSPCE 2025-2.",
      "Exercise price: 1.20 EUR per share.",
      "Vesting starts on 2 June 2025: 48 months with a 12-month cliff.",
    ])
  );
  const ready = Promise.all([
    xlsx(acmeXlsx, "Acme Test SAS - BSPCE register (fictional)", [
      ["Alice Martin", e("alice.martin", "acmetest.test"), 1200, [2025, 0, 15], 0.5, "BSPCE 2025-1"],
      ["Bruno Petit", e("bruno.petit", "acmetest.test"), 800, [2025, 1, 1], 0.5, "BSPCE 2025-1"],
      ["Chloé Durand", e("chloe.durand", "acmetest.test"), 600, [2025, 2, 10], 0.5, "BSPCE 2025-1"],
      ["David Leroy", e("david.leroy", "acmetest.test"), 400, [2025, 5, 1], 1.2, "BSPCE 2025-2"],
      ["Emma Roche", e("emma.roche", "acmetest.test"), 250, [2025, 8, 1], 1.2, "BSPCE 2025-2"],
    ]),
    xlsx(globexXlsx, "Globex Test SAS - BSPCE register (fictional)", [
      ["Hugo Faure", e("hugo.faure", "globextest.test"), 3000, [2024, 10, 1], 2, "BSPCE 2024"],
      ["Inès Garnier", e("ines.garnier", "globextest.test"), 1500, [2025, 3, 1], 2, "BSPCE 2024"],
      ["Jules Henry", e("jules.henry", "globextest.test"), 700, [2025, 6, 1], 2.5, "BSPCE 2025"],
    ]),
  ]);
  return { dir, acmeXlsx, globexXlsx, pdf, ready };
}
