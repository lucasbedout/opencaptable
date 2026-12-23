import "server-only";
// Loads the company overview for the home page. Whole-company figures are confidential: they are
// computed here, on the server, only for an admin with the second factor done (ctx.isAdmin), and
// reach the browser as props of that admin's page. Everyone else gets null and sees the dashboard
// as before.
import { getCompanyFacts } from "@/lib/company-facts.server";
import { todayUTC, toDateOnly } from "@/lib/calculations";
import type { CompanyContext } from "@/lib/tenant";
import type { TenantDb } from "@/lib/tenant-db";
import { loadLedger } from "./ledger.server";
import { companyOverview, type CompanyOverview, type GrantVesting, type OverviewAccount } from "./overview";
import { readAll } from "./read-all.server";

/** The terms in force per grant line (all, or the given lines): the row no other row replaces. */
export async function loadGrantVesting(db: TenantDb, lineIds?: string[]): Promise<GrantVesting[]> {
  const read = (ids?: string[]) =>
    readAll((a, b) => {
      const q = db.from("register_grant_vesting").select("id, line_id, vesting_start_date, cliff_months, total_months, vesting_end_date, replaces_id");
      return (ids ? q.in("line_id", ids) : q).order("id").range(a, b);
    });
  const rows: Awaited<ReturnType<typeof read>> = [];
  if (!lineIds) rows.push(...(await read()));
  else for (let i = 0; i < lineIds.length; i += 200) rows.push(...(await read(lineIds.slice(i, i + 200))));
  const replaced = new Set(rows.map((r) => r.replaces_id).filter(Boolean));
  return rows
    .filter((r) => !replaced.has(r.id))
    .map((r) => ({ line_id: r.line_id, vesting_start_date: r.vesting_start_date, cliff_months: Number(r.cliff_months), total_months: Number(r.total_months), vesting_end_date: r.vesting_end_date ?? null }));
}

export async function loadCompanyOverview(ctx: Pick<CompanyContext, "isAdmin" | "companyId" | "db">, now: Date = new Date()): Promise<CompanyOverview | null> {
  if (!ctx.isAdmin) return null;
  try {
    const db = ctx.db;
    const [ledger, accounts, vesting, facts] = await Promise.all([
      loadLedger(db),
      readAll((a, b) => db.from("shareholder_accounts").select("id, display_name, holder_group").order("id").range(a, b)),
      loadGrantVesting(db),
      getCompanyFacts(ctx.companyId, now),
    ]);
    // No register yet: the dashboard stays as it was.
    if (!ledger.operations.some((o) => o.status === "posted")) return null;
    return companyOverview({
      ledger,
      accounts: accounts as OverviewAccount[],
      rounds: facts.fundingRounds,
      vesting,
      today: toDateOnly(todayUTC(now)),
      valuation: facts.valuation,
    });
  } catch (e) {
    console.error("[overview] load failed:", e instanceof Error ? e.name : "error");
    return null;
  }
}
