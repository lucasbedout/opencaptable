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

describe("migrations that lift documents_immutable (QA #17)", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
  it("always re-enable the trigger and never delete", () => {
    for (const f of files) {
      const sql = readFileSync(join(DIR, f), "utf8").replace(/--.*$/gm, "");
      const off = (sql.match(/DISABLE TRIGGER documents_immutable/g) ?? []).length;
      const on = (sql.match(/ENABLE TRIGGER documents_immutable/g) ?? []).length;
      expect(on, f).toBe(off);
      if (off) expect(sql, f).not.toMatch(/DELETE\s+FROM\s+public\.documents/i);
    }
  });

  it("the import-source reclassification catches every importer format and import batch sources", () => {
    const sql = readFileSync(join(DIR, "20261208000300_reclassify_import_sources.sql"), "utf8").replace(/--.*$/gm, "");
    expect(sql).toContain("SET folder = 'import_source'");
    expect(sql).toContain("d.folder <> 'import_source'");
    expect(sql).toContain("d.note = 'Uploaded for a cap-table import'");
    expect(sql).toContain("d.title = left('Import: ' || d.file_name, 300)");
    expect(sql).toContain("p.batch_id IS NOT NULL");
    expect(sql).toContain("p.args ->> 'document_id' = d.id::text");
    expect(sql).toContain("p.company_id = d.company_id");
  });
});
