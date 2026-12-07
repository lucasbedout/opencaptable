// Never show a bare UUID to a person. Ids found in stored text (draft summaries, reasons, failure
// notes) are replaced by the name the admin API resolved inside the company, or by
// "unknown item #1a2b3c4d" when nothing matches. Pure, client-safe.

const UUID_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_ONLY = new RegExp(`^${UUID_SOURCE}$`, "i");

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_ONLY.test(v);
}

/** Every distinct UUID in these texts, lower-cased. */
export function uuidsInText(...texts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(new RegExp(UUID_SOURCE, "gi"))) out.add(m[0].toLowerCase());
  }
  return [...out];
}

/** What a person sees for an id nobody could resolve. */
export function unknownItem(id: string): string {
  return `unknown item #${id.slice(0, 8)}`;
}

/** "Alice Martin · BSPCE · 1,200 shares (BSPCE-2024-1)" */
export function grantName(g: { holder: string | null; equity_type: string; shares: number; grant_reference?: string | null }): string {
  return `${g.holder || "Unknown holder"} · ${g.equity_type} · ${g.shares.toLocaleString("en-US")} shares${g.grant_reference ? ` (${g.grant_reference})` : ""}`;
}

/** Replace every UUID in `text` by its name, or by "unknown item #...". */
export function humanizeIds(text: string, ...names: Record<string, string>[]): string {
  return text.replace(new RegExp(UUID_SOURCE, "gi"), (id) => {
    const key = id.toLowerCase();
    for (const n of names) {
      const hit = n[key] ?? n[id];
      if (hit) return hit;
    }
    return unknownItem(id);
  });
}
