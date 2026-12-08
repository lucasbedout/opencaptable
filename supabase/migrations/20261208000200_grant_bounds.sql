-- Grant bounds (QA run 3, R2-1 / R2-6) and "no vesting" grants.
--
-- * vesting_months 0 means "no vesting, fully vested at grant" (vesting template "none"). The old
--   check required > 0.
-- * vesting_months and cliff_months are capped at 240 months, like lib/validation.ts. NOT VALID:
--   enforced for new and changed rows, existing rows are not re-checked (none is expected above it,
--   and a migration must never fail on legacy data).
-- Idempotent: constraints are dropped and re-added by name.

ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_vesting_months_check;
ALTER TABLE public.allocations
  ADD CONSTRAINT allocations_vesting_months_check CHECK (vesting_months IS NULL OR vesting_months >= 0);

ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_vesting_months_max;
ALTER TABLE public.allocations
  ADD CONSTRAINT allocations_vesting_months_max CHECK (vesting_months IS NULL OR vesting_months <= 240) NOT VALID;

ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_cliff_months_max;
ALTER TABLE public.allocations
  ADD CONSTRAINT allocations_cliff_months_max CHECK (cliff_months IS NULL OR cliff_months <= 240) NOT VALID;
