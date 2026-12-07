import { describe, expect, it } from "vitest";
import { classifyInstrument, grantTypeProblem, isGrantType } from "./instruments";
import { computeTotals, normalizeRow, parseEquityType, type ImportField } from "./import/columns";

/** The matcher at 36ca5441 (substring based), kept here only to prove which answers changed. */
function baselineParseEquityType(s: string): "BSPCE" | "BSA" | "SO" | null {
  const n = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[_\-.:]+/g, " ").replace(/\s+/g, " ").trim();
  if (n.includes("bspce")) return "BSPCE";
  if (n.includes("bsa")) return "BSA";
  if (/\b(so|iso|nso|stock option|stock options|options?)\b/.test(n)) return "SO";
  return null;
}

describe("classifyInstrument", () => {
  it("recognizes ordinary shares in French and English", () => {
    for (const l of ["Actions ordinaires", "AO", "Ordinary shares", "action ordinaire", "Common stock"]) {
      const m = classifyInstrument(l);
      expect(m.status, l).toBe("matched");
      if (m.status === "matched") {
        expect(m.kind).toBe("ordinary_share");
        expect(m.grantType).toBeNull();
      }
    }
  });

  it("keeps two ABSA classes distinct, and never calls them BSA", () => {
    const a = classifyInstrument("ABSA 2021");
    const b = classifyInstrument("ABSA Ratchet 2023");
    expect(a).toMatchObject({ status: "matched", kind: "absa_share", qualifier: "2021", grantType: null });
    expect(b).toMatchObject({ status: "matched", kind: "absa_share", qualifier: "ratchet 2023", grantType: null });
    if (a.status === "matched" && b.status === "matched") expect(a.classKey).not.toBe(b.classKey);
    expect(classifyInstrument("Actions à bons de souscription d'actions")).toMatchObject({ kind: "absa_share" });
    expect(classifyInstrument("Absa class B")).toMatchObject({ kind: "absa_share", qualifier: "class b" });
  });

  it("recognizes BSA AIR in its usual spellings", () => {
    for (const l of ["BSA AIR", "bsa-air", "BSA_AIR 2024", "BSA A.I.R.", "BSAAIR"]) {
      expect(classifyInstrument(l), l).toMatchObject({ status: "matched", kind: "bsa_air", grantType: null });
    }
  });

  it("recognizes BSPCE, BSA and stock options as grant types", () => {
    expect(classifyInstrument("BSPCE 2024-1")).toMatchObject({ kind: "bspce", grantType: "BSPCE", qualifier: "2024 1" });
    expect(classifyInstrument("BSPCE2025")).toMatchObject({ kind: "bspce", grantType: "BSPCE" });
    expect(classifyInstrument("Bons de souscription de parts de créateur d'entreprise")).toMatchObject({ kind: "bspce" });
    expect(classifyInstrument("BSA")).toMatchObject({ kind: "bsa", grantType: "BSA" });
    expect(classifyInstrument("BSA 2026-2")).toMatchObject({ kind: "bsa", grantType: "BSA" });
    expect(classifyInstrument("Stock options")).toMatchObject({ kind: "stock_option", grantType: "SO" });
    expect(classifyInstrument("ISO")).toMatchObject({ kind: "stock_option", grantType: "SO" });
  });

  it("lets a precise instrument win over the generic word options", () => {
    expect(classifyInstrument("Nb options BSPCE")).toMatchObject({ kind: "bspce" });
    expect(classifyInstrument("options")).toMatchObject({ kind: "stock_option" });
  });

  it("reports unknown and ambiguous labels instead of guessing", () => {
    expect(classifyInstrument("Obligations convertibles")).toEqual({ status: "unknown", label: "Obligations convertibles" });
    expect(classifyInstrument("Absolute")).toMatchObject({ status: "unknown" });
    expect(classifyInstrument("Bsafe")).toMatchObject({ status: "unknown" });
    expect(classifyInstrument("BSA / BSPCE")).toMatchObject({ status: "ambiguous", candidates: ["bsa", "bspce"] });
    expect(classifyInstrument("  ")).toMatchObject({ status: "empty" });
  });

  it("explains why a label cannot post as a grant", () => {
    expect(grantTypeProblem(classifyInstrument("BSPCE"))).toBeNull();
    expect(grantTypeProblem(classifyInstrument("ABSA 2021"))).toMatch(/ABSA .*needs review/);
    expect(grantTypeProblem(classifyInstrument("BSA AIR"))).toMatch(/BSA AIR .*needs review/);
    expect(grantTypeProblem(classifyInstrument("Actions ordinaires"))).toMatch(/Ordinary shares/);
    expect(grantTypeProblem(classifyInstrument("Truc"))).toMatch(/unknown type "Truc"/);
  });

  it("validates exact grant types for the API", () => {
    expect(isGrantType("BSPCE")).toBe(true);
    expect(isGrantType("ABSA")).toBe(false);
    expect(isGrantType("bsa")).toBe(false);
  });
});

describe("compatibility with the baseline grant aliases", () => {
  // Every label the old matcher accepted keeps its answer, except the ones that were wrong.
  const kept = [
    "BSPCE", "bspce", "BSPCE 2025-1", "Plan BSPCE 2024", "BSA", "bsa", "BSA 2026-2", "SO", "so", "ISO", "NSO",
    "Stock option", "Stock options", "options", "Option", "Nb options BSPCE",
  ];
  it.each(kept)("%s keeps its type", (l) => {
    expect(parseEquityType(l, null)).toBe(baselineParseEquityType(l));
    expect(parseEquityType(l, null)).not.toBeNull();
  });

  const fixed: [string, "BSA"][] = [["ABSA", "BSA"], ["ABSA 2023", "BSA"], ["Absa class B", "BSA"], ["BSA AIR", "BSA"], ["bsa-air", "BSA"]];
  it.each(fixed)("%s was %s and is now held for review", (l, was) => {
    expect(baselineParseEquityType(l)).toBe(was);
    expect(parseEquityType(l, null)).toBeNull();
  });

  it("an empty cell still takes the default type", () => {
    expect(parseEquityType("", "BSPCE")).toBe("BSPCE");
    expect(parseEquityType(null, "SO")).toBe("SO");
  });
});

describe("import rows", () => {
  const row = (type: string, line = 2) => {
    const v: Partial<Record<ImportField, unknown>> = {
      email: `holder${line}@example.test`,
      full_name: `Holder ${line}`,
      shares: 100,
      equity_type: type,
      grant_date: "2025-01-15",
    };
    return normalizeRow(line, (f) => v[f], { equityType: "BSPCE" });
  };

  it("blocks unsupported instruments and lists them for review", () => {
    const rows = [row("BSPCE", 2), row("ABSA 2021", 3), row("ABSA 2023", 4), row("ABSA 2021", 5), row("BSA AIR", 6), row("Actions ordinaires", 7), row("Mystery", 8)];
    expect(rows[0].problems).toEqual([]);
    for (const r of rows.slice(1)) {
      expect(r.equity_type).toBeNull();
      expect(r.problems.join(" ")).toMatch(/needs review/);
    }
    const totals = computeTotals(rows, null);
    expect(totals.valid).toBe(1);
    expect(totals.byType).toEqual({ BSPCE: 100, BSA: 0, SO: 0 });
    expect(totals.review.map((r) => [r.label, r.rows, r.lines])).toEqual([
      ["ABSA 2021", 2, [3, 5]],
      ["ABSA 2023", 1, [4]],
      ["BSA AIR", 1, [6]],
      ["Actions ordinaires", 1, [7]],
      ["Mystery", 1, [8]],
    ]);
  });
});
