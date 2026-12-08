-- Shareholder register, part 2: movements (ADR-0007).
--
-- register_operations    one movement of the registre des mouvements de titres: kind, effective date
--                        (the decision or event), inscription date (when it is written in the account:
--                        ownership passes then, Code de commerce L228-1), legal sequence number, source
--                        id, ratio and rounding, price, evidence and approver. Numbers are gapless per
--                        company and given when the operation is posted.
-- register_lines         the sides of an operation: account, class, signed quantity (+ credit,
--                        - debit), and for pool rights the pool and the effect on it.
-- security_class_terms   dated versions of a right's terms (ratio, exercise price): a split of the
--                        underlying class adjusts the parity of the rights on it (L228-98 and following).
-- register_grant_links   optional link between a register line and an employee grant (allocations).
--
-- Field encryption (docs/encryption.md): quantities, ratios, rounding, prices, nominal values,
-- descriptions, reasons and source ids are encrypted by the app, so the database cannot check them.
-- The register's rules (balanced transfers, ratios, no negative position on any date, pool
-- coverage by date, split and correction lines) run in the app, in one pure function
-- (validatePosting, lib/register/validate.ts), against the ledger as it was at version N. The
-- writers below are thin: they lock the company's register_counters row, refuse the write if the
-- ledger moved past version N (the app re-reads, re-validates and retries), give gapless numbers,
-- insert the app's ids and ciphertexts, and bump the version. Nothing else writes these tables.
--
-- Rows are append-only. The only update: a pending exercise becomes posted or withdrawn.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.register_counters (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id),
  last_operation_number integer NOT NULL DEFAULT 0 CHECK (last_operation_number >= 0),
  -- Bumped by every register write: the app validates against one version and writes only if it
  -- is still the current one.
  ledger_version bigint NOT NULL DEFAULT 0 CHECK (ledger_version >= 0)
);
COMMENT ON TABLE public.register_counters IS 'Last legal sequence number and ledger version per company. Locked by every register write.';

CREATE TABLE public.register_operations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  operation_number integer CHECK (operation_number IS NULL OR operation_number > 0),
  kind text NOT NULL CHECK (kind IN ('issuance', 'transfer', 'conversion', 'split', 'exercise', 'cancellation', 'correction')),
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('pending', 'posted', 'withdrawn')),
  effective_date date NOT NULL,
  inscription_date date,
  -- Imported history without an inscription date in the source: inscription_date = effective_date.
  inscription_date_inferred boolean NOT NULL DEFAULT false,
  posted_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  -- encrypted
  source_id text,
  description text,
  ratio_numerator text,
  ratio_denominator text,
  rounding text,
  unit_price text,
  nominal_value_after text,
  -- blind index of source_id (idempotent postings and imports)
  source_key text CHECK (source_key IS NULL OR source_key ~ '^[0-9a-f]{64}$'),
  security_class_id uuid,
  -- An exercise at a ratio other than the right's terms (reason in change_reason).
  adjustment boolean NOT NULL DEFAULT false,
  evidence_document_id uuid,
  corrects_operation_id uuid,
  approved_by text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL,
  changed_via text,
  change_reason text,
  source_document text,
  UNIQUE (company_id, id),
  UNIQUE (company_id, operation_number),
  CONSTRAINT register_operations_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT register_operations_evidence_fkey FOREIGN KEY (company_id, evidence_document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT register_operations_corrects_fkey FOREIGN KEY (company_id, corrects_operation_id) REFERENCES public.register_operations(company_id, id),
  CONSTRAINT register_operations_number_when_posted CHECK ((status = 'posted') = (operation_number IS NOT NULL AND posted_at IS NOT NULL AND inscription_date IS NOT NULL)),
  CONSTRAINT register_operations_pending_only_exercise CHECK (status = 'posted' OR kind = 'exercise'),
  CONSTRAINT register_operations_ratio_pair CHECK ((ratio_numerator IS NULL) = (ratio_denominator IS NULL)),
  CONSTRAINT register_operations_correction_link CHECK ((kind = 'correction') = (corrects_operation_id IS NOT NULL)),
  CONSTRAINT register_operations_dates CHECK (inscription_date IS NULL OR effective_date <= inscription_date),
  CONSTRAINT register_operations_adjustment CHECK (NOT adjustment OR (kind = 'exercise' AND change_reason IS NOT NULL)),
  CONSTRAINT register_operations_source_pair CHECK ((source_id IS NULL) = (source_key IS NULL))
);
CREATE UNIQUE INDEX register_operations_source_idx ON public.register_operations (company_id, source_key) WHERE source_key IS NOT NULL;
CREATE UNIQUE INDEX register_operations_one_correction_idx ON public.register_operations (company_id, corrects_operation_id) WHERE corrects_operation_id IS NOT NULL;
CREATE INDEX register_operations_date_idx ON public.register_operations (company_id, effective_date, operation_number);
CREATE INDEX register_operations_inscription_idx ON public.register_operations (company_id, inscription_date, operation_number);
COMMENT ON COLUMN public.register_operations.operation_number IS 'Legal sequence number (numero d''ordre), gapless per company, given at posting.';
COMMENT ON COLUMN public.register_operations.effective_date IS 'Date of the decision or event (transfer order, meeting, exercise request).';
COMMENT ON COLUMN public.register_operations.inscription_date IS 'Date the movement is written in the holder''s account: ownership passes then (L228-1). Holdings on a date use it by default.';

CREATE TABLE public.register_lines (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  operation_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  account_id uuid NOT NULL,
  security_class_id uuid NOT NULL,
  -- encrypted signed integer
  quantity text NOT NULL,
  pool_id uuid,
  pool_effect text CHECK (pool_effect IS NULL OR pool_effect IN ('grant', 'return', 'forfeit', 'exercise')),
  reverses_line_id uuid,
  UNIQUE (company_id, id),
  UNIQUE (operation_id, line_no),
  CONSTRAINT register_lines_operation_fkey FOREIGN KEY (company_id, operation_id) REFERENCES public.register_operations(company_id, id),
  CONSTRAINT register_lines_account_fkey FOREIGN KEY (company_id, account_id) REFERENCES public.shareholder_accounts(company_id, id),
  CONSTRAINT register_lines_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT register_lines_pool_fkey FOREIGN KEY (company_id, pool_id) REFERENCES public.share_pools(company_id, id),
  CONSTRAINT register_lines_reverses_fkey FOREIGN KEY (company_id, reverses_line_id) REFERENCES public.register_lines(company_id, id),
  CONSTRAINT register_lines_pool_pair CHECK ((pool_id IS NULL) = (pool_effect IS NULL))
);
CREATE INDEX register_lines_account_idx ON public.register_lines (company_id, account_id, security_class_id);
CREATE INDEX register_lines_operation_idx ON public.register_lines (company_id, operation_id);
CREATE INDEX register_lines_pool_idx ON public.register_lines (company_id, pool_id) WHERE pool_id IS NOT NULL;

CREATE TABLE public.security_class_terms (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  security_class_id uuid NOT NULL,
  effective_date date NOT NULL,
  -- encrypted
  ratio_numerator text,
  ratio_denominator text,
  exercise_price text,
  change_reason text,
  -- the split (or other operation) that changed the terms
  source_operation_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  changed_via text,
  approved_by text,
  UNIQUE (company_id, id),
  CONSTRAINT security_class_terms_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT security_class_terms_operation_fkey FOREIGN KEY (company_id, source_operation_id) REFERENCES public.register_operations(company_id, id),
  CONSTRAINT security_class_terms_ratio_pair CHECK ((ratio_numerator IS NULL) = (ratio_denominator IS NULL))
);
CREATE INDEX security_class_terms_class_idx ON public.security_class_terms (company_id, security_class_id, effective_date);
COMMENT ON TABLE public.security_class_terms IS 'Dated terms of a right (exercise ratio and price), e.g. adjusted by a split of the underlying class. Append-only.';

CREATE TABLE public.register_grant_links (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  line_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by text,
  changed_via text,
  change_reason text,
  UNIQUE (company_id, id),
  CONSTRAINT register_grant_links_line_fkey FOREIGN KEY (company_id, line_id) REFERENCES public.register_lines(company_id, id),
  CONSTRAINT register_grant_links_allocation_fkey FOREIGN KEY (company_id, allocation_id) REFERENCES public.allocations(company_id, id),
  CONSTRAINT register_grant_links_removed CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE UNIQUE INDEX register_grant_links_line_idx ON public.register_grant_links (company_id, line_id) WHERE removed_at IS NULL;
CREATE INDEX register_grant_links_allocation_idx ON public.register_grant_links (company_id, allocation_id) WHERE removed_at IS NULL;
COMMENT ON TABLE public.register_grant_links IS 'A register line (issuance, exercise...) that records an employee grant. Never created automatically.';

-- ---------------------------------------------------------------------------
-- 2. Append-only, and only through the writers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_operations_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'register: operations are never deleted (post a correction)' USING ERRCODE = 'OC409';
  END IF;
  IF NOT public.in_register_writer() THEN
    RAISE EXCEPTION 'register: write through the register functions' USING ERRCODE = 'OC403';
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
  -- Only a pending exercise moves, once, to posted or withdrawn; nothing else on the row changes
  -- except what posting sets (number, dates, approver, evidence).
  IF OLD.status <> 'pending' OR NEW.status NOT IN ('posted', 'withdrawn') THEN
    RAISE EXCEPTION 'register: operation is final (post a correction)' USING ERRCODE = 'OC409';
  END IF;
  IF (NEW.id, NEW.company_id, NEW.kind, NEW.recorded_at, NEW.source_id, NEW.source_key, NEW.security_class_id, NEW.ratio_numerator,
      NEW.ratio_denominator, NEW.rounding, NEW.unit_price, NEW.nominal_value_after, NEW.corrects_operation_id, NEW.created_by,
      NEW.description, NEW.adjustment, NEW.change_reason, NEW.source_document)
     IS DISTINCT FROM
     (OLD.id, OLD.company_id, OLD.kind, OLD.recorded_at, OLD.source_id, OLD.source_key, OLD.security_class_id, OLD.ratio_numerator,
      OLD.ratio_denominator, OLD.rounding, OLD.unit_price, OLD.nominal_value_after, OLD.corrects_operation_id, OLD.created_by,
      OLD.description, OLD.adjustment, OLD.change_reason, OLD.source_document) THEN
    RAISE EXCEPTION 'register: only the status, dates, approver and evidence of a pending exercise change' USING ERRCODE = 'OC409';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER register_operations_guard BEFORE INSERT OR UPDATE OR DELETE ON public.register_operations
  FOR EACH ROW EXECUTE FUNCTION public.register_operations_guard();
CREATE TRIGGER register_operations_no_truncate BEFORE TRUNCATE ON public.register_operations
  FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation();
CREATE TRIGGER register_operations_audit AFTER INSERT OR UPDATE ON public.register_operations
  FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['register_lines', 'security_class_terms']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation()', t || '_no_truncate', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.require_register_writer()', t || '_writer', t);
  END LOOP;
END $$;
CREATE TRIGGER security_class_terms_audit AFTER INSERT ON public.security_class_terms
  FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();
CREATE TRIGGER register_counters_no_delete BEFORE DELETE ON public.register_counters
  FOR EACH ROW EXECUTE FUNCTION public.forbid_delete();

-- Grant links: only a removal is recorded after insert.
CREATE OR REPLACE FUNCTION public.register_grant_links_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['removed_at', 'removed_by', 'change_reason', 'changed_via'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['removed_at', 'removed_by', 'change_reason', 'changed_via']) THEN
    RAISE EXCEPTION 'register: a grant link never changes (remove it and link again)' USING ERRCODE = 'OC409';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER register_grant_links_guard BEFORE UPDATE ON public.register_grant_links FOR EACH ROW EXECUTE FUNCTION public.register_grant_links_guard();
CREATE TRIGGER register_grant_links_audit AFTER INSERT OR UPDATE ON public.register_grant_links FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();
CREATE TRIGGER register_grant_links_company_immutable BEFORE UPDATE ON public.register_grant_links FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable();
CREATE TRIGGER register_grant_links_no_delete BEFORE DELETE ON public.register_grant_links FOR EACH ROW EXECUTE FUNCTION public.forbid_delete();

-- ---------------------------------------------------------------------------
-- 3. The writers. Errors carry a code and a generic message, never a quantity, an account number or
--    an amount: OC001 the ledger moved (retry), OC404 not found, OC409 not in a state that allows it,
--    OC400 malformed call.
-- ---------------------------------------------------------------------------
-- Lock the company's register, check the version the app validated against, open the writer.
CREATE OR REPLACE FUNCTION public.register_lock(p_company uuid, p_version bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v bigint;
BEGIN
  IF p_company IS NULL THEN RAISE EXCEPTION 'register: company required' USING ERRCODE = 'OC400'; END IF;
  INSERT INTO public.register_counters (company_id) VALUES (p_company) ON CONFLICT (company_id) DO NOTHING;
  SELECT ledger_version INTO v FROM public.register_counters WHERE company_id = p_company FOR UPDATE;
  IF p_version IS NOT NULL AND v <> p_version THEN
    RAISE EXCEPTION 'register: the register changed, validate again' USING ERRCODE = 'OC001';
  END IF;
  PERFORM set_config('opencaptable.register_writer', 'on', true);
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_bump(p_company uuid, p_numbers integer)
RETURNS TABLE (first_number integer, version bigint) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN QUERY
  UPDATE public.register_counters
  SET last_operation_number = last_operation_number + p_numbers, ledger_version = ledger_version + 1
  WHERE company_id = p_company
  RETURNING last_operation_number - p_numbers + 1, ledger_version;
END;
$$;

-- Insert operations and lines built and encrypted by the app. Operations are numbered in array
-- order (pending ones get no number). Shared by register_post_operation and register_import_publish.
CREATE OR REPLACE FUNCTION public.register_insert_movements(p_company uuid, p_ops jsonb, p_lines jsonb, p_first integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer := 0;
BEGIN
  WITH ops AS (
    SELECT x.*, r.ord,
           CASE WHEN coalesce(x.pending, false) THEN NULL
                ELSE p_first + (count(*) FILTER (WHERE NOT coalesce(x.pending, false)) OVER (ORDER BY r.ord) - 1)::integer END AS num
    FROM jsonb_array_elements(p_ops) WITH ORDINALITY AS r(elem, ord)
    CROSS JOIN LATERAL jsonb_to_record(r.elem) AS x(
      id uuid, kind text, pending boolean, effective_date date, inscription_date date, inscription_date_inferred boolean,
      source_id text, source_key text, description text, ratio_numerator text, ratio_denominator text, rounding text,
      unit_price text, nominal_value_after text, security_class_id uuid, adjustment boolean, evidence_document_id uuid,
      corrects_operation_id uuid, approved_by text, created_by text, changed_via text, change_reason text, source_document text)
  ), ins AS (
    INSERT INTO public.register_operations (
      id, company_id, operation_number, kind, status, effective_date, inscription_date, inscription_date_inferred, posted_at,
      source_id, source_key, description, ratio_numerator, ratio_denominator, rounding, unit_price, nominal_value_after,
      security_class_id, adjustment, evidence_document_id, corrects_operation_id, approved_by, created_by, changed_via,
      change_reason, source_document)
    SELECT id, p_company, num, kind, CASE WHEN num IS NULL THEN 'pending' ELSE 'posted' END, effective_date,
           CASE WHEN num IS NULL THEN NULL ELSE inscription_date END, coalesce(inscription_date_inferred, false),
           CASE WHEN num IS NULL THEN NULL ELSE now() END,
           source_id, source_key, description, ratio_numerator, ratio_denominator, rounding, unit_price, nominal_value_after,
           security_class_id, coalesce(adjustment, false), evidence_document_id, corrects_operation_id, approved_by, created_by,
           changed_via, change_reason, source_document
    FROM ops ORDER BY ord
    RETURNING 1
  )
  SELECT count(*) INTO n FROM ins;
  INSERT INTO public.register_lines (id, company_id, operation_id, line_no, account_id, security_class_id, quantity, pool_id, pool_effect, reverses_line_id)
  SELECT l.id, p_company, l.operation_id, l.line_no, l.account_id, l.security_class_id, l.quantity, l.pool_id, l.pool_effect, l.reverses_line_id
  FROM jsonb_to_recordset(coalesce(p_lines, '[]'::jsonb)) AS l(
    id uuid, operation_id uuid, line_no integer, account_id uuid, security_class_id uuid, quantity text,
    pool_id uuid, pool_effect text, reverses_line_id uuid);
  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_insert_terms(p_company uuid, p_terms jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.security_class_terms (id, company_id, security_class_id, effective_date, ratio_numerator, ratio_denominator,
    exercise_price, change_reason, source_operation_id, created_by, changed_via, approved_by)
  SELECT t.id, p_company, t.security_class_id, t.effective_date, t.ratio_numerator, t.ratio_denominator, t.exercise_price,
         t.change_reason, t.source_operation_id, t.created_by, t.changed_via, t.approved_by
  FROM jsonb_to_recordset(coalesce(p_terms, '[]'::jsonb)) AS t(
    id uuid, security_class_id uuid, effective_date date, ratio_numerator text, ratio_denominator text, exercise_price text,
    change_reason text, source_operation_id uuid, created_by text, changed_via text, approved_by text);
END;
$$;

-- One operation (with its lines, and the terms versions a split creates), validated by the app
-- against p_version. A known source_key returns the existing operation (duplicate) and writes nothing.
CREATE OR REPLACE FUNCTION public.register_post_operation(p_company uuid, p_version bigint, p_op jsonb, p_lines jsonb, p_terms jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_existing record;
  v_pending boolean := coalesce((p_op->>'pending')::boolean, false);
  b record;
BEGIN
  IF coalesce(p_op->>'approved_by', '') = '' OR coalesce(p_op->>'created_by', '') = '' THEN
    RAISE EXCEPTION 'register: approver and author are required' USING ERRCODE = 'OC400';
  END IF;
  PERFORM public.register_lock(p_company, NULL);
  IF p_op->>'source_key' IS NOT NULL THEN
    SELECT id, operation_number, status INTO v_existing FROM public.register_operations
    WHERE company_id = p_company AND source_key = p_op->>'source_key';
    IF FOUND THEN
      RETURN jsonb_build_object('id', v_existing.id, 'operation_number', v_existing.operation_number, 'status', v_existing.status, 'duplicate', true);
    END IF;
  END IF;
  PERFORM public.register_lock(p_company, p_version);
  SELECT * INTO b FROM public.register_bump(p_company, CASE WHEN v_pending THEN 0 ELSE 1 END);
  PERFORM public.register_insert_movements(p_company, jsonb_build_array(p_op), p_lines, b.first_number);
  PERFORM public.register_insert_terms(p_company, p_terms);
  RETURN jsonb_build_object('id', p_op->>'id', 'operation_number', CASE WHEN v_pending THEN NULL ELSE b.first_number END,
                            'status', CASE WHEN v_pending THEN 'pending' ELSE 'posted' END, 'duplicate', false, 'version', b.version);
END;
$$;

-- Complete a pending exercise: posts it once, with its number. A second call fails (OC409).
CREATE OR REPLACE FUNCTION public.register_complete_exercise(p_company uuid, p_version bigint, p_operation uuid, p_approved_by text,
  p_effective_date date, p_inscription_date date, p_evidence_document_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; b record;
BEGIN
  IF coalesce(p_approved_by, '') = '' THEN RAISE EXCEPTION 'register: approver required' USING ERRCODE = 'OC400'; END IF;
  IF p_inscription_date IS NULL THEN RAISE EXCEPTION 'register: inscription date required' USING ERRCODE = 'OC400'; END IF;
  PERFORM public.register_lock(p_company, NULL);
  SELECT status INTO v_status FROM public.register_operations WHERE company_id = p_company AND id = p_operation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'register: exercise not found' USING ERRCODE = 'OC404'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'register: exercise already %', v_status USING ERRCODE = 'OC409'; END IF;
  PERFORM public.register_lock(p_company, p_version);
  SELECT * INTO b FROM public.register_bump(p_company, 1);
  UPDATE public.register_operations SET
    status = 'posted', operation_number = b.first_number, posted_at = now(),
    effective_date = coalesce(p_effective_date, effective_date), inscription_date = p_inscription_date,
    approved_by = p_approved_by, approved_at = now(),
    evidence_document_id = coalesce(p_evidence_document_id, evidence_document_id)
  WHERE company_id = p_company AND id = p_operation;
  RETURN jsonb_build_object('id', p_operation, 'operation_number', b.first_number, 'status', 'posted', 'version', b.version);
END;
$$;

CREATE OR REPLACE FUNCTION public.register_withdraw_exercise(p_company uuid, p_version bigint, p_operation uuid, p_approved_by text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; b record;
BEGIN
  IF coalesce(btrim(p_approved_by), '') = '' THEN RAISE EXCEPTION 'register: approver required' USING ERRCODE = 'OC400'; END IF;
  PERFORM public.register_lock(p_company, NULL);
  SELECT status INTO v_status FROM public.register_operations WHERE company_id = p_company AND id = p_operation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'register: exercise not found' USING ERRCODE = 'OC404'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'register: exercise already %', v_status USING ERRCODE = 'OC409'; END IF;
  PERFORM public.register_lock(p_company, p_version);
  SELECT * INTO b FROM public.register_bump(p_company, 0);
  UPDATE public.register_operations SET status = 'withdrawn', approved_by = p_approved_by, approved_at = now()
  WHERE company_id = p_company AND id = p_operation;
  RETURN jsonb_build_object('id', p_operation, 'status', 'withdrawn', 'version', b.version);
END;
$$;

-- A pool authorization (or reduction), validated by the app (the pool stays covered on every date).
CREATE OR REPLACE FUNCTION public.register_add_authorization(p_company uuid, p_version bigint, p_row jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_existing uuid; b record;
BEGIN
  PERFORM public.register_lock(p_company, NULL);
  IF p_row->>'source_key' IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.pool_authorizations WHERE company_id = p_company AND source_key = p_row->>'source_key';
    IF FOUND THEN RETURN jsonb_build_object('id', v_existing, 'duplicate', true); END IF;
  END IF;
  PERFORM public.register_lock(p_company, p_version);
  SELECT * INTO b FROM public.register_bump(p_company, 0);
  INSERT INTO public.pool_authorizations (id, company_id, pool_id, quantity, authorized_on, expires_on, resolution, source_id, source_key,
    created_by, change_reason, changed_via, approved_by, source_document, document_id)
  SELECT x.id, p_company, x.pool_id, x.quantity, x.authorized_on, x.expires_on, x.resolution, x.source_id, x.source_key,
         x.created_by, x.change_reason, x.changed_via, x.approved_by, x.source_document, x.document_id
  FROM jsonb_to_record(p_row) AS x(id uuid, pool_id uuid, quantity text, authorized_on date, expires_on date, resolution text,
    source_id text, source_key text, created_by text, change_reason text, changed_via text, approved_by text, source_document text, document_id uuid);
  RETURN jsonb_build_object('id', p_row->>'id', 'duplicate', false, 'version', b.version);
END;
$$;

-- Retire (or un-retire) a class, validated by the app (nothing credited to it after that date).
CREATE OR REPLACE FUNCTION public.register_set_class_retired(p_company uuid, p_version bigint, p_class uuid, p_retired_on date,
  p_actor text, p_via text, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b record;
BEGIN
  IF coalesce(p_actor, '') = '' THEN RAISE EXCEPTION 'register: actor required' USING ERRCODE = 'OC400'; END IF;
  PERFORM public.register_lock(p_company, p_version);
  SELECT * INTO b FROM public.register_bump(p_company, 0);
  UPDATE public.security_classes SET retired_on = p_retired_on, updated_by = p_actor, changed_via = p_via, approved_by = p_actor, change_reason = p_reason
  WHERE company_id = p_company AND id = p_class;
  IF NOT FOUND THEN RAISE EXCEPTION 'register: class not found' USING ERRCODE = 'OC404'; END IF;
  RETURN jsonb_build_object('id', p_class, 'version', b.version);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Access. A holder reads, with their own session, the lines on their own account(s) and the
--    operations those lines belong to, and only these columns: number, kind, status, dates, quantity
--    (ciphertext the app decrypts), class. Not descriptions, prices, ratios, source ids, approvers.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.owns_register_account(account uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.shareholder_accounts a
    WHERE a.id = account AND a.user_id = auth.uid() AND public.is_member(a.company_id)
  );
$$;
CREATE OR REPLACE FUNCTION public.can_read_register_operation(op uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.register_operations o
    WHERE o.id = op AND (
      public.is_company_admin(o.company_id)
      OR EXISTS (SELECT 1 FROM public.register_lines l WHERE l.operation_id = o.id AND public.owns_register_account(l.account_id))
    )
  );
$$;

ALTER TABLE public.register_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_class_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_grant_links ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and parties read register operations" ON public.register_operations
  FOR SELECT TO authenticated USING (public.can_read_register_operation(id));
CREATE POLICY "Admins read register lines, holders their own" ON public.register_lines
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id) OR public.owns_register_account(account_id));
CREATE POLICY "Admins read class terms" ON public.security_class_terms
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
CREATE POLICY "Admins read grant links" ON public.register_grant_links
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
-- register_counters: no policy. Service role only.

REVOKE ALL ON public.register_counters, public.register_operations, public.register_lines, public.security_class_terms, public.register_grant_links FROM anon, authenticated;
GRANT SELECT (id, company_id, operation_number, kind, status, effective_date, inscription_date) ON public.register_operations TO authenticated;
GRANT SELECT (id, company_id, operation_id, line_no, account_id, security_class_id, quantity) ON public.register_lines TO authenticated;
GRANT SELECT ON public.security_class_terms, public.register_grant_links TO authenticated;
GRANT ALL ON public.register_counters, public.register_operations, public.register_lines, public.security_class_terms, public.register_grant_links TO service_role;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['owns_register_account(uuid)', 'can_read_register_operation(uuid)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'register_lock(uuid, bigint)', 'register_bump(uuid, integer)', 'register_insert_movements(uuid, jsonb, jsonb, integer)',
    'register_insert_terms(uuid, jsonb)', 'register_post_operation(uuid, bigint, jsonb, jsonb, jsonb)',
    'register_complete_exercise(uuid, bigint, uuid, text, date, date, uuid)', 'register_withdraw_exercise(uuid, bigint, uuid, text)',
    'register_add_authorization(uuid, bigint, jsonb)', 'register_set_class_retired(uuid, bigint, uuid, date, text, text, text)',
    'register_operations_guard()', 'register_grant_links_guard()', 'in_register_writer()']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
