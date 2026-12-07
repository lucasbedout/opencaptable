// The last migration that defines can_read_document must keep every holder restriction added so far.
// Two migrations replaced it on the same day; a later one silently dropping an earlier rule would
// reopen a document leak.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(process.cwd(), "supabase", "migrations");

function lastDefinition(fn: string): string {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
  let last = "";
  for (const f of files) {
    const sql = readFileSync(join(DIR, f), "utf8");
    const i = sql.indexOf(`FUNCTION public.${fn}(`);
    if (i >= 0) last = sql.slice(i, sql.indexOf("$$;", i));
  }
  return last;
}

describe("can_read_document (latest migration)", () => {
  const def = lastDefinition("can_read_document");
  it("hides import files from holders", () => expect(def).toContain("d.folder <> 'import_source'"));
  it("hides archived documents from holders", () => expect(def).toContain("d.archived_at IS NULL"));
  it("only reads links that were not removed", () => expect(def).toContain("l.removed_at IS NULL"));
  it("keeps the company match on links", () => expect(def).toContain("l.company_id = d.company_id"));
});
