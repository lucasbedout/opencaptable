// Register reports as format-neutral tables: the dated cap table, an account statement (relevé de
// compte) and the chronological register of movements (registre des mouvements de titres). The
// .xlsx and .pdf writers render these tables as they are, so both formats always say the same.
// Pure. Labels are French: these are the company's legal records.
//
// What the register of movements shows for each line, for review against Code de commerce
// R228-8 and R228-9 (legal review by the company's counsel, not by this code): the operation's
// sequence number, its effective date (decision or event) and its inscription date (written in the
// account: ownership passes then, L228-1), its nature, the account
// (number, identity and domicile of the holder), debit or credit, the quantity, the class with its
// characteristics and its nominal value on that date, the ratio and the price, the supporting
// documents with their SHA-256, the approver, and the links between an entry and its correction.
import { INSTRUMENT_LABELS, type InstrumentKind } from "@/lib/instruments";
import { capTable, nominalValueAt, operationsUpTo, postedInOrder, type Basis, type Cut, type LedgerData } from "./ledger";

export type Cell = string | number | null;
export interface Column {
  label: string;
  /** Relative width in the PDF; characters in the spreadsheet. */
  width: number;
  numeric?: boolean;
}
export interface ReportTable {
  title: string;
  columns: Column[];
  rows: Cell[][];
  /** Lines under the table (totals, notes). */
  notes?: string[];
}
export interface Report {
  /** File name without extension. */
  name: string;
  title: string;
  /** Lines under the title: company, date, scope, generation. */
  meta: string[];
  tables: ReportTable[];
}

export interface ReportAccount {
  id: string;
  account_number: number;
  kind: "individual" | "legal_entity";
  display_name: string;
  first_name: string | null;
  last_name: string | null;
  birth_date: string | null;
  birth_place: string | null;
  nationality: string | null;
  legal_name: string | null;
  legal_form: string | null;
  registration_number: string | null;
  representative: string | null;
  address: string | null;
}
export interface ReportClass {
  id: string;
  code: string;
  name: string;
  kind: InstrumentKind;
  category: "share" | "right";
  nominal_value: number | null;
  currency: string;
  characteristics: string | null;
  created_on: string;
  retired_on: string | null;
}
export interface ReportOperation {
  id: string;
  operation_number: number | null;
  kind: string;
  status: string;
  effective_date: string;
  posted_at: string | null;
  description: string | null;
  unit_price: number | null;
  ratio_numerator: number | null;
  ratio_denominator: number | null;
  rounding: string | null;
  source_document: string | null;
  evidence_document_id: string | null;
  corrects_operation_id: string | null;
  approved_by: string;
}
export interface ReportEvidence {
  entity: string;
  entity_id: string;
  role: string;
  title: string;
  sha256: string;
  signed_on: string | null;
  signers: string | null;
  signature_method: string | null;
}
export interface ReportInput {
  company: { name: string; legal_form?: string | null; registration?: string | null };
  generated_at: string;
  generated_by: string;
  ledger: LedgerData;
  accounts: ReportAccount[];
  classes: ReportClass[];
  operations: ReportOperation[];
  /** Evidence links (not removed), with each document's title and recorded hash. */
  evidence: ReportEvidence[];
  /** Documents an operation names directly (evidence_document_id). */
  documents: { id: string; title: string; sha256: string }[];
}

const NATURE: Record<string, string> = {
  issuance: "Émission / souscription",
  transfer: "Cession / transfert",
  conversion: "Conversion",
  split: "Division / regroupement",
  exercise: "Exercice",
  cancellation: "Annulation",
  correction: "Rectification",
};
const ROLE: Record<string, string> = { signed_original: "original signé", signature_evidence: "preuve de signature", minutes: "procès-verbal", supporting: "justificatif" };
const METHOD: Record<string, string> = {
  handwritten: "manuscrite",
  electronic_simple: "électronique simple",
  electronic_advanced: "électronique avancée",
  electronic_qualified: "électronique qualifiée",
};

export function identity(a: ReportAccount): string {
  if (a.kind === "legal_entity") {
    return [
      a.legal_name ?? a.display_name,
      a.legal_form,
      a.registration_number ? `immatriculation ${a.registration_number}` : null,
      a.representative ? `représentée par ${a.representative}` : null,
      a.address ? `siège : ${a.address}` : null,
    ]
      .filter(Boolean)
      .join(", ");
  }
  const name = [a.first_name, a.last_name].filter(Boolean).join(" ") || a.display_name;
  return [
    name,
    a.birth_date ? `né(e) le ${frDate(a.birth_date)}${a.birth_place ? ` à ${a.birth_place}` : ""}` : null,
    a.nationality ? `nationalité ${a.nationality}` : null,
    a.address ? `domicile : ${a.address}` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

export const frDate = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
const short = (h: string) => `${h.slice(0, 16)}…`;

function evidenceText(input: ReportInput, entity: string, id: string, documentId: string | null): string {
  const parts = input.evidence
    .filter((e) => e.entity === entity && e.entity_id === id)
    .map((e) =>
      [
        `${ROLE[e.role] ?? e.role} : ${e.title}`,
        e.signed_on ? `signé le ${frDate(e.signed_on)}` : null,
        e.signers ? `par ${e.signers}` : null,
        e.signature_method ? `(${METHOD[e.signature_method] ?? e.signature_method})` : null,
        `sha256 ${short(e.sha256)}`,
      ]
        .filter(Boolean)
        .join(" ")
    );
  const doc = documentId ? input.documents.find((d) => d.id === documentId) : null;
  if (doc && !input.evidence.some((e) => e.entity === entity && e.entity_id === id && e.title === doc.title)) parts.unshift(`justificatif : ${doc.title} sha256 ${short(doc.sha256)}`);
  return parts.join(" ; ");
}

function header(input: ReportInput, scope: string): string[] {
  return [
    [input.company.name, input.company.legal_form, input.company.registration].filter(Boolean).join(" · "),
    scope,
    `Établi le ${input.generated_at.slice(0, 10)} à ${input.generated_at.slice(11, 16)} UTC par ${input.generated_by}, à partir du registre tenu dans Open Cap Table.`,
  ];
}

function groupLines(lines: LedgerData["lines"]) {
  const out = new Map<string, LedgerData["lines"]>();
  for (const l of lines) {
    const g = out.get(l.operation_id);
    if (g) g.push(l);
    else out.set(l.operation_id, [l]);
  }
  for (const g of out.values()) g.sort((a, b) => a.line_no - b.line_no);
  return out;
}

const accountOf = (input: ReportInput) => new Map(input.accounts.map((a) => [a.id, a]));
const classOf = (input: ReportInput) => new Map(input.classes.map((c) => [c.id, c]));

/** The chronological register of movements, one row per line of each posted operation. */
export function movementsRegister(input: ReportInput, range: { from?: string; to?: string } = {}): Report {
  const accts = accountOf(input);
  const cls = classOf(input);
  const full = new Map(input.operations.map((o) => [o.id, o]));
  const posted = postedInOrder(input.ledger.operations);
  const correctedBy = new Map(input.operations.filter((o) => o.corrects_operation_id && o.status === "posted").map((o) => [o.corrects_operation_id!, o.operation_number]));
  const rows: Cell[][] = [];
  // Nominal value per class, carried forward through the splits in register order (linear).
  const nominal = new Map(input.ledger.classes.map((c) => [c.id, nominalValueAt(input.ledger, c.id, [])]));
  const linesOf = groupLines(input.ledger.lines);
  for (const lo of posted) {
    if (lo.kind === "split" && lo.security_class_id && lo.nominal_value_after !== null) nominal.set(lo.security_class_id, lo.nominal_value_after);
    const inscribed = lo.inscription_date ?? lo.effective_date;
    if ((range.from && inscribed < range.from) || (range.to && inscribed > range.to)) continue;
    const o = full.get(lo.id)!;
    const lines = linesOf.get(lo.id) ?? [];
    const evidence = evidenceText(input, "operation", o.id, o.evidence_document_id);
    const links = [
      o.corrects_operation_id ? `rectifie l'opération n° ${full.get(o.corrects_operation_id)?.operation_number ?? "?"}` : null,
      correctedBy.has(o.id) ? `rectifiée par l'opération n° ${correctedBy.get(o.id)}` : null,
    ]
      .filter(Boolean)
      .join(" ; ");
    for (const l of lines) {
      const a = accts.get(l.account_id);
      const c = cls.get(l.security_class_id);
      const nominalAt = c?.category === "share" ? (nominal.get(l.security_class_id) ?? null) : null;
      rows.push([
        o.operation_number,
        l.line_no,
        frDate(o.effective_date),
        frDate(inscribed),
        NATURE[o.kind] ?? o.kind,
        a ? a.account_number : null,
        a ? identity(a) : l.account_id,
        l.quantity < 0 ? "Débit" : "Crédit",
        Math.abs(l.quantity),
        c ? `${c.code} – ${c.name} (${INSTRUMENT_LABELS[c.kind] ?? c.kind})${c.characteristics ? ` : ${c.characteristics}` : ""}` : l.security_class_id,
        nominalAt,
        o.ratio_numerator ? `${o.ratio_numerator}:${o.ratio_denominator}${o.rounding && o.rounding !== "down" ? ` (arrondi ${o.rounding})` : ""}` : "",
        o.unit_price,
        [o.description, l.pool_effect ? `plan : ${l.pool_effect}` : null, links].filter(Boolean).join(" ; "),
        [o.source_document, evidence].filter(Boolean).join(" ; "),
        o.approved_by,
      ]);
    }
  }
  const range_ = range.from || range.to ? `du ${range.from ? frDate(range.from) : "début"} au ${range.to ? frDate(range.to) : input.generated_at.slice(0, 10)}` : "toutes les opérations";
  return {
    name: `registre-des-mouvements-${input.generated_at.slice(0, 10)}`,
    title: "Registre des mouvements de titres",
    meta: header(input, `Opérations inscrites, dans l'ordre chronologique (${range_}). Une erreur n'est jamais effacée : elle est rectifiée par une opération liée.`),
    tables: [
      {
        title: "Mouvements",
        columns: [
          { label: "N° d'ordre", width: 8, numeric: true },
          { label: "Ligne", width: 6, numeric: true },
          { label: "Date d'effet", width: 10 },
          { label: "Date d'inscription", width: 10 },
          { label: "Nature", width: 11 },
          { label: "Compte", width: 7, numeric: true },
          { label: "Titulaire (identité, domicile ou siège)", width: 24 },
          { label: "Sens", width: 6 },
          { label: "Nombre", width: 8, numeric: true },
          { label: "Catégorie et caractéristiques", width: 20 },
          { label: "Nominal", width: 8, numeric: true },
          { label: "Parité", width: 6 },
          { label: "Prix unitaire", width: 8, numeric: true },
          { label: "Libellé", width: 13 },
          { label: "Pièces (référence, empreinte SHA-256)", width: 20 },
          { label: "Approuvé par", width: 13 },
        ],
        rows,
        notes: [`${new Set(rows.map((r) => r[0])).size} opération(s), ${rows.length} ligne(s).`],
      },
    ],
  };
}

/** One account's movements with running balances per class, and its holdings on the date. */
export function accountStatement(input: ReportInput, accountId: string, asOf: string, basis: Basis = "inscription"): Report {
  const a = accountOf(input).get(accountId);
  if (!a) throw new Error("account not found");
  const cls = classOf(input);
  const full = new Map(input.operations.map((o) => [o.id, o]));
  const included = operationsUpTo(input.ledger, { asOf, basis });
  const balance = new Map<string, number>();
  const rows: Cell[][] = [];
  const linesOf = groupLines(input.ledger.lines.filter((x) => x.account_id === accountId));
  for (const lo of included) {
    const o = full.get(lo.id)!;
    for (const l of linesOf.get(lo.id) ?? []) {
      const b = (balance.get(l.security_class_id) ?? 0) + l.quantity;
      balance.set(l.security_class_id, b);
      rows.push([
        o.operation_number,
        frDate(o.effective_date),
        frDate(lo.inscription_date ?? o.effective_date),
        NATURE[o.kind] ?? o.kind,
        cls.get(l.security_class_id)?.code ?? l.security_class_id,
        l.quantity < 0 ? Math.abs(l.quantity) : null,
        l.quantity > 0 ? l.quantity : null,
        b,
        [o.source_document, evidenceText(input, "operation", o.id, o.evidence_document_id)].filter(Boolean).join(" ; "),
      ]);
    }
  }
  const t = capTable(input.ledger, { asOf, basis });
  const held = t.holdings.filter((h) => h.account_id === accountId);
  return {
    name: `releve-compte-${a.account_number}-${asOf}`,
    title: `Relevé de compte n° ${a.account_number}`,
    meta: [
      ...header(input, `Situation au ${frDate(asOf)}, ${basis === "inscription" ? "par date d'inscription en compte" : "par date d'effet"} (opérations jusqu'au n° ${t.through_operation ?? "-"} inclus).`),
      `Titulaire : ${identity(a)}`,
    ],
    tables: [
      {
        title: "Mouvements du compte",
        columns: [
          { label: "N° d'ordre", width: 5, numeric: true },
          { label: "Date d'effet", width: 7 },
          { label: "Date d'inscription", width: 7 },
          { label: "Nature", width: 10 },
          { label: "Catégorie", width: 8 },
          { label: "Débit", width: 6, numeric: true },
          { label: "Crédit", width: 6, numeric: true },
          { label: "Solde de la catégorie", width: 7, numeric: true },
          { label: "Pièces", width: 30 },
        ],
        rows,
      },
      {
        title: `Titres inscrits au ${frDate(asOf)}`,
        columns: [
          { label: "Catégorie", width: 8 },
          { label: "Libellé", width: 20 },
          { label: "Nombre", width: 8, numeric: true },
          { label: "Nominal", width: 6, numeric: true },
          { label: "Caractéristiques", width: 30 },
        ],
        rows: held.map((h) => {
          const c = cls.get(h.security_class_id);
          const ct = t.classes.find((x) => x.security_class_id === h.security_class_id);
          return [c?.code ?? "", c?.name ?? "", h.quantity, ct?.nominal_value ?? null, c?.characteristics ?? ""];
        }),
        notes: held.length ? [] : ["Aucun titre inscrit à cette date."],
      },
    ],
  };
}

/** The cap table on a date (or around an operation): holdings, classes, pools, totals. */
export function capTableReport(input: ReportInput, cut: Cut): Report {
  const t = capTable(input.ledger, cut);
  const accts = accountOf(input);
  const cls = classOf(input);
  const shown = t.classes.filter((c) => c.quantity !== 0 || !c.retired);
  const issued = t.issued_shares || 1;
  return {
    name: `table-de-capitalisation-${t.date}`,
    title: "Table de capitalisation",
    meta: [
      ...header(input, `Au ${frDate(t.date)}, après l'opération n° ${t.through_operation ?? "-"}.`),
      `Titres émis : ${t.issued_shares} · capital social : ${t.share_capital} · totalement dilué : ${t.fully_diluted}` +
        (t.undetermined.length ? ` (hors ${t.undetermined.map((u) => `${u.quantity} ${u.code}`).join(", ")}, nombre d'actions non déterminé)` : ""),
    ],
    tables: [
      {
        title: "Détention par compte",
        columns: [
          { label: "Compte", width: 4, numeric: true },
          { label: "Titulaire", width: 22 },
          { label: "Catégorie", width: 8 },
          { label: "Nombre", width: 7, numeric: true },
          { label: "% des actions émises", width: 6, numeric: true },
        ],
        rows: [...t.holdings]
          .sort((x, y) => (accts.get(x.account_id)?.account_number ?? 0) - (accts.get(y.account_id)?.account_number ?? 0))
          .map((h) => {
            const a = accts.get(h.account_id);
            const c = cls.get(h.security_class_id);
            return [a?.account_number ?? null, a ? a.display_name : h.account_id, c?.code ?? "", h.quantity, c?.category === "share" ? Math.round((h.quantity / issued) * 10000) / 100 : null];
          }),
      },
      {
        title: "Catégories de titres",
        columns: [
          { label: "Code", width: 6 },
          { label: "Libellé", width: 14 },
          { label: "Nature", width: 10 },
          { label: "Nombre", width: 6, numeric: true },
          { label: "Porteurs", width: 4, numeric: true },
          { label: "Nominal", width: 5, numeric: true },
          { label: "Capital", width: 6, numeric: true },
          { label: "En actions", width: 6, numeric: true },
          { label: "Caractéristiques", width: 20 },
        ],
        rows: shown.map((c) => {
          const full = cls.get(c.security_class_id);
          return [
            c.code,
            c.name,
            `${INSTRUMENT_LABELS[c.kind] ?? c.kind}${c.retired ? " (supprimée)" : ""}`,
            c.quantity,
            c.holders,
            c.nominal_value,
            c.nominal_value !== null ? Math.round(c.quantity * c.nominal_value * 1e6) / 1e6 : null,
            c.as_shares,
            full?.characteristics ?? "",
          ];
        }),
      },
      {
        title: "Plans et enveloppes",
        columns: [
          { label: "Plan", width: 14 },
          { label: "Catégorie", width: 6 },
          { label: "Autorisé", width: 6, numeric: true },
          { label: "Attribué", width: 6, numeric: true },
          { label: "Exercé", width: 6, numeric: true },
          { label: "Revenu au plan", width: 6, numeric: true },
          { label: "Caduc", width: 6, numeric: true },
          { label: "En circulation", width: 6, numeric: true },
          { label: "Délégation expirée", width: 6, numeric: true },
          { label: "Disponible", width: 6, numeric: true },
        ],
        rows: t.pools.map((p) => [p.name, cls.get(p.security_class_id)?.code ?? "", p.authorized, p.granted, p.exercised, p.returned, p.forfeited, p.outstanding, p.lapsed, p.available]),
      },
    ],
  };
}
