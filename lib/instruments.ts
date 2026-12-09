// Instrument labels -> instrument kinds. Pure, no I/O, no company figure: safe in client bundles.
//
// One explicit alias table replaces substring matching ("absa".includes("bsa") made every ABSA a
// BSA). A label is split into words; the longest alias phrase starting at each word wins, so
// "ABSA 2023" is ABSA, "BSA AIR" is a BSA AIR and "actions à bons de souscription d'actions" is
// ABSA, never BSA. Words no alias consumed are the label's qualifier ("2023", "class b"): two ABSA
// labels with different qualifiers are two distinct classes.
//
// A label with no alias is "unknown"; one naming two different instruments is "ambiguous". Neither
// is guessed: callers surface them for review and refuse to post them.

/** Grant types the grant workflow (allocations, vesting, import_grant) supports. */
export const GRANT_TYPES = ["BSPCE", "BSA", "SO"] as const;
export type GrantType = (typeof GRANT_TYPES)[number];

export function isGrantType(v: unknown): v is GrantType {
  return typeof v === "string" && (GRANT_TYPES as readonly string[]).includes(v);
}

export const INSTRUMENT_KINDS = [
  "ordinary_share",
  "preference_share",
  "absa_share",
  "bsa",
  "bsa_air",
  "bspce",
  "stock_option",
  "free_share",
] as const;
export type InstrumentKind = (typeof INSTRUMENT_KINDS)[number];

export const INSTRUMENT_LABELS: Record<InstrumentKind, string> = {
  ordinary_share: "Ordinary shares",
  preference_share: "Preference shares",
  absa_share: "ABSA (shares with attached warrants)",
  bsa: "BSA (share warrants)",
  bsa_air: "BSA AIR (advance subscription warrants)",
  bspce: "BSPCE",
  stock_option: "Stock options",
  free_share: "Free shares (AGA / RSU)",
};

/** Shares are issued capital; rights are dilutive instruments that may become shares. */
export const INSTRUMENT_CATEGORY: Record<InstrumentKind, "share" | "right"> = {
  ordinary_share: "share",
  preference_share: "share",
  absa_share: "share",
  bsa: "right",
  bsa_air: "right",
  bspce: "right",
  stock_option: "right",
  free_share: "right",
};

/** The grant type a kind posts as in the grant workflow, or null when that workflow cannot hold it. */
export const GRANT_TYPE_OF: Record<InstrumentKind, GrantType | null> = {
  ordinary_share: null,
  preference_share: null,
  absa_share: null,
  bsa: "BSA",
  bsa_air: null,
  bspce: "BSPCE",
  stock_option: "SO",
  free_share: null,
};

type Alias = { words: string[]; kind: InstrumentKind; weak?: boolean };

const phrase = (kind: InstrumentKind, ...list: string[]): Alias[] => list.map((p) => ({ words: p.split(" "), kind }));

/**
 * Every accepted spelling, after normalize(): lowercase, accents removed, punctuation -> space,
 * letters and digits split ("bspce2024" -> "bspce 2024"). Add an alias here, with a test, rather
 * than loosening the matcher.
 */
export const ALIASES: Alias[] = [
  ...phrase("ordinary_share", "ao", "action ordinaire", "actions ordinaires", "ordinary share", "ordinary shares", "ordinary", "common share", "common shares", "common stock"),
  ...phrase("preference_share", "adp", "action de preference", "actions de preference", "preference share", "preference shares", "preferred share", "preferred shares", "preferred stock"),
  ...phrase("absa_share", "absa", "action a bons de souscription d actions", "actions a bons de souscription d actions", "actions avec bsa", "shares with attached warrants"),
  ...phrase("bsa_air", "bsa air", "bsa a i r", "bsaair", "bons de souscription d actions air", "bsa accord d investissement rapide"),
  ...phrase("bsa", "bsa", "bon de souscription d actions", "bons de souscription d actions"),
  ...phrase("bspce", "bspce", "bon de souscription de parts de createur d entreprise", "bons de souscription de parts de createur d entreprise"),
  ...phrase("stock_option", "so", "iso", "nso", "stock option", "stock options", "option de souscription", "options de souscription"),
  // "options" alone also appears next to a precise instrument ("Nb options BSPCE"): it only counts
  // when nothing more precise is in the label.
  { words: ["option"], kind: "stock_option", weak: true },
  { words: ["options"], kind: "stock_option", weak: true },
  ...phrase("free_share", "aga", "attribution gratuite d actions", "actions gratuites", "free shares", "rsu", "rsus"),
];

export function normalizeLabel(v: unknown): string {
  return String(v ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type InstrumentMatch =
  | { status: "matched"; label: string; kind: InstrumentKind; qualifier: string; grantType: GrantType | null; classKey: string }
  | { status: "ambiguous"; label: string; candidates: InstrumentKind[] }
  | { status: "unknown"; label: string }
  | { status: "empty"; label: string };

export function classifyInstrument(label: unknown): InstrumentMatch {
  const raw = String(label ?? "").trim();
  const words = normalizeLabel(raw).split(" ").filter(Boolean);
  if (words.length === 0) return { status: "empty", label: raw };
  const strong = new Set<InstrumentKind>();
  const weak = new Set<InstrumentKind>();
  const rest: string[] = [];
  for (let i = 0; i < words.length; ) {
    let best: Alias | null = null;
    for (const a of ALIASES) {
      if (a.words.length > words.length - i) continue;
      if (!a.words.every((w, k) => words[i + k] === w)) continue;
      if (!best || a.words.length > best.words.length) best = a;
    }
    if (best) {
      (best.weak ? weak : strong).add(best.kind);
      i += best.words.length;
    } else {
      rest.push(words[i]);
      i += 1;
    }
  }
  const kinds = strong.size > 0 ? strong : weak;
  if (kinds.size === 0) return { status: "unknown", label: raw };
  if (kinds.size > 1) return { status: "ambiguous", label: raw, candidates: [...kinds] };
  const kind = [...kinds][0];
  const qualifier = rest.join(" ");
  return { status: "matched", label: raw, kind, qualifier, grantType: GRANT_TYPE_OF[kind], classKey: qualifier ? `${kind}:${qualifier}` : kind };
}

/** Why a label cannot post as a grant, in words an admin can act on; null when it can. */
export function grantTypeProblem(m: InstrumentMatch): string | null {
  switch (m.status) {
    case "empty":
      return null;
    case "unknown":
      return `unknown type "${m.label}": needs review (not posted)`;
    case "ambiguous":
      return `type "${m.label}" is ambiguous (${m.candidates.map((k) => INSTRUMENT_LABELS[k]).join(" or ")}): needs review (not posted)`;
    case "matched":
      return m.grantType
        ? null
        : `"${m.label}" is ${INSTRUMENT_LABELS[m.kind]}, which the grant import does not post: needs review (not posted)`;
  }
}
