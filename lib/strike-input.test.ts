import { describe, expect, it } from "vitest";
import { defaultCompanyFacts } from "@/lib/default-facts";
import { resolveManualStrike } from "@/lib/vesting-defaults";
import { strikeInputError } from "./strike-input";

const noTiers = defaultCompanyFacts();
const tiers = {
  ...defaultCompanyFacts(),
  strikeTiers: [{ beforeDate: null, strikePrice: 0.5, roundName: "Seed" }],
  provenance: { strike_tiers: { effectiveDate: "2025-01-01", sourceDocument: "board", createdBy: "admin:t" } },
} as typeof noTiers;

describe("strikeInputError (Add allocation form)", () => {
  it("refuses 0 and negative strikes with or without tiers, like the server", () => {
    for (const facts of [noTiers, tiers])
      for (const v of ["0", "0.0", "-1"]) {
        expect(strikeInputError(v, "2025-03-01", facts)).toBe("Strike price required: it must be greater than 0.");
        expect("error" in resolveManualStrike(v, "2025-03-01", facts)).toBe(true);
      }
  });

  it("an empty strike is fine with a tier for the date, an error without", () => {
    expect(strikeInputError("", "2025-03-01", tiers)).toBeNull();
    expect(strikeInputError("", "2025-03-01", noTiers)).toMatch(/^Strike price required: no strike tier/);
  });

  it("a positive strike is accepted", () => {
    expect(strikeInputError("0.01", "2025-03-01", noTiers)).toBeNull();
    expect(strikeInputError("abc", "2025-03-01", noTiers)).toBe("Strike price must be a number");
  });
});
