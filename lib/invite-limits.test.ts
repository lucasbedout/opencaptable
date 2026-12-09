import { describe, expect, it } from "vitest";
import { isDisposableDomain, isDisposableEmail, emailDomainOf, EXTRA_DOMAINS, DISPOSABLE_EMAIL_MESSAGE } from "@/lib/disposable-email.server";
import vendored from "@/lib/disposable-email/domains.json";
import { FREE_MAIL_DOMAINS, inviteDomainDecision, isFreeMailDomain, isSameOrSubdomain } from "@/lib/invite-domain";
import {
  COMPANY_DAILY_CAP,
  NEW_COMPANY_DAILY_CAP,
  NEW_COMPANY_TOTAL_CAP,
  companyAgeLabel,
  inviteCapAlertText,
  inviteCapDecision,
  invitePausedMessage,
  isNewCompany,
} from "@/lib/invite-limits";

const DAY = 24 * 3600 * 1000;
const NOW = new Date("2026-12-08T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("disposable email domains", () => {
  it("blocks the domain seen in the 2026-12-08 incident, any case, trailing dot, subdomains", () => {
    expect(EXTRA_DOMAINS).toContain("euploading.com");
    expect(isDisposableEmail("pentest@euploading.com")).toBe(true);
    expect(isDisposableEmail("Pentest@EUPLOADING.COM")).toBe(true);
    expect(isDisposableEmail("x@euploading.com.")).toBe(true);
    expect(isDisposableEmail("x@mx.euploading.com")).toBe(true);
    expect(isDisposableEmail("x@a.b.mailinator.com")).toBe(true);
  });

  it("does not match look-alikes, parents or the bare TLD", () => {
    expect(isDisposableEmail("x@noteuploading.com")).toBe(false);
    expect(isDisposableEmail("x@euploading.com.example.org")).toBe(false);
    expect(isDisposableDomain("com")).toBe(false);
    expect(isDisposableDomain("com", new Set(["com"]))).toBe(false);
    expect(isDisposableEmail("no-at-sign")).toBe(false);
    expect(isDisposableEmail("")).toBe(false);
  });

  it("lets ordinary work and personal providers through", () => {
    for (const d of ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "fastmail.com", "gmx.de", "orange.fr", "free.fr", "laposte.net", "themobilefirst.co", "opencaptable.dev"])
      expect(isDisposableDomain(d), d).toBe(false);
  });

  it("vendored list is clean: lower case domains, sorted, no duplicates, large enough", () => {
    const list = vendored as string[];
    expect(list.length).toBeGreaterThan(5000);
    expect(new Set(list).size).toBe(list.length);
    expect([...list].sort()).toEqual(list);
    for (const d of list) expect(d).toMatch(/^[a-z0-9.-]+\.[a-z0-9-]+$/);
    expect(list).toContain("mailinator.com");
  });

  it("emailDomainOf takes the part after the last @", () => {
    expect(emailDomainOf("a@b@Example.COM")).toBe("example.com");
    expect(emailDomainOf("nobody")).toBe("");
  });

  it("the refusal message is the agreed wording, no dashes", () => {
    expect(DISPOSABLE_EMAIL_MESSAGE).toBe("Use your work or personal email. Temporary inbox services are not accepted.");
  });
});

describe("invite email caps", () => {
  const young = ago(2 * DAY);
  const old = ago(30 * DAY);

  it("caps are the agreed numbers", () => {
    expect([NEW_COMPANY_DAILY_CAP, NEW_COMPANY_TOTAL_CAP, COMPANY_DAILY_CAP]).toEqual([10, 25, 100]);
  });

  it("a company is new for exactly 7 days", () => {
    expect(isNewCompany(ago(7 * DAY - 1), NOW)).toBe(true);
    expect(isNewCompany(ago(7 * DAY), NOW)).toBe(false);
  });

  it("new company: the 10th email of the day goes out, the 11th is held back", () => {
    expect(inviteCapDecision({ companyCreatedAt: young, now: NOW, sentLast24h: 10, sentFirstWeek: 10 })).toEqual({ allowed: true, newCompany: true });
    expect(inviteCapDecision({ companyCreatedAt: young, now: NOW, sentLast24h: 11, sentFirstWeek: 11 })).toEqual({
      allowed: false,
      newCompany: true,
      cap: "daily",
      limit: 10,
      count: 11,
    });
  });

  it("new company: 25 emails in the first week at most, even when today is quiet", () => {
    expect(inviteCapDecision({ companyCreatedAt: young, now: NOW, sentLast24h: 1, sentFirstWeek: 25 }).allowed).toBe(true);
    expect(inviteCapDecision({ companyCreatedAt: young, now: NOW, sentLast24h: 1, sentFirstWeek: 26 })).toMatchObject({ allowed: false, cap: "first_week", limit: 25 });
  });

  it("older company: 100 per rolling 24 hours, first-week count ignored", () => {
    expect(inviteCapDecision({ companyCreatedAt: old, now: NOW, sentLast24h: 100, sentFirstWeek: 400 })).toEqual({ allowed: true, newCompany: false });
    expect(inviteCapDecision({ companyCreatedAt: old, now: NOW, sentLast24h: 101, sentFirstWeek: 0 })).toMatchObject({ allowed: false, cap: "daily", limit: 100 });
  });

  it("the admin message says the invite is saved and what to do", () => {
    const d = inviteCapDecision({ companyCreatedAt: young, now: NOW, sentLast24h: 11, sentFirstWeek: 11 });
    if (d.allowed) throw new Error("expected a cap");
    expect(invitePausedMessage(d)).toBe("Invite saved. We paused emails for new companies after 10 today; share the link yourself or try tomorrow.");
    const w = inviteCapDecision({ companyCreatedAt: young, now: NOW, sentLast24h: 3, sentFirstWeek: 26 });
    if (w.allowed) throw new Error("expected a cap");
    expect(invitePausedMessage(w)).toMatch(/^Invite saved\. We paused emails for new companies after 25 in their first week/);
    for (const m of [invitePausedMessage(d), invitePausedMessage(w)]) expect(m).not.toMatch(/[\u2013\u2014]/);
  });

  it("the operator alert holds ids, age, counts and domains, never an address", () => {
    const d = inviteCapDecision({ companyCreatedAt: ago(20 * 60 * 1000), now: NOW, sentLast24h: 11, sentFirstWeek: 11 });
    if (d.allowed) throw new Error("expected a cap");
    const text = inviteCapAlertText({
      companyId: "aaaa0000-0000-4000-8000-00000000000a",
      companyCreatedAt: ago(20 * 60 * 1000),
      now: NOW,
      decision: d,
      sentLast24h: 10,
      sentFirstWeek: 10,
      domains: ["gmail.com", "themobilefirst.co"],
    });
    expect(text.split("\n")[0]).toBe("Invite email cap reached");
    expect(text).toContain("Company: aaaa0000-0000-4000-8000-00000000000a");
    expect(text).toContain("Company age: 0 hours (new company)");
    expect(text).toContain("Invite emails counted (sent or in flight), last 24 hours: 10");
    expect(text).toContain("Recipient domains (last 24 hours): gmail.com, themobilefirst.co");
    expect(text).not.toContain("@");
  });

  it("age label", () => {
    expect(companyAgeLabel(ago(3 * DAY + 4 * 3600_000), NOW)).toBe("3 days 4 hours");
    expect(companyAgeLabel(ago(5 * 3600_000), NOW)).toBe("5 hours");
  });
});

describe("invite same-domain rule", () => {
  it("same domain and subdomains of the inviter's domain are emailed, any case", () => {
    expect(inviteDomainDecision("acme.fr", "acme.fr")).toEqual({ allowed: true });
    expect(inviteDomainDecision("Acme.FR", "acme.fr.")).toEqual({ allowed: true });
    expect(inviteDomainDecision("acme.fr", "paris.ACME.fr")).toEqual({ allowed: true });
    expect(isSameOrSubdomain("a.b.acme.fr", "acme.fr")).toBe(true);
  });

  it("another domain, a parent or a look-alike is not emailed", () => {
    for (const r of ["gmail.com", "themobilefirst.co", "notacme.fr", "acme.fr.evil.com", "fr"]) {
      expect(inviteDomainDecision("acme.fr", r), r).toEqual({
        allowed: false,
        reason: "other_domain",
        inviterDomain: "acme.fr",
        message: "Invite saved. We only email people at @acme.fr. Share the sign-in link with them yourself.",
      });
    }
    // The inviter on a subdomain does not cover the parent.
    expect(inviteDomainDecision("paris.acme.fr", "acme.fr").allowed).toBe(false);
  });

  it("a free or personal mail inviter never sends invite emails, even to the same provider", () => {
    for (const d of ["gmail.com", "GMAIL.COM", "hotmail.fr", "hotmail.co.uk", "yahoo.com", "yahoo.fr", "gmx.de", "gmx.net", "yandex.ru", "icloud.com", "proton.me", "orange.fr", "free.fr"]) {
      expect(isFreeMailDomain(d), d).toBe(true);
      expect(inviteDomainDecision(d, d.toLowerCase())).toEqual({
        allowed: false,
        reason: "personal_inviter",
        message: "Invite saved. Invites sent from a personal address are not emailed. Share the sign-in link yourself.",
      });
    }
    expect(inviteDomainDecision("", "acme.fr")).toMatchObject({ reason: "personal_inviter" });
    expect(inviteDomainDecision("euploading.com", "euploading.com", isDisposableDomain)).toMatchObject({ reason: "personal_inviter" });
  });

  it("company domains that merely contain a provider name are not free mail", () => {
    for (const d of ["hotmailer.com", "yahoo-corp.com", "gmx-partners.example.org", "orange.com", "notgmail.com", "free.fr.acme.com"])
      expect(isFreeMailDomain(d), d).toBe(false);
    expect(FREE_MAIL_DOMAINS).toContain("gmail.com");
  });
});
