// Agent tools for the shareholder register (ADR-0007): read it, import into it, and record what the
// company overview needs on top of the movements (holder groups, vesting terms of grants).
//
// Migrating from another product, a spreadsheet or signed minutes is the agent's job: it reads the
// source, sends the records with the fields of lib/register/import/fields.ts, fixes or decides each
// problem check_register_import reports, then import_register publishes everything in one
// transaction. The app knows no product's export format.
import { FIELDS, ROLES } from "@/lib/register/import/fields";
import { INSTRUMENT_KINDS } from "@/lib/instruments";
import type { TenantDb } from "@/lib/tenant-db";
import type { ChangePreview, ToolContext, ToolDef } from "./tools";
import { ToolError, dbFail } from "./tool-error";

const FIELD_HELP: Record<string, string> = {
  "accounts.source_id": "The source's id for this holder (stable: importing it again finds the same account).",
  "accounts.kind": "individual or legal_entity (inferred from legal details when absent).",
  "classes.instrument": `One of ${INSTRUMENT_KINDS.join(", ")} (or a French/English label).`,
  "classes.underlying": "For a right: the code of the class it gives access to.",
  "classes.ratio": "Exercise ratio, e.g. \"1:1\".",
  "pools.class": "Code of the right class the pool holds (e.g. BSPCE).",
  "movements.type": "issuance, transfer, conversion, exercise, split or cancellation (French words work too).",
  "movements.from": "Giving holder: an account source_id from `accounts`, or a name.",
  "movements.to": "Receiving holder: an account source_id from `accounts`, or a name.",
  "movements.class": "Class code.",
  "movements.ratio": "Split ratio, e.g. \"2:1\". A conversion's ratio is taken from quantity and to_quantity when absent.",
  "movements.document": "Where the signed act is (minutes, subscription form...).",
  "movements.inscription_date": "YYYY-MM-DD the movement was written in the holder's account (ownership passes then). Default: the movement's date, flagged as inferred.",
  "cap_table.holder": "The source's own cap table, to reconcile against: holder source_id or name.",
  "cap_table.quantity": "Quantity the source says this holder holds in this class on as_of.",
};

const recordSchema = (role: (typeof ROLES)[number]) => ({
  type: "array",
  items: {
    type: "object",
    properties: Object.fromEntries(
      FIELDS[role].map((f) => [f.key, { type: ["string", "number", "boolean", "null"], description: `${f.label}${f.required ? " (required)" : ""}. ${FIELD_HELP[`${role}.${f.key}`] ?? ""}`.trim() }])
    ),
    additionalProperties: false,
  },
});

const PAYLOAD_PROPS = {
  source: { type: "string", description: "Namespace of the source ids, e.g. equify, carta, sheet, minutes. Lowercase. The same id from the same source is the same record." },
  label: { type: "string", description: "Optional, e.g. \"Equify export of 2026-12-07\"." },
  as_of: { type: "string", description: "YYYY-MM-DD: the date the source's cap_table is compared on (default: the last movement's date)." },
  accounts: { ...recordSchema("accounts"), description: "Holders." },
  classes: { ...recordSchema("classes"), description: "Security classes. Movements refer to them by code." },
  pools: { ...recordSchema("pools"), description: "Pools (e.g. a BSPCE plan) and their authorizations." },
  movements: { ...recordSchema("movements"), description: "Every movement, both sides on one record (from / to, or class / to_class for a conversion or an exercise)." },
  cap_table: { ...recordSchema("cap_table"), description: "Optional: the source's cap table, one record per holder and class." },
  decisions: {
    type: "object",
    description:
      "Answers to the problems check_register_import returned, by problem key: {\"action\":\"create\"} (a new account), {\"action\":\"use\",\"id\":<candidate id>}, {\"action\":\"kind\",\"kind\":<instrument>}, {\"action\":\"exclude\"}, {\"action\":\"accept\",\"reason\":\"...\"} (differences; an exercise at another ratio than the right's terms), or for a conflict (same source id, different values) {\"action\":\"keep\"} or {\"action\":\"correct\",\"reason\":\"...\"}.",
  },
};

interface Deps {
  db: () => TenantDb;
  stage: (ctx: ToolContext, preview: ChangePreview) => void;
}

async function parse(args: Record<string, unknown>) {
  const { RegisterPayload } = await import("@/lib/register/import/payload");
  const rest: Record<string, unknown> = { ...args };
  delete rest.reason;
  const r = RegisterPayload.safeParse(rest);
  if (!r.success) throw new ToolError(r.error.issues.slice(0, 10).map((i) => `${i.path.map((x) => (typeof x === "number" ? `[${x}]` : `.${String(x)}`)).join("").replace(/^\./, "") || "payload"}: ${i.message}`).join("; "));
  return r.data;
}

const GROUPS = ["founder", "investor", "employee", "other"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT_PROPS = {
  account_number: { type: "integer", minimum: 1, description: "The holder's account number (get_register)." },
  source_id: { type: "string", description: "Or the holder's source_id (get_register)." },
};

/** The account named by account_number or source_id (exactly one), in the token's company. */
async function findAccount(d: TenantDb, args: Record<string, unknown>, required = true) {
  const hasNumber = args.account_number !== undefined && args.account_number !== null;
  const hasSource = typeof args.source_id === "string" && args.source_id.length > 0;
  if (hasNumber && hasSource) throw new ToolError("pass account_number or source_id, not both");
  if (!hasNumber && !hasSource) {
    if (required) throw new ToolError("account_number or source_id is required");
    return null;
  }
  if (hasNumber && !Number.isInteger(args.account_number)) throw new ToolError("account_number must be an integer");
  const q = d.from("shareholder_accounts").select("id, account_number, display_name, holder_group, updated_at");
  const { data, error } = await (hasNumber ? q.eq("account_number", args.account_number as number) : q.eq("source_key", d.blindKey("shareholder_accounts", "source_id", args.source_id as string))).maybeSingle();
  if (error) throw dbFail(error, "read the account");
  if (!data) throw new ToolError("No such account in this company's register", "not_found");
  return data;
}

function reasonArg(args: Record<string, unknown>): string {
  if (typeof args.reason !== "string" || args.reason.trim().length < 3) throw new ToolError("reason is required");
  return args.reason.trim();
}

function registerFail(e: unknown): never {
  const status = (e as { status?: number })?.status;
  if (typeof status === "number" && e instanceof Error) throw new ToolError(e.message, status === 409 ? "conflict" : status === 404 ? "not_found" : status < 500 ? "invalid_input" : "internal");
  throw e;
}

export function registerTools({ db, stage }: Deps): ToolDef[] {
  return [
    {
      name: "get_register",
      title: "Get the shareholder register",
      scope: "read",
      description:
        "The share register (registre des mouvements de titres) on a date: each holder's quantity per class (with the holder's account number and group), the classes, shares issued, fully diluted, share capital and pools. Built from the posted movements, by inscription date (ownership passes then) unless basis is effective.",
      inputSchema: {
        type: "object",
        properties: {
          as_of: { type: "string", description: "YYYY-MM-DD. Default: today." },
          basis: { type: "string", enum: ["inscription", "effective"], description: "Date that counts: inscription in the account (default) or the movement's effective date." },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const asOf = typeof args.as_of === "string" ? args.as_of : new Date().toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new ToolError("as_of must be YYYY-MM-DD");
        const { loadLedger } = await import("@/lib/register/ledger.server");
        const { capTable } = await import("@/lib/register/ledger");
        const { readAll } = await import("@/lib/register/read-all.server");
        const d = db();
        const [ledger, accounts] = await Promise.all([
          loadLedger(d),
          readAll((x, y) => d.from("shareholder_accounts").select("id, account_number, display_name, source_id, holder_group").order("account_number").range(x, y)),
        ]);
        const basis = args.basis === "effective" ? "effective" : "inscription";
        const t = capTable(ledger, { asOf, basis });
        const acct = new Map(accounts.map((a) => [a.id as string, a]));
        const code = new Map(ledger.classes.map((c) => [c.id, c.code]));
        return {
          as_of: asOf,
          basis,
          issued_shares: t.issued_shares,
          fully_diluted: t.fully_diluted,
          share_capital: t.share_capital,
          classes: t.classes.map((c) => ({ code: c.code, name: c.name, kind: c.kind, quantity: c.quantity })),
          holdings: t.holdings
            .filter((h) => h.quantity !== 0)
            .map((h) => ({ account_number: acct.get(h.account_id)?.account_number, holder: acct.get(h.account_id)?.display_name, source_id: acct.get(h.account_id)?.source_id ?? null, group: acct.get(h.account_id)?.holder_group ?? null, class: code.get(h.security_class_id), quantity: h.quantity })),
          pools: t.pools.map((p) => ({ name: p.name, authorized: p.authorized, granted: p.granted, lapsed: p.lapsed, available: p.available })),
        };
      },
    },
    {
      name: "list_register_operations",
      title: "List register movements",
      scope: "read",
      description: "Posted register movements in order (number, date, kind, lines per holder and class), from a number on. Up to 200 per call. A grant line (pool_effect grant) shows its vesting terms (with vesting_end_date when vesting was stopped), or null when none are recorded.",
      inputSchema: {
        type: "object",
        properties: {
          from_number: { type: "integer", minimum: 1, description: "First operation number (default 1)." },
          limit: { type: "integer", minimum: 1, maximum: 200 },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const from = Number.isInteger(args.from_number) ? (args.from_number as number) : 1;
        const limit = Number.isInteger(args.limit) ? Math.min(200, Math.max(1, args.limit as number)) : 200;
        const d = db();
        const { data: ops, error } = await d
          .from("register_operations")
          .select("id, operation_number, kind, status, effective_date, inscription_date, description, source_id, source_document")
          .gte("operation_number", from)
          .order("operation_number")
          .limit(limit);
        if (error) throw new ToolError("Could not read the register", "internal");
        const ids = (ops ?? []).map((o) => o.id);
        type Line = { id: string; operation_id: string; line_no: number; account_id: string; security_class_id: string; quantity: number; pool_effect: string | null };
        const lines: Line[] = [];
        for (let i = 0; i < ids.length; i += 100) {
          const { data } = await d.from("register_lines").select("id, operation_id, line_no, account_id, security_class_id, quantity, pool_effect").in("operation_id", ids.slice(i, i + 100));
          lines.push(...((data ?? []) as Line[]));
        }
        const { readAll } = await import("@/lib/register/read-all.server");
        const { loadGrantVesting } = await import("@/lib/register/overview.server");
        const [accts, classes, vesting] = await Promise.all([
          readAll((x, y) => d.from("shareholder_accounts").select("id, account_number, display_name").order("id").range(x, y)),
          readAll((x, y) => d.from("security_classes").select("id, code").order("id").range(x, y)),
          loadGrantVesting(d),
        ]);
        const acct = new Map(accts.map((a) => [a.id as string, a]));
        const code = new Map(classes.map((c) => [c.id, c.code]));
        const terms = new Map(vesting.map((v) => [v.line_id, v]));
        return {
          operations: (ops ?? []).map((o) => ({
            number: o.operation_number,
            date: o.effective_date,
            inscription_date: o.inscription_date,
            kind: o.kind,
            status: o.status,
            description: o.description,
            source_id: o.source_id,
            source_document: o.source_document,
            lines: lines
              .filter((l) => l.operation_id === o.id)
              .sort((a, b) => a.line_no - b.line_no)
              .map((l) => {
                const t = l.pool_effect === "grant" && l.quantity > 0 ? terms.get(l.id) : undefined;
                return {
                  line_no: l.line_no,
                  account_number: acct.get(l.account_id)?.account_number,
                  holder: acct.get(l.account_id)?.display_name,
                  class: code.get(l.security_class_id),
                  quantity: l.quantity,
                  pool_effect: l.pool_effect,
                  ...(l.pool_effect === "grant" && l.quantity > 0
                    ? { vesting: t ? { vesting_start_date: t.vesting_start_date, cliff_months: t.cliff_months, total_months: t.total_months, vesting_end_date: t.vesting_end_date ?? null } : null }
                    : {}),
                };
              }),
          })),
          next_from_number: (ops ?? []).length === limit ? (ops![ops!.length - 1].operation_number as number) + 1 : null,
        };
      },
    },
    {
      name: "check_register_import",
      title: "Check a register import (dry run)",
      scope: "read",
      description:
        "Check holders, classes, pools and movements read from any source (another cap table product's export, a spreadsheet, minutes) against the register. Writes nothing. " +
        "Returns what import_register would create, what is already there (same source ids), each problem with its key and options, the differences with the source's cap_table if sent, and the register after. " +
        "Fix the records or answer problems in `decisions`, and check again until `ready` is true.",
      inputSchema: { type: "object", properties: PAYLOAD_PROPS, required: ["source"], additionalProperties: false },
      handler: async (args) => {
        const payload = await parse(args);
        const { checkImport } = await import("@/lib/register/import/import.server");
        try {
          return await checkImport(db(), payload);
        } catch (e) {
          registerFail(e);
        }
      },
    },
    {
      name: "import_register",
      title: "Import into the shareholder register",
      scope: "write",
      description:
        "Publish what check_register_import checked: every holder, class, pool and movement in ONE transaction, or nothing. Refused while a problem is open (same arguments as the check). " +
        "Importing the same records again adds nothing (source ids); a later export adds only what is new. The payload is kept as an admin-only document.",
      inputSchema: {
        type: "object",
        properties: { ...PAYLOAD_PROPS, reason: { type: "string", description: "Why, e.g. \"Migration from Equify\"." } },
        required: ["source", "reason"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        if (typeof args.reason !== "string" || args.reason.trim().length < 3) throw new ToolError("reason is required");
        const payload = await parse(args);
        const imp = await import("@/lib/register/import/import.server");
        const d = db();
        try {
          const plan = await imp.planPayload(d, payload);
          if (plan.blocking > 0) {
            const s = imp.summarizePlan(plan);
            throw new ToolError(
              `${plan.blocking} problem${plan.blocking > 1 ? "s" : ""} still open: ${s.problems.filter((p) => p.blocking).slice(0, 5).map((p) => `${p.key} (${p.message})`).join("; ")}. Run check_register_import and fix or decide them.`,
              "conflict"
            );
          }
          const s = imp.summarizePlan(plan);
          stage(ctx, {
            summary: `Import into the register (${payload.source}): ${s.to_create.accounts} holders, ${s.to_create.classes} classes, ${s.to_create.pools} pools, ${s.to_create.operations} movements, ${s.corrections.operations + s.corrections.accounts} corrections`,
            entity: "register_operations",
            entityId: null,
            before: { already_in_register: s.already_in_register },
            after: { to_create: s.to_create, register_after: s.register_after, differences_accepted: s.differences.length },
            targetVersion: null,
          });
          const r = await imp.importPayload(d, payload, { actor: ctx.agent.actor, via: ctx.agent.via, reason: String(args.reason) });
          return r;
        } catch (e) {
          if (e instanceof ToolError) throw e;
          registerFail(e);
        }
      },
    },
    {
      name: "set_holder_group",
      title: "Set a holder's group",
      scope: "write",
      description:
        "Classify a register account as founder, investor, employee or other (null clears it). The company overview groups ownership by it; an account without a group counts as other. Audited.",
      inputSchema: {
        type: "object",
        properties: {
          ...ACCOUNT_PROPS,
          group: { type: ["string", "null"], enum: [...GROUPS, null], description: "founder, investor, employee, other, or null to clear." },
          reason: { type: "string", description: "Why, in one sentence. Required." },
        },
        required: ["group", "reason"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reason = reasonArg(args);
        if (!(args.group === null || GROUPS.includes(args.group as (typeof GROUPS)[number])))
          throw new ToolError(`group must be one of ${GROUPS.join(", ")}, or null`);
        const group = args.group as (typeof GROUPS)[number] | null;
        const d = db();
        const account = (await findAccount(d, args))!;
        if ((account.holder_group ?? null) === group) return { changed: false, account_number: account.account_number, group };
        stage(ctx, {
          summary: `Set the group of account ${account.account_number} (${account.display_name}) to ${group ?? "none"}`,
          entity: "shareholder_accounts",
          entityId: account.id,
          before: { holder_group: account.holder_group ?? null },
          after: { holder_group: group },
          targetVersion: account.updated_at,
        });
        const { data, error } = await d
          .from("shareholder_accounts")
          .update({ holder_group: group, updated_by: ctx.agent.actor, changed_via: ctx.agent.via, approved_by: ctx.approvedBy ?? null, change_reason: reason })
          .eq("id", account.id)
          .eq("updated_at", account.updated_at)
          .select("account_number, holder_group")
          .maybeSingle();
        if (error) throw dbFail(error, "update the account");
        if (!data) throw new ToolError("The account changed meanwhile: read it again and retry", "conflict");
        return { changed: true, account_number: data.account_number, group: data.holder_group, before: account.holder_group ?? null };
      },
    },
    {
      name: "set_grant_vesting",
      title: "Record a register grant's vesting terms",
      scope: "write",
      description:
        "Record the vesting terms of a grant in the register (a line with pool_effect grant, see list_register_operations): start date, cliff and total months, vesting monthly after the cliff. " +
        "When the holder left, pass vesting_end_date (their last day): nothing vests after it. It does not lapse the unvested rights: record that as a register movement. " +
        "Name the grant by its operation number, plus the holder (account_number or source_id) when the operation grants to several holders, or line_no. " +
        "Recording again replaces the terms in force; earlier terms stay in the history. Grants without terms are left out of the vested figures. Audited.",
      inputSchema: {
        type: "object",
        properties: {
          operation_number: { type: "integer", minimum: 1, description: "Number of the operation that granted the rights." },
          ...ACCOUNT_PROPS,
          line_no: { type: "integer", minimum: 1, description: "The grant's line in that operation, when the holder alone does not identify it." },
          vesting_start_date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "YYYY-MM-DD: the date vesting counts from." },
          cliff_months: { type: "integer", minimum: 0, maximum: 600, description: "Months before anything vests; what accrued until then vests at the cliff." },
          total_months: { type: "integer", minimum: 0, maximum: 600, description: "Months until everything has vested (0: vested at the start). At least cliff_months." },
          vesting_end_date: { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "YYYY-MM-DD: the date vesting stops, for a holder who left (their last day). Omit or null: vesting runs to the end of the schedule." },
          source_document: { type: "string", description: "The signed document the terms come from (plan rules, grant letter), precise enough to find it again." },
          reason: { type: "string", description: "Why, in one sentence. Required." },
        },
        required: ["operation_number", "vesting_start_date", "cliff_months", "total_months", "reason"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reason = reasonArg(args);
        const start = args.vesting_start_date;
        if (typeof start !== "string" || !DATE_RE.test(start) || new Date(`${start}T00:00:00Z`).toISOString().slice(0, 10) !== start)
          throw new ToolError("vesting_start_date must be a date, YYYY-MM-DD");
        const months = (k: string) => {
          const v = args[k];
          if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 600) throw new ToolError(`${k} must be a whole number of months, 0 to 600`);
          return v as number;
        };
        const cliff = months("cliff_months");
        const total = months("total_months");
        if (cliff > total) throw new ToolError("cliff_months cannot exceed total_months");
        const end = args.vesting_end_date ?? null;
        if (end !== null && (typeof end !== "string" || !DATE_RE.test(end) || new Date(`${end}T00:00:00Z`).toISOString().slice(0, 10) !== end))
          throw new ToolError("vesting_end_date must be a date, YYYY-MM-DD, or null");
        if (end !== null && end < start) throw new ToolError("vesting_end_date cannot be before vesting_start_date");
        if (!Number.isInteger(args.operation_number)) throw new ToolError("operation_number must be an integer");
        if (args.line_no !== undefined && !Number.isInteger(args.line_no)) throw new ToolError("line_no must be an integer");
        const sourceDocument = typeof args.source_document === "string" && args.source_document.trim() ? args.source_document.trim().slice(0, 500) : null;

        const d = db();
        const { data: op, error: opErr } = await d
          .from("register_operations")
          .select("id, operation_number, effective_date")
          .eq("operation_number", args.operation_number as number)
          .eq("status", "posted")
          .maybeSingle();
        if (opErr) throw dbFail(opErr, "read the operation");
        if (!op) throw new ToolError(`No posted operation ${args.operation_number} in this company's register`, "not_found");
        const account = await findAccount(d, args, false);
        let q = d.from("register_lines").select("id, line_no, account_id, quantity").eq("operation_id", op.id).eq("pool_effect", "grant");
        if (account) q = q.eq("account_id", account.id);
        if (args.line_no !== undefined) q = q.eq("line_no", args.line_no as number);
        const { data: grantLines, error: lErr } = await q;
        if (lErr) throw dbFail(lErr, "read the grant");
        // The quantity is encrypted in the database: the sign is checked here, on the decrypted value.
        const grants = (grantLines ?? []).filter((g) => Number(g.quantity) > 0);
        if (!grants.length) throw new ToolError(`Operation ${op.operation_number} has no grant line${account ? ` for account ${account.account_number}` : ""}`, "not_found");
        if (grants.length > 1)
          throw new ToolError(`Operation ${op.operation_number} has ${grants.length} grant lines (${grants.map((g) => g.line_no).join(", ")}): pass the holder or line_no`);
        const line = grants[0];

        const { data: chain, error: vErr } = await d.from("register_grant_vesting").select("id, replaces_id, vesting_start_date, cliff_months, total_months, vesting_end_date").eq("line_id", line.id);
        if (vErr) throw dbFail(vErr, "read the vesting terms");
        const replaced = new Set((chain ?? []).map((r) => r.replaces_id).filter(Boolean));
        const current = (chain ?? []).find((r) => !replaced.has(r.id)) ?? null;
        const after = { vesting_start_date: start, cliff_months: cliff, total_months: total, vesting_end_date: end };
        if (current && current.vesting_start_date === start && current.cliff_months === cliff && current.total_months === total && (current.vesting_end_date ?? null) === end)
          return { changed: false, operation_number: op.operation_number, line_no: line.line_no, vesting: after };
        const holder = account ?? (await d.from("shareholder_accounts").select("account_number, display_name").eq("id", line.account_id).maybeSingle()).data;
        stage(ctx, {
          summary: `Vesting of the grant in operation ${op.operation_number}${holder ? ` to account ${holder.account_number} (${holder.display_name})` : ""}: ${line.quantity} rights from ${start}, ${cliff}-month cliff, ${total} months${end ? `, vesting stops on ${end}` : ""}`,
          entity: "register_grant_vesting",
          entityId: line.id,
          before: current ? { vesting_start_date: current.vesting_start_date, cliff_months: current.cliff_months, total_months: current.total_months, vesting_end_date: current.vesting_end_date ?? null } : null,
          after,
          targetVersion: current?.id ?? null,
        });
        const { data, error } = await d
          .from("register_grant_vesting")
          .insert({
            line_id: line.id,
            ...after,
            replaces_id: current?.id ?? null,
            created_by: ctx.agent.actor,
            changed_via: ctx.agent.via,
            approved_by: ctx.approvedBy ?? null,
            change_reason: reason,
            source_document: sourceDocument,
          })
          .select("id")
          .single();
        if (error) {
          if (error.code === "23505") throw new ToolError("The terms changed meanwhile: read them again and retry", "conflict");
          throw dbFail(error, "record the vesting terms");
        }
        return { changed: true, id: data.id, operation_number: op.operation_number, line_no: line.line_no, vesting: after, replaced: current ? current.id : null };
      },
    },
  ];
}
