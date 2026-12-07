// Authenticator recovery: pure rules (no I/O), so they are tested. Server side only: it uses
// node:crypto and is imported by lib/mfa-recovery.server.ts and the /api/mfa routes.
//
// Recovery codes: 10 single-use codes, "XXXX-XXXX", 8 characters from a 32-letter alphabet with no
// look-alikes (no 0/O, no 1/I). 40 bits each, and the route that takes them is rate limited.
// Only HMAC-SHA256(pepper, user id + code) is stored. The pepper is a server secret
// (RECOVERY_CODE_PEPPER, else SECRETS_ENCRYPTION_KEY): a copy of the table alone cannot be
// brute-forced offline, and a hash from one login does not match on another.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Json, MemberRole } from "@/lib/database.types";

export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 32 characters: one per 5 bits
const CODE_LEN = 8;

/** n distinct codes "XXXX-XXXX". `random` is injectable for tests (defaults to crypto.randomBytes). */
export function generateRecoveryCodes(n = RECOVERY_CODE_COUNT, random: (size: number) => Buffer = randomBytes): string[] {
  const out = new Set<string>();
  while (out.size < n) {
    const bytes = random(CODE_LEN);
    // 32 symbols: the low 5 bits of a byte are uniform, no modulo bias.
    const chars = Array.from(bytes.subarray(0, CODE_LEN), (b) => RECOVERY_ALPHABET[b & 31]).join("");
    out.add(`${chars.slice(0, 4)}-${chars.slice(4)}`);
  }
  return [...out];
}

/** The canonical form of a typed code ("abcd efgh", "ABCD-EFGH" -> "ABCDEFGH"), or null if malformed. */
export function normalizeRecoveryCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const s = raw.toUpperCase().replace(/[\s-]/g, "");
  if (s.length !== CODE_LEN) return null;
  for (const c of s) if (!RECOVERY_ALPHABET.includes(c)) return null;
  return s;
}

/** The server secret for code hashes, or null when none is set (codes then cannot be issued). */
export function recoveryPepper(env: Record<string, string | undefined> = process.env): string | null {
  const p = (env.RECOVERY_CODE_PEPPER ?? "").trim() || (env.SECRETS_ENCRYPTION_KEY ?? "").trim();
  return p.length >= 16 ? p : null;
}

/** Hex HMAC-SHA256 of a code for one login. Accepts the typed or canonical form. */
export function hashRecoveryCode(code: string, userId: string, pepper: string): string {
  const canonical = normalizeRecoveryCode(code);
  if (!canonical) throw new Error("malformed recovery code");
  return createHmac("sha256", pepper).update(`mfa-recovery:v1:${userId}:${canonical}`).digest("hex");
}

/**
 * Index of the stored hash equal to `candidate`, or -1. Every stored hash is compared with
 * timingSafeEqual (no early exit), so timing says nothing about which one matched or how close.
 */
export function findMatchingHash(candidate: string, stored: string[]): number {
  const a = Buffer.from(candidate, "hex");
  let hit = -1;
  for (let i = 0; i < stored.length; i++) {
    const b = Buffer.from(stored[i], "hex");
    const same = a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
    if (same && hit === -1) hit = i;
  }
  return hit;
}

// ---------------------------------------------------------------------------
// Rate limit for POST /api/mfa/recover: per login and per IP, fail closed.
// ---------------------------------------------------------------------------

export const RECOVER_LIMITS = { perUser: 5, perIp: 10, windowSeconds: 15 * 60 } as const;

/**
 * true when the attempt may go on. Both buckets are counted on every attempt. A limiter error
 * counts as "no" (fail closed): a broken limiter must not open unlimited guessing.
 */
export async function recoverAttemptAllowed(
  userId: string,
  ip: string,
  limiter: (bucket: string, max: number, windowSeconds: number) => Promise<boolean>
): Promise<boolean> {
  try {
    const [user, byIp] = await Promise.all([
      limiter(`mfa-recover:user:${userId}`, RECOVER_LIMITS.perUser, RECOVER_LIMITS.windowSeconds),
      limiter(`mfa-recover:ip:${ip}`, RECOVER_LIMITS.perIp, RECOVER_LIMITS.windowSeconds),
    ]);
    return user === true && byIp === true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Owner reset of another member's authenticator: who may reset whom.
// ---------------------------------------------------------------------------

export type ResetDecision =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string; message: string };

/**
 * Pure authorization for POST /api/admin/members/reset-mfa.
 * - caller: owner of the active company, with a TOTP-verified (aal2) session, whatever the
 *   company's MFA setting (this removes someone's second factor).
 * - target: another person, member of the SAME company (looked up through the tenant client).
 * - target's other companies: every one of them must also be owned by the caller. The factor is
 *   per login, so a reset weakens the person's access to all their companies; one company must
 *   not do that to another (same rule as changing a login email). The person then recovers with a
 *   recovery code, or an operator helps (docs/runbook.md "Lost authenticator").
 */
export function resetAuthorization(input: {
  callerId: string;
  callerRole: MemberRole;
  callerAal: "aal1" | "aal2";
  callerOwnedCompanyIds: string[];
  targetId: string;
  targetInCompany: boolean;
  targetCompanyIds: string[];
}): ResetDecision {
  if (input.callerRole !== "owner")
    return { ok: false, status: 403, error: "Forbidden", message: "Only an owner can reset someone's authenticator." };
  if (input.callerAal !== "aal2")
    return { ok: false, status: 403, error: "mfa_required", message: "Verify your own authenticator code first (/mfa)." };
  if (input.targetId === input.callerId)
    return { ok: false, status: 400, error: "self", message: "Use a recovery code to reset your own authenticator." };
  if (!input.targetInCompany) return { ok: false, status: 404, error: "not_found", message: "Member not found" };
  const owned = new Set(input.callerOwnedCompanyIds);
  if (input.targetCompanyIds.some((c) => !owned.has(c)))
    return {
      ok: false,
      status: 409,
      error: "other_company",
      message: "This person also belongs to another company. They reset it with a recovery code, or contact support.",
    };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Audit entries (equity_audit_log, one per company where the person is owner or admin).
// ---------------------------------------------------------------------------

export type MfaResetEvent =
  | { kind: "recovery_code"; userId: string; email: string | null }
  | { kind: "owner_reset"; userId: string; email: string | null; name: string | null };

/** The equity_audit_log row for an authenticator reset. Pure (company_id is added by tenantDb). */
export function mfaResetAuditRow(event: MfaResetEvent, actor: string) {
  const who = event.kind === "owner_reset" ? event.name || event.email || "a member" : event.email || "a member";
  return {
    actor,
    action: "UPDATE",
    entity: "mfa_factors",
    entity_id: event.userId,
    before: { authenticator: "enrolled" } as Json,
    after: { authenticator: "removed", method: event.kind } as Json,
    reason:
      event.kind === "recovery_code"
        ? `Authenticator reset with a recovery code by ${who}`
        : `Authenticator of ${who} reset by an owner`,
    via: event.kind === "recovery_code" ? "mfa-recovery" : "admin-ui",
    source_document: null,
    document_id: null,
  };
}
