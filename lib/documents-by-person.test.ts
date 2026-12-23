// Fictional company and people only.
import { describe, expect, it } from "vitest";
import {
  buildDocumentsByPerson,
  type DocumentInput,
  type DocumentsByPersonInput,
  type PersonDocuments,
} from "./documents-by-person";

const doc = (id: string, folder: DocumentInput["folder"], created_at = "2025-01-10T10:00:00Z", extra: Partial<DocumentInput> = {}): DocumentInput => ({
  id,
  title: `Doc ${id}`,
  folder,
  created_at,
  superseded_at: null,
  archived_at: null,
  ...extra,
});
const link = (document_id: string, target: Partial<Record<"allocation_id" | "profile_id" | "company_fact_id" | "shareholder_account_id", string>>) => ({
  document_id,
  allocation_id: null,
  profile_id: null,
  company_fact_id: null,
  shareholder_account_id: null,
  ...target,
});

function base(): DocumentsByPersonInput {
  return {
    members: [
      { user_id: "u-chloe", email: "chloe@fictional.test", full_name: "Chloé Dubois", role: "holder" },
      { user_id: "u-alice", email: "alice@fictional.test", full_name: "Alice Martin", role: "owner" },
      { user_id: "u-daniel", email: "daniel@fictional.test", full_name: null, role: "holder" },
    ],
    accounts: [
      { id: "acc-14", account_number: 14, display_name: "Chloé Dubois", kind: "individual", user_id: "u-chloe", document_id: "d-id", archived_at: null },
      { id: "acc-6", account_number: 6, display_name: "Northwind Ventures", kind: "legal_entity", user_id: null, document_id: null, archived_at: null },
    ],
    allocations: [
      { id: "g-1", user_id: "u-chloe", equity_type: "BSPCE", grant_date: "2024-11-12", grant_reference: "BSPCE-2024-07", cancelled_at: null },
      { id: "g-2", user_id: "u-daniel", equity_type: "BSPCE", grant_date: "2023-04-03", grant_reference: null, cancelled_at: null },
    ],
    documents: [
      doc("d-terms", "grant_letters", "2024-11-12T09:00:00Z"),
      doc("d-board", "meetings", "2024-11-12T10:00:00Z"),
      doc("d-sub", "register", "2024-11-14T10:00:00Z"),
      doc("d-id", "other", "2026-02-02T10:00:00Z"),
      doc("d-nw", "fundraising", "2025-01-20T10:00:00Z"),
      doc("d-op52", "fundraising", "2025-01-20T11:00:00Z"),
      doc("d-statuts", "bylaws", "2022-02-02T10:00:00Z"),
      doc("d-old", "grant_letters", "2023-01-01T10:00:00Z", { superseded_at: "2024-01-01T00:00:00Z" }),
      doc("d-arch", "other", "2023-01-01T10:00:00Z", { archived_at: "2024-01-01T00:00:00Z" }),
      doc("d-import", "import_source"),
    ],
    links: [
      link("d-terms", { allocation_id: "g-1" }),
      link("d-sub", { shareholder_account_id: "acc-14" }),
      link("d-old", { allocation_id: "g-2" }),
      link("d-arch", { profile_id: "u-daniel" }),
      link("d-import", { allocation_id: "g-1" }),
      { ...link("d-statuts", { profile_id: "u-alice" }), removed_at: "2025-01-01T00:00:00Z" },
    ],
    evidence: [
      { entity: "account", entity_id: "acc-6", document_id: "d-nw" },
      { entity: "operation", entity_id: "op-52", document_id: "d-op52" },
    ],
    operations: [
      { id: "op-41", operation_number: 41, status: "posted", evidence_document_id: "d-board" },
      { id: "op-52", operation_number: 52, status: "posted", evidence_document_id: null },
    ],
    lines: [
      { id: "l-1", operation_id: "op-41", account_id: "acc-14", quantity: 500, pool_effect: "grant", reverses_line_id: null },
      { id: "l-2", operation_id: "op-52", account_id: "acc-6", quantity: 3000, pool_effect: null, reverses_line_id: null },
    ],
  };
}

const person = (out: { people: PersonDocuments[] }, name: string) => {
  const p = out.people.find((x) => x.name === name);
  if (!p) throw new Error(`no ${name}`);
  return p;
};
const titles = (p: PersonDocuments) => p.groups.flatMap((g) => g.rows.map((r) => r.documentId));

describe("buildDocumentsByPerson", () => {
  it("merges a member and the account that points to their login into one person", () => {
    const out = buildDocumentsByPerson(base());
    expect(out.people.filter((p) => p.name === "Chloé Dubois")).toHaveLength(1);
    const chloe = person(out, "Chloé Dubois");
    expect(chloe.key).toBe("m:u-chloe");
    expect(new Set(titles(chloe))).toEqual(new Set(["d-terms", "d-board", "d-sub", "d-id"]));
    expect(chloe.count).toBe(4);
  });

  it("files the signed document of a grant under that grant's holder only", () => {
    const input = base();
    input.documents.push(doc("d-letter", "grant_letters"));
    input.lines.push({ id: "l-3", operation_id: "op-41", account_id: "acc-6", quantity: 100, pool_effect: "grant", reverses_line_id: null });
    input.evidence.push({ entity: "grant", entity_id: "l-1", document_id: "d-letter" });
    const out = buildDocumentsByPerson(input);
    expect(titles(person(out, "Chloé Dubois"))).toContain("d-letter");
    expect(titles(person(out, "Northwind Ventures"))).not.toContain("d-letter");
  });

  it("keeps an account without a login and a member without an account as their own people", () => {
    const out = buildDocumentsByPerson(base());
    expect(person(out, "Northwind Ventures").key).toBe("a:acc-6");
    // No full name: the email stands in.
    expect(person(out, "daniel@fictional.test").key).toBe("m:u-daniel");
    expect(out.people.map((p) => p.name)).toEqual(["Alice Martin", "Chloé Dubois", "daniel@fictional.test", "Northwind Ventures"]);
  });

  it("labels each document with what links it to the person", () => {
    const chloe = person(buildDocumentsByPerson(base()), "Chloé Dubois");
    const chips = Object.fromEntries(chloe.groups.flatMap((g) => g.rows.map((r) => [r.documentId, r.chips])));
    expect(chips["d-terms"]).toEqual(["Grant BSPCE-2024-07"]);
    expect(chips["d-board"]).toEqual(["Operation 41"]);
    expect(chips["d-sub"]).toEqual(["Account 14"]);
    expect(chips["d-id"]).toEqual(["Account 14"]);
  });

  it("reaches operation evidence through the accounts with a line on it, and account evidence", () => {
    const nw = person(buildDocumentsByPerson(base()), "Northwind Ventures");
    const rows = nw.groups.flatMap((g) => g.rows);
    expect(rows.map((r) => [r.documentId, r.chips])).toEqual([
      ["d-op52", ["Operation 52"]],
      ["d-nw", ["Account 6"]],
    ]);
    expect(nw.tags).toEqual(["Legal entity"]);
  });

  it("groups by folder in the store's folder order, newest first", () => {
    const chloe = person(buildDocumentsByPerson(base()), "Chloé Dubois");
    expect(chloe.groups.map((g) => g.label)).toEqual(["Board & shareholder meetings", "Grant letters", "Share register", "Other"]);
  });

  it("leaves out superseded, archived and import files, and removed links", () => {
    const out = buildDocumentsByPerson(base());
    const all = [...out.people, out.unlinked].flatMap(titles);
    for (const id of ["d-old", "d-arch", "d-import"]) expect(all).not.toContain(id);
    expect(titles(person(out, "Alice Martin"))).toEqual([]);
  });

  it("lists documents nobody is linked to as unlinked", () => {
    const out = buildDocumentsByPerson(base());
    expect(titles(out.unlinked)).toEqual(["d-statuts"]);
    expect(out.unlinked.count).toBe(1);
    expect(out.unlinked.groups[0].label).toBe("Bylaws");
  });

  it("puts a missing grant letter first when a person has a grant and no grant letter", () => {
    const out = buildDocumentsByPerson(base());
    // Daniel has a grant; his only grant letter is superseded.
    const daniel = person(out, "daniel@fictional.test");
    expect(daniel.groups[0]).toEqual({
      label: "Missing",
      missing: true,
      rows: [{ documentId: null, title: "Grant letter", date: null, chips: ["Grant BSPCE 2023-04-03"] }],
    });
    expect(daniel.count).toBe(0);
    // Chloé has a grant letter: nothing missing.
    expect(person(out, "Chloé Dubois").groups.some((g) => g.missing)).toBe(false);
    // Alice and Northwind have no grant.
    expect(person(out, "Alice Martin").groups).toEqual([]);
    expect(person(out, "Northwind Ventures").groups.some((g) => g.missing)).toBe(false);
  });

  it("counts a register grant from a pool, unless a correction reversed it or the exercise was withdrawn", () => {
    const input = base();
    input.lines.push(
      { id: "l-g", operation_id: "op-60", account_id: "acc-6", quantity: 10, pool_effect: "grant", reverses_line_id: null },
      { id: "l-g2", operation_id: "op-61", account_id: "acc-6", quantity: 5, pool_effect: "grant", reverses_line_id: null },
      { id: "l-r", operation_id: "op-62", account_id: "acc-6", quantity: -5, pool_effect: "grant", reverses_line_id: "l-g2" },
      { id: "l-w", operation_id: "op-63", account_id: "acc-6", quantity: 5, pool_effect: "grant", reverses_line_id: null }
    );
    input.operations.push(
      { id: "op-60", operation_number: 60, status: "posted", evidence_document_id: null },
      { id: "op-61", operation_number: 61, status: "posted", evidence_document_id: null },
      { id: "op-62", operation_number: 62, status: "posted", evidence_document_id: null },
      { id: "op-63", operation_number: null, status: "withdrawn", evidence_document_id: null }
    );
    const nw = person(buildDocumentsByPerson(input), "Northwind Ventures");
    expect(nw.groups[0].missing).toBe(true);
    expect(nw.groups[0].rows.map((r) => r.chips[0])).toEqual(["Operation 60"]);
  });

  it("ignores cancelled grants for the missing rule", () => {
    const input = base();
    input.allocations[1].cancelled_at = "2024-01-01T00:00:00Z";
    expect(person(buildDocumentsByPerson(input), "daniel@fictional.test").groups).toEqual([]);
  });

  it("tags only what the data has: holder group, role, legal entity, archived account", () => {
    const input = base();
    input.accounts[1].archived_at = "2025-06-01T00:00:00Z";
    input.accounts[1].holder_group = "investor";
    const out = buildDocumentsByPerson(input);
    expect(person(out, "Alice Martin").tags).toEqual(["Owner"]);
    expect(person(out, "Chloé Dubois").tags).toEqual([]);
    expect(person(out, "Northwind Ventures").tags).toEqual(["Investor", "Legal entity", "Archived account"]);
  });

  it("merges the chips of a document reached several ways, once each", () => {
    const input = base();
    input.links.push(link("d-sub", { allocation_id: "g-1" }), link("d-sub", { shareholder_account_id: "acc-14" }));
    const chloe = person(buildDocumentsByPerson(input), "Chloé Dubois");
    const row = chloe.groups.flatMap((g) => g.rows).find((r) => r.documentId === "d-sub");
    expect(row?.chips).toEqual(["Account 14", "Grant BSPCE-2024-07"]);
    expect(chloe.count).toBe(4);
  });

  it("matches search without accents or case", () => {
    const chloe = person(buildDocumentsByPerson(base()), "Chloé Dubois");
    expect(chloe.search).toContain("chloe dubois");
    expect(chloe.search).toContain("chloe@fictional.test");
  });
});
