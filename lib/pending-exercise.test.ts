import { formatAmount, pendingExerciseAmount } from "./pending-exercise";
import { describe, expect, it } from "vitest";
import { dbToApi, exerciseState } from "./allocations";
import type { DbAllocation } from "./database.types";
import {
  mergePendingExerciseInput,
  pendingAfterRecordedExercise,
  pendingExerciseColumns,
  resolvePendingExercise,
} from "./pending-exercise";

const position = { shares: 200, exercisedShares: 0, lapsedShares: 0 };

describe("resolvePendingExercise", () => {
  it("marks a total, keeps an optional date and note, and does not touch exercised or lapsed", () => {
    const resolved = resolvePendingExercise(position, {
      pendingShares: 80,
      expectedDate: "2026-04-01",
      note: "form signed, payment to follow",
    });
    expect(resolved.error).toBeNull();
    expect(resolved.state).toEqual({
      pendingExerciseShares: 80,
      pendingExerciseDate: "2026-04-01",
      pendingExerciseNote: "form signed, payment to follow",
    });
    expect(
      exerciseState(position.shares, position.exercisedShares, position.lapsedShares, 80)
    ).toBe("pending_exercise");
  });

  it("refuses a commitment larger than the shares still outstanding", () => {
    const resolved = resolvePendingExercise(
      { shares: 200, exercisedShares: 40, lapsedShares: 100 },
      { pendingShares: 80, expectedDate: null, note: null }
    );
    expect(resolved.error).toMatch(/exceeds the 60 shares still outstanding/);
  });

  it("clears date and note when pending shares are 0, and refuses a stale date or note", () => {
    expect(
      resolvePendingExercise(position, { pendingShares: 0, expectedDate: null, note: null }).state
        .pendingExerciseShares
    ).toBe(0);
    expect(
      resolvePendingExercise(position, { pendingShares: 0, expectedDate: "2026-04-01", note: null })
        .error
    ).toMatch(/expected_date/);
    expect(
      resolvePendingExercise(position, { pendingShares: 0, expectedDate: null, note: "later" })
        .error
    ).toMatch(/note/);
  });

  it("keeps an omitted date and note, and clears them when the commitment is removed", () => {
    const existing = {
      pendingExerciseShares: 80,
      pendingExerciseDate: "2026-04-01",
      pendingExerciseNote: "waiting on the wire",
    };
    expect(
      mergePendingExerciseInput(existing, {
        pendingShares: 40,
        expectedDate: undefined,
        note: undefined,
      })
    ).toEqual({
      expectedDate: "2026-04-01",
      note: "waiting on the wire",
    });
    expect(
      mergePendingExerciseInput(existing, {
        pendingShares: 0,
        expectedDate: undefined,
        note: undefined,
      })
    ).toEqual({
      expectedDate: null,
      note: null,
    });
  });

  it("caps the note", () => {
    const resolved = resolvePendingExercise(position, {
      pendingShares: 10,
      expectedDate: null,
      note: "x".repeat(501),
    });
    expect(resolved.error).toMatch(/500/);
  });
});

describe("pendingAfterRecordedExercise", () => {
  const pending = {
    shares: 200,
    exercisedShares: 0,
    lapsedShares: 0,
    pendingExerciseShares: 80,
    pendingExerciseDate: "2026-04-01",
    pendingExerciseNote: "waiting on the wire",
  };

  it("clears the pending state when the exercise is recorded", () => {
    const next = pendingAfterRecordedExercise(pending, { exercisedShares: 80, lapsedShares: 120 });
    expect(next.error).toBeNull();
    expect(next.state.pendingExerciseShares).toBe(0);
    expect(pendingExerciseColumns(next.state)).toEqual({
      pending_exercise_shares: 0,
      pending_exercise_date: null,
      pending_exercise_note: null,
    });
  });

  it("keeps the commitment on a lapse that still leaves room", () => {
    const next = pendingAfterRecordedExercise(pending, { exercisedShares: 0, lapsedShares: 100 });
    expect(next.error).toBeNull();
    expect(next.state.pendingExerciseShares).toBe(80);
    expect(next.state.pendingExerciseDate).toBe("2026-04-01");
  });

  it("refuses a lapse that would push the commitment past the grant", () => {
    const next = pendingAfterRecordedExercise(pending, { exercisedShares: 0, lapsedShares: 150 });
    expect(next.error).toMatch(/set_pending_exercise/);
  });
});

describe("dbToApi pending exercise", () => {
  it("maps the columns and derives pending_exercise without counting them as exercised or lapsed", () => {
    const row = {
      id: "00000000-0000-4000-8000-000000000001",
      user_id: "00000000-0000-4000-8000-000000000002",
      grant_date: "2024-01-01",
      vesting_start_date: "2024-01-01",
      signature_date: null,
      shares: 200,
      equity_type: "BSPCE",
      strike_price: 1,
      subscription_price: 0,
      status: "signed",
      grant_reference: "BSPCE 2024-1",
      cliff_months: null,
      vesting_months: null,
      vesting_yearly_pct: null,
      termination_date: "2026-01-31",
      cancelled_at: null,
      source_document: "bulletin",
      change_reason: null,
      verified_at: null,
      updated_by: null,
      created_at: null,
      updated_at: null,
      approved_by: null,
      changed_via: null,
      document_id: null,
      exercised_shares: 0,
      exercise_date: null,
      exercise_price: null,
      lapsed_shares: 0,
      lapsed_date: null,
      pending_exercise_shares: 80,
      pending_exercise_date: "2026-04-01",
      pending_exercise_note: "payment to follow",
    } as DbAllocation;
    const api = dbToApi(row);
    expect(api.exercisedShares).toBe(0);
    expect(api.lapsedShares).toBe(0);
    expect(api.pendingExerciseShares).toBe(80);
    expect(api.pendingExerciseDate).toBe("2026-04-01");
    expect(api.pendingExerciseNote).toBe("payment to follow");
    expect(api.exerciseState).toBe("pending_exercise");
  });

  it("treats a missing pending column as outstanding", () => {
    const row = {
      id: "00000000-0000-4000-8000-000000000001",
      user_id: "00000000-0000-4000-8000-000000000002",
      grant_date: "2024-01-01",
      shares: 200,
      equity_type: "SO",
      strike_price: 1,
      status: "promised",
      exercised_shares: 0,
      lapsed_shares: 0,
    } as DbAllocation;
    const api = dbToApi(row);
    expect(api.pendingExerciseShares).toBe(0);
    expect(api.exerciseState).toBe("outstanding");
  });
});

describe("pending exercise amount", () => {
  it("is pending shares x strike price, rounded to the cent", () => {
    expect(pendingExerciseAmount(80, 1.25)).toBe(100);
    expect(pendingExerciseAmount(3, 0.333)).toBe(1);
    expect(pendingExerciseAmount(7, 0.1)).toBe(0.7);
  });
  it("is zero when nothing is pending or the strike is missing", () => {
    expect(pendingExerciseAmount(0, 2)).toBe(0);
    expect(pendingExerciseAmount(10, Number.NaN)).toBe(0);
  });
  it("is exposed on the API row", () => {
    const api = dbToApi({
      id: "g", user_id: "u", shares: 100, strike_price: 0.5, grant_date: "2025-01-01",
      exercised_shares: 0, lapsed_shares: 0, pending_exercise_shares: 40,
    } as unknown as DbAllocation);
    expect(api.pendingExerciseAmount).toBe(20);
  });
  it("formats exactly, without K/M rounding", () => {
    expect(formatAmount(1234.5)).toBe("€1,234.50");
    expect(formatAmount(0)).toBe("€0.00");
  });
});
