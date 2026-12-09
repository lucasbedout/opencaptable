import "server-only";
import { isHostedMode } from "@/lib/public-help";
import { tenantDb, type TenantDb } from "@/lib/tenant-db";
import type { MemberStatus } from "@/lib/database.types";

// Invitations must be accepted (hosted). A membership created for someone else (admin invite, add
// member with a grant, imports, agent tools) starts as 'invited': until the person accepts, RLS
// (public.is_member / is_company_admin) and the app (lib/tenant.ts membershipsOf) treat them as not
// a member of that company. After sign-in they see one card per invitation first (/invitations).
//   accept  -> 'active' (audited by the members trigger)
//   decline -> the membership is removed (kept as 'declined' when equity was already recorded for
//              them) and the company cannot invite that address again for 30 days.
// A self-hosted install is one company run by its operator: people it adds are members at once.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const INVITATION_WARNING = "OpenCaptable does not check who runs a company: accept only if you know them.";
export const DECLINED_MESSAGE = "This person declined an invitation from this company. You can invite them again 30 days after they declined.";

/** Status of a membership created for someone else (never the company creator, never self-host). */
export function newMemberStatus(): MemberStatus {
  return isHostedMode() ? "invited" : "active";
}

/** Did this address decline an invitation from this company in the last 30 days? */
export async function declinedRecently(db: TenantDb, email: string): Promise<boolean> {
  const { data, error } = await db.rpc<boolean>("invite_declined_recently", { p_email: email });
  if (error) throw new Error(`invite_declined_recently: ${error.message}`);
  return data === true;
}

export class InvitationError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Accept the caller's own invitation to this company. */
export async function acceptInvitation(user: { id: string; email?: string | null }, companyId: string): Promise<void> {
  if (!UUID_RE.test(companyId) || !UUID_RE.test(user.id)) throw new InvitationError("Invitation not found", 404);
  const { data, error } = await tenantDb(companyId)
    .from("company_members")
    .update({
      status: "active",
      accepted_at: new Date().toISOString(),
      updated_by: `self:${(user.email ?? "").toLowerCase()}`,
      changed_via: "invitation",
      change_reason: "Accepted the invitation",
    })
    .eq("user_id", user.id)
    .eq("status", "invited")
    .select("user_id");
  if (error) throw new InvitationError(`Could not accept the invitation: ${error.message}`, 500);
  if (!data || data.length === 0) throw new InvitationError("Invitation not found", 404);
}

/** Decline the caller's own invitation to this company. */
export async function declineInvitation(user: { id: string; email?: string | null }, companyId: string): Promise<"removed" | "kept"> {
  if (!UUID_RE.test(companyId) || !UUID_RE.test(user.id)) throw new InvitationError("Invitation not found", 404);
  const { data, error } = await tenantDb(companyId).rpc<string>("decline_invitation", {
    p_user: user.id,
    p_actor: `self:${(user.email ?? "").toLowerCase()}`,
  });
  if (error) throw new InvitationError(`Could not decline the invitation: ${error.message}`, 500);
  if (data === "not_found") throw new InvitationError("Invitation not found", 404);
  return data === "kept" ? "kept" : "removed";
}
