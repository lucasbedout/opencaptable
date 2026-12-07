import "server-only";
import type { TenantDb } from "@/lib/tenant-db";
import { formatDateOnly } from "@/lib/date-only";
import { grantName, isUuid } from "@/lib/id-labels";

const FACT_NAMES: Record<string, string> = {
  share_price: "Price per share",
  fmv_per_share: "Fair market value per share",
  valuation: "Valuation",
  fully_diluted_shares: "Fully diluted shares",
  esop_pool_shares: "Employee pool",
  default_vesting: "Default vesting",
  strike_tiers: "Strike tiers",
  funding_rounds: "Funding rounds",
  projection_scenarios: "Projection scenarios",
};

/**
 * Names for arbitrary ids found in stored text, looked up through the company-scoped client only:
 * a holder, a grant ("holder · type · shares"), a document title, a company fact, a draft or an
 * import batch of THIS company. Ids of another company match nothing and stay unresolved.
 */
export async function resolveIdNames(db: TenantDb, rawIds: string[], locale = "en-US"): Promise<Record<string, string>> {
  const ids = [...new Set(rawIds.map((i) => i.toLowerCase()).filter(isUuid))].slice(0, 300);
  if (ids.length === 0) return {};
  const [members, grants, docs, facts, changes, batches] = await Promise.all([
    db.from("company_members").select("user_id, email, full_name"),
    db.from("allocations").select("id, user_id, shares, equity_type, grant_reference").in("id", ids),
    db.from("documents").select("id, title").in("id", ids),
    db.from("company_facts").select("id, key, effective_date").in("id", ids),
    db.from("pending_changes").select("id, summary").in("id", ids),
    db.from("pending_changes").select("batch_id, created_at").in("batch_id", ids),
  ]);
  const people = new Map(
    ((members.data ?? []) as { user_id: string; email: string; full_name: string | null }[]).map((m) => [m.user_id, m.full_name || m.email])
  );
  const out: Record<string, string> = {};
  for (const id of ids) if (people.has(id)) out[id] = people.get(id)!;
  for (const g of (grants.data ?? []) as { id: string; user_id: string; shares: number; equity_type: string; grant_reference: string | null }[])
    out[g.id] = grantName({ holder: people.get(g.user_id) ?? null, equity_type: g.equity_type, shares: g.shares, grant_reference: g.grant_reference });
  for (const d of (docs.data ?? []) as { id: string; title: string }[]) out[d.id] = `"${d.title}"`;
  for (const f of (facts.data ?? []) as { id: string; key: string; effective_date: string }[])
    out[f.id] = `${FACT_NAMES[f.key] ?? f.key}, effective ${formatDateOnly(f.effective_date, locale)}`;
  for (const c of (changes.data ?? []) as { id: string; summary: string }[]) out[c.id] = `draft "${c.summary}"`;
  const batchRows = (batches.data ?? []) as { batch_id: string | null; created_at: string }[];
  for (const id of ids) {
    const rows = batchRows.filter((b) => b.batch_id === id);
    if (rows.length && !out[id]) {
      const first = rows.map((r) => r.created_at).sort()[0];
      out[id] = `import of ${formatDateOnly(first.slice(0, 10), locale)} (${rows.length} draft${rows.length === 1 ? "" : "s"})`;
    }
  }
  return out;
}
