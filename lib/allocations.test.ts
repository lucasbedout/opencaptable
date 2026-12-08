import { describe, expect, it } from "vitest";
import { grantPosition, holderDeparture, terminationImpact } from "./allocations";
import { factsWithRecordedVesting } from "./test/facts-fixture";
import { parseDateOnly } from "./calculations";
import { grantRow } from "./test/allocation-fixture";

// Default vesting of the fixture facts: 48 months, 12-month cliff, 25% a year (accrues monthly).
const FACTS = factsWithRecordedVesting({ sharePrice: 10 });
const NOW = parseDateOnly("2026-01-01");

describe("grantPosition", () => {
  it("vested today, nothing exercised", () => {
    const p = grantPosition(grantRow(), FACTS, NOW);
    expect(p).toMatchObject({ granted: 4800, vested: 2400, exercised: 0, lapsed: 0, forfeited: 0, remaining: 4800 });
  });

  it("exercised shares reduce what remains", () => {
    const p = grantPosition(grantRow({ vesting_start_date: "2021-01-01", grant_date: "2021-01-01", exercised_shares: 1000 }), FACTS, NOW);
    expect(p).toMatchObject({ vested: 4800, exercised: 1000, remaining: 3800 });
  });

  it("a leaver keeps what vested by the departure date and forfeits the rest", () => {
    const p = grantPosition(grantRow({ termination_date: "2025-07-01" }), FACTS, NOW);
    // 18 months: 25% + 6/12 of 25% = 37.5% of 4800.
    expect(p).toMatchObject({ vested: 1800, forfeited: 3000, remaining: 1800, terminationDate: "2025-07-01" });
  });

  it("lapsed shares leave the grant (same model as calculateAllocation)", () => {
    // Leaver who exercised 300 and let everything else lapse: holds 300, nothing remains.
    const p = grantPosition(
      grantRow({ termination_date: "2025-07-01", exercised_shares: 300, lapsed_shares: 4500 }),
      FACTS,
      NOW
    );
    expect(p).toMatchObject({ lapsed: 4500, exercised: 300, forfeited: 0, remaining: 0 });
  });
});

describe("terminationImpact", () => {
  const terms = FACTS.defaultVesting!;
  it("shows what a departure date forfeits", () => {
    expect(terminationImpact(grantRow(), "2025-07-01", terms)).toEqual({
      grantId: grantRow().id,
      shares: 4800,
      terminationBefore: null,
      terminationAfter: "2025-07-01",
      vestedAtTermination: 1800,
      forfeited: 3000,
      forfeitedBefore: 0,
      vestingRecorded: true,
    });
  });

  it("vesting not recorded (no own terms, no recorded default): forfeiture cannot be computed, nothing invented", () => {
    expect(terminationImpact(grantRow(), "2025-07-01", null)).toMatchObject({
      vestedAtTermination: null,
      forfeited: null,
      forfeitedBefore: 0,
      vestingRecorded: false,
    });
    expect(terminationImpact(grantRow({ termination_date: "2025-07-01" }), null, null)).toMatchObject({
      vestedAtTermination: 4800,
      forfeited: 0,
      forfeitedBefore: null,
      vestingRecorded: false,
    });
    // Own terms are enough.
    expect(terminationImpact(grantRow({ cliff_months: 0, vesting_months: 24, vesting_yearly_pct: [] }), "2025-01-01", null)).toMatchObject({
      forfeited: 2400,
      vestingRecorded: true,
    });
  });

  it("before the cliff everything is forfeited", () => {
    expect(terminationImpact(grantRow(), "2024-06-30", terms)).toMatchObject({ vestedAtTermination: 0, forfeited: 4800 });
  });

  it("clearing a date gives the shares back", () => {
    expect(terminationImpact(grantRow({ termination_date: "2025-07-01" }), null, terms)).toMatchObject({
      terminationBefore: "2025-07-01",
      forfeitedBefore: 3000,
      forfeited: 0,
      vestedAtTermination: 4800,
    });
  });

  it("uses the grant's own vesting terms", () => {
    // Linear 24 months, no cliff: half vested after 12 months.
    const g = grantRow({ cliff_months: 0, vesting_months: 24, vesting_yearly_pct: [] });
    expect(terminationImpact(g, "2025-01-01", terms)).toMatchObject({ vestedAtTermination: 2400, forfeited: 2400 });
  });
});

describe("holderDeparture", () => {
  it("left, leaving, or still here", () => {
    expect(holderDeparture([{ termination_date: "2025-07-01", cancelled_at: null }], "2026-01-01")).toEqual({
      terminationDate: "2025-07-01",
      status: "left",
    });
    expect(holderDeparture([{ termination_date: "2026-02-01", cancelled_at: null }], "2026-01-01")?.status).toBe("leaving");
    expect(
      holderDeparture(
        [
          { termination_date: "2025-07-01", cancelled_at: null },
          { termination_date: null, cancelled_at: null },
        ],
        "2026-01-01"
      )
    ).toBeNull();
    expect(holderDeparture([], "2026-01-01")).toBeNull();
    // Cancelled grants do not count.
    expect(
      holderDeparture(
        [
          { termination_date: "2025-07-01", cancelled_at: null },
          { termination_date: null, cancelled_at: "2025-01-01" },
        ],
        "2026-01-01"
      )?.terminationDate
    ).toBe("2025-07-01");
  });
});
