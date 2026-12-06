import "server-only";
import type { User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { ensureProfile } from "@/lib/accounts.server";
import { tenantDb } from "@/lib/tenant-db";

/** Hosted signup: a new company (MFA required for its admins) with the caller as owner. */
export async function createCompanyWithOwner(
  user: User,
  input: { name: string; shortName: string; country: string | null; currency: string }
): Promise<{ id: string; name: string }> {
  const email = (user.email ?? "").toLowerCase();
  await ensureProfile(user.id, email, (user.user_metadata?.full_name as string) || null);
  const { data: company, error } = await createAdminClient()
    .from("companies")
    .insert({
      name: input.name,
      short_name: input.shortName,
      country: input.country,
      currency: input.currency,
      plan: "free",
      require_mfa: true,
      created_by: user.id,
    })
    .select("id, name")
    .single();
  if (error) throw new Error(error.message);
  const { error: memberError } = await tenantDb(company.id).from("company_members").insert({
    user_id: user.id,
    role: "owner",
    email,
    full_name: (user.user_metadata?.full_name as string) || null,
    updated_by: `self:${email}`,
    changed_via: "signup",
    change_reason: "Created the company",
  });
  if (memberError) throw new Error(memberError.message);
  return company;
}
