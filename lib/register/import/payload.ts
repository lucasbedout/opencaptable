// A register import as JSON: what an agent sends (check_register_import / import_register in
// lib/agent/tools.ts). The agent reads whatever the company exports (Equify, Carta, a spreadsheet,
// signed minutes) and sends records with the field keys of fields.ts. No product-specific format
// lives in the app. Pure.
//
// Each record becomes one staged row (sheet = its role, row = its 1-based position), so the JSON
// goes through the same normalizer, plan, review and one-transaction publish as any import.
import { createHash } from "node:crypto";
import { z } from "zod";
import { FIELDS, ROLES, type ColumnMap, type Role } from "./fields";
import { normalizeSheet, type StagedRow } from "./normalize";
import { validResolution, type Resolution } from "./plan";

export const MAX_IMPORT_RECORDS = 20000;
export const PAYLOAD_FILE_NAME = "register-import.json";

const cell = z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]);
const record = (role: Role) =>
  z
    .record(z.string(), cell)
    .superRefine((r, ctx) => {
      const keys = new Set(FIELDS[role].map((f) => f.key));
      for (const k of Object.keys(r)) if (!keys.has(k)) ctx.addIssue({ code: "custom", message: `unknown field "${k}" (fields: ${[...keys].join(", ")})` });
    });

export const RegisterPayload = z
  .object({
    /** Namespace of the source ids: the same id from the same source is the same record. */
    source: z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/, "lowercase letters, digits, - or _ (e.g. equify, carta, minutes)"),
    label: z.string().max(200).optional(),
    /** The date to compare the cap table on (default: the last movement's date). */
    as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    accounts: z.array(record("accounts")).optional(),
    classes: z.array(record("classes")).optional(),
    pools: z.array(record("pools")).optional(),
    movements: z.array(record("movements")).optional(),
    cap_table: z.array(record("cap_table")).optional(),
    /** Answers to problems from a previous check, by problem key. */
    decisions: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const n = ROLES.reduce((t, r) => t + (p[r]?.length ?? 0), 0);
    if (n === 0) ctx.addIssue({ code: "custom", message: "nothing to import: send at least one record" });
    if (n > MAX_IMPORT_RECORDS) ctx.addIssue({ code: "custom", message: `at most ${MAX_IMPORT_RECORDS} records per import: split it` });
    for (const [k, v] of Object.entries(p.decisions ?? {})) if (!validResolution(v)) ctx.addIssue({ code: "custom", message: `decision ${k} is not a valid resolution` });
  });
export type RegisterPayload = z.output<typeof RegisterPayload>;

/** Every record of the payload as a staged row: the same normalizer as any other import. */
export function payloadRows(p: RegisterPayload): StagedRow[] {
  const rows: StagedRow[] = [];
  for (const role of ROLES) {
    const records = p[role] ?? [];
    if (!records.length) continue;
    const keys = FIELDS[role].map((f) => f.key);
    const columns: ColumnMap = Object.fromEntries(keys.map((k, i) => [k, i]));
    const sheet = { name: role, rows: records.map((r, i) => ({ n: i + 1, cells: keys.map((k) => r[k] ?? null) })) };
    rows.push(...normalizeSheet(0, sheet, role, columns));
  }
  return rows;
}

export function payloadDecisions(p: RegisterPayload): Record<string, Resolution> {
  return (p.decisions ?? {}) as Record<string, Resolution>;
}

/**
 * The bytes kept as the import's original (encrypted while staged, then an admin-only document):
 * the records as sent, keys sorted, without the decisions (those are kept on the batch).
 */
export function payloadBytes(p: RegisterPayload): Uint8Array {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
  const rest: Partial<RegisterPayload> = { ...p };
  delete rest.decisions;
  return new TextEncoder().encode(JSON.stringify(sort(rest), null, 1));
}

export const payloadHash = (p: RegisterPayload) => createHash("sha256").update(payloadBytes(p)).digest("hex");
