import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RECOVERY_ALPHABET,
  findMatchingHash,
  generateRecoveryCodes,
  hashRecoveryCode,
  mfaResetAuditRow,
  normalizeRecoveryCode,
  recoverAttemptAllowed,
  recoveryPepper,
  resetAuthorization,
} from "@/lib/mfa-recovery";
import { describeChange, type AuditEntry } from "@/lib/activity";

// Recovery codes: format, hashing, constant-time match, single use (against an in-memory table),
// the rate limit decision and the owner-reset authorization matrix.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const PEPPER = "test-pepper-0123456789abcdef";

// In-memory mfa_recovery_codes behind a fake service-role client.
const { table } = vi.hoisted(() => ({ table: { rows: [] as { id: number; user_id: string; code_hash: string; used_at: string | null }[], seq: 1 } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: { p_user: string; p_hashes: string[] }) => {
      if (fn !== "mfa_replace_recovery_codes") return { data: null, error: { message: "unexpected rpc" } };
      table.rows = table.rows.filter((r) => r.user_id !== args.p_user);
      for (const h of args.p_hashes) table.rows.push({ id: table.seq++, user_id: args.p_user, code_hash: h, used_at: null });
      return { data: args.p_hashes.length, error: null };
    },
    from: (name: string) => {
      if (name !== "mfa_recovery_codes") throw new Error(`unexpected table ${name}`);
      const filters: ((r: (typeof table.rows)[number]) => boolean)[] = [];
      let patch: Record<string, unknown> | null = null;
      let head = false;
      const b: Record<string, unknown> = {
        select: (_c: string, opts?: { head?: boolean }) => {
          head = !!opts?.head;
          return b;
        },
        update: (v: Record<string, unknown>) => {
          patch = v;
          return b;
        },
        eq: (c: string, v: unknown) => {
          filters.push((r) => (r as Record<string, unknown>)[c] === v);
          return b;
        },
        is: (c: string, v: unknown) => {
          filters.push((r) => (r as Record<string, unknown>)[c] === v);
          return b;
        },
        then: (resolve: (v: unknown) => unknown) => {
          const hit = table.rows.filter((r) => filters.every((f) => f(r)));
          if (patch) for (const r of hit) Object.assign(r, patch);
          return Promise.resolve(head ? { count: hit.length, error: null } : { data: hit.map((r) => ({ ...r })), error: null }).then(resolve);
        },
      };
      return b;
    },
  }),
}));

describe("generateRecoveryCodes", () => {
  it("makes 10 distinct XXXX-XXXX codes from the unambiguous alphabet", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) {
      expect(c).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
      expect(c).not.toMatch(/[01IO]/);
    }
    expect(RECOVERY_ALPHABET).toHaveLength(32);
  });

  it("stays unique across many sets", () => {
    const all = new Set<string>();
    for (let i = 0; i < 200; i++) for (const c of generateRecoveryCodes()) all.add(c);
    expect(all.size).toBe(2000);
  });

  it("retries a duplicate draw instead of returning fewer codes", () => {
    let n = 0;
    const rand = (size: number) => Buffer.alloc(size, n++ < 2 ? 0 : n); // first two draws identical
    const codes = generateRecoveryCodes(3, rand);
    expect(new Set(codes).size).toBe(3);
  });
});

describe("normalizeRecoveryCode", () => {
  it("accepts case, spaces and dashes", () => {
    expect(normalizeRecoveryCode("abcd-efgh")).toBe("ABCDEFGH");
    expect(normalizeRecoveryCode(" ABCD EFGH ")).toBe("ABCDEFGH");
  });
  it("refuses malformed input", () => {
    for (const bad of ["", "ABCD-EFG", "ABCD-EFGHJ", "ABCD-EFG0", "ABCD-EFGI", 12345678, null, "A".repeat(50)])
      expect(normalizeRecoveryCode(bad)).toBeNull();
  });
});

describe("hashing", () => {
  it("is a keyed hex digest, stable across typed forms, bound to the login", () => {
    const h = hashRecoveryCode("ABCD-EFGH", USER, PEPPER);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRecoveryCode("abcd efgh", USER, PEPPER)).toBe(h);
    expect(hashRecoveryCode("ABCD-EFGH", OTHER_USER, PEPPER)).not.toBe(h);
    expect(hashRecoveryCode("ABCD-EFGH", USER, PEPPER + "x")).not.toBe(h);
    expect(h).not.toContain("ABCDEFGH");
  });

  it("findMatchingHash finds the match and nothing else", () => {
    const stored = ["AAAA-AAAA", "BBBB-BBBB", "CCCC-CCCC"].map((c) => hashRecoveryCode(c, USER, PEPPER));
    expect(findMatchingHash(hashRecoveryCode("BBBB-BBBB", USER, PEPPER), stored)).toBe(1);
    expect(findMatchingHash(hashRecoveryCode("DDDD-DDDD", USER, PEPPER), stored)).toBe(-1);
    expect(findMatchingHash("zz", stored)).toBe(-1);
    expect(findMatchingHash(stored[0], [])).toBe(-1);
  });

  it("recoveryPepper prefers RECOVERY_CODE_PEPPER, falls back to SECRETS_ENCRYPTION_KEY, refuses short or none", () => {
    expect(recoveryPepper({ RECOVERY_CODE_PEPPER: "p".repeat(32), SECRETS_ENCRYPTION_KEY: "s".repeat(44) })).toBe("p".repeat(32));
    expect(recoveryPepper({ SECRETS_ENCRYPTION_KEY: "s".repeat(44) })).toBe("s".repeat(44));
    expect(recoveryPepper({ RECOVERY_CODE_PEPPER: "short" })).toBeNull();
    expect(recoveryPepper({})).toBeNull();
  });
});

describe("issue / consume (single use)", () => {
  beforeEach(() => {
    table.rows = [];
    vi.stubEnv("RECOVERY_CODE_PEPPER", PEPPER);
  });

  it("stores hashes only, each code works once, a new set voids the old one", async () => {
    const { issueRecoveryCodes, consumeRecoveryCode, remainingRecoveryCodes } = await import("@/lib/mfa-recovery.server");
    const codes = await issueRecoveryCodes(USER);
    expect(codes).toHaveLength(10);
    expect(table.rows).toHaveLength(10);
    for (const r of table.rows) {
      expect(r.code_hash).toMatch(/^[0-9a-f]{64}$/);
      for (const c of codes) expect(r.code_hash).not.toContain(c.replace("-", ""));
    }

    expect(await consumeRecoveryCode(USER, codes[3].toLowerCase())).toBe(true);
    expect(await consumeRecoveryCode(USER, codes[3])).toBe(false); // already used
    expect(await remainingRecoveryCodes(USER)).toBe(9);
    expect(await consumeRecoveryCode(USER, "2222-2222")).toBe(false);
    expect(await consumeRecoveryCode(USER, "not a code")).toBe(false);

    // Another login cannot use these codes.
    expect(await consumeRecoveryCode(OTHER_USER, codes[4])).toBe(false);

    const fresh = await issueRecoveryCodes(USER);
    expect(await consumeRecoveryCode(USER, codes[4])).toBe(false); // old set is gone
    expect(await consumeRecoveryCode(USER, fresh[0])).toBe(true);
    expect(await remainingRecoveryCodes(USER)).toBe(9);
  });

  it("refuses to issue codes without a server secret", async () => {
    vi.stubEnv("RECOVERY_CODE_PEPPER", "");
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", "");
    const { issueRecoveryCodes } = await import("@/lib/mfa-recovery.server");
    await expect(issueRecoveryCodes(USER)).rejects.toThrow(/not configured/);
    expect(table.rows).toHaveLength(0);
  });
});

describe("recoverAttemptAllowed (rate limit decision)", () => {
  it("allows only when both the login and the IP bucket allow", async () => {
    const seen: string[] = [];
    const limiter = (ok: Record<string, boolean>) => async (bucket: string, max: number, windowSeconds: number) => {
      seen.push(`${bucket}|${max}|${windowSeconds}`);
      return ok[bucket.split(":")[1]];
    };
    expect(await recoverAttemptAllowed(USER, "1.2.3.4", limiter({ user: true, ip: true }))).toBe(true);
    expect(seen).toEqual([`mfa-recover:user:${USER}|5|900`, "mfa-recover:ip:1.2.3.4|10|900"]);
    expect(await recoverAttemptAllowed(USER, "1.2.3.4", limiter({ user: false, ip: true }))).toBe(false);
    expect(await recoverAttemptAllowed(USER, "1.2.3.4", limiter({ user: true, ip: false }))).toBe(false);
  });
  it("fails closed when the limiter throws", async () => {
    expect(
      await recoverAttemptAllowed(USER, "1.2.3.4", async () => {
        throw new Error("db down");
      })
    ).toBe(false);
  });
});

describe("resetAuthorization (owner reset matrix)", () => {
  const ACME = "aaaa0000-0000-4000-8000-00000000000a";
  const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";
  const base = {
    callerId: USER,
    callerRole: "owner" as const,
    callerAal: "aal2" as const,
    callerOwnedCompanyIds: [ACME],
    targetId: OTHER_USER,
    targetInCompany: true,
    targetCompanyIds: [ACME],
  };
  it("owner with aal2 may reset another member of the same company", () => expect(resetAuthorization(base)).toEqual({ ok: true }));
  it("owner with aal1 gets 403", () => expect(resetAuthorization({ ...base, callerAal: "aal1" })).toMatchObject({ ok: false, status: 403 }));
  it("admin gets 403", () => expect(resetAuthorization({ ...base, callerRole: "admin" })).toMatchObject({ ok: false, status: 403 }));
  it("holder gets 403", () => expect(resetAuthorization({ ...base, callerRole: "holder" })).toMatchObject({ ok: false, status: 403 }));
  it("a target outside the company gets 404", () =>
    expect(resetAuthorization({ ...base, targetInCompany: false, targetCompanyIds: [] })).toMatchObject({ ok: false, status: 404 }));
  it("self gets 400", () => expect(resetAuthorization({ ...base, targetId: USER })).toMatchObject({ ok: false, status: 400 }));
  it("a target who also belongs to a company the caller does not own gets 409", () =>
    expect(resetAuthorization({ ...base, targetCompanyIds: [ACME, GLOBEX] })).toMatchObject({ ok: false, status: 409 }));
  it("a target in two companies both owned by the caller may be reset", () =>
    expect(resetAuthorization({ ...base, callerOwnedCompanyIds: [ACME, GLOBEX], targetCompanyIds: [ACME, GLOBEX] })).toEqual({ ok: true }));
});

describe("audit entry", () => {
  it("names the method and never carries a code", () => {
    const row = mfaResetAuditRow({ kind: "owner_reset", userId: OTHER_USER, email: "b@acme.test", name: "Bruno" }, "admin:alice@acme.test");
    expect(row).toMatchObject({ entity: "mfa_factors", entity_id: OTHER_USER, action: "UPDATE", via: "admin-ui" });
    const entry = { ...row, id: 1, created_at: "2026-12-07T00:00:00Z", approved_by: null } as AuditEntry;
    expect(describeChange(entry, { [OTHER_USER]: "Bruno" })).toBe("reset the authenticator of Bruno");
    const self = mfaResetAuditRow({ kind: "recovery_code", userId: USER, email: "a@acme.test" }, "self:a@acme.test");
    expect(describeChange({ ...self, id: 2, created_at: "", approved_by: null } as AuditEntry, {})).toBe(
      "reset their authenticator with a recovery code"
    );
  });
});
