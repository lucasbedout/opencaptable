import "server-only";
// Scheduled expiry of register import staging, across companies. The only cross-company read is
// the list of company ids with an expired, unpurged batch (no company data); each company is then
// purged through its own tenantDb, exactly as the admin "purge expired" action does.
import { timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { tenantDb } from "@/lib/tenant-db";
import { purgeExpiredStaging } from "./import.server";

/** True when the request carries `Authorization: Bearer <CRON_SECRET>` (what Vercel Cron sends). */
export function isCronRequest(request: Request, secret = process.env.CRON_SECRET?.trim() ?? ""): boolean {
  if (secret.length < 16) return false;
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function purgeAllExpiredStaging(now = new Date()) {
  const { data, error } = await createAdminClient()
    .from("register_import_batches")
    .select("company_id")
    .lt("staging_expires_at", now.toISOString())
    .is("purged_at", null)
    .limit(1000);
  if (error) throw new Error("could not list expired staging");
  const companies = [...new Set((data ?? []).map((r) => r.company_id as string))];
  let purged = 0;
  const failed: string[] = [];
  for (const c of companies) {
    try {
      purged += (await purgeExpiredStaging(tenantDb(c), now)).purged;
    } catch {
      failed.push(c);
    }
  }
  return { companies: companies.length, purged, failed: failed.length };
}
