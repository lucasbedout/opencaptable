// Search of the help center, in the browser. Pure functions, tested in help-search.test.ts.
import type { SearchDoc } from "./help.server";

/** Lower case, no accents: "Préférence" matches "preference". */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const words = (q: string) => fold(q).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
export const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type Hit = { doc: SearchDoc; score: number };

/** Every word must start a word somewhere in the article. Title counts most, then headings, then summary, then text. */
export function searchHelp(docs: SearchDoc[], query: string): Hit[] {
  const terms = words(query);
  if (!terms.length) return [];
  const res = terms.map((t) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(t)}`, "u"));
  const hits: Hit[] = [];
  for (const doc of docs) {
    const fields = [fold(doc.title), fold(doc.headings.join(" ")), fold(doc.description), fold(doc.text)];
    let score = 0;
    let all = true;
    for (const re of res) {
      const s = (re.test(fields[0]) ? 10 : 0) + (re.test(fields[1]) ? 5 : 0) + (re.test(fields[2]) ? 3 : 0) + (re.test(fields[3]) ? 1 : 0);
      if (!s) {
        all = false;
        break;
      }
      score += s;
    }
    if (all) hits.push({ doc, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 12);
}

