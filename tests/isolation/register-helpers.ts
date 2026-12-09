// Register test helpers: a fresh fictional company per run (so operation numbers start at 1), the
// company-scoped client the app uses, and the acceptance scenario's set-up. Local stack only.
import { randomUUID } from "node:crypto";
import { SERVICE_KEY, SUPABASE_URL, serviceClient } from "./helpers";

// tenantDb() builds its client from these, as in the app.
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
// Register values are encrypted with DATA_ENCRYPTION_KEY: the tests write through the same codec as
// the app, so they must run with the app's key (docs/runbook.md "Isolation tests"). Without one, a
// fixed key for this local process only (the app-facing suites then need OCT_TEST_ENCRYPTION=off).
process.env.DATA_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");

export const actor = { actor: "admin:register-test@fictional.test", via: "test", reason: "Recorded from the paper register (fictional)" };

/** Insert one register row as the app does (company-scoped client: id, blind indexes, encryption). */
export async function encInsert(companyId: string, table: string, row: Record<string, unknown>): Promise<string> {
  const d = await db(companyId);
  const { company_id: _c, ...rest } = row;
  void _c;
  const { data, error } = await (d.from(table as never) as unknown as { insert: (r: unknown) => { select: (c: string) => { single: () => Promise<{ data: { id: string } | null; error: { message: string } | null }> } } })
    .insert(rest)
    .select("id")
    .single();
  if (error || !data) throw new Error(`${table}: ${error?.message}`);
  return data.id;
}

export async function newCompany(label: string): Promise<string> {
  const { data, error } = await serviceClient()
    .from("companies")
    .insert({ name: `${label} ${randomUUID().slice(0, 6)} (fictional)`, short_name: label.slice(0, 40), require_mfa: false, plan: "self_host" })
    .select("id")
    .single();
  if (error) throw new Error(`company: ${error.message}`);
  return data.id as string;
}

export async function db(companyId: string) {
  const { tenantDb } = await import("@/lib/tenant-db");
  return tenantDb(companyId);
}

/** Two fictional holders, the four classes and a 20-BSPCE pool of the acceptance scenario. */
export async function scenarioSetup(companyId: string) {
  const { createAccount, createClass, createPool, addAuthorization } = await import("@/lib/register/setup.server");
  const d = await db(companyId);
  const holderA = await createAccount(d, { kind: "individual", first_name: "Ana", last_name: "Fictive" }, actor);
  const holderB = await createAccount(d, { kind: "legal_entity", legal_name: "Fonds Imaginaire SAS", legal_form: "SAS" }, actor);
  const ao = await createClass(d, { code: "AO", name: "Actions ordinaires", kind: "ordinary_share", nominal_value: 1, created_on: "2024-01-01" }, actor);
  const p2 = await createClass(d, { code: "ADP-A", name: "Actions de préférence A", kind: "preference_share", nominal_value: 1, created_on: "2024-01-01", characteristics: "Fictional: 1 vote, liquidation preference 1x" }, actor);
  const air = await createClass(d, { code: "BSA-AIR-24", name: "BSA AIR 2024", kind: "bsa_air", underlying_class_id: p2.id, created_on: "2024-01-01" }, actor);
  const bspce = await createClass(d, { code: "BSPCE-24", name: "BSPCE 2024", kind: "bspce", underlying_class_id: ao.id, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1, exercise_price: 1, created_on: "2024-01-01" }, actor);
  const pool = await createPool(d, { name: "Plan BSPCE 2024", security_class_id: bspce.id }, actor);
  await addAuthorization(d, { pool_id: pool.id, quantity: 20, authorized_on: "2024-01-15", resolution: "AGE 15/01/2024, 3e résolution (fictional)" }, actor);
  return { d, holderA, holderB, ao, p2, air, bspce, pool };
}
