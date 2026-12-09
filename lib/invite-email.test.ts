import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The invite email guard with the database counter, the mailer and the alert sender replaced by
// fakes. The fake counter follows public.reserve_invite_email: insert, then count every row that is
// not 'paused' (this one included). The real function is exercised by tests/isolation/invite-limits.

const { box } = vi.hoisted(() => ({
  box: {
    hosted: true,
    mails: [] as { email: string; invite?: { inviterName: string } }[],
    alerts: [] as string[],
    buckets: new Map<string, number>(),
    mailError: null as string | null,
  },
}));

vi.mock("@/lib/magic-link.server", () => ({
  sendMagicLink: async (email: string, opts: { invite?: { inviterName: string } }) => {
    box.mails.push({ email, invite: opts.invite });
    return box.mailError;
  },
}));
vi.mock("@/lib/monitoring.server", () => ({
  sendAlert: async (text: string) => {
    box.alerts.push(text);
    return true;
  },
}));
vi.mock("@/lib/rate-limit.server", () => ({
  rateLimit: async (bucket: string, max: number) => {
    const n = (box.buckets.get(bucket) ?? 0) + 1;
    box.buckets.set(bucket, n);
    return n <= max;
  },
}));
vi.mock("@/lib/tenant", () => ({ isHostedMode: () => box.hosted }));
vi.mock("@/lib/app-config", () => ({ appConfig: () => ({ appUrl: "https://app.example.test/" }) }));
// Keys the recipient HMAC (lib/invite-email.server.ts inviteRecipientHmac).
process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

import { inviteRecipientHmac, inviterLabel, sendInviteEmail } from "@/lib/invite-email.server";
import type { TenantDb } from "@/lib/tenant-db";

type Row = { id: string; domain: string; status: string; at: number };
type RecipientRow = { id: string; hmac: string; status: string; at: number };

// Shared by every company of a test: the per-recipient counter is global. Follows
// public.reserve_invite_recipient: insert, then count 'pending' and 'sent' rows of that HMAC.
let recipients: RecipientRow[] = [];

function fakeCompany(createdAt: Date, name = "Oct Pentest Co") {
  const rows: Row[] = [];
  const db = {
    reserveInviteRecipient: async (hmac: string) => {
      const now = Date.now();
      const row = { id: `x${recipients.length + 1}`, hmac, status: "pending", at: now };
      recipients.push(row);
      const live = recipients.filter((r) => r.hmac === hmac && (r.status === "pending" || r.status === "sent") && r.at > now - 7 * 86400_000);
      return { id: row.id, sent_last_24h: live.filter((r) => r.at > now - 86400_000).length, sent_last_7d: live.length };
    },
    settleInviteRecipient: async (id: string, status: string) => {
      recipients.find((r) => r.id === id)!.status = status;
    },
    reserveInviteEmail: async (domain: string) => {
      const now = Date.now();
      const row = { id: `r${rows.length + 1}`, domain, status: "pending", at: now };
      rows.push(row);
      const live = rows.filter((r) => r.status !== "paused");
      const day = live.filter((r) => r.at > now - 86400_000);
      return {
        id: row.id,
        company_created_at: createdAt.toISOString(),
        now: new Date(now).toISOString(),
        sent_last_24h: day.length,
        sent_first_week: live.filter((r) => r.at < createdAt.getTime() + 7 * 86400_000).length,
        domains_last_24h: [...new Set(day.map((r) => r.domain))],
      };
    },
    settleInviteEmail: async (id: string, status: string) => {
      rows.find((r) => r.id === id)!.status = status;
    },
  };
  return { rows, company: { id: "aaaa0000-0000-4000-8000-00000000000a", name, db: db as unknown as TenantDb } };
}

const invite = (i: number, domain = "acme-corp.test") => ({
  userId: `u${i}`,
  email: `person${i}@${domain}`,
  inviterName: "Mallory",
  inviterEmail: "mallory@acme-corp.test",
});

beforeEach(() => {
  recipients = [];
  box.hosted = true;
  box.mails = [];
  box.alerts = [];
  box.buckets = new Map();
  box.mailError = null;
});

describe("sendInviteEmail (the one invite email guard)", () => {
  it("new company: 10 emails go out, the 11th is held back with the admin message and one alert", async () => {
    const { rows, company } = fakeCompany(new Date(Date.now() - 20 * 60 * 1000));
    const results = [];
    for (let i = 1; i <= 12; i++) results.push(await sendInviteEmail(company, invite(i, i % 2 ? "acme-corp.test" : "paris.acme-corp.test")));
    expect(results.slice(0, 10).every((r) => r.emailSent)).toBe(true);
    expect(box.mails).toHaveLength(10);
    expect(results[10]).toEqual({
      emailSent: false,
      emailPaused: "Invite saved. We paused emails for new companies after 10 today; share the link yourself or try tomorrow.",
      emailPausedReason: "cap",
      emailError: null,
      signInUrl: "https://app.example.test/login",
    });
    expect(results[11].emailSent).toBe(false);
    expect(rows.filter((r) => r.status === "sent")).toHaveLength(10);
    expect(rows.filter((r) => r.status === "paused")).toHaveLength(2);
    // One alert per company per day, with domains only.
    expect(box.alerts).toHaveLength(1);
    expect(box.alerts[0]).toContain("Company: aaaa0000-0000-4000-8000-00000000000a");
    expect(box.alerts[0]).toContain("Invite emails counted (sent or in flight), last 24 hours: 10");
    expect(box.alerts[0]).toMatch(/Recipient domains \(last 24 hours\): (acme-corp\.test, paris\.acme-corp\.test|paris\.acme-corp\.test, acme-corp\.test)/);
    expect(box.alerts[0]).not.toContain("@");
    expect(box.alerts[0]).not.toContain("Oct Pentest Co");
  });

  it("a burst of parallel invites never sends more than the cap", async () => {
    const { company } = fakeCompany(new Date());
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => sendInviteEmail(company, invite(i))));
    expect(results.filter((r) => r.emailSent)).toHaveLength(10);
    expect(box.mails).toHaveLength(10);
  });

  it("older company: 100 a day", async () => {
    const { company } = fakeCompany(new Date(Date.now() - 60 * 86400_000));
    for (let i = 1; i <= 101; i++) await sendInviteEmail(company, invite(i));
    expect(box.mails).toHaveLength(100);
    expect(box.alerts).toHaveLength(1);
    expect(box.alerts[0]).toContain("24 hour cap (100)");
  });

  it("a failed send is reported and still counts", async () => {
    const { rows, company } = fakeCompany(new Date());
    box.mailError = "smtp down";
    const r = await sendInviteEmail(company, invite(1));
    expect(r).toMatchObject({ emailSent: false, emailError: "smtp down", emailPaused: null });
    expect(rows[0].status).toBe("failed");
  });

  it("fails closed when the counter cannot be reached: no email", async () => {
    const company = {
      id: "aaaa0000-0000-4000-8000-00000000000a",
      name: "X",
      db: {
        reserveInviteRecipient: async () => ({ id: "x1", sent_last_24h: 1, sent_last_7d: 1 }),
        settleInviteRecipient: async () => undefined,
        reserveInviteEmail: async () => Promise.reject(new Error("db down")),
      } as unknown as TenantDb,
    };
    const r = await sendInviteEmail(company, invite(1));
    expect(r.emailSent).toBe(false);
    expect(r.emailPaused).toMatch(/^Invite saved\./);
    expect(r.emailPausedReason).toBe("unavailable");
    expect(box.mails).toHaveLength(0);
  });

  it("other-domain invites: member kept, no email, not counted, no alert", async () => {
    const { rows, company } = fakeCompany(new Date());
    for (let i = 1; i <= 15; i++) {
      const r = await sendInviteEmail(company, invite(i, "themobilefirst.co"));
      expect(r).toMatchObject({
        emailSent: false,
        emailPausedReason: "other_domain",
        emailPaused: "Invite saved. We only email people at @acme-corp.test. Share the sign-in link with them yourself.",
      });
    }
    expect(box.mails).toHaveLength(0);
    expect(rows).toHaveLength(0);
    expect(box.alerts).toHaveLength(0);
    // The same-domain budget is untouched: 10 still go out.
    for (let i = 1; i <= 10; i++) expect((await sendInviteEmail(company, invite(i))).emailSent).toBe(true);
  });

  it("personal or temporary inbox inviter: no email at all, even to the same domain", async () => {
    for (const inviterEmail of ["someone@gmail.com", "Someone@Hotmail.FR", "x@euploading.com"]) {
      const { rows, company } = fakeCompany(new Date());
      const domain = inviterEmail.split("@")[1].toLowerCase();
      const r = await sendInviteEmail(company, { ...invite(1, domain), inviterEmail });
      expect(r).toMatchObject({
        emailSent: false,
        emailPausedReason: "personal_inviter",
        emailPaused: "Invite saved. Invites sent from a personal address are not emailed. Share the sign-in link yourself.",
      });
      expect(rows).toHaveLength(0);
    }
    expect(box.mails).toHaveLength(0);
    expect(box.alerts).toHaveLength(0);
  });

  it("self-host sends without the hosted caps", async () => {
    box.hosted = false;
    const { rows, company } = fakeCompany(new Date());
    for (let i = 1; i <= 12; i++) await sendInviteEmail(company, invite(i));
    expect(box.mails).toHaveLength(12);
    expect(rows).toHaveLength(0);
  });

  it("one invite email per recipient a day, across companies; held back ones are not counted for the company", async () => {
    const a = fakeCompany(new Date(Date.now() - 60 * 86400_000));
    const b = fakeCompany(new Date(Date.now() - 60 * 86400_000));
    expect((await sendInviteEmail(a.company, invite(1))).emailSent).toBe(true);
    // Same address, other company, same day: no email.
    const again = await sendInviteEmail(b.company, invite(1));
    expect(again).toEqual({
      emailSent: false,
      emailPaused: "Invite saved. This person already got an invite email today; share the link yourself.",
      emailPausedReason: "recipient_cap",
      emailError: null,
      signInUrl: "https://app.example.test/login",
    });
    // Same address, any case: same counter.
    expect((await sendInviteEmail(a.company, { ...invite(1), email: "PERSON1@acme-corp.test" })).emailPausedReason).toBe("recipient_cap");
    expect(box.mails).toHaveLength(1);
    // Not counted against company b, no alert.
    expect(b.rows).toHaveLength(0);
    expect(box.alerts).toHaveLength(0);
    // Another address still goes out.
    expect((await sendInviteEmail(b.company, invite(2))).emailSent).toBe(true);
    // Only an HMAC reaches the counter, never the address.
    for (const r of recipients) expect(r.hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(recipients.some((r) => r.hmac.includes("person"))).toBe(false);
  });

  it("three invite emails per recipient a week", async () => {
    const { company } = fakeCompany(new Date(Date.now() - 60 * 86400_000));
    const hmac = inviteRecipientHmac("person1@acme-corp.test");
    // Two sent earlier this week (more than a day ago), as the database would hold them.
    recipients.push({ id: "old1", hmac, status: "sent", at: Date.now() - 3 * 86400_000 }, { id: "old2", hmac, status: "sent", at: Date.now() - 2 * 86400_000 });
    expect((await sendInviteEmail(company, invite(1))).emailSent).toBe(true);
    recipients.find((r) => r.status === "sent" && r.at > Date.now() - 60_000)!.at = Date.now() - 25 * 3600_000;
    const fourth = await sendInviteEmail(company, invite(1));
    expect(fourth.emailPausedReason).toBe("recipient_cap");
    expect(box.mails).toHaveLength(1);
  });

  it("a company held back by its own cap does not use up the recipient's daily email", async () => {
    const { company } = fakeCompany(new Date());
    for (let i = 1; i <= 10; i++) await sendInviteEmail(company, invite(i));
    expect((await sendInviteEmail(company, invite(11))).emailPausedReason).toBe("cap");
    const other = fakeCompany(new Date(Date.now() - 60 * 86400_000));
    expect((await sendInviteEmail(other.company, invite(11))).emailSent).toBe(true);
  });

  it("the recipient HMAC: keyed, lowercased, and refused without the server secret", () => {
    expect(inviteRecipientHmac(" Person@Acme.test ")).toBe(inviteRecipientHmac("person@acme.test"));
    expect(inviteRecipientHmac("person@acme.test", Buffer.alloc(32, 1).toString("base64"))).not.toBe(inviteRecipientHmac("person@acme.test"));
    expect(() => inviteRecipientHmac("person@acme.test", "")).toThrow();
  });

  it("no email at all when the company name reads as a link (older rows)", async () => {
    const { rows, company } = fakeCompany(new Date(), "Claim your shares at evil.example");
    const r = await sendInviteEmail(company, invite(1));
    expect(r).toMatchObject({ emailSent: false, emailPausedReason: "name_link" });
    expect(r.emailPaused).toMatch(/^Invite saved\./);
    expect(box.mails).toHaveLength(0);
    expect(rows).toHaveLength(0);
    expect(recipients).toHaveLength(0);
  });

  it("an inviter name that reads as a link is left out of the email", () => {
    expect(inviterLabel("Go to evil.example", "mallory@acme-corp.test")).toBe("mallory@acme-corp.test");
    expect(inviterLabel("Mallory", "mallory@acme-corp.test")).toBe("Mallory (mallory@acme-corp.test)");
  });

  it("the email names the inviter with their email address", async () => {
    const { company } = fakeCompany(new Date());
    await sendInviteEmail(company, invite(1));
    expect(box.mails[0].invite?.inviterName).toBe("Mallory (mallory@acme-corp.test)");
    expect(inviterLabel(null, "a@b.test")).toBe("a@b.test");
    expect(inviterLabel("a@b.test", "A@B.test")).toBe("A@B.test");
    expect(inviterLabel("", "")).toBe("An admin");
  });
});

// Fence: every email to someone other than the requester goes through lib/invite-email.server.ts.
describe("invite email paths", () => {
  const ROOT = process.cwd();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs)$/.test(f) && !/\.test\.ts$/.test(f)) files.push(p.slice(ROOT.length + 1));
    }
  };
  for (const d of ["app", "lib", "components", "bin"]) walk(join(ROOT, d));
  const src = (f: string) => readFileSync(join(ROOT, f), "utf8");

  it("only the guard sends an invite email", () => {
    const withInvite = files.filter((f) => /sendMagicLink\([^)]*invite\s*:/.test(src(f)) || /\binvite:\s*\{\s*userId/.test(src(f)));
    expect(withInvite).toEqual(["lib/invite-email.server.ts"]);
  });

  it("sendMagicLink is called from the sign-in route and the guard only", () => {
    const callers = files.filter((f) => f !== "lib/magic-link.server.ts" && /sendMagicLink\(/.test(src(f)));
    expect(callers.sort()).toEqual(["app/api/auth/magic-link/route.ts", "lib/invite-email.server.ts"]);
  });

  it("no other code path asks Supabase or Resend to email someone", () => {
    const allowed: Record<string, string[]> = {
      signInWithOtp: ["lib/magic-link.server.ts"],
      "api.resend.com": ["lib/monitoring.server.ts"],
      inviteUserByEmail: [],
      resetPasswordForEmail: [],
      generateLink: [],
      reauthenticate: [],
    };
    for (const [needle, ok] of Object.entries(allowed)) {
      const hits = files.filter((f) => src(f).includes(needle));
      expect(hits, needle).toEqual(ok);
    }
  });

  it("the agent tools and the imports add holders without any email", () => {
    for (const f of ["lib/agent/tools.ts", "app/api/onboarding/import/route.ts"]) {
      expect(src(f), f).not.toMatch(/sendMagicLink|sendInviteEmail|signInWithOtp/);
    }
  });
});
