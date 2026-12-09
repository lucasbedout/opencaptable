import { beforeEach, describe, expect, it, vi } from "vitest";

// Invitations must be accepted: where people go after sign-in, the per-recipient cap, and the invite
// wording removed from the login right after the invite email. The database side (status, RLS,
// declines) is exercised by tests/isolation/invitations.test.ts.

const { box } = vi.hoisted(() => ({ box: { order: [] as string[], otpError: null as string | null } }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      signInWithOtp: async () => {
        box.order.push("send");
        if (box.otpError === "throw") throw new Error("network");
        return { error: box.otpError ? { message: box.otpError } : null };
      },
    },
  }),
}));
vi.mock("@/lib/accounts.server", () => ({
  setInviteContext: async () => void box.order.push("set"),
  clearInviteContextById: async () => {
    box.order.push("clear");
    return true;
  },
}));
vi.mock("@/lib/confirm-label.server", () => ({ signCompanyLabel: () => "sig" }));
vi.mock("@/lib/app-config", () => ({ appConfig: () => ({ appUrl: "https://app.example.test" }) }));

import { invitationsPath, postSignInPath } from "@/lib/auth-redirect";
import { inviteRecipientDecision, RECIPIENT_CAP_MESSAGE, RECIPIENT_DAILY_CAP, RECIPIENT_WEEKLY_CAP } from "@/lib/invite-limits";
import { sendMagicLink } from "@/lib/magic-link.server";

beforeEach(() => {
  box.order = [];
  box.otpError = null;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
});

const member = { company_id: "c1", role: "holder", company: { require_mfa: true } };
const owner = { company_id: "c1", role: "owner", company: { require_mfa: true } };

describe("after sign-in, invitations come first", () => {
  it("pending invitations: /invitations, whatever else the person has", () => {
    expect(postSignInPath({ hosted: true, memberships: [], next: "/dashboard", pendingInvitations: 1 })).toBe("/invitations");
    expect(postSignInPath({ hosted: true, memberships: [member], next: "/dashboard", pendingInvitations: 2 })).toBe("/invitations");
    expect(postSignInPath({ hosted: true, memberships: [owner], next: "/admin", enrolled: true, pendingInvitations: 1 })).toBe("/invitations?next=%2Fadmin");
  });

  it("no invitation: unchanged", () => {
    expect(postSignInPath({ hosted: true, memberships: [], next: "/dashboard", pendingInvitations: 0 })).toBe("/onboarding");
    expect(postSignInPath({ hosted: true, memberships: [member], next: "/dashboard" })).toBe("/dashboard");
    expect(postSignInPath({ hosted: true, memberships: [owner], next: "/admin", enrolled: true })).toBe("/mfa?next=%2Fadmin");
  });

  it("invitationsPath keeps only same-site destinations", () => {
    expect(invitationsPath("/dashboard")).toBe("/invitations");
    expect(invitationsPath("/invitations?next=/x")).toBe("/invitations");
    expect(invitationsPath("//evil.example")).toBe("/invitations");
    expect(invitationsPath("/onboarding")).toBe("/invitations?next=%2Fonboarding");
  });
});

describe("per-recipient cap", () => {
  it("1 a day and 3 a week (counts include this one)", () => {
    expect(RECIPIENT_DAILY_CAP).toBe(1);
    expect(RECIPIENT_WEEKLY_CAP).toBe(3);
    expect(inviteRecipientDecision({ sentLast24h: 1, sentLast7d: 1 })).toEqual({ allowed: true });
    expect(inviteRecipientDecision({ sentLast24h: 1, sentLast7d: 3 })).toEqual({ allowed: true });
    expect(inviteRecipientDecision({ sentLast24h: 2, sentLast7d: 2 })).toEqual({ allowed: false, cap: "daily", limit: 1, count: 2 });
    expect(inviteRecipientDecision({ sentLast24h: 1, sentLast7d: 4 })).toEqual({ allowed: false, cap: "weekly", limit: 3, count: 4 });
    expect(RECIPIENT_CAP_MESSAGE).toBe("Invite saved. This person already got an invite email today; share the link yourself.");
  });
});

describe("invite wording leaves the login right after the invite email", () => {
  const invite = { userId: "11111111-1111-4111-8111-111111111111", companyName: "Acme", inviterName: "Alice (alice@acme.test)" };

  it("set, send, then clear", async () => {
    expect(await sendMagicLink("bob@acme.test", { createUser: false, invite })).toBeNull();
    expect(box.order).toEqual(["set", "send", "clear"]);
  });

  it("cleared even when sending fails or throws", async () => {
    box.otpError = "smtp down";
    expect(await sendMagicLink("bob@acme.test", { createUser: false, invite })).toBe("smtp down");
    expect(box.order).toEqual(["set", "send", "clear"]);
    box.order = [];
    box.otpError = "throw";
    await expect(sendMagicLink("bob@acme.test", { createUser: false, invite })).rejects.toThrow("network");
    expect(box.order).toEqual(["set", "send", "clear"]);
  });

  it("an ordinary sign-in link touches nothing", async () => {
    await sendMagicLink("bob@acme.test", {});
    expect(box.order).toEqual(["send"]);
  });
});
