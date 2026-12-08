// Client-side check of the strike field of the admin grant forms. Same rule as the server
// (resolveManualStrike in lib/vesting-defaults.ts): a typed strike must be > 0; an empty one takes the
// company's strike tier for the grant date, and is an error when there is none. Pure.
import type { CompanyFacts } from "@/lib/company-facts";
import { STRIKE_PRICE_REQUIRED, resolveManualStrike } from "@/lib/vesting-defaults";

export function strikeInputError(
  input: string,
  grantDate: string,
  facts: Pick<CompanyFacts, "strikeTiers" | "provenance">
): string | null {
  const r = resolveManualStrike(input, grantDate, facts);
  if (!("error" in r)) return null;
  if (input.trim() === "") return `${STRIKE_PRICE_REQUIRED}: no strike tier for this date, enter the strike.`;
  if (r.error === STRIKE_PRICE_REQUIRED) return `${STRIKE_PRICE_REQUIRED}: it must be greater than 0.`;
  return r.error;
}
