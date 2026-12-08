import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { UUID_RE } from "@/lib/tenant-db";

// The only global webhook lookup: which companies have deliveries due now (company ids only,
// through the service-role-only RPC webhook_due_companies). The cron then delivers each company's
// rows through tenantDb(companyId) (deliver.server.ts).
export async function companiesWithDueWebhooks(limit = 50): Promise<string[]> {
  const { data, error } = await createAdminClient().rpc("webhook_due_companies", { p_limit: limit });
  if (error) throw new Error(`webhook_due_companies: ${error.message}`);
  return ((data ?? []) as unknown[]).filter((id): id is string => typeof id === "string" && UUID_RE.test(id));
}
