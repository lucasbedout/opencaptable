import { describe, expect, it } from "vitest";
import { hasVerifiedSecondFactor, newFactorName, secondFactorsToDelete, verifiedSecondFactors } from "./mfa-factors";

const f = (id: string, factor_type: string, status: string) => ({ id, factor_type, status, friendly_name: id });

describe("second factors: authenticator apps and passkeys", () => {
  it("counts verified TOTP and WebAuthn factors, never phone or unverified ones", () => {
    expect(hasVerifiedSecondFactor([f("a", "totp", "unverified"), f("b", "phone", "verified")])).toBe(false);
    expect(hasVerifiedSecondFactor([f("a", "webauthn", "verified")])).toBe(true);
    expect(hasVerifiedSecondFactor([f("a", "totp", "verified")])).toBe(true);
    expect(hasVerifiedSecondFactor(undefined)).toBe(false);
    expect(verifiedSecondFactors([f("a", "totp", "verified"), f("b", "webauthn", "verified"), f("c", "webauthn", "unverified")]).map((x) => x.type)).toEqual([
      "totp",
      "webauthn",
    ]);
  });
  it("a reset or a recovery deletes passkeys too (verified or not), phone factors are not ours", () => {
    expect(secondFactorsToDelete([f("a", "totp", "verified"), f("b", "webauthn", "verified"), f("c", "webauthn", "unverified"), f("d", "phone", "verified")]).map((x) => x.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
  it("factor names are unique and say what they are", () => {
    const now = new Date("2026-12-08T10:00:00Z");
    expect(newFactorName("webauthn", now, "abcd")).toBe("Passkey 2026-12-08 10:00:00 abcd");
    expect(newFactorName("totp", now, "abcd")).toBe("Authenticator 2026-12-08 10:00:00 abcd");
  });
});
