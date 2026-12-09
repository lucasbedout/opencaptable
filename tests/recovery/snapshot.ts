// What must survive a backup and restore, in one comparable object: operation numbers, every
// holder's balance just before and after each operation, totals and pools, the next number, the
// documents and their hashes (recorded and stored), and who reads what (RLS, as each persona).
import { createHash } from "node:crypto";
import { capTable, type LedgerData } from "@/lib/register/ledger";
import { loadLedger } from "@/lib/register/ledger.server";
import { PEOPLE, serviceClient, signIn } from "../isolation/helpers";

/** The drill company's own logins (fictional, created by the drill; the company does not require MFA). */
export interface DrillPeople {
  admin: string;
  holder: string;
}
import { db } from "../isolation/register-helpers";

type Balances = Record<string, number>; // "<account source id>|<class code>" -> quantity

function balances(data: LedgerData, cut: Parameters<typeof capTable>[1], acct: Map<string, string>, code: Map<string, string>): Balances {
  const out: Balances = {};
  for (const h of capTable(data, cut).holdings) out[`${acct.get(h.account_id)}|${code.get(h.security_class_id)}`] = h.quantity;
  return out;
}

export async function snapshot(company: string, people: DrillPeople) {
  const d = await db(company);
  const svc = serviceClient();
  const data = await loadLedger(d);
  // Register values are encrypted: read through the app's company-scoped client.
  const { data: accounts } = await d.from("shareholder_accounts").select("id, account_number, source_id, display_name, user_id").order("account_number");
  const { data: classes } = await d.from("security_classes").select("id, code");
  const acct = new Map((accounts ?? []).map((a) => [a.id, a.source_id ?? `#${a.account_number}`]));
  const code = new Map((classes ?? []).map((c) => [c.id, c.code]));
  const { data: ops } = await d
    .from("register_operations")
    .select("id, operation_number, kind, status, effective_date, source_id, corrects_operation_id")
    .eq("status", "posted")
    .order("operation_number");
  const final = capTable(data, { asOf: "9999-12-31" });

  // Documents: recorded hash and the hash of the bytes the bucket holds now.
  const { data: docs } = await d.from("documents").select("id, company_id, title, sha256, storage_path").order("id");
  const documents = [];
  for (const doc of docs ?? []) {
    // Stored encrypted: the hash is of the decrypted bytes.
    const { data: blob } = await d.storage.downloadForRow("equity-documents", doc);
    const stored = blob ? createHash("sha256").update(new Uint8Array(await blob.arrayBuffer())).digest("hex") : null;
    documents.push({ id: doc.id, title: doc.title, recorded: doc.sha256, stored });
  }
  const { data: evidence } = await svc.from("register_evidence").select("entity, entity_id, document_id, role, sha256_at_link").eq("company_id", company).is("removed_at", null).order("id");
  const { data: counter } = await svc.from("register_counters").select("*").eq("company_id", company);

  // Who reads what, through each persona's own session (RLS decides).
  const visible: Record<string, Record<string, number>> = {};
  for (const [who, email, mfa] of [["holder", people.holder, false], ["admin", people.admin, false], ["other company admin", PEOPLE.gaston.email, true]] as const) {
    const { client } = await signIn(email, { mfa });
    visible[who] = {};
    for (const t of ["shareholder_accounts", "register_operations", "register_lines", "register_evidence", "register_import_batches", "documents"]) {
      const { data: rows } = await client.from(t).select("id").eq("company_id", company);
      visible[who][t] = (rows ?? []).length;
    }
  }

  return {
    operations: (ops ?? []).map((o) => ({
      number: o.operation_number,
      kind: o.kind,
      effective_date: o.effective_date,
      source_id: o.source_id,
      before: balances(data, { before: o.id }, acct, code),
      after: balances(data, { after: o.id }, acct, code),
    })),
    totals: {
      issued: final.issued_shares,
      fully_diluted: final.fully_diluted,
      share_capital: final.share_capital,
      classes: Object.fromEntries(final.classes.map((c) => [c.code, c.quantity])),
      pools: final.pools.map((p) => ({ name: p.name, authorized: p.authorized, granted: p.granted, available: p.available })),
    },
    accounts: (accounts ?? []).map((a) => ({ number: a.account_number, source_id: a.source_id, linked: a.user_id !== null })),
    counters: counter ?? [],
    documents,
    evidence: evidence ?? [],
    visible,
  };
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>;
