// Register operation input (admin UI, API) -> the operation and lines validatePosting()
// (lib/register/validate.ts) checks before the register writer stores them. Pure: input shape and
// line building only; the register's rules are in validate.ts.
import { z } from "zod";
import { applyRatio, type Rounding } from "./ledger";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "must be a UUID");
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
  .refine((s) => new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, "not a real date");
const qty = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const rounding = z.enum(["down", "up", "nearest"]);

const common = {
  effective_date: isoDate,
  description: z.string().trim().max(2000).optional(),
  unit_price: z.number().nonnegative().finite().optional(),
  evidence_document_id: uuid.optional(),
  source_id: z.string().trim().min(1).max(200).optional(),
  source_document: z.string().trim().max(300).optional(),
};

const issuance = z.object({
  kind: z.literal("issuance"),
  ...common,
  /** allocation_id: optional link to the employee grant this issuance records (never created from it). */
  lines: z.array(z.object({ account_id: uuid, security_class_id: uuid, quantity: qty, pool_id: uuid.optional(), allocation_id: uuid.optional() }).strict()).min(1).max(500),
}).strict();

const transfer = z.object({
  kind: z.literal("transfer"),
  ...common,
  from_account_id: uuid,
  to_account_id: uuid,
  security_class_id: uuid,
  quantity: qty,
}).strict().refine((t) => t.from_account_id !== t.to_account_id, { message: "transfer to the same account", path: ["to_account_id"] });

const conversionLine = z.object({ account_id: uuid, quantity: qty, pool_id: uuid.optional(), allocation_id: uuid.optional() }).strict();
const conversion = z.object({
  kind: z.literal("conversion"),
  ...common,
  from_class_id: uuid,
  to_class_id: uuid,
  ratio_numerator: z.number().int().positive(),
  ratio_denominator: z.number().int().positive(),
  rounding: rounding.default("down"),
  holders: z.array(conversionLine).min(1).max(500),
}).strict();

const exercise = z.object({
  kind: z.literal("exercise"),
  ...common,
  from_class_id: uuid,
  to_class_id: uuid,
  /** Omit to use the right's terms in force on the exercise date. */
  ratio_numerator: z.number().int().positive().optional(),
  ratio_denominator: z.number().int().positive().optional(),
  rounding: rounding.default("down"),
  holders: z.array(conversionLine).min(1).max(500),
  /** Committed, proof not on file yet: recorded without a number, counts nowhere until completed. */
  pending: z.boolean().default(false),
  /** A ratio other than the right's terms on that date: allowed only as an adjustment, with a reason. */
  adjustment: z.boolean().default(false),
}).strict();

const split = z.object({
  kind: z.literal("split"),
  ...common,
  security_class_id: uuid,
  ratio_numerator: z.number().int().positive(),
  ratio_denominator: z.number().int().positive(),
  rounding: rounding.default("down"),
  nominal_value_after: z.number().nonnegative().finite().optional(),
}).strict();

const cancellation = z.object({
  kind: z.literal("cancellation"),
  ...common,
  lines: z.array(z.object({ account_id: uuid, security_class_id: uuid, quantity: qty, pool_id: uuid.optional() }).strict()).min(1).max(500),
}).strict();

const rawLine = z.object({ account_id: uuid, security_class_id: uuid, quantity: z.number().int().refine((n) => n !== 0), pool_id: uuid.optional() }).strict();
const correction = z.object({
  kind: z.literal("correction"),
  ...common,
  /** Defaults to the corrected operation's date, so history on every date shows the corrected state. */
  effective_date: isoDate.optional(),
  corrects_operation_id: uuid,
  /** What should have been recorded instead; empty to only reverse. */
  replacement_lines: z.array(rawLine).max(500).default([]),
  description: z.string().trim().min(1, "say what is corrected and why").max(2000),
}).strict();

export const OperationInput = z.union([issuance, transfer, conversion, exercise, split, cancellation, correction]);
export type OperationInput = z.input<typeof OperationInput>;

export interface PostPayload {
  op: Record<string, unknown>;
  lines: { account_id: string; security_class_id: string; quantity: number; pool_id?: string; allocation_id?: string }[];
}

/** Parsed input -> the operation and its lines (without attribution and dates, added by the server). */
export function buildOperation(input: z.output<typeof OperationInput>, rightTerms?: { numerator: number; denominator: number } | null): PostPayload {
  const op: Record<string, unknown> = {
    kind: input.kind,
    effective_date: input.effective_date,
    description: input.description,
    unit_price: input.unit_price,
    evidence_document_id: input.evidence_document_id,
    source_id: input.source_id,
    source_document: input.source_document,
  };
  switch (input.kind) {
    case "issuance":
      return { op, lines: input.lines.map((l) => ({ ...l })) };
    case "cancellation":
      return { op, lines: input.lines.map((l) => ({ ...l, quantity: -l.quantity })) };
    case "transfer":
      return {
        op,
        lines: [
          { account_id: input.from_account_id, security_class_id: input.security_class_id, quantity: -input.quantity },
          { account_id: input.to_account_id, security_class_id: input.security_class_id, quantity: input.quantity },
        ],
      };
    case "conversion":
    case "exercise": {
      const num = input.ratio_numerator ?? rightTerms?.numerator;
      const den = input.ratio_denominator ?? rightTerms?.denominator;
      if (!num || !den) throw new Error("this right has no ratio: give ratio_numerator and ratio_denominator");
      Object.assign(op, { ratio_numerator: num, ratio_denominator: den, rounding: input.rounding as Rounding });
      if (input.kind === "exercise") Object.assign(op, { pending: input.pending, adjustment: input.adjustment });
      const lines: PostPayload["lines"] = [];
      for (const h of input.holders) {
        const out = applyRatio(h.quantity, num, den, input.rounding);
        if (out <= 0) throw new Error(`${h.quantity} at ${num}/${den} (${input.rounding}) gives no share`);
        lines.push({ account_id: h.account_id, security_class_id: input.from_class_id, quantity: -h.quantity, ...(h.pool_id ? { pool_id: h.pool_id } : {}) });
        lines.push({ account_id: h.account_id, security_class_id: input.to_class_id, quantity: out, ...(h.allocation_id ? { allocation_id: h.allocation_id } : {}) });
      }
      return { op, lines };
    }
    case "split":
      Object.assign(op, {
        security_class_id: input.security_class_id,
        ratio_numerator: input.ratio_numerator,
        ratio_denominator: input.ratio_denominator,
        rounding: input.rounding,
        nominal_value_after: input.nominal_value_after,
      });
      return { op, lines: [] };
    case "correction":
      Object.assign(op, { corrects_operation_id: input.corrects_operation_id, effective_date: input.effective_date });
      return { op, lines: input.replacement_lines.map((l) => ({ ...l })) };
  }
}
