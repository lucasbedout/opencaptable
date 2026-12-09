import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { appConfig } from "@/lib/app-config";
import { allowedEmailDomains, hasAllowedDomain, isAdminEmail } from "@/lib/auth-config";
import { tenantDb } from "@/lib/tenant-db";

// Self-host mode (HOSTED_MODE unset): the install is one company. Access keeps working from the
// environment as before multi-company:
//   NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS  people on these domains join the company on first sign-in;
//                                      empty = invite-only (an admin or an agent adds them).
//   ADMIN_EMAILS                       these people are admins of the company (the first one to
//                                      sign in on a fresh install becomes the owner).
// The company row is created on the first sign-in of a fresh install, named from env.

/** The install's company: the only one. With several (a former hosted database), none. */
export async function selfHostCompanyId(): Promise<string | null> {
  const db = createAdminClient();
  const { data, error } = await db.from("companies").select("id").order("created_at").limit(2);
  if (error) throw new Error(error.message);
  if ((data ?? []).length === 1) return data![0].id;
  if ((data ?? []).length > 1) return null;
  const cfg = appConfig();
  const { data: created, error: createError } = await db
    .from("companies")
    .insert({
      name: cfg.companyName.slice(0, 200),
      short_name: cfg.companyShortName.slice(0, 80),
      currency: /^[A-Z]{3}$/.test(cfg.currency) ? cfg.currency : "EUR",
      plan: "self_host",
      require_mfa: /^(1|true|yes)$/i.test(process.env.SELF_HOST_REQUIRE_MFA ?? ""),
    })
    .select("id")
    .single();
  if (createError) throw new Error(createError.message);
  return created.id;
}

/**
 * On sign-in in self-host mode: join the company when the env allows it, and apply ADMIN_EMAILS.
 * Returns an error message when this person may not use the install.
 */
export async function selfHostJoin(user: { id: string; email?: string; user_metadata?: Record<string, unknown> }): Promise<string | null> {
  const email = user.email?.toLowerCase();
  if (!email) return "No email on this login.";
  const companyId = await selfHostCompanyId();
  if (!companyId) return null; // several companies: memberships decide, nothing automatic
  const db = tenantDb(companyId);
  const { data: member } = await db.from("company_members").select("role").eq("user_id", user.id).maybeSingle();
  const envAdmin = isAdminEmail(email);

  if (member) {
    if (envAdmin && member.role === "holder")
      await db.from("company_members").update({ role: "admin", updated_by: "system:ADMIN_EMAILS", changed_via: "sign-in", change_reason: "Listed in ADMIN_EMAILS" }).eq("user_id", user.id);
    return null;
  }

  const inviteOnly = allowedEmailDomains().length === 0;
  if (inviteOnly && !envAdmin) return "This app is invite-only. Ask an admin to add you.";
  if (!inviteOnly && !hasAllowedDomain(email) && !envAdmin) return "Access restricted to the company's email domains.";

  const { count } = await db.from("company_members").select("user_id", { count: "exact", head: true }).in("role", ["owner"]);
  const role = envAdmin ? ((count ?? 0) === 0 ? "owner" : "admin") : "holder";
  const { error } = await db.from("company_members").insert({
    user_id: user.id,
    email,
    full_name: (user.user_metadata?.full_name as string) || null,
    role,
    // Self-host: the person signed in themselves (domain allow-list or ADMIN_EMAILS).
    status: "active",
    accepted_at: new Date().toISOString(),
    updated_by: `self:${email}`,
    changed_via: "sign-in",
    change_reason: "First sign-in",
  });
  return error ? `Could not join the company: ${error.message}` : null;
}
