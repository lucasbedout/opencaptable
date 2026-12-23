// Documents organised by person, for the admin documents page. Pure: plain rows in, the list the
// page renders out. No database, no figures. Loaded by lib/documents-by-person.server.ts.
//
// A person is a company member and/or a register shareholder account. An account whose user_id is
// a member is the same person as that member; an account without a login and a member without an
// account each stand alone. A person's documents are the union of:
//   - documents linked to their profile (document_links.profile_id);
//   - documents linked to their grants (document_links.allocation_id);
//   - documents linked to their account (document_links.shareholder_account_id), the account's own
//     document_id, and register_evidence rows on the account;
//   - evidence of register operations with a line on their account
//     (register_operations.evidence_document_id and register_evidence rows on the operation);
//   - the signed document of a grant on their account (register_evidence rows on the grant line).
// Superseded, archived and import_source documents are left out.
import type { DocumentFolder, MemberRole } from "@/lib/database.types";
import { DOCUMENT_FOLDERS, FOLDER_LABELS } from "@/lib/documents";

export interface MemberInput {
  user_id: string;
  email: string;
  full_name: string | null;
  role: MemberRole;
}
export interface AccountInput {
  id: string;
  account_number: number;
  display_name: string;
  kind: "individual" | "legal_entity" | string;
  user_id: string | null;
  document_id: string | null;
  archived_at: string | null;
  /** founder | investor | employee | other, when recorded on the account. */
  holder_group?: string | null;
}
export interface AllocationInput {
  id: string;
  user_id: string;
  equity_type: string;
  grant_date: string;
  grant_reference: string | null;
  cancelled_at: string | null;
}
export interface DocumentInput {
  id: string;
  title: string;
  folder: DocumentFolder;
  created_at: string;
  superseded_at: string | null;
  archived_at: string | null;
}
export interface LinkInput {
  document_id: string;
  allocation_id: string | null;
  profile_id: string | null;
  company_fact_id: string | null;
  shareholder_account_id: string | null;
  removed_at?: string | null;
}
export interface EvidenceInput {
  entity: string;
  entity_id: string;
  document_id: string;
  removed_at?: string | null;
}
export interface OperationInput {
  id: string;
  operation_number: number | null;
  status: string;
  evidence_document_id: string | null;
}
export interface LineInput {
  id: string;
  operation_id: string;
  account_id: string;
  quantity: number;
  pool_effect: string | null;
  reverses_line_id: string | null;
}

export interface DocumentsByPersonInput {
  members: MemberInput[];
  accounts: AccountInput[];
  allocations: AllocationInput[];
  documents: DocumentInput[];
  links: LinkInput[];
  evidence: EvidenceInput[];
  operations: OperationInput[];
  lines: LineInput[];
}

export interface PersonDocumentRow {
  /** null for a missing document. */
  documentId: string | null;
  title: string;
  /** Upload instant (ISO), null for a missing document. */
  date: string | null;
  /** What the document is linked to, for this person: "Account 14", "Grant BSPCE-2024-07", "Operation 41". */
  chips: string[];
}
export interface PersonDocumentGroup {
  label: string;
  missing: boolean;
  rows: PersonDocumentRow[];
}
export interface PersonDocuments {
  key: string;
  name: string;
  /** Lower-cased, accent-free text the search matches (name, email). */
  search: string;
  tags: string[];
  /** Documents on file (missing rows not counted). */
  count: number;
  groups: PersonDocumentGroup[];
}
export interface DocumentsByPerson {
  people: PersonDocuments[];
  unlinked: PersonDocuments;
}

export const UNLINKED_KEY = "unlinked";
export const MISSING_LABEL = "Missing";
export const GRANT_LETTER_LABEL = "Grant letter";

/** Lower case without accents, for search. */
export function searchText(v: string): string {
  return v.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

export function grantChip(a: Pick<AllocationInput, "grant_reference" | "equity_type" | "grant_date">): string {
  return a.grant_reference ? `Grant ${a.grant_reference}` : `Grant ${a.equity_type} ${a.grant_date}`;
}
export function accountChip(a: Pick<AccountInput, "account_number">): string {
  return `Account ${a.account_number}`;
}
export function operationChip(o: Pick<OperationInput, "operation_number">): string {
  return o.operation_number != null ? `Operation ${o.operation_number}` : "Pending operation";
}

interface Person {
  key: string;
  member: MemberInput | null;
  accounts: AccountInput[];
  /** document id -> chips, in insertion order. */
  docs: Map<string, Set<string>>;
  /** Grants that call for a grant letter: chips. */
  grants: string[];
}

export function buildDocumentsByPerson(input: DocumentsByPersonInput): DocumentsByPerson {
  const docs = new Map<string, DocumentInput>();
  for (const d of input.documents) {
    if (d.superseded_at || d.archived_at || d.folder === "import_source") continue;
    docs.set(d.id, d);
  }

  // People: members first, then accounts (attached to their member, or standing alone).
  const people = new Map<string, Person>();
  const byUser = new Map<string, Person>();
  for (const m of input.members) {
    const p: Person = { key: `m:${m.user_id}`, member: m, accounts: [], docs: new Map(), grants: [] };
    people.set(p.key, p);
    byUser.set(m.user_id, p);
  }
  const byAccount = new Map<string, Person>();
  const accounts = new Map<string, AccountInput>();
  for (const a of input.accounts) {
    accounts.set(a.id, a);
    let p = a.user_id ? byUser.get(a.user_id) : undefined;
    if (!p) {
      p = { key: `a:${a.id}`, member: null, accounts: [], docs: new Map(), grants: [] };
      people.set(p.key, p);
    }
    p.accounts.push(a);
    byAccount.set(a.id, p);
  }

  const reached = new Set<string>();
  const add = (p: Person | undefined, documentId: string | null, chip: string | null) => {
    if (!p || !documentId || !docs.has(documentId)) return;
    reached.add(documentId);
    let chips = p.docs.get(documentId);
    if (!chips) p.docs.set(documentId, (chips = new Set()));
    if (chip) chips.add(chip);
  };

  const allocations = new Map(input.allocations.map((a) => [a.id, a]));
  for (const a of input.allocations) {
    if (!a.cancelled_at) byUser.get(a.user_id)?.grants.push(grantChip(a));
  }

  // Register: operations that count (withdrawn exercises never happened), their lines per account.
  const operations = new Map(input.operations.filter((o) => o.status !== "withdrawn").map((o) => [o.id, o]));
  const reversed = new Set(input.lines.map((l) => l.reverses_line_id).filter((id): id is string => !!id));
  const accountsOfOperation = new Map<string, Set<string>>();
  const grantLines = new Map(input.lines.filter((l) => l.pool_effect === "grant").map((l) => [l.id, l]));
  for (const l of input.lines) {
    const op = operations.get(l.operation_id);
    if (!op) continue;
    let s = accountsOfOperation.get(l.operation_id);
    if (!s) accountsOfOperation.set(l.operation_id, (s = new Set()));
    s.add(l.account_id);
    // A grant from a pool, unless a correction reversed it.
    if (l.pool_effect === "grant" && l.quantity > 0 && !reversed.has(l.id)) {
      const p = byAccount.get(l.account_id);
      const chip = operationChip(op);
      if (p && !p.grants.includes(chip)) p.grants.push(chip);
    }
  }

  for (const l of input.links) {
    if (l.removed_at) continue;
    if (l.profile_id) add(byUser.get(l.profile_id), l.document_id, "Profile");
    else if (l.allocation_id) {
      const a = allocations.get(l.allocation_id);
      if (a) add(byUser.get(a.user_id), l.document_id, grantChip(a));
    } else if (l.shareholder_account_id) {
      const a = accounts.get(l.shareholder_account_id);
      if (a) add(byAccount.get(a.id), l.document_id, accountChip(a));
    }
  }
  for (const a of input.accounts) add(byAccount.get(a.id), a.document_id, accountChip(a));

  const operationDocs = (opId: string, documentId: string) => {
    const op = operations.get(opId);
    if (!op) return;
    for (const accountId of accountsOfOperation.get(opId) ?? []) add(byAccount.get(accountId), documentId, operationChip(op));
  };
  for (const op of operations.values()) if (op.evidence_document_id) operationDocs(op.id, op.evidence_document_id);
  for (const e of input.evidence) {
    if (e.removed_at) continue;
    if (e.entity === "account") {
      const a = accounts.get(e.entity_id);
      if (a) add(byAccount.get(a.id), e.document_id, accountChip(a));
    } else if (e.entity === "operation") operationDocs(e.entity_id, e.document_id);
    else if (e.entity === "grant") {
      // A signed grant document belongs to that grant's holder only, not to everyone in the operation.
      const line = grantLines.get(e.entity_id);
      const op = line && operations.get(line.operation_id);
      if (line && op) add(byAccount.get(line.account_id), e.document_id, operationChip(op));
    }
  }

  const out: PersonDocuments[] = [...people.values()].map((p) => {
    const rows = [...p.docs.entries()].map(([id, chips]) => ({ doc: docs.get(id)!, chips: [...chips] }));
    const groups = groupRows(rows);
    const hasGrantLetter = rows.some((r) => r.doc.folder === "grant_letters");
    if (p.grants.length && !hasGrantLetter) {
      groups.unshift({
        label: MISSING_LABEL,
        missing: true,
        rows: p.grants.map((chip) => ({ documentId: null, title: GRANT_LETTER_LABEL, date: null, chips: [chip] })),
      });
    }
    const name = p.member?.full_name?.trim() || p.accounts[0]?.display_name || p.member?.email || "?";
    return {
      key: p.key,
      name,
      search: searchText([name, p.member?.email ?? "", ...p.accounts.map((a) => a.display_name)].join(" ")),
      tags: tagsFor(p),
      count: rows.length,
      groups,
    };
  });
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.key.localeCompare(b.key));

  const unlinkedRows = [...docs.values()].filter((d) => !reached.has(d.id)).map((doc) => ({ doc, chips: [] as string[] }));
  return {
    people: out,
    unlinked: {
      key: UNLINKED_KEY,
      name: "Unlinked documents",
      search: "",
      tags: [],
      count: unlinkedRows.length,
      groups: groupRows(unlinkedRows),
    },
  };
}

const GROUP_TAGS: Record<string, string> = { founder: "Founder", investor: "Investor", employee: "Employee" };

function tagsFor(p: Person): string[] {
  const tags: string[] = [];
  for (const a of p.accounts) {
    const tag = a.holder_group ? GROUP_TAGS[a.holder_group] : undefined;
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  if (p.member?.role === "owner") tags.push("Owner");
  else if (p.member?.role === "admin") tags.push("Admin");
  if (p.accounts.some((a) => a.kind === "legal_entity")) tags.push("Legal entity");
  if (p.accounts.length && p.accounts.every((a) => a.archived_at)) tags.push("Archived account");
  return tags;
}

/** One group per folder, in the store's folder order; newest first inside a group. */
function groupRows(rows: { doc: DocumentInput; chips: string[] }[]): PersonDocumentGroup[] {
  return DOCUMENT_FOLDERS.flatMap((folder) => {
    const inFolder = rows
      .filter((r) => r.doc.folder === folder)
      .sort((a, b) => b.doc.created_at.localeCompare(a.doc.created_at) || a.doc.title.localeCompare(b.doc.title));
    if (!inFolder.length) return [];
    return [
      {
        label: FOLDER_LABELS[folder],
        missing: false,
        rows: inFolder.map((r) => ({ documentId: r.doc.id, title: r.doc.title, date: r.doc.created_at, chips: r.chips })),
      },
    ];
  });
}
