-- Register overview (company overview on the admin home page): holder groups and vesting terms.
--
-- shareholder_accounts.holder_group  optional: founder | investor | employee | other. Groups the
--                                    ownership chart; an account without one counts as "other".
-- register_grant_vesting             vesting terms of a register grant (a register line with
--                                    pool_effect = 'grant'): start date, cliff, total months.
--                                    The register is append-only, so terms are recorded next to
--                                    the grant, after it was posted. A change is a new row that
--                                    replaces the current one (replaces_id), once: the row nobody
--                                    replaces is in force. Nothing is updated or deleted.
--
-- Admins (aal2 when required) read all terms; a holder reads the terms of grants on their own
-- account. Only the service role writes; every insert is audited.

-- ---------------------------------------------------------------------------
-- 1. Holder group on accounts (audited by the existing shareholder_accounts_audit trigger)
-- ---------------------------------------------------------------------------
ALTER TABLE public.shareholder_accounts
  ADD COLUMN holder_group text CHECK (holder_group IS NULL OR holder_group IN ('founder', 'investor', 'employee', 'other'));
COMMENT ON COLUMN public.shareholder_accounts.holder_group IS 'Optional group for company-level views (founder, investor, employee, other). Null counts as other.';

-- ---------------------------------------------------------------------------
-- 2. Vesting terms of register grants
-- ---------------------------------------------------------------------------
CREATE TABLE public.register_grant_vesting (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  line_id uuid NOT NULL,
  vesting_start_date date NOT NULL,
  cliff_months integer NOT NULL CHECK (cliff_months BETWEEN 0 AND 600),
  total_months integer NOT NULL CHECK (total_months BETWEEN 0 AND 600),
  -- Vesting stops on this date (the holder's last day): null while it runs to the end of the schedule.
  vesting_end_date date,
  replaces_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  change_reason text,
  changed_via text,
  approved_by text,
  source_document text,
  document_id uuid,
  UNIQUE (company_id, id),
  CONSTRAINT register_grant_vesting_line_fkey FOREIGN KEY (company_id, line_id) REFERENCES public.register_lines(company_id, id),
  CONSTRAINT register_grant_vesting_replaces_fkey FOREIGN KEY (company_id, replaces_id) REFERENCES public.register_grant_vesting(company_id, id),
  CONSTRAINT register_grant_vesting_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT register_grant_vesting_cliff CHECK (cliff_months <= total_months),
  CONSTRAINT register_grant_vesting_end CHECK (vesting_end_date IS NULL OR vesting_end_date >= vesting_start_date)
);
-- One first row per grant, and each row replaced at most once: concurrent writers cannot fork the chain.
CREATE UNIQUE INDEX register_grant_vesting_first_idx ON public.register_grant_vesting (company_id, line_id) WHERE replaces_id IS NULL;
CREATE UNIQUE INDEX register_grant_vesting_replaced_once_idx ON public.register_grant_vesting (company_id, replaces_id) WHERE replaces_id IS NOT NULL;
CREATE INDEX register_grant_vesting_line_idx ON public.register_grant_vesting (company_id, line_id);
COMMENT ON TABLE public.register_grant_vesting IS 'Vesting terms of register grants (pool_effect grant). Append-only: a change replaces the current row once.';

-- The line must be a grant (pool_effect grant); a replacement must replace the terms of the same
-- grant. The quantity is encrypted (docs/encryption.md): the app checks that it is positive.
CREATE OR REPLACE FUNCTION public.register_grant_vesting_check()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.register_lines l
    WHERE l.company_id = NEW.company_id AND l.id = NEW.line_id AND l.pool_effect = 'grant'
  ) THEN
    RAISE EXCEPTION 'vesting terms need a grant line (pool_effect grant) of this company' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.replaces_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.register_grant_vesting v
    WHERE v.company_id = NEW.company_id AND v.id = NEW.replaces_id AND v.line_id = NEW.line_id
  ) THEN
    RAISE EXCEPTION 'replaces_id must be terms of the same grant' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER register_grant_vesting_check BEFORE INSERT ON public.register_grant_vesting
  FOR EACH ROW EXECUTE FUNCTION public.register_grant_vesting_check();

CREATE TRIGGER register_grant_vesting_audit AFTER INSERT OR UPDATE ON public.register_grant_vesting
  FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();
CREATE TRIGGER register_grant_vesting_company_immutable BEFORE UPDATE ON public.register_grant_vesting
  FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable();
CREATE TRIGGER register_grant_vesting_append_only BEFORE UPDATE ON public.register_grant_vesting
  FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();
CREATE TRIGGER register_grant_vesting_no_delete BEFORE DELETE ON public.register_grant_vesting
  FOR EACH ROW EXECUTE FUNCTION public.forbid_delete();
CREATE TRIGGER register_grant_vesting_no_truncate BEFORE TRUNCATE ON public.register_grant_vesting
  FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation();

-- ---------------------------------------------------------------------------
-- 3. Row Level Security: admins read their company's terms, holders the terms of their own grants
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.owns_register_line(line uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.register_lines l
    WHERE l.id = line AND public.owns_register_account(l.account_id)
  );
$$;

ALTER TABLE public.register_grant_vesting ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read their company's grant vesting, holders their own" ON public.register_grant_vesting
  FOR SELECT TO authenticated
  USING (public.is_company_admin(company_id) OR public.owns_register_line(line_id));

REVOKE ALL ON public.register_grant_vesting FROM anon, authenticated;
GRANT SELECT ON public.register_grant_vesting TO authenticated;
GRANT ALL ON public.register_grant_vesting TO service_role;

REVOKE ALL ON FUNCTION public.owns_register_line(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owns_register_line(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.register_grant_vesting_check() FROM PUBLIC, anon, authenticated;
