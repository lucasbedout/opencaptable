import "server-only";
import type { User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { ensureProfile } from "@/lib/accounts.server";
import { tenantDb } from "@/lib/tenant-db";
import { containsLinkOrEmail } from "@/lib/validation";

/** Hosted signup: a new company (MFA required for its admins) with the caller as owner. */
export async function createCompanyWithOwner(
  user: User,
  input: { name: string; shortName: string; country: string | null; currency: string }
): Promise<{ id: string; name: string }> {
  const email = (user.email ?? "").toLowerCase();
  // The owner's name is shown to the people they invite: never one that reads as a link (the login's
  // metadata name can come from Google or from the person).
  const metaName = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim().slice(0, 200) : "";
  const fullName = metaName && !containsLinkOrEmail(metaName) ? metaName : null;
  await ensureProfile(user.id, email, fullName);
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
    full_name: fullName,
    // The creator is a member at once; people added later start as 'invited'.
    status: "active",
    accepted_at: new Date().toISOString(),
    updated_by: `self:${email}`,
    changed_via: "signup",
    change_reason: "Created the company",
  });
  if (memberError) throw new Error(memberError.message);
  return company;
}
