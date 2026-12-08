-- Register import (ADR-0007, step 3): an agent sends the register as JSON records, the app checks
-- them against a plan, stages them, and publishes them whole.
--
--   register_import_batches   one import: its decisions, its status
--   register_import_files     the payload: hash, staging copy (Storage, encrypted by tenantDb.storage),
--                             retained original
--   register_import_rows      one staged record per payload record (encrypted), deleted when the
--                             batch is published (same transaction) or when its staging expires
--   register_import_publish() writes a reviewed, encrypted plan in ONE transaction: accounts, classes,
--                             pools, authorizations, operations and lines, numbered in order, or nothing.
--
-- Field encryption: labels, decisions, file names, staged records and their problems are encrypted
-- by the app. last_error holds an error code only. Admins of the company read everything here (as
-- ciphertext: the app decrypts); holders read nothing; only the service role writes.

-- ---------------------------------------------------------------------------
-- 1. Private bucket for staging copies (never served to a browser). Objects are encrypted by the
--    app with the company key (tenantDb.storage), like documents.
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('register-import-staging', 'register-import-staging', false, 27262976, ARRAY['application/octet-stream'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.register_import_batches (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  source text NOT NULL DEFAULT 'equify' CHECK (source ~ '^[a-z][a-z0-9_-]{0,30}$'),
  status text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'published', 'abandoned')),
  -- encrypted
  label text,
  resolutions jsonb NOT NULL,
  sheets jsonb NOT NULL,
  -- the date the source's cap table is compared on (default: the last movement's date)
  as_of date,
  -- an error code (lib/register/errors.ts), never a value
  last_error text CHECK (last_error IS NULL OR last_error ~ '^[a-z0-9_:.-]{1,200}$'),
  last_error_at timestamptz,
  published_at timestamptz,
  published_by text,
  -- counts and operation numbers only
  publish_result jsonb,
  staging_expires_at timestamptz NOT NULL DEFAULT now() + interval '14 days',
  purged_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  change_reason text,
  changed_via text,
  approved_by text,
  UNIQUE (company_id, id),
  CONSTRAINT register_import_batches_published CHECK ((status = 'published') = (published_at IS NOT NULL AND published_by IS NOT NULL AND publish_result IS NOT NULL))
);
CREATE INDEX register_import_batches_company_idx ON public.register_import_batches (company_id, created_at DESC);

CREATE TABLE public.register_import_files (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  batch_id uuid NOT NULL,
  file_index integer NOT NULL CHECK (file_index >= 0),
  -- encrypted
  file_name text NOT NULL,
  -- of the plaintext payload, like documents.sha256 (finds the same payload again)
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  -- copy in register-import-staging (encrypted by tenantDb.storage); null once purged
  staging_path text CHECK (staging_path IS NULL OR staging_path ~ '^[0-9a-f-]{36}/import-staging/[0-9a-f-]{36}\.bin$'),
  -- the original, kept after publishing as an admin-only import_source document
  document_id uuid,
  -- set when the batch is abandoned: the same payload may then be staged again
  released_at timestamptz,
  purged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (batch_id, file_index),
  CONSTRAINT register_import_files_batch_fkey FOREIGN KEY (company_id, batch_id) REFERENCES public.register_import_batches(company_id, id),
  CONSTRAINT register_import_files_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id)
);
-- The same payload (by content) is in at most one live batch of a company: a second one is refused.
CREATE UNIQUE INDEX register_import_files_once_idx ON public.register_import_files (company_id, sha256) WHERE released_at IS NULL;

CREATE TABLE public.register_import_rows (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  batch_id uuid NOT NULL,
  file_index integer NOT NULL,
  -- the payload section ("accounts", "movements"...) and the record's 1-based position in it
  sheet text NOT NULL CHECK (sheet ~ '^[a-z_]{1,40}$'),
  row_number integer NOT NULL CHECK (row_number > 0),
  role text NOT NULL CHECK (role IN ('accounts', 'classes', 'pools', 'movements', 'cap_table')),
  source_id_derived boolean NOT NULL DEFAULT false,
  -- encrypted
  source_id text NOT NULL,
  data jsonb NOT NULL,
  issues jsonb NOT NULL,
  UNIQUE (company_id, id),
  UNIQUE (batch_id, file_index, sheet, row_number),
  CONSTRAINT register_import_rows_batch_fkey FOREIGN KEY (company_id, batch_id) REFERENCES public.register_import_batches(company_id, id),
  CONSTRAINT register_import_rows_file_fkey FOREIGN KEY (batch_id, file_index) REFERENCES public.register_import_files(batch_id, file_index)
);
CREATE INDEX register_import_rows_batch_idx ON public.register_import_rows (company_id, batch_id);

COMMENT ON TABLE public.register_import_rows IS 'Staged payload records (personal data, encrypted). Deleted when the batch is published or its staging expires.';

-- ---------------------------------------------------------------------------
-- 3. Guards: a published or abandoned batch is final; files only record retention; staged rows
--    never change (they are deleted, by the publish or by the expiry purge).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_import_batches_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.status <> 'staged' THEN
    -- Final: only the purge of its staging data may still be recorded.
    IF (to_jsonb(NEW) - ARRAY['purged_at', 'updated_at', 'updated_by', 'change_reason', 'changed_via'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['purged_at', 'updated_at', 'updated_by', 'change_reason', 'changed_via']) THEN
      RAISE EXCEPTION 'register: import batch is final' USING ERRCODE = 'OC409';
    END IF;
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'register: import batch origin never changes' USING ERRCODE = 'OC409';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_import_files_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['document_id', 'released_at', 'purged_at', 'staging_path'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['document_id', 'released_at', 'purged_at', 'staging_path']) THEN
    RAISE EXCEPTION 'register: an import file record never changes (only its retention)' USING ERRCODE = 'OC409';
  END IF;
  IF OLD.document_id IS NOT NULL AND NEW.document_id IS DISTINCT FROM OLD.document_id THEN
    RAISE EXCEPTION 'register: the retained original never changes' USING ERRCODE = 'OC409';
  END IF;
  IF NEW.staging_path IS NOT NULL AND NEW.staging_path IS DISTINCT FROM OLD.staging_path THEN
    RAISE EXCEPTION 'register: the staging copy is only ever removed' USING ERRCODE = 'OC409';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER register_import_batches_guard BEFORE UPDATE ON public.register_import_batches FOR EACH ROW EXECUTE FUNCTION public.register_import_batches_guard();
CREATE TRIGGER register_import_files_guard BEFORE UPDATE ON public.register_import_files FOR EACH ROW EXECUTE FUNCTION public.register_import_files_guard();
CREATE TRIGGER register_import_rows_append_only BEFORE UPDATE ON public.register_import_rows FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['register_import_batches', 'register_import_files', 'register_import_rows']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable()', t || '_company_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation()', t || '_no_truncate', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['register_import_batches', 'register_import_files']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.forbid_delete()', t || '_no_delete', t);
  END LOOP;
  -- Decisions and publication are audited (as ciphertext); staged rows (personal data, deleted
  -- later) are not copied into the audit log.
  EXECUTE 'CREATE TRIGGER register_import_batches_audit AFTER INSERT OR UPDATE ON public.register_import_batches FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change()';
  EXECUTE 'CREATE TRIGGER register_import_batches_updated_at BEFORE UPDATE ON public.register_import_batches FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at()';
END $$;

-- ---------------------------------------------------------------------------
-- 4. Publish: the whole encrypted plan in one transaction, or nothing. The app built and validated
--    it against ledger version p_version (lib/register/import/import.server.ts) and encrypted every
--    value with ids it chose. This function checks the batch, locks the register, checks the
--    version, inserts, numbers the operations in plan order, deletes the staged rows, and closes
--    the batch.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_import_publish(p_company uuid, p_batch uuid, p_version bigint, p_plan jsonb, p_actor text, p_via text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  b record;
  e jsonb;
  bump record;
  v_ops integer := coalesce(jsonb_array_length(p_plan->'operations'), 0);
  v_result jsonb;
BEGIN
  IF coalesce(p_actor, '') = '' OR coalesce(p_via, '') = '' THEN RAISE EXCEPTION 'register: actor and channel are required' USING ERRCODE = 'OC400'; END IF;
  -- One publish at a time per batch: a concurrent retry waits here, then finds it published.
  SELECT * INTO b FROM public.register_import_batches WHERE company_id = p_company AND id = p_batch FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'register: import batch not found' USING ERRCODE = 'OC404'; END IF;
  IF b.status = 'published' THEN RETURN b.publish_result || jsonb_build_object('duplicate', true); END IF;
  IF b.status <> 'staged' THEN RAISE EXCEPTION 'register: import batch is not staged' USING ERRCODE = 'OC409'; END IF;
  IF b.purged_at IS NOT NULL OR b.staging_expires_at < now() THEN
    RAISE EXCEPTION 'register: import staging has expired' USING ERRCODE = 'OC409';
  END IF;
  IF (p_plan->>'batch_id') IS DISTINCT FROM p_batch::text THEN RAISE EXCEPTION 'register: plan of another batch' USING ERRCODE = 'OC400'; END IF;
  -- The plan was built from the batch as it was then: a decision made since means review again.
  IF (p_plan->>'batch_updated_at')::timestamptz IS DISTINCT FROM b.updated_at THEN
    RAISE EXCEPTION 'register: import batch changed since this review' USING ERRCODE = 'OC409';
  END IF;
  IF coalesce((p_plan->>'blocking')::integer, 1) <> 0 THEN
    RAISE EXCEPTION 'register: import plan has open problems' USING ERRCODE = 'OC409';
  END IF;

  PERFORM public.register_lock(p_company, p_version);
  SELECT * INTO bump FROM public.register_bump(p_company, v_ops);

  -- Accounts one by one: the trigger numbers them in order.
  FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_plan->'accounts', '[]')) x LOOP
    INSERT INTO public.shareholder_accounts (
      id, company_id, kind, display_name, first_name, last_name, birth_date, birth_place, nationality, legal_name,
      legal_form, registration_number, representative, address, email, source_id, source_key, note,
      created_by, updated_by, change_reason, changed_via, approved_by, source_document)
    SELECT r.id, p_company, r.kind, r.display_name, r.first_name, r.last_name, r.birth_date, r.birth_place, r.nationality, r.legal_name,
           r.legal_form, r.registration_number, r.representative, r.address, r.email, r.source_id, r.source_key, r.note,
           p_actor, p_actor, r.change_reason, p_via, p_actor, r.source_document
    FROM jsonb_to_record(e) AS r(id uuid, kind text, display_name text, first_name text, last_name text, birth_date text, birth_place text,
      nationality text, legal_name text, legal_form text, registration_number text, representative text, address text, email text,
      source_id text, source_key text, note text, change_reason text, source_document text);
  END LOOP;

  -- Classes: in the plan's order (share classes first, so a right's underlying exists by then).
  FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_plan->'classes', '[]')) x LOOP
    INSERT INTO public.security_classes (
      id, company_id, code, code_key, name, kind, nominal_value, currency, underlying_class_id, exercise_ratio_numerator,
      exercise_ratio_denominator, exercise_price, attached_to_class_id, characteristics, created_on, retired_on,
      expires_on, source_id, source_key, created_by, updated_by, change_reason, changed_via, approved_by)
    SELECT r.id, p_company, r.code, r.code_key, r.name, r.kind, r.nominal_value, coalesce(r.currency, 'EUR'), r.underlying_class_id,
           r.exercise_ratio_numerator, r.exercise_ratio_denominator, r.exercise_price, r.attached_to_class_id, r.characteristics,
           r.created_on, r.retired_on, r.expires_on, r.source_id, r.source_key, p_actor, p_actor, r.change_reason, p_via, p_actor
    FROM jsonb_to_record(e) AS r(id uuid, code text, code_key text, name text, kind text, nominal_value text, currency text,
      underlying_class_id uuid, exercise_ratio_numerator text, exercise_ratio_denominator text, exercise_price text,
      attached_to_class_id uuid, characteristics text, created_on date, retired_on date, expires_on date, source_id text,
      source_key text, change_reason text);
  END LOOP;

  INSERT INTO public.share_pools (id, company_id, name, name_key, security_class_id, returns_lapsed, source_id, source_key,
    created_by, updated_by, change_reason, changed_via, approved_by)
  SELECT r.id, p_company, r.name, r.name_key, r.security_class_id, coalesce(r.returns_lapsed, true), r.source_id, r.source_key,
         p_actor, p_actor, r.change_reason, p_via, p_actor
  FROM jsonb_to_recordset(coalesce(p_plan->'pools', '[]')) AS r(id uuid, name text, name_key text, security_class_id uuid,
    returns_lapsed boolean, source_id text, source_key text, change_reason text);

  INSERT INTO public.pool_authorizations (id, company_id, pool_id, quantity, authorized_on, expires_on, resolution, source_id,
    source_key, created_by, change_reason, changed_via, approved_by, source_document)
  SELECT r.id, p_company, r.pool_id, r.quantity, r.authorized_on, r.expires_on, r.resolution, r.source_id, r.source_key,
         p_actor, r.change_reason, p_via, p_actor, r.source_document
  FROM jsonb_to_recordset(coalesce(p_plan->'authorizations', '[]')) AS r(id uuid, pool_id uuid, quantity text, authorized_on date,
    expires_on date, resolution text, source_id text, source_key text, change_reason text, source_document text);

  PERFORM public.register_insert_movements(p_company, coalesce(p_plan->'operations', '[]'), coalesce(p_plan->'lines', '[]'), bump.first_number);
  PERFORM public.register_insert_terms(p_company, coalesce(p_plan->'terms', '[]'));

  -- Account updates and class retirements decided in the review (conflicts corrected).
  FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_plan->'account_updates', '[]')) x LOOP
    UPDATE public.shareholder_accounts a SET
      display_name = coalesce(r.display_name, a.display_name), first_name = r.first_name, last_name = r.last_name,
      birth_date = r.birth_date, birth_place = r.birth_place, nationality = r.nationality, legal_name = r.legal_name,
      legal_form = r.legal_form, registration_number = r.registration_number, representative = r.representative,
      address = r.address, email = r.email, updated_by = p_actor, changed_via = p_via, approved_by = p_actor, change_reason = r.change_reason
    FROM jsonb_to_record(e) AS r(id uuid, display_name text, first_name text, last_name text, birth_date text, birth_place text,
      nationality text, legal_name text, legal_form text, registration_number text, representative text, address text, email text,
      change_reason text)
    WHERE a.company_id = p_company AND a.id = r.id;
  END LOOP;

  -- Staged records are personal data: gone as soon as they are published.
  DELETE FROM public.register_import_rows WHERE company_id = p_company AND batch_id = p_batch;

  v_result := jsonb_build_object(
    'batch_id', p_batch,
    'created', jsonb_build_object(
      'accounts', jsonb_array_length(coalesce(p_plan->'accounts', '[]')),
      'classes', jsonb_array_length(coalesce(p_plan->'classes', '[]')),
      'pools', jsonb_array_length(coalesce(p_plan->'pools', '[]')),
      'authorizations', jsonb_array_length(coalesce(p_plan->'authorizations', '[]')),
      'operations', v_ops,
      'corrections', coalesce((p_plan->>'corrections')::integer, 0),
      'account_updates', jsonb_array_length(coalesce(p_plan->'account_updates', '[]'))),
    'first_operation', CASE WHEN v_ops > 0 THEN bump.first_number END,
    'last_operation', CASE WHEN v_ops > 0 THEN bump.first_number + v_ops - 1 END,
    'duplicate', false);
  UPDATE public.register_import_batches
  SET status = 'published', published_at = now(), published_by = p_actor, publish_result = v_result,
      updated_by = p_actor, changed_via = p_via, approved_by = p_actor, change_reason = p_plan->>'change_reason',
      last_error = NULL, last_error_at = NULL
  WHERE company_id = p_company AND id = p_batch;
  RETURN v_result;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. RLS: company admins (aal2 when required) read; nobody else; only the service role writes.
-- ---------------------------------------------------------------------------
ALTER TABLE public.register_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_import_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_import_rows ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read their company's import batches" ON public.register_import_batches FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
CREATE POLICY "Admins read their company's import files" ON public.register_import_files FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
CREATE POLICY "Admins read their company's staged rows" ON public.register_import_rows FOR SELECT TO authenticated USING (public.is_company_admin(company_id));

REVOKE ALL ON public.register_import_batches, public.register_import_files, public.register_import_rows FROM anon, authenticated;
GRANT SELECT ON public.register_import_batches, public.register_import_files, public.register_import_rows TO authenticated;
GRANT ALL ON public.register_import_batches, public.register_import_files, public.register_import_rows TO service_role;

REVOKE ALL ON FUNCTION public.register_import_publish(uuid, uuid, bigint, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_import_publish(uuid, uuid, bigint, jsonb, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.register_import_batches_guard(), public.register_import_files_guard() FROM PUBLIC, anon, authenticated;
