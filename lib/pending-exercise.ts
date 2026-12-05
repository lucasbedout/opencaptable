// Pending exercise: shares a holder has committed to exercise while the proof
// (signed subscription form, strike payment) is not on file yet.
//
// These shares stay outstanding. They are not added to exercised_shares or
// lapsed_shares, and vesting math does not treat them as either. The database
// keeps them inside the grant: exercised + lapsed + pending <= shares.
// Recording an exercise (record_exercise with exercised shares > 0) clears them.

export const PENDING_EXERCISE_NOTE_MAX = 500;

/** What the holder pays to exercise the pending shares: shares x strike price, rounded to the cent. */
export function pendingExerciseAmount(pendingShares: number, strikePrice: number): number {
  if (!(pendingShares > 0) || !(strikePrice >= 0)) return 0;
  return Math.round(pendingShares * strikePrice * 100) / 100;
}

/** "€1,234.56": exact, for an amount someone has to pay (no K/M rounding). */
export function formatAmount(value: number, currency = "€"): string {
  return `${currency}${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}`;
}

export interface GrantExercisePosition {
  shares: number;
  exercisedShares: number;
  lapsedShares: number;
}

/** Shares of a grant not yet exercised or lapsed. Pending commitments come out of this room. */
export function outstandingRoom(position: GrantExercisePosition): number {
  return position.shares - position.exercisedShares - position.lapsedShares;
}

export interface PendingExerciseState {
  pendingExerciseShares: number;
  /** Expected or declared exercise date (YYYY-MM-DD). Null when unknown or when nothing is pending. */
  pendingExerciseDate: string | null;
  pendingExerciseNote: string | null;
}

export function emptyPendingExercise(): PendingExerciseState {
  return { pendingExerciseShares: 0, pendingExerciseDate: null, pendingExerciseNote: null };
}

/** Columns written on `allocations`. */
export function pendingExerciseColumns(state: PendingExerciseState) {
  return {
    pending_exercise_shares: state.pendingExerciseShares,
    pending_exercise_date: state.pendingExerciseDate,
    pending_exercise_note: state.pendingExerciseNote,
  };
}

/**
 * Fill omitted date/note from the current row. `undefined` means "leave as is"
 * (except when pending shares are 0, which clears both). `null` clears that field.
 */
export function mergePendingExerciseInput(
  current: PendingExerciseState,
  input: {
    pendingShares: number;
    expectedDate: string | null | undefined;
    note: string | null | undefined;
  }
): { expectedDate: string | null; note: string | null } {
  if (input.pendingShares === 0) {
    return {
      expectedDate: input.expectedDate === undefined ? null : input.expectedDate,
      note: input.note === undefined ? null : input.note,
    };
  }
  return {
    expectedDate:
      input.expectedDate === undefined ? current.pendingExerciseDate : input.expectedDate,
    note: input.note === undefined ? current.pendingExerciseNote : input.note,
  };
}

/**
 * Canonical pending state for a grant, or an error message when the commitment
 * does not fit. `pendingShares` is the total still pending, not an increment.
 * Zero clears the date and the note; a date or a note with zero shares is refused
 * so a cleared row cannot keep a stale commitment.
 */
export function resolvePendingExercise(
  position: GrantExercisePosition,
  input: { pendingShares: number; expectedDate: string | null; note: string | null }
): { state: PendingExerciseState; error: string | null } {
  const { pendingShares, expectedDate, note } = input;
  if (!Number.isInteger(pendingShares) || pendingShares < 0) {
    return { state: emptyPendingExercise(), error: "pending_shares must be an integer >= 0" };
  }
  if (pendingShares === 0) {
    if (expectedDate)
      return {
        state: emptyPendingExercise(),
        error: "expected_date is only set while shares are pending",
      };
    if (note)
      return { state: emptyPendingExercise(), error: "note is only set while shares are pending" };
    return { state: emptyPendingExercise(), error: null };
  }
  if (note && note.length > PENDING_EXERCISE_NOTE_MAX) {
    return {
      state: emptyPendingExercise(),
      error: `note must be at most ${PENDING_EXERCISE_NOTE_MAX} characters`,
    };
  }
  const room = outstandingRoom(position);
  if (pendingShares > room) {
    return {
      state: emptyPendingExercise(),
      error: `pending_shares (${pendingShares}) exceeds the ${room} shares still outstanding (granted ${position.shares}, exercised ${position.exercisedShares}, lapsed ${position.lapsedShares})`,
    };
  }
  return {
    state: {
      pendingExerciseShares: pendingShares,
      pendingExerciseDate: expectedDate,
      pendingExerciseNote: note,
    },
    error: null,
  };
}

/**
 * Pending state after `record_exercise`.
 * A recorded exercise (exercised total > 0) clears the commitment: the proof is
 * now the exercise itself. A lapse-only update keeps the commitment when it still
 * fits, and refuses when the lapse would push exercised + lapsed + pending over
 * the grant.
 */
export function pendingAfterRecordedExercise(
  current: GrantExercisePosition & PendingExerciseState,
  next: { exercisedShares: number; lapsedShares: number }
): { state: PendingExerciseState; error: string | null } {
  if (next.exercisedShares > 0) return { state: emptyPendingExercise(), error: null };
  const room = current.shares - next.exercisedShares - next.lapsedShares;
  if (current.pendingExerciseShares > room) {
    return {
      state: emptyPendingExercise(),
      error: `pending exercise of ${current.pendingExerciseShares} shares does not fit once ${next.lapsedShares} lapse (${room} remain). Clear or reduce it with set_pending_exercise, or record the exercise.`,
    };
  }
  return {
    state: {
      pendingExerciseShares: current.pendingExerciseShares,
      pendingExerciseDate: current.pendingExerciseDate,
      pendingExerciseNote: current.pendingExerciseNote,
    },
    error: null,
  };
}
