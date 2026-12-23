// Plain-English sentences for equity_audit_log rows (admin Activity tab). Pure: no I/O.
import { formatDateOnly } from "./date-only";

export interface AuditEntry {
  id: number;
  created_at: string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  source_document: string | null;
  reason: string | null;
  via: string | null;
  approved_by: string | null;
  document_id: string | null;
}

type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const n = (v: unknown) => (typeof v === "number" ? v : Number(v));
const fmt = (v: unknown) => (Number.isFinite(n(v)) ? n(v).toLocaleString("en-US") : String(v));

export const SYSTEM_CHANGE_LABEL = "System change (maintenance)";

/**
 * A write made outside the app (a migration, a maintenance script): the audit trigger saw no app
 * actor. Kept in the audit log and the API, hidden from Activity unless the admin asks for them.
 */
export function isSystemChange(actor: string | null | undefined): boolean {
  return typeof actor === "string" && actor.startsWith("unattributed:");
}

/** "agent:grok-bot" -> "grok-bot", "admin:a@b.co" -> "a@b.co". */
export function actorLabel(actor: string): string {
  if (isSystemChange(actor)) return SYSTEM_CHANGE_LABEL;
  const i = actor.indexOf(":");
  return i >= 0 ? actor.slice(i + 1) : actor;
}

export function actorKind(actor: string): "agent" | "admin" | "self" | "system" | "unknown" {
  if (actor.startsWith("agent:")) return "agent";
  if (actor.startsWith("admin:")) return "admin";
  if (actor.startsWith("self:")) return "self";
  if (actor.startsWith("system:")) return "system";
  return "unknown";
}

/** "mcp:Claude Code" -> "via MCP (Claude Code)". */
export function viaLabel(via: string | null): string | null {
  if (!via) return null;
  if (via.startsWith("mcp:")) return `via MCP (${via.slice(4)})`;
  if (via === "api") return "via the API";
  if (via === "admin-ui") return "from the admin page";
  if (via === "sign-in") return "at first sign-in";
  if (via === "onboarding:sample") return "from the sample file";
  return `via ${via}`;
}

function changedKeys(before: Row, after: Row): string[] {
  const ignore = new Set([
    "updated_at",
    "updated_by",
    "change_reason",
    "source_document",
    "changed_via",
    "approved_by",
    "verified_at",
    "document_id",
  ]);
  return Object.keys(after).filter((k) => !ignore.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}

/**
 * What a run of similar changes is called when Activity folds it into one row ("posted operations"),
 * or null when changes of this kind are only folded if they read exactly the same.
 */
export function changeBatchLabel(e: AuditEntry): string | null {
  const after = obj(e.after);
  const inserted = e.action === "INSERT";
  switch (e.entity) {
    case "register_operations":
      return inserted ? (after.status === "posted" ? "posted operations" : "drafted operations") : null;
    case "register_grant_vesting":
      return after.replaces_id ? "changed the vesting of grants" : "recorded the vesting of grants";
    case "shareholder_accounts":
      return inserted ? "opened accounts" : null;
    case "security_classes":
      return inserted ? "created security classes" : null;
    case "security_class_terms":
      return "set the terms of security classes";
    case "share_pools":
      return inserted ? "created share plans" : null;
    case "pool_authorizations":
      return "authorized rights on share plans";
    case "register_evidence":
      return inserted ? "linked documents to the register" : null;
    case "register_valuations":
      return "recorded valuations";
    default:
      return null;
  }
}

/** One sentence, without the actor: "granted 200 BSPCE to Alice Martin". */
export function describeChange(e: AuditEntry, people: Record<string, string>, locale?: string | null): string {
  const day = (v: unknown) => formatDateOnly(String(v ?? ""), locale);
  const before = obj(e.before);
  const after = obj(e.after);
  const row = Object.keys(after).length ? after : before;
  const person = (id: unknown) => (typeof id === "string" && people[id]) || "someone";

  switch (e.entity) {
    case "allocations": {
      const grant = `${fmt(row.shares)} ${String(row.equity_type ?? "")}`.trim();
      const who = person(row.user_id);
      if (e.action === "INSERT") return `granted ${grant} to ${who}`;
      if (e.action === "DELETE") return `deleted a grant of ${grant} (${who})`;
      if (!before.cancelled_at && after.cancelled_at) return `cancelled ${who}'s grant of ${grant}`;
      if (before.termination_date !== after.termination_date)
        return after.termination_date
          ? `set ${who}'s departure date to ${day(after.termination_date)}`
          : `cleared ${who}'s departure date`;
      if (before.exercised_shares !== after.exercised_shares || before.lapsed_shares !== after.lapsed_shares) {
        const cleared = n(before.pending_exercise_shares) > 0 && !(n(after.pending_exercise_shares) > 0);
        const recorded = `recorded ${fmt(after.exercised_shares)} exercised and ${fmt(after.lapsed_shares)} lapsed on ${who}'s grant of ${grant}`;
        return cleared ? `${recorded} and cleared the pending exercise` : recorded;
      }
      if (
        before.pending_exercise_shares !== after.pending_exercise_shares ||
        before.pending_exercise_date !== after.pending_exercise_date ||
        before.pending_exercise_note !== after.pending_exercise_note
      ) {
        const pendingBefore = n(before.pending_exercise_shares);
        const pendingAfter = n(after.pending_exercise_shares);
        if (!(pendingAfter > 0)) return `cleared the pending exercise on ${who}'s grant of ${grant}`;
        if (!(pendingBefore > 0) || pendingBefore !== pendingAfter)
          return `marked ${fmt(after.pending_exercise_shares)} shares pending exercise on ${who}'s grant of ${grant}`;
        return `updated the pending exercise on ${who}'s grant of ${grant} (${fmt(after.pending_exercise_shares)} shares)`;
      }
      if (before.status !== after.status) return `marked ${who}'s grant of ${grant} as ${String(after.status)}`;
      const keys = changedKeys(before, after);
      return keys.length ? `updated ${who}'s grant of ${grant} (${keys.join(", ")})` : `confirmed ${who}'s grant of ${grant}`;
    }
    case "profiles":
    case "company_members": {
      const name = String(row.full_name || row.email || "someone");
      if (e.action === "INSERT") return row.role === "holder" || !row.role ? `added ${name}` : `added ${name} as ${String(row.role)}`;
      if (e.action === "DELETE") return `removed ${name} from the company`;
      if (before.role !== after.role)
        return after.role === "holder" ? `removed ${name}'s admin rights` : `made ${name} ${after.role === "owner" ? "the owner" : "an admin"}`;
      if (before.email !== after.email) return `changed ${name}'s email from ${String(before.email)} to ${String(after.email)}`;
      if (before.full_name !== after.full_name) return `renamed ${String(before.full_name || before.email)} to ${name}`;
      return `updated ${name}`;
    }
    case "company_facts":
      return `set the company fact ${String(row.key)}, effective ${day(row.effective_date)}`;
    case "documents":
      if (e.action === "INSERT") return row.replaces_id ? `uploaded a new version of "${String(row.title)}"` : `uploaded "${String(row.title)}"`;
      if (!before.superseded_at && after.superseded_at) return `replaced "${String(row.title)}" with a newer version`;
      if (!before.archived_at && after.archived_at) return `archived "${String(row.title)}" (hidden from holders, file kept)`;
      if (before.archived_at && !after.archived_at) return `restored "${String(row.title)}" from the archive`;
      return `updated "${String(row.title)}"`;
    case "document_links": {
      const target = row.allocation_id ? "a grant" : row.profile_id ? person(row.profile_id) : "a company fact";
      if (e.action === "INSERT") return `linked a document to ${target}`;
      if (!before.removed_at && after.removed_at) return `unlinked a document from ${target}`;
      return `updated a document link`;
    }
    case "agent_tokens": {
      const name = String(row.name ?? "an agent");
      if (e.action === "INSERT") return `created the agent token ${name}`;
      if (!before.revoked_at && after.revoked_at) return `revoked the agent token ${name}`;
      if (before.mode !== after.mode) return `set the agent token ${name} to ${String(after.mode)} mode`;
      return `updated the agent token ${name}`;
    }
    case "exports": {
      const what = row.export === "holders" ? "the holders summary" : "the cap table";
      const format = typeof row.format === "string" ? row.format.toUpperCase() : "CSV";
      const rows = Number.isFinite(n(row.rows)) ? `, ${fmt(row.rows)} rows` : "";
      return `exported ${what} (${format}${rows})`;
    }
    case "webhook_endpoints": {
      const url = String(row.url ?? "a webhook");
      if (e.action === "INSERT") return `added the webhook ${url}`;
      if (after.secret_rotated) return `rotated the signing secret of the webhook ${url}`;
      if (before.active === true && after.active === false)
        return n(after.failure_count) > 0
          ? `disabled the webhook ${url} after ${fmt(after.failure_count)} failed deliveries in a row`
          : `disabled the webhook ${url}`;
      if (before.active === false && after.active === true) return `enabled the webhook ${url}`;
      return `updated the webhook ${url}`;
    }
    case "mfa_factors":
      return after.method === "recovery_code"
        ? "reset their authenticator with a recovery code"
        : `reset the authenticator of ${person(e.entity_id)}`;
    case "ocf_export":
      return `exported the cap table as OCF (${fmt(after.issuances ?? 0)} grants, ${fmt(after.stakeholders ?? 0)} holders)`;
    // The share register. Names, codes and descriptions are stored encrypted, so these sentences
    // use what the log holds in clear: numbers, kinds, dates and statuses.
    case "register_operations": {
      const op = `operation no. ${String(row.operation_number ?? "?")}`;
      const kind = typeof row.kind === "string" ? ` (${row.kind})` : "";
      if (e.action === "INSERT") return row.status === "posted" ? `posted ${op}${kind}` : `drafted ${op}${kind}`;
      if (before.status !== after.status) return after.status === "posted" ? `posted ${op}${kind}` : `marked ${op} as ${String(after.status)}`;
      return `updated ${op}`;
    }
    case "register_grant_vesting": {
      const terms = n(row.total_months) === 0 ? "vested at the start" : `${fmt(row.total_months)} months, ${fmt(row.cliff_months)}-month cliff`;
      const end = row.vesting_end_date ? `, ending ${day(row.vesting_end_date)}` : "";
      return `${row.replaces_id ? "changed" : "recorded"} a grant's vesting: ${terms}, from ${day(row.vesting_start_date)}${end}`;
    }
    case "shareholder_accounts": {
      const account = `account no. ${String(row.account_number ?? "?")}`;
      if (e.action === "INSERT") return `opened ${account}`;
      if (!before.archived_at && after.archived_at) return `archived ${account}`;
      return `updated ${account}`;
    }
    case "security_classes":
      if (e.action === "INSERT") return `created a security class${typeof row.kind === "string" ? ` (${row.kind})` : ""}`;
      if (!before.retired_on && after.retired_on) return `retired a security class on ${day(after.retired_on)}`;
      return "updated a security class";
    case "security_class_terms":
      return `set the terms of a security class, effective ${day(row.effective_date)}`;
    case "share_pools":
      return e.action === "INSERT" ? "created a share plan" : "updated a share plan";
    case "pool_authorizations":
      return `authorized ${fmt(row.quantity)} rights on a share plan, on ${day(row.authorized_on)}`;
    case "register_evidence": {
      const target = row.entity === "account" ? "an account" : row.entity === "grant" ? "a grant" : "an operation";
      if (e.action === "INSERT") return `linked a document to ${target}`;
      if (!before.removed_at && after.removed_at) return `unlinked a document from ${target}`;
      return `updated a document link on ${target}`;
    }
    case "register_valuations":
      return `${row.replaces_id ? "corrected" : "recorded"} a valuation of ${fmt(row.price_per_unit)} ${String(row.currency ?? "")} per unit, on ${day(row.valued_on)}`.replace("  ", " ");
    case "register_import_batches":
      if (e.action === "INSERT") return "started a register import";
      if (before.status !== after.status) return `marked a register import as ${String(after.status)}`;
      return "updated a register import";
    default:
      return `${e.action === "INSERT" ? "added" : e.action === "DELETE" ? "deleted" : "updated"} ${e.entity.replace(/_/g, " ")}`;
  }
}

// ---------------------------------------------------------------------------
// Decisions on drafted changes (rejections, failed applies) shown next to the audit log.
// Applied changes are already in the log, with "approved by"; rejected ones never touch a table.
// ---------------------------------------------------------------------------

export interface ChangeDecision {
  id: string;
  tool: string;
  summary: string;
  status: string;
  proposed_by: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
}

export type ActivityItem =
  | { kind: "audit"; at: string; key: string; entry: AuditEntry }
  | { kind: "decision"; at: string; key: string; decision: ChangeDecision };

/** How many entries are system changes (for the "Show system changes" toggle). */
export function systemChangeCount(entries: AuditEntry[]): number {
  return entries.filter((e) => isSystemChange(e.actor)).length;
}

/** One sentence, without the actor: "rejected legal-bot's draft: Grant 200 BSPCE to Alice". */
export function describeDecision(d: ChangeDecision): string {
  const who = actorLabel(d.proposed_by);
  if (d.status === "rejected") return `rejected ${who}'s draft: ${d.summary}`;
  if (d.status === "failed") return `tried to apply ${who}'s draft, which failed: ${d.summary}`;
  if (d.status === "expired") return `${who}'s draft expired unreviewed: ${d.summary}`;
  return `${d.status} ${who}'s draft: ${d.summary}`;
}

/**
 * Audit entries and decisions in one list, newest first. System changes (writes made outside the
 * app) are left out unless `showSystem` is set.
 */
export function mergeActivity(entries: AuditEntry[], decisions: ChangeDecision[], opts: { showSystem?: boolean } = {}): ActivityItem[] {
  const items: ActivityItem[] = [
    ...entries
      .filter((entry) => opts.showSystem || !isSystemChange(entry.actor))
      .map((entry) => ({ kind: "audit" as const, at: entry.created_at, key: `a:${entry.id}`, entry })),
    ...decisions
      .filter((d) => d.decided_at)
      .map((decision) => ({ kind: "decision" as const, at: decision.decided_at!, key: `d:${decision.id}`, decision })),
  ];
  const t = (iso: string) => Date.parse(iso) || 0;
  return items.sort((x, y) => t(y.at) - t(x.at) || (x.key < y.key ? 1 : -1));
}
