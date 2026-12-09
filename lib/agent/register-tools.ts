// Agent tools for the shareholder register (ADR-0007): read it, and import into it.
//
// Migrating from another product, a spreadsheet or signed minutes is the agent's job: it reads the
// source, sends the records with the fields of lib/register/import/fields.ts, fixes or decides each
// problem check_register_import reports, then import_register publishes everything in one
// transaction. The app knows no product's export format.
import { FIELDS, ROLES } from "@/lib/register/import/fields";
import { INSTRUMENT_KINDS } from "@/lib/instruments";
import type { TenantDb } from "@/lib/tenant-db";
import type { ChangePreview, ToolContext, ToolDef } from "./tools";
import { ToolError } from "./tool-error";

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
        "The share register (registre des mouvements de titres) on a date: each holder's quantity per class, the classes, shares issued, fully diluted, share capital and pools. Built from the posted movements, by inscription date (ownership passes then) unless basis is effective.",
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
          readAll((x, y) => d.from("shareholder_accounts").select("id, account_number, display_name, source_id").order("account_number").range(x, y)),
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
            .map((h) => ({ account_number: acct.get(h.account_id)?.account_number, holder: acct.get(h.account_id)?.display_name, source_id: acct.get(h.account_id)?.source_id ?? null, class: code.get(h.security_class_id), quantity: h.quantity })),
          pools: t.pools.map((p) => ({ name: p.name, authorized: p.authorized, granted: p.granted, lapsed: p.lapsed, available: p.available })),
        };
      },
    },
    {
      name: "list_register_operations",
      title: "List register movements",
      scope: "read",
      description: "Posted register movements in order (number, date, kind, lines per holder and class), from a number on. Up to 200 per call.",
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
        const lines: { operation_id: string; account_id: string; security_class_id: string; quantity: number }[] = [];
        for (let i = 0; i < ids.length; i += 100) {
          const { data } = await d.from("register_lines").select("operation_id, account_id, security_class_id, quantity").in("operation_id", ids.slice(i, i + 100));
          lines.push(...((data ?? []) as typeof lines));
        }
        const { readAll } = await import("@/lib/register/read-all.server");
        const [accts, classes] = await Promise.all([
          readAll((x, y) => d.from("shareholder_accounts").select("id, display_name").order("id").range(x, y)),
          readAll((x, y) => d.from("security_classes").select("id, code").order("id").range(x, y)),
        ]);
        const name = new Map(accts.map((a) => [a.id, a.display_name]));
        const code = new Map(classes.map((c) => [c.id, c.code]));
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
            lines: lines.filter((l) => l.operation_id === o.id).map((l) => ({ holder: name.get(l.account_id), class: code.get(l.security_class_id), quantity: l.quantity })),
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
  ];
}
