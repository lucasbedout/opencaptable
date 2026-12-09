import "server-only";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { tenantDb, UUID_RE, type TenantDb } from "@/lib/tenant-db";
import type { DbCompany, DbMember, MemberRole } from "@/lib/database.types";
import { hasVerifiedSecondFactor } from "@/lib/mfa-factors";

// Who is calling, for which company (ADR-0006).
//
// The active company comes from the session: the `oct_company` cookie names it, and it is checked
// against the caller's memberships on EVERY request. A cookie for a company the caller does not
// belong to is ignored. Every query on company data then goes through ctx.db (tenantDb), which
// pins it to that company.

export const ACTIVE_COMPANY_COOKIE = "oct_company";

// Lives in lib/public-help.ts so the middleware can read it without server-only imports.
export { isHostedMode } from "@/lib/public-help";

export type Membership = Pick<DbMember, "company_id" | "user_id" | "role" | "email" | "full_name"> & {
  company: Pick<DbCompany, "id" | "name" | "short_name" | "currency" | "country" | "require_mfa" | "plan">;
};

export interface CompanyContext {
  user: User;
  /** Assurance level of this session: aal2 once a second factor (code or passkey) was verified. */
  aal: "aal1" | "aal2";
  memberships: Membership[];
  membership: Membership;
  companyId: string;
  company: Membership["company"];
  role: MemberRole;
  /** Owner or admin by role (MFA not considered). */
  adminRole: boolean;
  /** The company requires MFA for admins and this session is not aal2 yet. */
  mfaRequired: boolean;
  /** This login has a verified second factor (authenticator app or passkey). */
  mfaEnrolled: boolean;
  /** Owner or admin with MFA satisfied: may use admin powers. */
  isAdmin: boolean;
  /** Company-scoped service-role client. */
  db: TenantDb;
  /** "admin:<email>", written to updated_by. */
  actor: string;
  /** Invitations (other companies) waiting for this person's answer: pages show them first. */
  pendingInvitations: number;
}

/** The signed-in user (verified with the auth server) and the session's assurance level. */
export async function getSessionUser(): Promise<{ user: User; aal: "aal1" | "aal2" } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  // getClaims() verifies the JWT; aal is the assurance level of this session.
  const { data } = await supabase.auth.getClaims();
  const aal = data?.claims?.aal === "aal2" ? "aal2" : "aal1";
  return { user, aal };
}

/**
 * Every company this user belongs to: ACTIVE memberships only. An invitation the person has not
 * accepted yet ('invited') is not a membership anywhere in the app (no data, no switcher, no
 * context); see invitationsOf. Global lookup, filtered by the caller's own user id.
 */
export async function membershipsOf(userId: string): Promise<Membership[]> {
  return (await membershipRows(userId)).active;
}

/** Active memberships and the number of invitations waiting for an answer, in one query. */
export async function membershipRows(userId: string): Promise<{ active: Membership[]; invited: number }> {
  if (!UUID_RE.test(userId)) return { active: [], invited: 0 };
  const { data, error } = await createAdminClient()
    .from("company_members")
    .select("company_id, user_id, role, email, full_name, status, created_at, company:companies!inner(id, name, short_name, currency, country, require_mfa, plan)")
    .eq("user_id", userId)
    .in("status", ["active", "invited"])
    .order("created_at", { ascending: true });
  if (error) throw new Error(`memberships: ${error.message}`);
  const rows = (data ?? []) as unknown as (Membership & { status: string })[];
  return {
    active: rows.filter((m) => m.status === "active").map(({ status: _s, ...m }) => (void _s, m)),
    invited: rows.filter((m) => m.status === "invited").length,
  };
}

/** An invitation waiting for the person's answer: who invited them, to which company. */
export interface PendingInvitation {
  companyId: string;
  companyName: string;
  /** The inviter's email in that company (the admin who invited, else the owner). */
  inviterEmail: string | null;
  role: MemberRole;
  invitedAt: string;
}

/** The caller's own pending invitations (status 'invited'). Global lookup by the caller's user id. */
export async function invitationsOf(userId: string): Promise<PendingInvitation[]> {
  if (!UUID_RE.test(userId)) return [];
  const { data, error } = await createAdminClient()
    .from("company_members")
    .select("company_id, role, invited_by, approved_by, created_at, company:companies!inner(id, name)")
    .eq("user_id", userId)
    .eq("status", "invited")
    .order("created_at", { ascending: true });
  if (error) throw new Error(`invitations: ${error.message}`);
  const rows = (data ?? []) as unknown as {
    company_id: string;
    role: MemberRole;
    invited_by: string | null;
    approved_by: string | null;
    created_at: string;
    company: { id: string; name: string };
  }[];
  return Promise.all(
    rows.map(async (r) => ({
      companyId: r.company_id,
      companyName: r.company.name,
      inviterEmail: await inviterEmailOf(r.company_id, r.invited_by, r.approved_by),
      role: r.role,
      invitedAt: r.created_at,
    }))
  );
}

/**
 * Who to name as the inviter: the admin who invited (invited_by), else the admin who approved the
 * agent's change ("admin:<email>"), else the company's first owner. Only active members of that
 * company are named.
 */
async function inviterEmailOf(companyId: string, invitedBy: string | null, approvedBy: string | null): Promise<string | null> {
  const db = tenantDb(companyId);
  if (invitedBy && UUID_RE.test(invitedBy)) {
    const { data } = await db.from("company_members").select("email").eq("user_id", invitedBy).eq("status", "active").maybeSingle();
    if (data?.email) return data.email;
  }
  const approver = approvedBy?.startsWith("admin:") ? approvedBy.slice("admin:".length).trim().toLowerCase() : "";
  if (approver) {
    const { data } = await db.from("company_members").select("email").eq("email", approver).eq("status", "active").in("role", ["owner", "admin"]).maybeSingle();
    if (data?.email) return data.email;
  }
  const { data: owner } = await db
    .from("company_members")
    .select("email")
    .eq("role", "owner")
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return owner?.email ?? null;
}

function buildContext(user: User, aal: "aal1" | "aal2", memberships: Membership[], membership: Membership, pendingInvitations: number): CompanyContext {
  const adminRole = membership.role === "owner" || membership.role === "admin";
  const mfaRequired = adminRole && membership.company.require_mfa && aal !== "aal2";
  return {
    user,
    aal,
    memberships,
    membership,
    companyId: membership.company_id,
    company: membership.company,
    role: membership.role,
    adminRole,
    mfaRequired,
    mfaEnrolled: hasVerifiedSecondFactor(user.factors),
    isAdmin: adminRole && !mfaRequired,
    db: tenantDb(membership.company_id),
    actor: `admin:${user.email}`,
    pendingInvitations,
  };
}

/**
 * The caller's company context, or null when signed out or not a member of any company (an
 * invitation not accepted yet does not count).
 * The cookie only selects among the caller's own memberships.
 */
export async function getCompanyContext(): Promise<CompanyContext | null> {
  const session = await getSessionUser();
  if (!session) return null;
  const { active: memberships, invited } = await membershipRows(session.user.id);
  if (memberships.length === 0) return null;
  const wanted = (await cookies()).get(ACTIVE_COMPANY_COOKIE)?.value;
  const membership = memberships.find((m) => m.company_id === wanted) ?? memberships[0];
  return buildContext(session.user, session.aal, memberships, membership, invited);
}

type Guard = { ctx: CompanyContext } | { response: NextResponse };

/**
 * API guard. `admin: true` needs owner/admin AND, when the company requires it, a session verified
 * with a second factor (aal2; 403 mfa_required otherwise). `owner: true` needs the owner role.
 */
export async function requireCompany(opts: { admin?: boolean; owner?: boolean } = {}): Promise<Guard> {
  const session = await getSessionUser();
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const ctx = await getCompanyContext();
  if (!ctx) return { response: NextResponse.json({ error: "no_company", message: "You are not a member of any company." }, { status: 403 }) };
  if (opts.admin || opts.owner) {
    if (!ctx.adminRole || (opts.owner && ctx.role !== "owner"))
      return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    if (ctx.mfaRequired)
      return {
        response: NextResponse.json(
          { error: "mfa_required", message: "Verify your second factor first (/mfa).", redirect: "/mfa?next=/admin" },
          { status: 403 }
        ),
      };
  }
  return { ctx };
}

/**
 * One company's public descriptor. Only call with an id the caller already proved it may use
 * (an agent token's company, or a membership): this does not check access itself.
 */
export async function companyById(companyId: string): Promise<Membership["company"] | null> {
  if (!UUID_RE.test(companyId)) return null;
  const { data } = await createAdminClient()
    .from("companies")
    .select("id, name, short_name, currency, country, require_mfa, plan")
    .eq("id", companyId)
    .maybeSingle();
  return data;
}

/** When the company row was created (OCF export: stands in for the formation date, which is not recorded). Same rule as companyById. */
export async function companyCreatedAt(companyId: string): Promise<string | null> {
  if (!UUID_RE.test(companyId)) return null;
  const { data } = await createAdminClient().from("companies").select("created_at").eq("id", companyId).maybeSingle();
  return data?.created_at ?? null;
}

export const UUID = UUID_RE;
