import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { tenantDb, UUID_RE } from "@/lib/tenant-db";
import type { MemberRole } from "@/lib/database.types";
import {
  findMatchingHash,
  generateRecoveryCodes,
  hashRecoveryCode,
  mfaResetAuditRow,
  normalizeRecoveryCode,
  recoveryPepper,
  type MfaResetEvent,
} from "@/lib/mfa-recovery";
import { secondFactorsToDelete } from "@/lib/mfa-factors";

// Authenticator recovery, per login (not company data). Every function takes the user id the
// caller already proved: the signed-in user for their own codes, or a member of the owner's
// company (checked through the tenant client) for an owner reset. Codes are returned once, by
// issueRecoveryCodes, and never logged.

export class RecoveryError extends Error {
  constructor(message: string, public status = 500) {
    super(message);
  }
}

function checkUser(userId: string) {
  if (!UUID_RE.test(userId)) throw new RecoveryError("Invalid user id", 400);
}

function pepper(): string {
  const p = recoveryPepper();
  if (!p) throw new RecoveryError("Recovery codes are not configured on this server (RECOVERY_CODE_PEPPER).", 503);
  return p;
}

/** A fresh set of codes for this login. Every older code stops working. Show the result once. */
export async function issueRecoveryCodes(userId: string): Promise<string[]> {
  checkUser(userId);
  const key = pepper();
  const codes = generateRecoveryCodes();
  const { error } = await createAdminClient().rpc("mfa_replace_recovery_codes", {
    p_user: userId,
    p_hashes: codes.map((c) => hashRecoveryCode(c, userId, key)),
  });
  if (error) throw new RecoveryError(`Could not save the recovery codes: ${error.message}`);
  return codes;
}

/** Unused codes left for this login. */
export async function remainingRecoveryCodes(userId: string): Promise<number> {
  checkUser(userId);
  const { count, error } = await createAdminClient()
    .from("mfa_recovery_codes")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .is("used_at", null);
  if (error) throw new RecoveryError(error.message);
  return count ?? 0;
}

/** Remove every code of this login (used after an owner reset). */
export async function invalidateRecoveryCodes(userId: string): Promise<void> {
  checkUser(userId);
  const { error } = await createAdminClient().rpc("mfa_replace_recovery_codes", { p_user: userId, p_hashes: [] });
  if (error) throw new RecoveryError(`Could not invalidate the recovery codes: ${error.message}`);
}

/**
 * Spend one code of this login. true only when the code matched an unused code AND this call
 * marked it used (two concurrent requests with the same code: exactly one wins).
 */
export async function consumeRecoveryCode(userId: string, typed: unknown): Promise<boolean> {
  checkUser(userId);
  const code = normalizeRecoveryCode(typed);
  const key = pepper();
  const db = createAdminClient();
  const { data, error } = await db.from("mfa_recovery_codes").select("id, code_hash").eq("user_id", userId).is("used_at", null);
  if (error) throw new RecoveryError(error.message);
  const rows = data ?? [];
  // A malformed code still runs one comparison pass, so the answer time does not tell it apart.
  const candidate = code ? hashRecoveryCode(code, userId, key) : "0".repeat(64);
  const i = findMatchingHash(candidate, rows.map((r) => r.code_hash));
  if (!code || i < 0) return false;
  const { data: used, error: useError } = await db
    .from("mfa_recovery_codes")
    .update({ used_at: new Date().toISOString() })
    .eq("id", rows[i].id)
    .eq("user_id", userId)
    .is("used_at", null)
    .select("id");
  if (useError) throw new RecoveryError(useError.message);
  return (used ?? []).length === 1;
}

/**
 * Delete every second factor of this login, authenticator apps (TOTP) and passkeys (WebAuthn),
 * verified or not (admin API). Returns how many were removed.
 */
export async function deleteSecondFactors(userId: string): Promise<number> {
  checkUser(userId);
  const admin = createAdminClient().auth.admin.mfa;
  const { data, error } = await admin.listFactors({ userId });
  if (error) throw new RecoveryError(`Could not list the second factors: ${error.message}`);
  const factors = secondFactorsToDelete(data?.factors);
  for (const f of factors) {
    const { error: delError } = await admin.deleteFactor({ id: f.id, userId });
    if (delError) throw new RecoveryError(`Could not remove a second factor: ${delError.message}`);
  }
  return factors.length;
}

/** Sign this login out of every session but `keepSessionId`. Never throws: the reset already happened. */
export async function revokeSessions(userId: string, keepSessionId: string | null): Promise<boolean> {
  checkUser(userId);
  const keep = keepSessionId && UUID_RE.test(keepSessionId) ? keepSessionId : undefined;
  const { error } = await createAdminClient().rpc("mfa_revoke_sessions", { p_user: userId, p_keep: keep });
  if (error) {
    console.error("[mfa-recovery] revoke sessions failed:", error.message);
    return false;
  }
  return true;
}

/** The companies of this login and its role in each (ids and roles only, no company data). */
export async function loginCompanyRoles(userId: string): Promise<{ companyId: string; role: MemberRole }[]> {
  checkUser(userId);
  const { data, error } = await createAdminClient().from("company_members").select("company_id, role").eq("user_id", userId);
  if (error) throw new RecoveryError(error.message);
  return (data ?? []).map((m) => ({ companyId: m.company_id, role: m.role }));
}

/** One audit entry per company, each through that company's tenant client. Failures are logged. */
export async function auditMfaReset(event: MfaResetEvent, actor: string, companyIds: string[]): Promise<void> {
  const row = mfaResetAuditRow(event, actor);
  await Promise.all(
    [...new Set(companyIds)].map(async (companyId) => {
      const { error } = await tenantDb(companyId).from("equity_audit_log").insert(row);
      if (error) console.error("[mfa-recovery] audit write failed:", error.message);
    })
  );
}
