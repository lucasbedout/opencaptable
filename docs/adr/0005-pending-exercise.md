# ADR-0005: Pending exercise lives on the grant

- Status: Accepted
- Date: 2026-12-05

## Context

A grant's status is only `signed` or `promised`. What has happened to the shares is
`exercised_shares` and `lapsed_shares`, and the derived `exerciseState` is outstanding,
partially exercised, exercised, partially lapsed, or lapsed.

That cannot represent a leaver who has committed to exercise vested BSPCE, BSA or stock
options while the proof — the signed subscription form and the strike payment — is not
on file yet. Recording the shares as exercised would count shares the company does not
yet have proof for. Recording them as lapsed would drop them from the holder's total
and return them to the pool. Leaving them outstanding hides the commitment.

## Decision

Pending exercise is three columns on `allocations`, the same row that already holds
exercise and lapse totals:

- `pending_exercise_shares` — total shares committed, not an increment. `0` means none.
- `pending_exercise_date` — optional expected or declared date.
- `pending_exercise_note` — optional short note (500 characters).

`exercised + lapsed + pending` cannot exceed the grant. When pending shares are 0, the
date and the note are null. Pending shares are not exercised and not lapsed: vesting,
held totals and the pool do not treat them as either. While any shares are pending and
the grant is not fully exercised or fully lapsed, `exerciseState` is `pending_exercise`.

Agents set and clear it with `set_pending_exercise` (`pending_shares: 0` clears). The
write follows the other equity writes: `source_document` and `reason` are required,
`document_id` is accepted, and an approval-mode token stages a `pending_changes` row.
`record_exercise` with an exercised total above zero clears the pending state in the
same update, because that call is the completed exercise. A lapse-only update leaves
the commitment in place when it still fits.

## Consequences

- Apply migration `20261205190000_pending_exercise.sql` (`pnpm db:push`) before agents
  call the new tool. The app tolerates a missing column by treating pending shares as 0.
- The employee dashboard and the admin grants table show a "Pending exercise" badge
  with the share count. The counts for vested, exercised and lapsed stay as they were.
- Clearing is explicit (`pending_shares: 0`) or automatic when the exercise is recorded.
  Cancelling a grant does not by itself clear the columns; cancelled grants stay off
  every dashboard.
