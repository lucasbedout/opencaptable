// Cap table exports (CSV and JSON rows). Pure: no I/O, no company figure. The per-grant figures
// come from grantPosition (lib/allocations.ts), the same function behind the admin grants table
// and the pool usage, so an export never disagrees with the screen.
//
// CSV format: UTF-8 with a byte order mark (Excel opens it with the right accents), comma
// separated, CRLF line ends, RFC 4180 quoting. A text cell that a spreadsheet would read as a
// formula (starts with = + - @ tab or carriage return) gets a leading single quote.
import type { CompanyFacts } from "@/lib/company-facts";
import type { DbAllocation, DbMember } from "@/lib/database.types";
import { grantPosition, holderDeparture } from "@/lib/allocations";
import { todayUTC, toDateOnly } from "@/lib/calculations";

export type ExportKind = "cap_table" | "holders";
export type ExportFormat = "csv" | "json";

export type Cell = string | number | null | undefined;

export const BOM = "﻿";
const FORMULA_START = /^[=+\-@\t\r]/;

/** One CSV cell: formula-safe, then quoted when needed (RFC 4180). */
export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return "";
  let s = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : String(value);
  // Only text is guarded: a negative number is a number, not a formula.
  if (typeof value === "string" && FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A whole CSV document: BOM, header line, one line per row, CRLF after every line. */
export function toCsv(header: readonly string[], rows: readonly (readonly Cell[])[]): string {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(","));
  return BOM + lines.join("\r\n") + "\r\n";
}

/** "<short-name>-cap-table-YYYY-MM-DD.csv". The short name is reduced to [a-z0-9-]. */
export function exportFilename(shortName: string | null | undefined, kind: ExportKind, date: string, ext = "csv"): string {
  const slug = (shortName ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const what = kind === "cap_table" ? "cap-table" : "holders";
  return `${slug ? `${slug}-` : ""}${what}-${date}.${ext}`;
}

export type ExportMember = Pick<DbMember, "user_id" | "email" | "full_name"> & Partial<Pick<DbMember, "role">>;

// ---------------------------------------------------------------------------
// One row per active grant
// ---------------------------------------------------------------------------

export interface CapTableRow {
  holder_name: string;
  email: string;
  type: DbAllocation["equity_type"];
  grant_reference: string;
  shares: number;
  grant_date: string;
  vesting_start: string;
  /** As recorded on the grant. Null when the grant records none (no schedule is invented here). */
  cliff_months: number | null;
  vesting_months: number | null;
  yearly_pct: string;
  strike_price: number;
  /** BSA subscription price. Null for other types unless one was recorded. */
  subscription_price: number | null;
  vested_today: number | null;
  /** "recorded" or "not recorded": an empty Vested today means the schedule is unknown, not zero. */
  vesting: "recorded" | "not recorded";
  exercised: number;
  forfeited_or_lapsed: number;
  remaining: number;
  status: DbAllocation["status"];
  departure_date: string;
}

export const CAP_TABLE_COLUMNS: readonly [keyof CapTableRow, string][] = [
  ["holder_name", "Holder name"],
  ["email", "Email"],
  ["type", "Type"],
  ["grant_reference", "Grant reference"],
  ["shares", "Shares"],
  ["grant_date", "Grant date"],
  ["vesting_start", "Vesting start"],
  ["cliff_months", "Cliff months"],
  ["vesting_months", "Vesting months"],
  ["yearly_pct", "Yearly %"],
  ["strike_price", "Strike price"],
  ["subscription_price", "Subscription price (BSA)"],
  ["vested_today", "Vested today"],
  ["vesting", "Vesting"],
  ["exercised", "Exercised"],
  ["forfeited_or_lapsed", "Forfeited or lapsed"],
  ["remaining", "Remaining"],
  ["status", "Status"],
  ["departure_date", "Departure date"],
];

/** Active (not cancelled) grants, sorted by holder then grant date. */
export function capTableRows(
  grants: DbAllocation[],
  members: ExportMember[],
  facts: CompanyFacts,
  now: Date = todayUTC()
): CapTableRow[] {
  const people = new Map(members.map((m) => [m.user_id, m]));
  return grants
    .filter((g) => !g.cancelled_at)
    .map((g) => {
      const who = people.get(g.user_id);
      const p = grantPosition(g, facts, now);
      const subscription = Number(g.subscription_price ?? 0);
      return {
        holder_name: who?.full_name ?? "",
        email: who?.email ?? "",
        type: g.equity_type,
        grant_reference: g.grant_reference ?? "",
        shares: g.shares,
        grant_date: g.grant_date,
        vesting_start: g.vesting_start_date ?? g.grant_date,
        cliff_months: g.cliff_months,
        vesting_months: g.vesting_months,
        yearly_pct: g.vesting_yearly_pct ? g.vesting_yearly_pct.map(Number).join("/") : "",
        strike_price: Number(g.strike_price),
        subscription_price: g.equity_type === "BSA" || subscription > 0 ? subscription : null,
        vested_today: p.vested,
        vesting: (p.vested === null ? "not recorded" : "recorded") as CapTableRow["vesting"],
        exercised: p.exercised,
        forfeited_or_lapsed: p.forfeited + p.lapsed,
        remaining: p.remaining,
        status: g.status,
        departure_date: g.termination_date ?? "",
      };
    })
    .sort(
      (a, b) =>
        (a.holder_name || a.email).localeCompare(b.holder_name || b.email) ||
        a.email.localeCompare(b.email) ||
        a.grant_date.localeCompare(b.grant_date)
    );
}

// ---------------------------------------------------------------------------
// One row per member
// ---------------------------------------------------------------------------

export interface HolderRow {
  holder_name: string;
  email: string;
  role: string;
  active_grants: number;
  granted: number;
  vested_today: number | null;
  exercised: number;
  forfeited_or_lapsed: number;
  remaining: number;
  departure_date: string;
  /** "left", "leaving" or "" (from every active grant's departure date). */
  departure_status: string;
}

export const HOLDER_COLUMNS: readonly [keyof HolderRow, string][] = [
  ["holder_name", "Holder name"],
  ["email", "Email"],
  ["role", "Role"],
  ["active_grants", "Active grants"],
  ["granted", "Granted"],
  ["vested_today", "Vested today"],
  ["exercised", "Exercised"],
  ["forfeited_or_lapsed", "Forfeited or lapsed"],
  ["remaining", "Remaining"],
  ["departure_date", "Departure date"],
  ["departure_status", "Departure status"],
];

/** Every member of the company, with the sums of their active grants' positions. */
export function holderRows(grants: DbAllocation[], members: ExportMember[], facts: CompanyFacts, now: Date = todayUTC()): HolderRow[] {
  const today = toDateOnly(now);
  return members
    .map((m) => {
      const mine = grants.filter((g) => g.user_id === m.user_id && !g.cancelled_at);
      const sum: { granted: number; vested: number | null; exercised: number; gone: number; remaining: number } = { granted: 0, vested: 0, exercised: 0, gone: 0, remaining: 0 };
      for (const g of mine) {
        const p = grantPosition(g, facts, now);
        sum.granted += p.granted;
        // One grant with unknown vesting makes the holder's vested total unknown (empty), never a guess.
        sum.vested = sum.vested === null || p.vested === null ? null : sum.vested + p.vested;
        sum.exercised += p.exercised;
        sum.gone += p.forfeited + p.lapsed;
        sum.remaining += p.remaining;
      }
      const departure = holderDeparture(mine, today);
      return {
        holder_name: m.full_name ?? "",
        email: m.email ?? "",
        role: m.role ?? "",
        active_grants: mine.length,
        granted: sum.granted,
        vested_today: sum.vested,
        exercised: sum.exercised,
        forfeited_or_lapsed: sum.gone,
        remaining: sum.remaining,
        departure_date: departure?.terminationDate ?? "",
        departure_status: departure?.status ?? "",
      };
    })
    .sort((a, b) => (a.holder_name || a.email).localeCompare(b.holder_name || b.email) || a.email.localeCompare(b.email));
}

/** Rows to CSV with the given column list. */
export function rowsToCsv<R>(columns: readonly [keyof R, string][], rows: R[]): string {
  return toCsv(
    columns.map(([, label]) => label),
    rows.map((r) => columns.map(([key]) => r[key] as Cell))
  );
}
