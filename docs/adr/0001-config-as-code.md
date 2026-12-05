# ADR-0001: Company config lives in code, not a database

- Status: Superseded by [ADR-0003](0003-agents-write-equity-to-db.md)
- Date: 2026-07-29

## Context

The admin panel shipped with an editor for company-wide figures — current valuation, share
price, total shares, ESOP pool, vesting schedule, strike tiers, funding rounds. It wrote to
`localStorage` (`mfc-equity-admin-config`) that **no calculation ever reads**, so editing it
did nothing: a silent no-op that misled operators into thinking they'd changed the numbers.

We had to decide whether to (a) make it real by moving company config into a `company_config`
DB table editable from the admin UI, or (b) keep config as version-controlled code constants
and remove the editor.

## Decision

**Config stays in code** — `lib/constants-public.ts` (client-safe values) and
`lib/constants.ts` (confidential). Changing valuation, vesting, or strike tiers is a pull
request + deploy. The dead localStorage editor is removed (or made read-only, labelled
"source: code").

## Rationale

- **Auditability.** This is cap-table math. Every change to a valuation or vesting rule should
  have an author, a diff, a review, and a revert path. Git gives that; a live-editable table
  does not.
- **Correctness.** One reviewed source of truth beats an ad-hoc value that can silently diverge
  from the code paths that still read the constants.
- **Blast radius.** A wrong valuation typed into a form would instantly change every employee's
  numbers with no review. A PR gates that.
- **Cost.** Not the deciding factor, but a DB-backed config is materially more work (table, API,
  admin form wiring, migration) for a value that changes a few times a year.

## Consequences

- Non-developers cannot change company figures directly; they ask for a one-line PR. Acceptable
  for the update frequency and the auditability we want.
- The admin "Company Metrics / Strike Thresholds / Funding Rounds / Vesting" editor is removed.
- If we later need non-dev editing, revisit with a DB-backed table **plus** an audit log.
