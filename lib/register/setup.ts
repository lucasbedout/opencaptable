// Shareholder register set-up: accounts, security classes, pools. Input validation only (pure, no
// I/O, no company figure), shared by the admin API, the importer and the tests. The database checks
// the same rules again (CHECK constraints, composite keys, triggers).
import { z } from "zod";
import { INSTRUMENT_CATEGORY, INSTRUMENT_KINDS, type InstrumentKind } from "@/lib/instruments";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = z
  .string()
  .regex(DATE, "use YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "not a real date");
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "must be a UUID");
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const AccountInput = z
  .object({
    kind: z.enum(["individual", "legal_entity"]),
    display_name: optText(300),
    first_name: optText(200),
    last_name: optText(200),
    birth_date: isoDate.nullish().transform((v) => v ?? null),
    birth_place: optText(200),
    nationality: z
      .string()
      .regex(/^[A-Z]{2}$/, "ISO country code, e.g. FR")
      .nullish()
      .transform((v) => v ?? null),
    legal_name: optText(300),
    legal_form: optText(100),
    registration_number: optText(100),
    representative: optText(300),
    address: optText(1000),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "not an email address")
      .nullish()
      .transform((v) => v ?? null),
    user_id: uuid.nullish().transform((v) => v ?? null),
    source_id: optText(200),
    note: optText(2000),
    document_id: uuid.nullish().transform((v) => v ?? null),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.kind === "individual") {
      for (const k of ["legal_name", "legal_form", "registration_number", "representative"] as const)
        if (a[k]) ctx.addIssue({ code: "custom", path: [k], message: "only for a legal entity" });
      if (!a.display_name && !(a.first_name || a.last_name))
        ctx.addIssue({ code: "custom", path: ["display_name"], message: "give a name" });
    } else {
      for (const k of ["first_name", "last_name", "birth_date", "birth_place"] as const)
        if (a[k]) ctx.addIssue({ code: "custom", path: [k], message: "only for an individual" });
      if (!a.display_name && !a.legal_name) ctx.addIssue({ code: "custom", path: ["legal_name"], message: "give the legal name" });
    }
  })
  .transform((a) => ({
    ...a,
    display_name:
      a.display_name ?? (a.kind === "legal_entity" ? a.legal_name! : [a.first_name, a.last_name].filter(Boolean).join(" ")),
  }));
export type AccountInput = z.output<typeof AccountInput>;

/** Fields an admin may change after creation (kind and account number never change). */
export const AccountPatch = z
  .object({
    display_name: text(300).optional(),
    first_name: optText(200).optional(),
    last_name: optText(200).optional(),
    birth_date: isoDate.nullish(),
    birth_place: optText(200).optional(),
    nationality: z.string().regex(/^[A-Z]{2}$/).nullish(),
    legal_name: optText(300).optional(),
    legal_form: optText(100).optional(),
    registration_number: optText(100).optional(),
    representative: optText(300).optional(),
    address: optText(1000).optional(),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)
      .nullish(),
    user_id: uuid.nullish(),
    note: optText(2000).optional(),
    document_id: uuid.nullish(),
  })
  .strict();
export type AccountPatch = z.output<typeof AccountPatch>;

export const ClassInput = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$/, "1-40 letters, digits, space . _ / -"),
    name: text(200),
    kind: z.enum(INSTRUMENT_KINDS),
    nominal_value: z.number().nonnegative().finite().nullish().transform((v) => v ?? null),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    underlying_class_id: uuid.nullish().transform((v) => v ?? null),
    exercise_ratio_numerator: z.number().int().positive().nullish().transform((v) => v ?? null),
    exercise_ratio_denominator: z.number().int().positive().nullish().transform((v) => v ?? null),
    exercise_price: z.number().nonnegative().finite().nullish().transform((v) => v ?? null),
    attached_to_class_id: uuid.nullish().transform((v) => v ?? null),
    characteristics: optText(4000),
    created_on: isoDate,
    retired_on: isoDate.nullish().transform((v) => v ?? null),
    expires_on: isoDate.nullish().transform((v) => v ?? null),
    source_id: optText(200),
    document_id: uuid.nullish().transform((v) => v ?? null),
  })
  .strict()
  .superRefine((c, ctx) => {
    const share = INSTRUMENT_CATEGORY[c.kind] === "share";
    if (share) {
      for (const k of ["underlying_class_id", "exercise_ratio_numerator", "exercise_ratio_denominator", "exercise_price", "attached_to_class_id"] as const)
        if (c[k] !== null) ctx.addIssue({ code: "custom", path: [k], message: "only for a right (BSA, BSPCE, options...)" });
      if (c.nominal_value === null) ctx.addIssue({ code: "custom", path: ["nominal_value"], message: "a share class needs its nominal value" });
    } else {
      if (c.nominal_value !== null) ctx.addIssue({ code: "custom", path: ["nominal_value"], message: "only for a share class" });
      if ((c.exercise_ratio_numerator === null) !== (c.exercise_ratio_denominator === null))
        ctx.addIssue({ code: "custom", path: ["exercise_ratio_denominator"], message: "give both sides of the ratio" });
      if (c.exercise_ratio_numerator !== null && c.underlying_class_id === null)
        ctx.addIssue({ code: "custom", path: ["underlying_class_id"], message: "a ratio needs the share class it converts into" });
    }
    if (c.attached_to_class_id && c.kind !== "bsa")
      ctx.addIssue({ code: "custom", path: ["attached_to_class_id"], message: "only a BSA can be attached to ABSA shares" });
    if (c.retired_on && c.retired_on < c.created_on) ctx.addIssue({ code: "custom", path: ["retired_on"], message: "before the creation date" });
  });
export type ClassInput = z.output<typeof ClassInput>;

/** After creation only the description, retirement and expiry change: history depends on the rest. */
export const ClassPatch = z
  .object({
    name: text(200).optional(),
    characteristics: optText(4000).optional(),
    retired_on: isoDate.nullish(),
    expires_on: isoDate.nullish(),
    document_id: uuid.nullish(),
  })
  .strict();

export const PoolInput = z
  .object({
    name: text(200),
    security_class_id: uuid,
    returns_lapsed: z.boolean().default(true),
    source_id: optText(200),
  })
  .strict();

export const AuthorizationInput = z
  .object({
    pool_id: uuid,
    quantity: z.number().int().refine((n) => n !== 0, "cannot be 0"),
    authorized_on: isoDate,
    expires_on: isoDate.nullish().transform((v) => v ?? null),
    resolution: optText(500),
    source_id: optText(200),
    document_id: uuid.nullish().transform((v) => v ?? null),
  })
  .strict()
  .refine((a) => !a.expires_on || a.expires_on >= a.authorized_on, { path: ["expires_on"], message: "before the authorization" });

/** Zod issues -> "field: message; ..." for an API error. */
export function issuesText(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
}

export function isShareKind(kind: InstrumentKind): boolean {
  return INSTRUMENT_CATEGORY[kind] === "share";
}
