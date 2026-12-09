import "server-only";
// The share register and employee grants (decision 2 of the encryption review).
//
// When a company keeps its register here (any posted operation), the register is the source of
// truth for pool size, pool usage and fully diluted shares (registerPoolFigures, used by the Company
// tab, lib/company-facts-pool.ts withRegister, and the agent tools). Grants (allocations) stay the
// employee-facing view. A register line may be linked to the grant it records (register_grant_links:
// optional, never created automatically from either side); grantRegisterWarnings lists, for the
// admin, grants with no register issuance and BSPCE / BSA issuances with no grant.
import { randomUUID } from "node:crypto";
import type { TenantDb } from "@/lib/tenant-db";
import type { RegisterPoolFigures } from "@/lib/company-facts-pool";
import { capTable } from "./ledger";
import { loadLedger, todayUTC } from "./ledger.server";
import { readAll } from "./read-all.server";
import { RegisterError, type Attribution } from "./setup.server";
import { dbErrorCode } from "./errors";

/** The register's pool and fully diluted figures today, or null when the company has no register. */
export async function registerPoolFigures(db: TenantDb, asOf = todayUTC()): Promise<RegisterPoolFigures | null> {
  // No readable register (none yet, or a database without the register tables): the entered facts apply.
  const { count, error } = await db.from("register_operations").select("id", { count: "exact", head: true }).eq("status", "posted");
  if (error || !count) return null;
  const t = capTable(await loadLedger(db), { asOf });
  const poolSize = t.pools.reduce((s, p) => s + p.authorized - p.lapsed, 0);
  const available = t.pools.reduce((s, p) => s + p.available, 0);
  return { date: asOf, poolSize, available, used: poolSize - available, fullyDiluted: t.fully_diluted, issuedShares: t.issued_shares };
}

export interface GrantLink {
  id: string;
  line_id: string;
  allocation_id: string;
  operation_id: string;
}

/** Active links, with each line's operation (back-references both ways). */
export async function grantLinks(db: TenantDb): Promise<GrantLink[]> {
  const links = await readAll((x, y) => db.from("register_grant_links").select("id, line_id, allocation_id").is("removed_at", null).order("id").range(x, y));
  const out: GrantLink[] = [];
  for (let i = 0; i < links.length; i += 200) {
    const ids = links.slice(i, i + 200).map((l) => l.line_id as string);
    const { data } = await db.from("register_lines").select("id, operation_id").in("id", ids);
    const op = new Map((data ?? []).map((l) => [l.id, l.operation_id]));
    for (const l of links.slice(i, i + 200)) out.push({ id: l.id, line_id: l.line_id, allocation_id: l.allocation_id, operation_id: op.get(l.line_id) ?? "" });
  }
  return out;
}

/** The register lines that record a grant. */
export async function registerLinesForGrant(db: TenantDb, allocationId: string) {
  return (await grantLinks(db)).filter((l) => l.allocation_id === allocationId);
}

/** The grant a register line records, if linked. */
export async function grantForRegisterLine(db: TenantDb, lineId: string) {
  return (await grantLinks(db)).find((l) => l.line_id === lineId) ?? null;
}

export async function linkGrant(db: TenantDb, lineId: string, allocationId: string, a: Attribution) {
  const [{ data: line }, { data: grant }] = await Promise.all([
    db.from("register_lines").select("id").eq("id", lineId).maybeSingle(),
    db.from("allocations").select("id").eq("id", allocationId).maybeSingle(),
  ]);
  if (!line) throw new RegisterError("register line not found", 404, "not_found");
  if (!grant) throw new RegisterError("grant not found", 404, "not_found");
  const { data, error } = await db
    .from("register_grant_links")
    .insert({ id: randomUUID(), line_id: lineId, allocation_id: allocationId, created_by: a.actor, changed_via: a.via, change_reason: a.reason ?? null })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") throw new RegisterError("this register line is already linked to a grant", 409, "duplicate");
    throw new RegisterError("could not link the grant", dbErrorCode(error).status, dbErrorCode(error).code);
  }
  return data;
}

export async function unlinkGrant(db: TenantDb, linkId: string, a: Attribution) {
  const { data, error } = await db
    .from("register_grant_links")
    .update({ removed_at: new Date().toISOString(), removed_by: a.actor, changed_via: a.via, change_reason: a.reason ?? "Unlinked" })
    .eq("id", linkId)
    .is("removed_at", null)
    .select("id");
  if (error) throw new RegisterError("could not remove the link", 500);
  if (!data?.length) throw new RegisterError("link not found", 404, "not_found");
}

export interface GrantRegisterWarnings {
  /** Active grants with no linked register issuance. */
  grantsWithoutIssuance: { allocation_id: string; equity_type: string; grant_date: string | null }[];
  /** Posted issuance lines of BSPCE / BSA / BSA AIR / option rights with no linked grant. */
  issuancesWithoutGrant: { line_id: string; operation_id: string; operation_number: number | null; class_code: string; quantity: number }[];
}

/** For the admin, once a register exists: what the two views do not tie together. Null without a register. */
export async function grantRegisterWarnings(db: TenantDb): Promise<GrantRegisterWarnings | null> {
  const { count, error } = await db.from("register_operations").select("id", { count: "exact", head: true }).eq("status", "posted");
  if (error || !count) return null;
  const ledger = await loadLedger(db);
  if (!ledger.operations.some((o) => o.status === "posted")) return null;
  const [links, grants] = await Promise.all([
    grantLinks(db),
    readAll((x, y) => db.from("allocations").select("id, equity_type, grant_date, cancelled_at").order("id").range(x, y)),
  ]);
  const linkedLines = new Set(links.map((l) => l.line_id));
  const linkedGrants = new Set(links.map((l) => l.allocation_id));
  const rightKinds = new Set(["bspce", "bsa", "bsa_air", "stock_option"]);
  const cls = new Map(ledger.classes.map((c) => [c.id, c]));
  const ops = new Map(ledger.operations.map((o) => [o.id, o]));
  const issuancesWithoutGrant: GrantRegisterWarnings["issuancesWithoutGrant"] = [];
  for (const l of ledger.lines) {
    const o = ops.get(l.operation_id);
    const c = cls.get(l.security_class_id);
    if (!o || o.status !== "posted" || o.kind !== "issuance" || !c || !rightKinds.has(c.kind) || l.quantity <= 0) continue;
    if (!l.id || linkedLines.has(l.id)) continue;
    issuancesWithoutGrant.push({ line_id: l.id, operation_id: o.id, operation_number: o.operation_number, class_code: c.code, quantity: l.quantity });
  }
  return {
    grantsWithoutIssuance: grants
      .filter((g) => !g.cancelled_at && !linkedGrants.has(g.id as string))
      .map((g) => ({ allocation_id: g.id as string, equity_type: g.equity_type as string, grant_date: (g.grant_date as string | null) ?? null })),
    issuancesWithoutGrant,
  };
}
