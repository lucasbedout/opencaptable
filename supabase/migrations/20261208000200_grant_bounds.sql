-- Grant bounds (QA run 3, R2-6). vesting_months = 0 ("no vesting") is allowed by
-- 20261208000100_vesting_no_vesting.sql; this migration only adds the upper bounds.
--
-- * vesting_months and cliff_months are capped at 120 months (MAX_VESTING_MONTHS in
--   lib/vesting-templates.ts, checked by lib/validation.ts). NOT VALID: enforced for new and changed
--   rows, existing rows are not re-checked (a migration must never fail on legacy data).
-- Idempotent: constraints are dropped and re-added by name.

ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_vesting_months_max;
ALTER TABLE public.allocations
  ADD CONSTRAINT allocations_vesting_months_max CHECK (vesting_months IS NULL OR vesting_months <= 120) NOT VALID;

ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_cliff_months_max;
ALTER TABLE public.allocations
  ADD CONSTRAINT allocations_cliff_months_max CHECK (cliff_months IS NULL OR cliff_months <= 120) NOT VALID;
