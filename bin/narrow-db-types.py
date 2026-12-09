import re, sys
src, dst = sys.argv[1], sys.argv[2]
NARROW = {
  "agent_tokens": {"mode": '"approval" | "live"'},
  "allocations": {"equity_type": '"BSPCE" | "BSA" | "SO"', "status": '"signed" | "promised"'},
  "documents": {"folder": "DocumentFolder"},
  "pending_changes": {"status": '"pending" | "applied" | "rejected" | "expired" | "failed"'},
  "profiles": {"role": '"user" | "admin"'},
  "company_members": {"role": "MemberRole"},
  "companies": {"plan": '"free" | "self_host"'},
  "company_secrets": {"provider": "LlmProvider"},
  "shareholder_accounts": {"kind": '"individual" | "legal_entity"'},
  "security_classes": {"kind": "InstrumentKind", "category": '"share" | "right"'},
  "register_operations": {"kind": '"issuance" | "transfer" | "conversion" | "split" | "exercise" | "cancellation" | "correction"', "status": '"pending" | "posted" | "withdrawn"', "rounding": '"down" | "up" | "nearest"'},
  "register_lines": {"pool_effect": '"grant" | "return" | "forfeit" | "exercise"'},
  "register_import_batches": {"status": '"staged" | "published" | "abandoned"'},
  "register_import_rows": {"role": '"accounts" | "classes" | "pools" | "movements" | "cap_table"'},
}
out=[]; table=None; block=None
for line in open(src):
    m = re.match(r"^      (\w+): \{$", line)
    if m: table = m.group(1)
    if table in NARROW:
        for col, t in NARROW[table].items():
            line = re.sub(rf"^(\s+{col}\??: )string( \| null)?$", lambda mm: mm.group(1)+t+(mm.group(2) or ""), line.rstrip("\n")) + "\n"
    m2 = re.match(r"^        (Row|Insert|Update): \{$", line)
    if m2: block = m2.group(1)
    if block == "Insert" and re.match(r"^\s+company_id: string$", line.rstrip("\n")):
        # tenantDb() sets company_id on every insert; the column stays NOT NULL in the database.
        line = line.replace("company_id: string", "company_id?: string")
    out.append(line)
header = '''// Generated with `supabase gen types typescript --local` from the migrations in supabase/migrations,
// then narrowed: text columns with a CHECK constraint get their literal union. Regenerate after a
// schema change and re-apply the narrowing (see docs/runbook.md "Regenerate types").

export type DocumentFolder = "bylaws" | "meetings" | "plans" | "grant_letters" | "register" | "fundraising" | "other";
export type MemberRole = "owner" | "admin" | "holder";
export type LlmProvider = "anthropic" | "openai" | "gateway";

'''
footer = '''
export type Profile = Database["public"]["Tables"]["profiles"]["Row"];
export type ProfileInsert = Database["public"]["Tables"]["profiles"]["Insert"];
export type ProfileUpdate = Database["public"]["Tables"]["profiles"]["Update"];

export type DbCompany = Database["public"]["Tables"]["companies"]["Row"];
export type DbMember = Database["public"]["Tables"]["company_members"]["Row"];

export type DbAllocation = Database["public"]["Tables"]["allocations"]["Row"];
export type DbAllocationInsert = Database["public"]["Tables"]["allocations"]["Insert"];
export type DbAllocationUpdate = Database["public"]["Tables"]["allocations"]["Update"];

export type DbCompanyFact = Database["public"]["Tables"]["company_facts"]["Row"];
export type DbAuditLog = Database["public"]["Tables"]["equity_audit_log"]["Row"];
export type DbDocument = Database["public"]["Tables"]["documents"]["Row"];
export type DbDocumentLink = Database["public"]["Tables"]["document_links"]["Row"];
export type DbPendingChange = Database["public"]["Tables"]["pending_changes"]["Row"];
'''
open(dst, "w").write(header + "".join(out) + footer)
