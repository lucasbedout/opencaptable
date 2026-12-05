-- Pending exercise: a holder has committed to exercise some shares, and the proof
-- (signed subscription form, strike payment) is not on file yet.
--
-- The shares stay on the grant. They are not exercised and not lapsed, so vesting
-- totals do not change. They do occupy room in the grant, alongside exercised and
-- lapsed shares, so the three cannot add up to more than the grant.
--
-- Additive only. Existing rows get pending_exercise_shares = 0 and null date/note,
-- which satisfies the updated check.

ALTER TABLE public.allocations
  ADD COLUMN IF NOT EXISTS pending_exercise_shares integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pending_exercise_date date,
  ADD COLUMN IF NOT EXISTS pending_exercise_note text;

COMMENT ON COLUMN public.allocations.pending_exercise_shares IS
  'Shares the holder has committed to exercise while the proof is still outstanding. Not exercised and not lapsed.';
COMMENT ON COLUMN public.allocations.pending_exercise_date IS
  'Expected or declared exercise date. Optional. NULL when nothing is pending.';
COMMENT ON COLUMN public.allocations.pending_exercise_note IS
  'Short note on a pending exercise (what was promised, what proof is missing). NULL when nothing is pending.';

ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_exercise_check;

ALTER TABLE public.allocations ADD CONSTRAINT allocations_exercise_check CHECK (
  (exercised_shares >= 0)
  AND (lapsed_shares >= 0)
  AND (pending_exercise_shares >= 0)
  AND ((exercised_shares + lapsed_shares + pending_exercise_shares) <= shares)
  AND ((exercised_shares = 0) OR (exercise_date IS NOT NULL))
  AND ((lapsed_shares = 0) OR (lapsed_date IS NOT NULL))
  AND ((exercise_price IS NULL) OR (exercise_price >= (0)::numeric))
  AND (
    (pending_exercise_shares > 0)
    OR (pending_exercise_date IS NULL AND pending_exercise_note IS NULL)
  )
  AND (pending_exercise_note IS NULL OR char_length(pending_exercise_note) <= 500)
);
