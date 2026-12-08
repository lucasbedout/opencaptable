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
-- Field encryption (docs/encryption.md): the operator never reads cap-table data. Every value
-- column (names, identity, codes, nominal values, ratios, prices, quantities, notes, reasons,
-- source ids) holds an "enc:v1:" ciphertext written by the app (lib/field-codec.server.ts), so it
-- is `text` here, without value CHECKs: the bounds live in lib/register/setup.ts (zod). What stays
-- readable: ids, company_id, account numbers, kinds and categories, currencies, dates, flags,
-- foreign keys, created_at / created_by. Uniqueness on an encrypted value uses a keyed blind index
-- (HMAC with the company key: `*_key` columns), computed by the app.
--
-- Nothing is deleted: every table refuses DELETE, every change is audited by audit_equity_change
-- (the audit copies hold the same ciphertexts). Existing tables and grant workflows (allocations)
-- are unchanged.

CREATE OR REPLACE FUNCTION public.forbid_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'register rows are never deleted' USING ERRCODE = 'OC409';
END;
$$;

-- True inside one of the register writers (20261208100100_register_movements.sql): they set this
-- transaction-local flag after taking the company's register lock and checking its version.
CREATE OR REPLACE FUNCTION public.in_register_writer()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(current_setting('opencaptable.register_writer', true), '') = 'on';
$$;

CREATE OR REPLACE FUNCTION public.require_register_writer()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT public.in_register_writer() THEN
    RAISE EXCEPTION 'register: write through the register functions' USING ERRCODE = 'OC403';
  END IF;
  RETURN coalesce(NEW, OLD);
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Shareholder accounts
-- ---------------------------------------------------------------------------
CREATE TABLE public.shareholder_accounts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  account_number integer NOT NULL CHECK (account_number > 0),
  kind text NOT NULL CHECK (kind IN ('individual', 'legal_entity')),
  -- encrypted (identity of the holder: the shareholder list is the cap table)
  display_name text NOT NULL,
  first_name text,
  last_name text,
  birth_date text,
  birth_place text,
  nationality text,
  legal_name text,
  legal_form text,
  registration_number text,
  representative text,
  address text,
  email text,
  source_id text,
  note text,
  -- blind index of source_id (idempotent imports)
  source_key text CHECK (source_key IS NULL OR source_key ~ '^[0-9a-f]{64}$'),
  user_id uuid,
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
  ),
  CONSTRAINT shareholder_accounts_source_pair CHECK ((source_id IS NULL) = (source_key IS NULL))
);
CREATE UNIQUE INDEX shareholder_accounts_user_idx ON public.shareholder_accounts (company_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX shareholder_accounts_source_idx ON public.shareholder_accounts (company_id, source_key) WHERE source_key IS NOT NULL;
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

COMMENT ON TABLE public.shareholder_accounts IS 'Holders in the legal share register (individuals or legal entities). Identity columns are encrypted by the app. No login needed; never invites anyone.';
COMMENT ON COLUMN public.shareholder_accounts.user_id IS 'Optional link to a portal member of the same company: that member can then read this account.';
COMMENT ON COLUMN public.shareholder_accounts.source_key IS 'HMAC (company key) of source_id, the identifier in the system the account was imported from.';

-- ---------------------------------------------------------------------------
-- 2. Security classes
-- ---------------------------------------------------------------------------
CREATE TABLE public.security_classes (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  -- encrypted
  code text NOT NULL,
  name text NOT NULL,
  -- blind index of code (unique per company)
  code_key text NOT NULL CHECK (code_key ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('ordinary_share', 'preference_share', 'absa_share', 'bsa', 'bsa_air', 'bspce', 'stock_option', 'free_share')),
  category text GENERATED ALWAYS AS (
    CASE WHEN kind IN ('ordinary_share', 'preference_share', 'absa_share') THEN 'share' ELSE 'right' END
  ) STORED,
  -- Shares: nominal value at creation (a split records the new one on the operation). Encrypted.
  nominal_value text,
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- Rights: what one unit becomes, and at which price (the terms at creation; later versions in
  -- security_class_terms). Encrypted.
  underlying_class_id uuid,
  exercise_ratio_numerator text,
  exercise_ratio_denominator text,
  exercise_price text,
  -- ABSA: the warrant class records the share class it was attached to at issue.
  attached_to_class_id uuid,
  characteristics text,
  created_on date NOT NULL,
  retired_on date,
  expires_on date,
  source_id text,
  source_key text CHECK (source_key IS NULL OR source_key ~ '^[0-9a-f]{64}$'),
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
  UNIQUE (company_id, code_key),
  CONSTRAINT security_classes_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT security_classes_underlying_fkey FOREIGN KEY (company_id, underlying_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT security_classes_attached_fkey FOREIGN KEY (company_id, attached_to_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT security_classes_dates CHECK (retired_on IS NULL OR retired_on >= created_on),
  CONSTRAINT security_classes_ratio_pair CHECK ((exercise_ratio_numerator IS NULL) = (exercise_ratio_denominator IS NULL)),
  CONSTRAINT security_classes_share_fields CHECK (
    kind NOT IN ('ordinary_share', 'preference_share', 'absa_share')
    OR (underlying_class_id IS NULL AND exercise_ratio_numerator IS NULL AND exercise_price IS NULL AND attached_to_class_id IS NULL)
  ),
  CONSTRAINT security_classes_attached_only_warrants CHECK (attached_to_class_id IS NULL OR kind = 'bsa'),
  CONSTRAINT security_classes_source_pair CHECK ((source_id IS NULL) = (source_key IS NULL))
);
CREATE UNIQUE INDEX security_classes_source_idx ON public.security_classes (company_id, source_key) WHERE source_key IS NOT NULL;
COMMENT ON TABLE public.security_classes IS 'Dated classes of shares and rights. Values encrypted by the app. Retired classes stay for historical reports.';

-- The underlying of a right is a share class; an attached warrant hangs off an ABSA share class.
-- Retiring a class changes what may be posted: only the register writer does it (version bump).
CREATE OR REPLACE FUNCTION public.security_classes_check_links()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.underlying_class_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.security_classes c
    WHERE c.company_id = NEW.company_id AND c.id = NEW.underlying_class_id AND c.category = 'share'
  ) THEN
    RAISE EXCEPTION 'register: underlying class must be a share class of the company' USING ERRCODE = 'OC400';
  END IF;
  IF NEW.attached_to_class_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.security_classes c
    WHERE c.company_id = NEW.company_id AND c.id = NEW.attached_to_class_id AND c.kind = 'absa_share'
  ) THEN
    RAISE EXCEPTION 'register: attached class must be an ABSA share class of the company' USING ERRCODE = 'OC400';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.kind, NEW.underlying_class_id, NEW.exercise_ratio_numerator, NEW.exercise_ratio_denominator, NEW.exercise_price,
        NEW.nominal_value, NEW.attached_to_class_id, NEW.created_on, NEW.code_key, NEW.source_key)
       IS DISTINCT FROM
       (OLD.kind, OLD.underlying_class_id, OLD.exercise_ratio_numerator, OLD.exercise_ratio_denominator, OLD.exercise_price,
        OLD.nominal_value, OLD.attached_to_class_id, OLD.created_on, OLD.code_key, OLD.source_key) THEN
      RAISE EXCEPTION 'register: a class''s definition never changes (later terms are dated versions)' USING ERRCODE = 'OC409';
    END IF;
    IF NEW.retired_on IS DISTINCT FROM OLD.retired_on AND NOT public.in_register_writer() THEN
      RAISE EXCEPTION 'register: retire a class through the register functions' USING ERRCODE = 'OC403';
    END IF;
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
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  name text NOT NULL,
  name_key text NOT NULL CHECK (name_key ~ '^[0-9a-f]{64}$'),
  security_class_id uuid NOT NULL,
  -- Rights that lapse or are cancelled go back to the pool when the plan says so.
  returns_lapsed boolean NOT NULL DEFAULT true,
  source_id text,
  source_key text CHECK (source_key IS NULL OR source_key ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  change_reason text,
  changed_via text,
  approved_by text,
  UNIQUE (company_id, id),
  UNIQUE (company_id, name_key),
  CONSTRAINT share_pools_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT share_pools_source_pair CHECK ((source_id IS NULL) = (source_key IS NULL))
);
CREATE UNIQUE INDEX share_pools_source_idx ON public.share_pools (company_id, source_key) WHERE source_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.share_pools_check_class()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.security_classes c
    WHERE c.company_id = NEW.company_id AND c.id = NEW.security_class_id AND c.category = 'right'
  ) THEN
    RAISE EXCEPTION 'register: a pool holds rights (BSPCE, BSA, options...)' USING ERRCODE = 'OC400';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.security_class_id, NEW.returns_lapsed) IS DISTINCT FROM (OLD.security_class_id, OLD.returns_lapsed) THEN
    RAISE EXCEPTION 'register: a pool''s class and return rule never change' USING ERRCODE = 'OC409';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER share_pools_check_class BEFORE INSERT OR UPDATE ON public.share_pools
  FOR EACH ROW EXECUTE FUNCTION public.share_pools_check_class();

CREATE TABLE public.pool_authorizations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  pool_id uuid NOT NULL,
  -- Encrypted. Positive: authorized by a general meeting. Negative: a reduction.
  quantity text NOT NULL,
  authorized_on date NOT NULL,
  expires_on date,
  resolution text,
  source_id text,
  source_key text CHECK (source_key IS NULL OR source_key ~ '^[0-9a-f]{64}$'),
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
  CONSTRAINT pool_authorizations_dates CHECK (expires_on IS NULL OR expires_on >= authorized_on),
  CONSTRAINT pool_authorizations_source_pair CHECK ((source_id IS NULL) = (source_key IS NULL))
);
CREATE UNIQUE INDEX pool_authorizations_source_idx ON public.pool_authorizations (company_id, source_key) WHERE source_key IS NOT NULL;
CREATE INDEX pool_authorizations_pool_idx ON public.pool_authorizations (company_id, pool_id, authorized_on);
COMMENT ON TABLE public.pool_authorizations IS 'Dated authorizations of a pool. Append-only: correct with a negative row. Written only by register_add_authorization / register_import_publish.';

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
CREATE TRIGGER pool_authorizations_writer BEFORE INSERT ON public.pool_authorizations
  FOR EACH ROW EXECUTE FUNCTION public.require_register_writer();

-- ---------------------------------------------------------------------------
-- 5. Row Level Security: user sessions read only, and only what a holder may see (decision 7 of the
--    encryption review): their own account (number, kind, name), the class names. Pools and
--    authorizations are admin data, read through the app (service role). Admin screens never read
--    the register with a user session.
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

CREATE POLICY "Admins read their company's pools" ON public.share_pools
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));

CREATE POLICY "Admins read their company's pool authorizations" ON public.pool_authorizations
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));

REVOKE ALL ON public.shareholder_accounts, public.security_classes, public.share_pools, public.pool_authorizations FROM anon, authenticated;
-- Column grants: a session can only ever select these columns (holders and admins alike).
GRANT SELECT (id, company_id, account_number, kind, display_name, user_id, archived_at) ON public.shareholder_accounts TO authenticated;
GRANT SELECT (id, company_id, name, kind, category) ON public.security_classes TO authenticated;
GRANT SELECT ON public.share_pools, public.pool_authorizations TO authenticated;
GRANT ALL ON public.shareholder_accounts, public.security_classes, public.share_pools, public.pool_authorizations TO service_role;
REVOKE ALL ON FUNCTION public.forbid_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.require_register_writer() FROM PUBLIC, anon, authenticated;
