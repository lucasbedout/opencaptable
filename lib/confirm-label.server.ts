import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// The confirm page says "Continue to <Company>". The name travels in the email link, so it is
// signed: a crafted link cannot make the page show another company's name. Key: derived from the
// service role key (server-only), with a purpose label so the value is useless anywhere else.

function key(): string | null {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return k ? `oct-confirm-label:${k}` : null;
}

export function signCompanyLabel(name: string, secret: string | null = key()): string | null {
  if (!secret) return null;
  return createHmac("sha256", secret).update(name, "utf8").digest("base64url");
}

/** The company name if `sig` matches, else null. Names are capped at 120 characters. */
export function verifiedCompanyLabel(
  name: string | null | undefined,
  sig: string | null | undefined,
  secret: string | null = key()
): string | null {
  if (!name || !sig || name.length > 120) return null;
  const expected = signCompanyLabel(name, secret);
  if (!expected) return null;
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b) ? name : null;
}
