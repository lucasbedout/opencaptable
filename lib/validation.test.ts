import { describe, expect, it } from "vitest";
import {
  BSA_SUBSCRIPTION_REQUIRED,
  INT4_MAX,
  bsaSubscriptionRule,
  checkAmount,
  checkDate,
  checkFactBounds,
  checkShareCount,
  checkVestingBounds,
  grantSizeWarnings,
  normalizeDocumentTitle,
  normalizeName,
  normalizeText,
  parseShareCount,
} from "./validation";

// Exact inputs from QA run 3 (R2-1, R2-2, R2-5, R2-6, R2-7, doc title).

describe("share counts (R2-1)", () => {
  it("refuses 9007199254740993 and 2147483648 with a clear message", () => {
    // JSON.parse turns 9007199254740993 into 9007199254740992 (not a safe integer).
    expect(checkShareCount(JSON.parse("9007199254740993"))).toBe("shares is too large: at most 2,147,483,647");
    expect(checkShareCount(2147483648)).toBe("shares is too large: at most 2,147,483,647");
    expect(checkShareCount(INT4_MAX)).toBeNull();
    expect(checkShareCount(1)).toBeNull();
  });

  it("refuses 0, negatives, decimals, non-numbers", () => {
    expect(checkShareCount(0)).toMatch(/between 1 and 2,147,483,647/);
    expect(checkShareCount(-5)).toMatch(/between 1/);
    expect(checkShareCount(1.5)).toMatch(/decimal/);
    expect(checkShareCount("100")).toMatch(/whole number/);
    expect(checkShareCount(NaN)).toMatch(/whole number/);
    expect(checkShareCount(0, "exercised_shares", 0)).toBeNull();
  });

  it("parses form values strictly (no parseInt partial read)", () => {
    expect(parseShareCount("12abc")).toEqual({ error: "shares must be a whole number" });
    expect(parseShareCount("2147483648")).toEqual({ error: "shares is too large: at most 2,147,483,647" });
    expect(parseShareCount("9007199254740993")).toEqual({ error: "shares is too large: at most 2,147,483,647" });
    expect(parseShareCount("10 000")).toEqual({ value: 10000 });
    expect(parseShareCount("1,200")).toEqual({ value: 1200 });
    expect(parseShareCount(42)).toEqual({ value: 42 });
    expect(parseShareCount(undefined)).toEqual({ error: "shares is required" });
  });

  it("warns (never blocks) when a grant exceeds the pool left or the fully diluted count", () => {
    expect(grantSizeWarnings(2147483647, { poolAvailable: 6500, fullyDiluted: 100000 })).toEqual([
      "This grant (2,147,483,647 shares) is more than the pool has left (6,500). Check the pool size or the share count.",
      "This grant (2,147,483,647 shares) is more than the recorded fully diluted share count (100,000).",
    ]);
    expect(grantSizeWarnings(100, { poolAvailable: 6500, fullyDiluted: 100000 })).toEqual([]);
    expect(grantSizeWarnings(100, { poolAvailable: null, fullyDiluted: null })).toEqual([]);
    expect(grantSizeWarnings(100, { poolAvailable: -20, fullyDiluted: null })[0]).toMatch(/pool has left \(0\)/);
  });
});

describe("company facts bounds (R2-2)", () => {
  it("refuses fully_diluted_shares 1e20 and an oversized pool", () => {
    expect(checkFactBounds("fully_diluted_shares", 1e20)).toBe("fully_diluted_shares is too large: at most 2,147,483,647");
    expect(checkFactBounds("esop_pool_shares", 2147483648)).toMatch(/too large/);
    expect(checkFactBounds("fully_diluted_shares", 100000)).toBeNull();
  });

  it("bounds prices and valuation", () => {
    expect(checkFactBounds("share_price", 1e12)).toMatch(/at most 1,000,000/);
    expect(checkFactBounds("fmv_per_share", Infinity)).toMatch(/must be a number/);
    expect(checkFactBounds("valuation", 1e14)).toMatch(/too large/);
    expect(checkFactBounds("valuation", 25_000_000)).toBeNull();
    expect(checkFactBounds("strike_tiers", [{ beforeDate: null, strikePrice: 1e12, roundName: "A" }])).toMatch(/strikePrice is too large/);
    expect(checkFactBounds("strike_tiers", [{ beforeDate: "0001-01-01", strikePrice: 1, roundName: "A" }, { beforeDate: null, strikePrice: 2, roundName: "B" }])).toMatch(
      /between 1900-01-01 and 2100-12-31/
    );
    expect(checkFactBounds("funding_rounds", [{ name: "Seed", date: "1200", sharePrice: 1, valuation: 1 }])).toMatch(/between 1900 and 2100/);
    expect(checkFactBounds("default_vesting", { cliffMonths: 12, totalMonths: 1200, yearlyPercentages: [] })).toMatch(/between 0 and 120/);
  });

  it("checkAmount: > 0 unless zero is allowed", () => {
    expect(checkAmount(0, "strike_price", { max: 1e6 })).toBe("strike_price must be greater than 0");
    expect(checkAmount(0, "subscription_price", { max: 1e6, allowZero: true })).toBeNull();
    expect(checkAmount(1e12, "strike_price", { max: 1e6 })).toBe("strike_price is too large: at most 1,000,000");
  });
});

describe("sane bounds (R2-6)", () => {
  it("refuses date 0001-01-01 and dates after 2100", () => {
    expect(checkDate("0001-01-01", "grant_date")).toBe("grant_date must be between 1900-01-01 and 2100-12-31 (got 0001-01-01)");
    expect(checkDate("2101-01-01", "grant_date")).toMatch(/between/);
    expect(checkDate("2025-02-30", "grant_date")).toMatch(/real date/);
    expect(checkDate("2025-03-01", "grant_date")).toBeNull();
  });

  it("refuses a 1200-month vesting, a cliff longer than the vesting, and bad yearly tables", () => {
    expect(checkVestingBounds({ totalMonths: 1200 })).toBe("vesting_months must be a whole number of months between 0 and 120");
    expect(checkVestingBounds({ totalMonths: 121 })).toMatch(/between 0 and 120/);
    expect(checkVestingBounds({ cliffMonths: 300 })).toMatch(/cliff_months/);
    expect(checkVestingBounds({ cliffMonths: 24, totalMonths: 12 })).toBe("cliff_months (24) cannot exceed vesting_months (12)");
    expect(checkVestingBounds({ yearlyPercentages: [150, -50] })).toMatch(/between 0 and 100/);
    expect(checkVestingBounds({ yearlyPercentages: [10, 20, 30] })).toMatch(/sum to 100 \(got 60\)/);
    expect(checkVestingBounds({ cliffMonths: 12, totalMonths: 48, yearlyPercentages: [10, 20, 30, 40] })).toBeNull();
    expect(checkVestingBounds({ cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] })).toBeNull();
  });
});

describe("BSA subscription price (R2-5)", () => {
  it("requires it for a BSA; 0 only when given explicitly", () => {
    expect(bsaSubscriptionRule("BSA", undefined)).toEqual({ error: BSA_SUBSCRIPTION_REQUIRED });
    expect(bsaSubscriptionRule("BSA", null)).toEqual({ error: BSA_SUBSCRIPTION_REQUIRED });
    expect(bsaSubscriptionRule("BSA", "")).toEqual({ error: BSA_SUBSCRIPTION_REQUIRED });
    expect(bsaSubscriptionRule("BSA", 0)).toEqual({ value: 0 });
    expect(bsaSubscriptionRule("BSA", "0,05")).toEqual({ value: 0.05 });
    expect(bsaSubscriptionRule("BSPCE", undefined)).toEqual({ value: 0 });
    expect(bsaSubscriptionRule("BSA", -1)).toEqual({ error: "subscription_price must be 0 or more" });
    expect(bsaSubscriptionRule("BSA", "abc")).toEqual({ error: "subscription_price must be a number" });
  });
});

describe("text normalisation (R2-7)", () => {
  it("strips HTML tags from names, bidi overrides and zero-width characters", () => {
    expect(normalizeName('<img src=x onerror=alert(1)>Eve <b>Martin</b>')).toBe("Eve Martin");
    expect(normalizeName("Alice\u202Eecila")).toBe("Aliceecila");
    expect(normalizeName("Bo\u200Bb\u200D \uFEFFSmith")).toBe("Bob Smith");
    expect(normalizeName("A\u2066B\u2069")).toBe("AB");
    expect(normalizeName("  Jean\t\n  Dupont  ")).toBe("Jean Dupont");
    expect(normalizeName("Zoe\u0301")).toBe("Zo\u00e9"); // NFC
    expect(normalizeName("x".repeat(500))).toHaveLength(200);
    expect(normalizeName(42)).toBe("");
  });

  it("keeps free text (no tag stripping) but drops control characters", () => {
    expect(normalizeText("a < b\u0000 and\r\nc")).toBe("a < b and c");
  });

  it("document titles are never path-like", () => {
    expect(normalizeDocumentTitle("../../etc/passwd.pdf")).toBe("passwd.pdf");
    expect(normalizeDocumentTitle("/etc/shadow")).toBe("shadow");
    expect(normalizeDocumentTitle("..\\..\\boot.ini")).toBe("boot.ini");
    expect(normalizeDocumentTitle("C:\\Windows\\x.pdf")).toBe("x.pdf");
    expect(normalizeDocumentTitle("AGE 13/08/2025: Seed")).toBe("AGE 13/08/2025: Seed");
    expect(normalizeDocumentTitle(".hidden")).toBe("hidden");
    expect(normalizeDocumentTitle("<script>x</script>Board minutes")).toBe("x Board minutes");
  });
});
