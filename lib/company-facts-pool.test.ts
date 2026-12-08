import { describe, expect, it } from "vitest";
import { poolUsage } from "./company-facts-pool";
import { factsWithRecordedVesting } from "./test/facts-fixture";
import { parseDateOnly } from "./calculations";
import { grantRow } from "./test/allocation-fixture";

const NOW = parseDateOnly("2026-01-01");
const facts = (pool: number, fd: number) => factsWithRecordedVesting({ esopPoolShares: pool, fullyDilutedShares: fd });

describe("poolUsage", () => {
  it("counts every active grant against the pool", () => {
    const u = poolUsage([grantRow(), grantRow({ id: "g2", shares: 1200, equity_type: "BSA" })], facts(10_000, 100_000), NOW);
    expect(u).toMatchObject({ poolSize: 10_000, used: 6000, available: 4000, granted: 6000, activeGrants: 2, warnings: [] });
    expect(u.usedPct).toBeCloseTo(60);
    expect(u.fullyDilutedComputed).toBe(100_000);
  });

  it("returns lapsed shares and a leaver's unvested shares to the pool, keeps exercised ones used", () => {
    const u = poolUsage(
      [
        grantRow({ termination_date: "2025-07-01" }), // keeps 1800, forfeits 3000
        grantRow({ id: "g2", shares: 1000, lapsed_shares: 200, exercised_shares: 300, vesting_start_date: "2020-01-01" }),
      ],
      facts(10_000, 100_000),
      NOW
    );
    expect(u).toMatchObject({ forfeited: 3000, lapsed: 200, exercised: 300, used: 1800 + 800, available: 10_000 - 2600 });
  });

  it("ignores cancelled grants", () => {
    expect(poolUsage([grantRow({ cancelled_at: "2025-01-01" })], facts(10_000, 100_000), NOW).used).toBe(0);
  });

  it("flags grants beyond the pool and the fully diluted count they imply", () => {
    const u = poolUsage([grantRow({ shares: 12_000 })], facts(10_000, 100_000), NOW);
    expect(u.available).toBe(-2000);
    expect(u.fullyDilutedComputed).toBe(102_000);
    expect(u.warnings).toContain("Grants use 2000 more shares than the pool holds.");
    expect(u.warnings).toContain("The entered fully diluted count does not cover the grants beyond the pool.");
  });

  it("says when the pool or fully diluted count is not recorded", () => {
    const u = poolUsage([grantRow()], facts(0, 0), NOW);
    expect(u.usedPct).toBeNull();
    expect(u.warnings).toEqual(["No pool size is recorded, so pool usage cannot be checked.", "No fully diluted share count is recorded."]);
  });
});
