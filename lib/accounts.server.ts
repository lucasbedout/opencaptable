import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { UUID_RE } from "@/lib/tenant-db";

// Global identity operations (auth logins and profiles). A login is shared by every company the
// person belongs to, so nothing here returns company data, and nothing here returns what another
// company knows about the person (their name there, their role, their grants).

export class AccountError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  return EMAIL_RE.test(e) && e.length <= 254 ? e : null;
}

/** The login id for an email, or null. Profiles mirror auth users (same id, same email). */
export async function findLoginByEmail(email: string): Promise<string | null> {
  const db = createAdminClient();
  const { data: profile, error } = await db.from("profiles").select("id").eq("email", email.toLowerCase()).maybeSingle();
  if (error) throw new AccountError(error.message, 500);
  if (profile) return profile.id;
  // A login can exist without a profile (profile row lost, or created by Supabase directly).
  for (let page = 1; page <= 50; page++) {
    const { data, error: listError } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (listError) throw new AccountError(listError.message, 500);
    const hit = data.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

/** Make sure a profile row exists for a login (global identity: id + email). */
export async function ensureProfile(userId: string, email: string, fullName: string | null): Promise<void> {
  if (!UUID_RE.test(userId)) throw new AccountError("Invalid user id");
  const db = createAdminClient();
  const { data } = await db.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (data) return;
  const { error } = await db.from("profiles").insert({ id: userId, email: email.toLowerCase(), full_name: fullName, role: "user" });
  if (error) throw new AccountError(`Could not create the profile: ${error.message}`, 500);
}

/**
 * The login for this email, created when missing (email confirmed, no email sent).
 * Returns { userId, created }. `created` is false when the person already has a login, possibly
 * in another company; callers must not reveal that difference to the inviting company.
 */
export async function ensureLogin(email: string, fullName: string | null, createdBy: string): Promise<{ userId: string; created: boolean }> {
  const existing = await findLoginByEmail(email);
  if (existing) {
    await ensureProfile(existing, email, fullName);
    return { userId: existing, created: false };
  }
  const db = createAdminClient();
  const { data, error } = await db.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: fullName ?? undefined, created_by: createdBy },
  });
  if (error || !data.user) throw new AccountError(error?.message ?? "Could not create the login", 500);
  try {
    await ensureProfile(data.user.id, email, fullName);
  } catch (e) {
    await db.auth.admin.deleteUser(data.user.id);
    throw e;
  }
  return { userId: data.user.id, created: true };
}

/** How many companies this login belongs to. */
export async function membershipCount(userId: string): Promise<number> {
  const { count, error } = await createAdminClient()
    .from("company_members")
    .select("company_id", { count: "exact", head: true })
    .eq("user_id", userId);
  if (error) throw new AccountError(error.message, 500);
  return count ?? 0;
}

/**
 * Move a login to a new email. Only allowed for a person who belongs to exactly one company: a
 * company must not change how someone signs in to another company. While the person has not
 * accepted the invitation, only a login that never signed in (a typo fixed right after adding them):
 * a company has no say over a login someone already uses.
 */
export async function changeLoginEmail(userId: string, oldEmail: string, newEmail: string): Promise<void> {
  if ((await membershipCount(userId)) !== 1)
    throw new AccountError("This person also belongs to another company. They change their login email themselves.", 409);
  const db = createAdminClient();
  const { data: member, error: memberError } = await db.from("company_members").select("status").eq("user_id", userId).maybeSingle();
  if (memberError) throw new AccountError(memberError.message, 500);
  if (member?.status !== "active") {
    const { data: login, error: loginError } = await db.auth.admin.getUserById(userId);
    if (loginError) throw new AccountError(loginError.message, 500);
    if (login.user?.last_sign_in_at)
      throw new AccountError("This person has not accepted the invitation yet. They change their login email themselves.", 409);
  }
  if (await findLoginByEmail(newEmail)) throw new AccountError(`${newEmail} is already used by another login.`, 409);
  const { error: authError } = await db.auth.admin.updateUserById(userId, { email: newEmail, email_confirm: true });
  if (authError) throw new AccountError(`Could not change the login email: ${authError.message}`, 500);
  // The profiles trigger copies the new email into every membership (here: one).
  const { error } = await db.from("profiles").update({ email: newEmail, updated_at: new Date().toISOString() }).eq("id", userId);
  if (error) {
    await db.auth.admin.updateUserById(userId, { email: oldEmail, email_confirm: true });
    throw new AccountError(`Could not change the profile email: ${error.message}`, 500);
  }
}

// ---------------------------------------------------------------------------
// Invite wording in the sign-in email
// ---------------------------------------------------------------------------
// Supabase sends every magic link with one template. The template reads {{ .Data.invite_company }}
// and {{ .Data.invite_from }} (the login's user metadata) to say who invited the person to which
// company. They are set right before an invite email and removed right after it is sent (Supabase
// renders the email during the request), and again at sign-in as a backstop, so a later ordinary
// sign-in email never names an inviter or a company. Identity data only: the company name and the
// inviter's name, nothing about grants.

const INVITE_KEYS = ["invite_company", "invite_from"] as const;

export async function setInviteContext(userId: string, invite: { company: string; from: string }): Promise<void> {
  if (!UUID_RE.test(userId)) throw new AccountError("Invalid user id");
  const { error } = await createAdminClient().auth.admin.updateUserById(userId, {
    user_metadata: { invite_company: invite.company.slice(0, 120), invite_from: invite.from.slice(0, 120) },
  });
  if (error) throw new AccountError(`Could not prepare the invite email: ${error.message}`, 500);
}

/** Remove the invite wording right after the invite email went out. Never throws; reports success. */
export async function clearInviteContextById(userId: string): Promise<boolean> {
  if (!UUID_RE.test(userId)) return false;
  try {
    const { error } = await createAdminClient().auth.admin.updateUserById(userId, {
      // null removes the key from the metadata.
      user_metadata: Object.fromEntries(INVITE_KEYS.map((k) => [k, null])),
    });
    if (error) throw error;
    return true;
  } catch (e) {
    console.error("[accounts] clear invite context", e instanceof Error ? e.message : e);
    return false;
  }
}

/** Remove the invite wording after a sign-in. No-op (no call) when there is none. Never throws. */
export async function clearInviteContext(user: { id: string; user_metadata?: Record<string, unknown> | null }): Promise<void> {
  const meta = user.user_metadata ?? {};
  if (!INVITE_KEYS.some((k) => meta[k] != null)) return;
  try {
    await createAdminClient().auth.admin.updateUserById(user.id, {
      // null removes the key from the metadata.
      user_metadata: Object.fromEntries(INVITE_KEYS.map((k) => [k, null])),
    });
  } catch (e) {
    console.error("[accounts] clear invite context", e);
  }
}
