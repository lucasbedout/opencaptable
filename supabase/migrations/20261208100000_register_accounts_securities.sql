-- Shareholder register, part 1: accounts, security classes, pools (ADR-0007).
--
-- shareholder_accounts  a holder in the legal register: an individual or a legal entity. No email
--                       or login is needed; user_id optionally links the account to an existing
--                       portal member of the same company. Creating an account never invites anyone.
-- security_classes      dated classes of securities: shares (ordinary, preference, ABSA) and rights
--                       (BSA, BSA AIR, BSPCE, stock options, free shares). A retired class stays
--                       (retired_on) so historical reports keep it.
-- share_pools           a pool of rights a general meeting authorized (e.g. a BSPCE plan) ...
-- pool_authorizations   ... with its dated authorizations (and reductions).
--
-- Nothing is deleted: every table refuses DELETE, every change is audited by audit_equity_change.
-- Existing tables and grant workflows (allocations) are unchanged.

CREATE OR REPLACE FUNCTION public.forbid_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted (archive or correct them instead)', TG_TABLE_NAME;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Shareholder accounts
-- ---------------------------------------------------------------------------
CREATE TABLE public.shareholder_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  account_number integer NOT NULL CHECK (account_number > 0),
  kind text NOT NULL CHECK (kind IN ('individual', 'legal_entity')),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 300),
  -- Individuals
  first_name text CHECK (first_name IS NULL OR char_length(first_name) <= 200),
  last_name text CHECK (last_name IS NULL OR char_length(last_name) <= 200),
  birth_date date,
  birth_place text CHECK (birth_place IS NULL OR char_length(birth_place) <= 200),
  nationality text CHECK (nationality IS NULL OR nationality ~ '^[A-Z]{2}$'),
  -- Legal entities
  legal_name text CHECK (legal_name IS NULL OR char_length(legal_name) <= 300),
  legal_form text CHECK (legal_form IS NULL OR char_length(legal_form) <= 100),
  registration_number text CHECK (registration_number IS NULL OR char_length(registration_number) <= 100),
  representative text CHECK (representative IS NULL OR char_length(representative) <= 300),
  -- Both: domicile or registered office, optional contact
  address text CHECK (address IS NULL OR char_length(address) <= 1000),
  email text CHECK (email IS NULL OR email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  user_id uuid,
  source_id text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 200),
  note text CHECK (note IS NULL OR char_length(note) <= 2000),
  archived_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  change_reason text,
  changed_via text,
  approved_by text,
  source_document text,
  document_id uuid,
  UNIQUE (company_id, id),
  UNIQUE (company_id, account_number),
  CONSTRAINT shareholder_accounts_company_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id),
  CONSTRAINT shareholder_accounts_member_fkey FOREIGN KEY (company_id, user_id) REFERENCES public.company_members(company_id, user_id),
  CONSTRAINT shareholder_accounts_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT shareholder_accounts_individual_fields CHECK (
    kind = 'individual' OR (first_name IS NULL AND last_name IS NULL AND birth_date IS NULL AND birth_place IS NULL)
  ),
  CONSTRAINT shareholder_accounts_entity_fields CHECK (
    kind = 'legal_entity' OR (legal_name IS NULL AND legal_form IS NULL AND registration_number IS NULL AND representative IS NULL)
  )
);
CREATE UNIQUE INDEX shareholder_accounts_user_idx ON public.shareholder_accounts (company_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX shareholder_accounts_source_idx ON public.shareholder_accounts (company_id, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX shareholder_accounts_name_idx ON public.shareholder_accounts (company_id, lower(display_name));
-- Account numbers are given in order per company when the insert does not set one.
CREATE OR REPLACE FUNCTION public.shareholder_accounts_number()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.account_number IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('shareholder_accounts:' || NEW.company_id::text));
    SELECT coalesce(max(account_number), 0) + 1 INTO NEW.account_number
    FROM public.shareholder_accounts WHERE company_id = NEW.company_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shareholder_accounts_number BEFORE INSERT ON public.shareholder_accounts
  FOR EACH ROW EXECUTE FUNCTION public.shareholder_accounts_number();

COMMENT ON TABLE public.shareholder_accounts IS 'Holders in the legal share register (individuals or legal entities). No login needed; never invites anyone.';
COMMENT ON COLUMN public.shareholder_accounts.user_id IS 'Optional link to a portal member of the same company: that member can then read this account.';
COMMENT ON COLUMN public.shareholder_accounts.source_id IS 'Identifier in the system the account was imported from (e.g. an Equify holder id).';

-- ---------------------------------------------------------------------------
-- 2. Security classes
-- ---------------------------------------------------------------------------
CREATE TABLE public.security_classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('ordinary_share', 'preference_share', 'absa_share', 'bsa', 'bsa_air', 'bspce', 'stock_option', 'free_share')),
  category text GENERATED ALWAYS AS (
    CASE WHEN kind IN ('ordinary_share', 'preference_share', 'absa_share') THEN 'share' ELSE 'right' END
  ) STORED,
  -- Shares: nominal value at creation (a split records the new one on the operation).
  nominal_value numeric(20, 6) CHECK (nominal_value IS NULL OR nominal_value >= 0),
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- Rights: what one unit becomes, and at which price.
  underlying_class_id uuid,
  exercise_ratio_numerator bigint CHECK (exercise_ratio_numerator IS NULL OR exercise_ratio_numerator > 0),
  exercise_ratio_denominator bigint CHECK (exercise_ratio_denominator IS NULL OR exercise_ratio_denominator > 0),
  exercise_price numeric(20, 6) CHECK (exercise_price IS NULL OR exercise_price >= 0),
  -- ABSA: the warrant class records the share class it was attached to at issue.
  attached_to_class_id uuid,
  characteristics text CHECK (characteristics IS NULL OR char_length(characteristics) <= 4000),
  created_on date NOT NULL,
  retired_on date,
  expires_on date,
  source_id text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 200),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  change_reason text,
  changed_via text,
  approved_by text,
  source_document text,
  document_id uuid,
  UNIQUE (company_id, id),
  UNIQUE (company_id, code),
  CONSTRAINT security_classes_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT security_classes_underlying_fkey FOREIGN KEY (company_id, underlying_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT security_classes_attached_fkey FOREIGN KEY (company_id, attached_to_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT security_classes_dates CHECK (retired_on IS NULL OR retired_on >= created_on),
  CONSTRAINT security_classes_ratio_pair CHECK ((exercise_ratio_numerator IS NULL) = (exercise_ratio_denominator IS NULL)),
  CONSTRAINT security_classes_share_fields CHECK (
    kind NOT IN ('ordinary_share', 'preference_share', 'absa_share')
    OR (underlying_class_id IS NULL AND exercise_ratio_numerator IS NULL AND exercise_price IS NULL AND attached_to_class_id IS NULL)
  ),
  CONSTRAINT security_classes_attached_only_warrants CHECK (attached_to_class_id IS NULL OR kind = 'bsa')
);
CREATE UNIQUE INDEX security_classes_source_idx ON public.security_classes (company_id, source_id) WHERE source_id IS NOT NULL;
COMMENT ON TABLE public.security_classes IS 'Dated classes of shares and rights. Retired classes stay for historical reports.';
COMMENT ON COLUMN public.security_classes.exercise_ratio_numerator IS 'Shares of underlying_class_id per exercise_ratio_denominator rights. Null when set per conversion (BSA AIR).';

-- The underlying of a right is a share class; an attached warrant hangs off an ABSA share class.
CREATE OR REPLACE FUNCTION public.security_classes_check_links()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.underlying_class_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.security_classes c
    WHERE c.company_id = NEW.company_id AND c.id = NEW.underlying_class_id AND c.category = 'share'
  ) THEN
    RAISE EXCEPTION 'underlying_class_id must be a share class of the same company';
  END IF;
  IF NEW.attached_to_class_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.security_classes c
    WHERE c.company_id = NEW.company_id AND c.id = NEW.attached_to_class_id AND c.kind = 'absa_share'
  ) THEN
    RAISE EXCEPTION 'attached_to_class_id must be an ABSA share class of the same company';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER security_classes_check_links BEFORE INSERT OR UPDATE ON public.security_classes
  FOR EACH ROW EXECUTE FUNCTION public.security_classes_check_links();

-- ---------------------------------------------------------------------------
-- 3. Pools and their dated authorizations
-- ---------------------------------------------------------------------------
CREATE TABLE public.share_pools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  security_class_id uuid NOT NULL,
  -- Rights that lapse or are cancelled go back to the pool when the plan says so.
  returns_lapsed boolean NOT NULL DEFAULT true,
  source_id text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 200),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  change_reason text,
  changed_via text,
  approved_by text,
  UNIQUE (company_id, id),
  UNIQUE (company_id, name),
  CONSTRAINT share_pools_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id)
);
CREATE UNIQUE INDEX share_pools_source_idx ON public.share_pools (company_id, source_id) WHERE source_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.share_pools_check_class()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.security_classes c
    WHERE c.company_id = NEW.company_id AND c.id = NEW.security_class_id AND c.category = 'right'
  ) THEN
    RAISE EXCEPTION 'a pool holds rights (BSPCE, BSA, options...): security_class_id must be a right class';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER share_pools_check_class BEFORE INSERT OR UPDATE ON public.share_pools
  FOR EACH ROW EXECUTE FUNCTION public.share_pools_check_class();

CREATE TABLE public.pool_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  pool_id uuid NOT NULL,
  -- Positive: authorized by a general meeting. Negative: a reduction or an expired authorization.
  quantity bigint NOT NULL CHECK (quantity <> 0),
  authorized_on date NOT NULL,
  expires_on date,
  resolution text CHECK (resolution IS NULL OR char_length(resolution) <= 500),
  source_id text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 200),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  change_reason text,
  changed_via text,
  approved_by text,
  source_document text,
  document_id uuid,
  UNIQUE (company_id, id),
  CONSTRAINT pool_authorizations_pool_fkey FOREIGN KEY (company_id, pool_id) REFERENCES public.share_pools(company_id, id),
  CONSTRAINT pool_authorizations_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT pool_authorizations_dates CHECK (expires_on IS NULL OR expires_on >= authorized_on)
);
CREATE UNIQUE INDEX pool_authorizations_source_idx ON public.pool_authorizations (company_id, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX pool_authorizations_pool_idx ON public.pool_authorizations (company_id, pool_id, authorized_on);
COMMENT ON TABLE public.pool_authorizations IS 'Dated authorizations of a pool. Append-only: correct with a negative row.';

-- ---------------------------------------------------------------------------
-- 4. Triggers: audit, company immutable, updated_at, no delete, append-only authorizations
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shareholder_accounts', 'security_classes', 'share_pools', 'pool_authorizations']
  LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change()', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable()', t || '_company_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.forbid_delete()', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation()', t || '_no_truncate', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['shareholder_accounts', 'security_classes', 'share_pools']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at()', t || '_updated_at', t);
  END LOOP;
END $$;
CREATE TRIGGER pool_authorizations_append_only BEFORE UPDATE ON public.pool_authorizations
  FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();

-- ---------------------------------------------------------------------------
-- 5. Row Level Security: user sessions read only. Holders read their own account; members read
--    the company's class and pool definitions (like company_facts); admins read everything.
-- ---------------------------------------------------------------------------
ALTER TABLE public.shareholder_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.share_pools ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pool_authorizations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Holders read their own account, admins read their company's" ON public.shareholder_accounts
  FOR SELECT TO authenticated
  USING ((user_id = auth.uid() AND public.is_member(company_id)) OR public.is_company_admin(company_id));

CREATE POLICY "Members read their company's security classes" ON public.security_classes
  FOR SELECT TO authenticated USING (public.is_member(company_id));

CREATE POLICY "Members read their company's pools" ON public.share_pools
  FOR SELECT TO authenticated USING (public.is_member(company_id));

CREATE POLICY "Members read their company's pool authorizations" ON public.pool_authorizations
  FOR SELECT TO authenticated USING (public.is_member(company_id));

REVOKE ALL ON public.shareholder_accounts, public.security_classes, public.share_pools, public.pool_authorizations FROM anon, authenticated;
GRANT SELECT ON public.shareholder_accounts, public.security_classes, public.share_pools, public.pool_authorizations TO authenticated;
GRANT ALL ON public.shareholder_accounts, public.security_classes, public.share_pools, public.pool_authorizations TO service_role;
REVOKE ALL ON FUNCTION public.forbid_delete() FROM PUBLIC, anon, authenticated;
