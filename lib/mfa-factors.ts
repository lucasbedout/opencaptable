// Second factors (pure helpers, no I/O; tested). A login's second factor is an authenticator app
// (TOTP) or a passkey (WebAuthn: Face ID, Touch ID, Windows Hello, a security key). Phone factors are
// not offered and never count.

export const SECOND_FACTOR_TYPES = ["totp", "webauthn"] as const;
export type SecondFactorType = (typeof SECOND_FACTOR_TYPES)[number];

type FactorLike = { id: string; factor_type: string; status: string; friendly_name?: string | null };

function isSecondFactor(f: FactorLike): f is FactorLike & { factor_type: SecondFactorType } {
  return (SECOND_FACTOR_TYPES as readonly string[]).includes(f.factor_type);
}

/** The verified second factors among a login's factors (`user.factors` from the auth server). */
export function verifiedSecondFactors(factors: readonly FactorLike[] | null | undefined): { id: string; type: SecondFactorType; name: string | null }[] {
  return (factors ?? [])
    .filter((f) => f.status === "verified" && isSecondFactor(f))
    .map((f) => ({ id: f.id, type: f.factor_type as SecondFactorType, name: f.friendly_name ?? null }));
}

/** Enrolled = at least one verified authenticator app or passkey. */
export function hasVerifiedSecondFactor(factors: readonly FactorLike[] | null | undefined): boolean {
  return verifiedSecondFactors(factors).length > 0;
}

/** Second factors (verified or not) that a reset or a recovery must delete. */
export function secondFactorsToDelete(factors: readonly FactorLike[] | null | undefined): FactorLike[] {
  return (factors ?? []).filter(isSecondFactor);
}

/** A unique, readable factor name: names must be unique per login (two tabs would otherwise 422). */
export function newFactorName(type: SecondFactorType, now = new Date(), rand = Math.random().toString(36).slice(2, 6)): string {
  const label = type === "webauthn" ? "Passkey" : "Authenticator";
  return `${label} ${now.toISOString().slice(0, 19).replace("T", " ")} ${rand}`;
}
