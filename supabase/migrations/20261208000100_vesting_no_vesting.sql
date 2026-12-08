-- Vesting templates (QA run 3): "No vesting (fully vested at grant)" is stored as
-- cliff_months = 0, vesting_months = 0, vesting_yearly_pct = '{}'. Allow vesting_months = 0
-- (it was > 0), and keep a 0-month vesting free of a cliff. Idempotent.
ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_vesting_months_check;
ALTER TABLE public.allocations
  ADD CONSTRAINT allocations_vesting_months_check CHECK (vesting_months IS NULL OR vesting_months >= 0);

ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_no_vesting_no_cliff_check;
ALTER TABLE public.allocations
  ADD CONSTRAINT allocations_no_vesting_no_cliff_check
  CHECK (vesting_months IS DISTINCT FROM 0 OR COALESCE(cliff_months, 0) = 0);

COMMENT ON COLUMN public.allocations.vesting_months IS
  'Total vesting length in months. 0 = no vesting (fully vested at grant). NULL => company_facts.default_vesting, or "not recorded" when the company has none.';
COMMENT ON COLUMN public.allocations.cliff_months IS
  'NULL => company_facts.default_vesting, or "not recorded" when the company has none. Never a code default.';
