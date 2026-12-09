import { describe, it, expect } from "vitest";
import {
  confirmPagePath,
  isSessionCookie,
  onboardingStepLabel,
  parseOtpType,
  onboardingAccess,
  postSignInPath,
  safeNext,
} from "./auth-redirect";
import { magicLinkRedirect } from "./magic-link.server";
import { signCompanyLabel, verifiedCompanyLabel } from "./confirm-label.server";

describe("safeNext", () => {
  it("keeps relative paths and refuses everything else", () => {
    expect(safeNext("/admin")).toBe("/admin");
    expect(safeNext("/mfa?next=%2Fadmin")).toBe("/mfa?next=%2Fadmin");
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "evil", "", "/\t/evil.com", null, undefined])
      expect(safeNext(bad as string | null)).toBe("/dashboard");
    expect(safeNext("//x", "/admin")).toBe("/admin");
  });
});

describe("confirm step (QA 25): a GET never consumes the token", () => {
  it("turns a callback link into the confirm page, keeping token, type and a safe next", () => {
    const p = new URLSearchParams("next=%2Fdashboard&token_hash=abc123&type=email");
    expect(confirmPagePath(p)).toBe("/auth/confirm?token_hash=abc123&type=email&next=%2Fdashboard");
  });
  it("drops an unsafe next and refuses unknown types or a missing token", () => {
    expect(confirmPagePath(new URLSearchParams("next=//evil.com&token_hash=t&type=email"))).toContain("next=%2Fdashboard");
    expect(confirmPagePath(new URLSearchParams("token_hash=t&type=sso"))).toBeNull();
    expect(confirmPagePath(new URLSearchParams("type=email"))).toBeNull();
  });
  it("carries the signed company label only as a pair", () => {
    expect(confirmPagePath(new URLSearchParams("token_hash=t&type=email&company=Acme&sig=s"))).toContain("company=Acme&sig=s");
    expect(confirmPagePath(new URLSearchParams("token_hash=t&type=email&company=Acme"))).not.toContain("company");
  });
  it("parseOtpType whitelists Supabase OTP types", () => {
    expect(parseOtpType("email")).toBe("email");
    expect(parseOtpType("magiclink")).toBe("magiclink");
    expect(parseOtpType("phone_change")).toBeNull();
    expect(parseOtpType(null)).toBeNull();
  });
});

describe("postSignInPath (QA 27): MFA right after sign-in", () => {
  const company = (id: string, require_mfa: boolean) => ({ company_id: id, company: { require_mfa } });
  it("sends an owner of a company requiring MFA to /mfa with the destination", () => {
    expect(postSignInPath({ hosted: true, memberships: [{ ...company("c1", true), role: "owner" }], next: "/dashboard" })).toBe(
      "/mfa?next=%2Fdashboard"
    );
    expect(postSignInPath({ hosted: true, memberships: [{ ...company("c1", true), role: "admin" }], next: "/admin" })).toBe(
      "/mfa?next=%2Fadmin"
    );
  });
  it("lets holders, companies without MFA and aal2 sessions through", () => {
    expect(postSignInPath({ hosted: true, memberships: [{ ...company("c1", true), role: "holder" }], next: "/dashboard" })).toBe("/dashboard");
    expect(postSignInPath({ hosted: true, memberships: [{ ...company("c1", false), role: "owner" }], next: "/dashboard" })).toBe("/dashboard");
    expect(postSignInPath({ hosted: true, memberships: [{ ...company("c1", true), role: "owner" }], next: "/admin", aal: "aal2" })).toBe("/admin");
  });
  it("uses the active company cookie when it is a membership, else the first", () => {
    const memberships = [
      { ...company("c1", false), role: "holder" },
      { ...company("c2", true), role: "owner" },
    ];
    expect(postSignInPath({ hosted: true, memberships, activeCompanyId: "c2", next: "/dashboard" })).toBe("/mfa?next=%2Fdashboard");
    expect(postSignInPath({ hosted: true, memberships, activeCompanyId: "other", next: "/dashboard" })).toBe("/dashboard");
  });
  it("hosted without company goes to onboarding; never nests /mfa; never an open redirect", () => {
    expect(postSignInPath({ hosted: true, memberships: [], next: "/dashboard" })).toBe("/onboarding");
    expect(postSignInPath({ hosted: true, memberships: [{ ...company("c1", true), role: "owner" }], next: "/mfa?next=/admin" })).toBe(
      "/mfa?next=/admin"
    );
    expect(postSignInPath({ hosted: false, memberships: [{ ...company("c1", false), role: "owner" }], next: "//evil.com" })).toBe("/dashboard");
  });
});

describe("invite email (QA 24)", () => {
  it("the link carries next and the signed company label, and stays on the allow-listed callback", () => {
    const url = magicLinkRedirect("https://app.example.com/", "/dashboard", { name: "Acme & Co", sig: "abc" });
    expect(url.startsWith("https://app.example.com/api/auth/callback?")).toBe(true);
    const p = new URL(url).searchParams;
    expect(p.get("next")).toBe("/dashboard");
    expect(p.get("company")).toBe("Acme & Co");
    expect(p.get("sig")).toBe("abc");
    // The template appends "&token_hash=...", so a query string must already be there.
    expect(url).toContain("?");
    expect(magicLinkRedirect("https://a.b", "//evil.com")).toBe("https://a.b/api/auth/callback?next=%2Fdashboard");
  });
  it("company label is only trusted with a valid signature", () => {
    const secret = "test-secret";
    const sig = signCompanyLabel("Acme SAS", secret)!;
    expect(verifiedCompanyLabel("Acme SAS", sig, secret)).toBe("Acme SAS");
    expect(verifiedCompanyLabel("Evil Corp", sig, secret)).toBeNull();
    expect(verifiedCompanyLabel("Acme SAS", "forged", secret)).toBeNull();
    expect(verifiedCompanyLabel("Acme SAS", sig, null)).toBeNull();
    expect(verifiedCompanyLabel(null, sig, secret)).toBeNull();
  });
});

describe("misc", () => {
  it("recognises Supabase session cookies for /logout", () => {
    expect(isSessionCookie("sb-abc-auth-token")).toBe(true);
    expect(isSessionCookie("sb-abc-auth-token.0")).toBe(true);
    expect(isSessionCookie("oct_company")).toBe(false);
  });
  it("onboarding labels are 1 to 3, second factor last (second factor later)", () => {
    expect(onboardingStepLabel("company")).toBe("Step 1 of 3: your company");
    expect(onboardingStepLabel("import")).toBe("Step 2 of 3: import");
    expect(onboardingStepLabel("secure")).toBe("Step 3 of 3: secure your account");
  });
});

// The confirm page must not use "no-referrer": Chrome then sends `Origin: null` on the Continue
// form POST and the middleware's CSRF check refuses it (production sign-in broke this way).
// "same-origin" still keeps the token out of any Referer sent to another site.
import { readFileSync as readConfirmPage } from "node:fs";
import { describe as describeConfirm, expect as expectConfirm, it as itConfirm } from "vitest";
describeConfirm("confirm page referrer policy", () => {
  itConfirm("is same-origin, never no-referrer", () => {
    const src = readConfirmPage("app/auth/confirm/page.tsx", "utf8");
    expectConfirm(src).toContain('referrer: "same-origin"');
    expectConfirm(src).not.toContain("no-referrer");
  });
});

describe("sign-out never hangs (QA run 3)", () => {
  it("the middleware skips the session refresh on /logout only", async () => {
    const { skipsSessionRefresh } = await import("./auth-redirect");
    expect(skipsSessionRefresh("/logout")).toBe(true);
    expect(skipsSessionRefresh("/dashboard")).toBe(false);
    expect(skipsSessionRefresh("/logouts")).toBe(false);
  });

  it("settleWithin bounds a stuck revoke call and swallows a failed one", async () => {
    const { settleWithin } = await import("./auth-redirect");
    expect(await settleWithin(new Promise(() => {}), 20)).toBe("timeout");
    expect(await settleWithin(Promise.reject(new Error("network")), 20)).toBe("done");
    expect(await settleWithin(Promise.resolve({ error: null }), 20)).toBe("done");
  });

  it("the user menu signs out with a plain link to /logout (no browser auth call)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("components/auth/user-menu.tsx", "utf8");
    expect(src).toContain('href="/logout"');
    expect(src).not.toMatch(/auth\.signOut|createClient/);
  });
});

describe("second factor later: who may use onboarding (onboardingAccess)", () => {
  const owner = { adminRole: true, mfaRequired: true, enrolled: false, companyHasData: false };
  it("an owner / admin who never enrolled may import drafts while the company is empty", () => {
    expect(onboardingAccess(owner)).toBe("deferred");
  });
  it("an owner / admin WITH a second factor at aal1 steps up, no onboarding exception", () => {
    expect(onboardingAccess({ ...owner, enrolled: true })).toBe("step_up");
  });
  it("once the company holds applied data (a grant or a company fact), every admin needs aal2", () => {
    expect(onboardingAccess({ ...owner, companyHasData: true })).toBe("step_up");
  });
  it("MFA satisfied (aal2, or not required): full access; holders: forbidden whatever their session", () => {
    expect(onboardingAccess({ ...owner, mfaRequired: false })).toBe("full");
    expect(onboardingAccess({ ...owner, mfaRequired: false, companyHasData: true, enrolled: true })).toBe("full");
    for (const s of [owner, { ...owner, mfaRequired: false }, { ...owner, enrolled: true }])
      expect(onboardingAccess({ ...s, adminRole: false })).toBe("forbidden");
  });
});

describe("second factor later: sign-in sends only enrolled owners to /mfa", () => {
  const m = [{ company_id: "c1", role: "owner", company: { require_mfa: true } }];
  it("owner without a second factor goes where they asked; with one, to /mfa first", () => {
    expect(postSignInPath({ hosted: true, memberships: m, next: "/dashboard", enrolled: false })).toBe("/dashboard");
    expect(postSignInPath({ hosted: true, memberships: m, next: "/dashboard", enrolled: true })).toBe("/mfa?next=%2Fdashboard");
    expect(postSignInPath({ hosted: true, memberships: m, next: "/dashboard", enrolled: true, aal: "aal2" })).toBe("/dashboard");
  });
});
