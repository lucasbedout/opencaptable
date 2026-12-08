// requireOnboardingOwner: the one guard that relaxes MFA, for the onboarding import routes only.
import { beforeEach, describe, expect, it, vi } from "vitest";

const box: { ctx: Record<string, unknown> | null; grants: number; facts: number; failCount: boolean } = { ctx: null, grants: 0, facts: 0, failCount: false };

function fakeDb() {
  return {
    from: (table: string) => ({
      select: () => {
        const result = () =>
          box.failCount ? { count: null, error: { message: "down" } } : { count: table === "allocations" ? box.grants : box.facts, error: null };
        const q = { is: () => Promise.resolve(result()), then: (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res) };
        return q;
      },
    }),
  };
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tenant", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireCompany: async () => (box.ctx ? { ctx: box.ctx } : { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }),
  };
});
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));

const { requireOnboardingOwner } = await import("./admin-guard");

const ctx = (o: Record<string, unknown>) => ({ user: { id: "u" }, actor: "admin:x", companyId: "c", db: fakeDb(), adminRole: true, mfaRequired: true, mfaEnrolled: false, ...o });

describe("requireOnboardingOwner (second factor later)", () => {
  beforeEach(() => {
    box.grants = 0;
    box.facts = 0;
    box.failCount = false;
  });
  it("lets a not-enrolled owner in at aal1 while the company is empty (deferred)", async () => {
    box.ctx = ctx({});
    const r = await requireOnboardingOwner();
    expect("ctx" in r && r.deferred).toBe(true);
  });
  it("refuses a not-enrolled owner once the company holds an applied grant or a fact, or when the check fails", async () => {
    for (const set of [() => (box.grants = 1), () => (box.facts = 1), () => (box.failCount = true)]) {
      box.grants = 0;
      box.facts = 0;
      box.failCount = false;
      set();
      box.ctx = ctx({});
      const r = await requireOnboardingOwner();
      expect("response" in r && r.response.status).toBe(403);
      if ("response" in r) expect((await r.response.json()).error).toBe("mfa_required");
    }
  });
  it("refuses an owner WITH a second factor at aal1 (no onboarding exception)", async () => {
    box.ctx = ctx({ mfaEnrolled: true });
    const r = await requireOnboardingOwner();
    expect("response" in r && r.response.status).toBe(403);
  });
  it("full access at aal2, never for holders", async () => {
    box.ctx = ctx({ mfaRequired: false, mfaEnrolled: true });
    const ok = await requireOnboardingOwner();
    expect("ctx" in ok && ok.deferred).toBe(false);
    box.ctx = ctx({ adminRole: false, mfaRequired: false });
    const holder = await requireOnboardingOwner();
    expect("response" in holder && holder.response.status).toBe(403);
    box.ctx = null;
    const anon = await requireOnboardingOwner();
    expect("response" in anon && anon.response.status).toBe(401);
  });
});
