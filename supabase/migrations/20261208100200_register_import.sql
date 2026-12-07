-- Register import (ADR-0007, step 3): stage a register export (Equify or any spreadsheet with the
-- same content), review it, publish it whole.
--
--   register_import_mappings  reusable column mappings, found again by the sheet's header signature
--   register_import_batches   one review: its files, the admin's decisions, its status
--   register_import_files     each uploaded file: hash, encrypted staging copy, retained original
--   register_import_rows      one staged record per spreadsheet row (file, sheet, row number)
--   register_import_publish() writes a reviewed plan in ONE transaction: accounts, classes, pools,
--                             authorizations and every operation (through register_post), or nothing.
--
-- Staging is temporary: the encrypted copy and the rows' contents expire (staging_expires_at) and are
-- purged; the original file, once published, is kept as an admin-only import_source document.
-- Admins of the company read everything here; holders read nothing; only the service role writes.

-- ---------------------------------------------------------------------------
-- 1. Private bucket for encrypted staging copies (never served to a browser).
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('register-import-staging', 'register-import-staging', false, 27262976, ARRAY['application/octet-stream'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.register_import_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  source text NOT NULL DEFAULT 'equify' CHECK (source ~ '^[a-z][a-z0-9_-]{0,30}$'),
  -- normalized headers joined by "|": the next file with the same headers gets this mapping
  signature text NOT NULL CHECK (char_length(signature) BETWEEN 1 AND 4000),
  sheet_name text CHECK (sheet_name IS NULL OR char_length(sheet_name) <= 200),
  mapping jsonb NOT NULL CHECK (jsonb_typeof(mapping) = 'object'),
  archived_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  change_reason text,
  changed_via text,
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX register_import_mappings_signature_idx ON public.register_import_mappings (company_id, source, signature) WHERE archived_at IS NULL;

CREATE TABLE public.register_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  source text NOT NULL DEFAULT 'equify' CHECK (source ~ '^[a-z][a-z0-9_-]{0,30}$'),
  status text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'published', 'abandoned')),
  label text CHECK (label IS NULL OR char_length(label) <= 200),
  -- the date the source's cap table is compared on (default: the last movement's date)
  as_of date,
  -- the admin's decisions, by problem key (see lib/register/import/plan.ts)
  resolutions jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(resolutions) = 'object'),
  -- per file: its sheets, their headers and the mapping used
  sheets jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sheets) = 'array'),
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 2000),
  last_error_at timestamptz,
  published_at timestamptz,
  published_by text,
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
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  batch_id uuid NOT NULL,
  file_index integer NOT NULL CHECK (file_index >= 0),
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 300),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  -- encrypted copy in register-import-staging (AES-256-GCM, company-derived key); null once purged
  staging_path text CHECK (staging_path IS NULL OR staging_path ~ '^[0-9a-f-]{36}/import-staging/[0-9a-f-]{36}\.bin$'),
  -- the original, kept after publishing as an admin-only import_source document
  document_id uuid,
  -- set when the batch is abandoned: the same file may then be staged again
  released_at timestamptz,
  purged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (batch_id, file_index),
  CONSTRAINT register_import_files_batch_fkey FOREIGN KEY (company_id, batch_id) REFERENCES public.register_import_batches(company_id, id),
  CONSTRAINT register_import_files_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id)
);
-- The same file (by content) is in at most one live batch of a company: a second upload is refused.
CREATE UNIQUE INDEX register_import_files_once_idx ON public.register_import_files (company_id, sha256) WHERE released_at IS NULL;

CREATE TABLE public.register_import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  batch_id uuid NOT NULL,
  file_index integer NOT NULL,
  sheet text NOT NULL CHECK (char_length(sheet) BETWEEN 1 AND 200),
  row_number integer NOT NULL CHECK (row_number > 0),
  role text NOT NULL CHECK (role IN ('accounts', 'classes', 'pools', 'movements', 'cap_table')),
  source_id text NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 200),
  source_id_derived boolean NOT NULL DEFAULT false,
  data jsonb NOT NULL,
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  purged_at timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (batch_id, file_index, sheet, row_number),
  CONSTRAINT register_import_rows_batch_fkey FOREIGN KEY (company_id, batch_id) REFERENCES public.register_import_batches(company_id, id),
  CONSTRAINT register_import_rows_file_fkey FOREIGN KEY (batch_id, file_index) REFERENCES public.register_import_files(batch_id, file_index)
);
CREATE INDEX register_import_rows_batch_idx ON public.register_import_rows (company_id, batch_id);

COMMENT ON TABLE public.register_import_rows IS 'Staged spreadsheet rows (personal data). Contents are purged at staging_expires_at; the row keeps its file/sheet/row reference.';

-- ---------------------------------------------------------------------------
-- 3. Guards: nothing deleted; a published or abandoned batch is final; staged rows only purge.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_import_batches_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.status <> 'staged' THEN
    -- Final: only the purge of its staging data may still be recorded.
    IF (to_jsonb(NEW) - ARRAY['purged_at', 'updated_at', 'updated_by', 'change_reason', 'changed_via'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['purged_at', 'updated_at', 'updated_by', 'change_reason', 'changed_via']) THEN
      RAISE EXCEPTION 'import batch is %: it no longer changes', OLD.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'import batch origin never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_import_files_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['document_id', 'released_at', 'purged_at', 'staging_path'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['document_id', 'released_at', 'purged_at', 'staging_path']) THEN
    RAISE EXCEPTION 'an import file record never changes (only its retention)' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.document_id IS NOT NULL AND NEW.document_id IS DISTINCT FROM OLD.document_id THEN
    RAISE EXCEPTION 'the retained original never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.staging_path IS NOT NULL AND NEW.staging_path IS DISTINCT FROM OLD.staging_path THEN
    RAISE EXCEPTION 'the staging copy is only ever removed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_import_rows_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  -- The only update: a purge, which empties the contents and keeps the reference.
  IF NEW.purged_at IS NULL OR NEW.data <> '{}'::jsonb OR NEW.issues <> '[]'::jsonb
     OR (to_jsonb(NEW) - ARRAY['data', 'issues', 'purged_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['data', 'issues', 'purged_at']) THEN
    RAISE EXCEPTION 'a staged row never changes (it is purged at expiry)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER register_import_batches_guard BEFORE UPDATE ON public.register_import_batches FOR EACH ROW EXECUTE FUNCTION public.register_import_batches_guard();
CREATE TRIGGER register_import_files_guard BEFORE UPDATE ON public.register_import_files FOR EACH ROW EXECUTE FUNCTION public.register_import_files_guard();
CREATE TRIGGER register_import_rows_guard BEFORE UPDATE ON public.register_import_rows FOR EACH ROW EXECUTE FUNCTION public.register_import_rows_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['register_import_mappings', 'register_import_batches', 'register_import_files', 'register_import_rows']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable()', t || '_company_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.forbid_delete()', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation()', t || '_no_truncate', t);
  END LOOP;
  -- Decisions and publication are audited; staged rows (personal data, purged later) are not copied
  -- into the audit log.
  FOREACH t IN ARRAY ARRAY['register_import_mappings', 'register_import_batches']
  LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change()', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at()', t || '_updated_at', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Publish: the whole plan in one transaction, or nothing.
-- ---------------------------------------------------------------------------
-- A plan value: "@..." is a record created earlier in this publish; anything else an existing id.
CREATE OR REPLACE FUNCTION public.register_import_ref(p_refs jsonb, p_value text)
RETURNS uuid LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
BEGIN
  IF p_value IS NULL THEN RETURN NULL; END IF;
  IF left(p_value, 1) = '@' THEN
    IF NOT (p_refs ? p_value) THEN RAISE EXCEPTION 'import plan: % is not created by this import', p_value; END IF;
    RETURN (p_refs->>p_value)::uuid;
  END IF;
  RETURN p_value::uuid;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_import_publish(p_company uuid, p_batch uuid, p_plan jsonb, p_actor text, p_via text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  b record;
  e jsonb;
  d jsonb;
  v_refs jsonb := '{}'::jsonb;
  v_id uuid;
  v_op jsonb;
  v_lines jsonb;
  v_res jsonb;
  v_posted integer := 0;
  v_dup integer := 0;
  v_first integer;
  v_last integer;
  v_counts jsonb;
  v_result jsonb;
  v_reason text;
BEGIN
  IF coalesce(p_actor, '') = '' OR coalesce(p_via, '') = '' THEN RAISE EXCEPTION 'actor and channel are required'; END IF;
  -- One publish at a time per batch: a concurrent retry waits here, then finds it published.
  SELECT * INTO b FROM public.register_import_batches WHERE company_id = p_company AND id = p_batch FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'import batch not found' USING ERRCODE = 'P0002'; END IF;
  IF b.status = 'published' THEN RETURN b.publish_result || jsonb_build_object('duplicate', true); END IF;
  IF b.status <> 'staged' THEN RAISE EXCEPTION 'import batch is %', b.status USING ERRCODE = 'P0001'; END IF;
  IF b.purged_at IS NOT NULL OR b.staging_expires_at < now() THEN
    RAISE EXCEPTION 'import batch staging has expired: stage the files again' USING ERRCODE = 'P0001';
  END IF;
  IF (p_plan->>'batch_id') IS DISTINCT FROM p_batch::text THEN RAISE EXCEPTION 'import plan is for another batch'; END IF;
  -- The plan was built from the batch as it was then: a decision made since means review again.
  IF (p_plan->>'batch_updated_at')::timestamptz IS DISTINCT FROM b.updated_at THEN
    RAISE EXCEPTION 'import batch changed since this review: review it again' USING ERRCODE = 'P0001';
  END IF;
  IF coalesce((p_plan->>'blocking')::integer, 1) <> 0 THEN
    RAISE EXCEPTION 'import plan has open problems' USING ERRCODE = 'P0001';
  END IF;
  v_reason := format('Import %s (batch %s)', b.source, p_batch);

  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_plan->'accounts', '[]')) LOOP
    d := e->'data';
    INSERT INTO public.shareholder_accounts (
      company_id, kind, display_name, first_name, last_name, birth_date, birth_place, nationality, legal_name,
      legal_form, registration_number, representative, address, email, source_id,
      created_by, change_reason, changed_via, approved_by, source_document
    ) VALUES (
      p_company, d->>'kind', d->>'display_name', d->>'first_name', d->>'last_name', (d->>'birth_date')::date, d->>'birth_place',
      d->>'nationality', d->>'legal_name', d->>'legal_form', d->>'registration_number', d->>'representative', d->>'address',
      d->>'email', e->>'source_id', p_actor, v_reason, p_via, p_actor, e->>'source_document'
    ) RETURNING id INTO v_id;
    v_refs := v_refs || jsonb_build_object(e->>'ref', v_id);
  END LOOP;

  -- Share classes first: a right's underlying class and an ABSA warrant's share class exist by then.
  FOR e IN
    SELECT x FROM jsonb_array_elements(coalesce(p_plan->'classes', '[]')) x
    ORDER BY (x->'data'->>'kind') IN ('ordinary_share', 'preference_share', 'absa_share') DESC
  LOOP
    d := e->'data';
    INSERT INTO public.security_classes (
      company_id, code, name, kind, nominal_value, currency, underlying_class_id, exercise_ratio_numerator,
      exercise_ratio_denominator, exercise_price, attached_to_class_id, characteristics, created_on, retired_on,
      expires_on, source_id, created_by, change_reason, changed_via, approved_by
    ) VALUES (
      p_company, d->>'code', d->>'name', d->>'kind', (d->>'nominal_value')::numeric, coalesce(d->>'currency', 'EUR'),
      public.register_import_ref(v_refs, d->>'underlying_class_id'), (d->>'exercise_ratio_numerator')::bigint,
      (d->>'exercise_ratio_denominator')::bigint, (d->>'exercise_price')::numeric,
      public.register_import_ref(v_refs, d->>'attached_to_class_id'), d->>'characteristics', (d->>'created_on')::date,
      (d->>'retired_on')::date, (d->>'expires_on')::date, e->>'source_id', p_actor, v_reason, p_via, p_actor
    ) RETURNING id INTO v_id;
    v_refs := v_refs || jsonb_build_object(e->>'ref', v_id);
  END LOOP;

  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_plan->'pools', '[]')) LOOP
    d := e->'data';
    INSERT INTO public.share_pools (company_id, name, security_class_id, returns_lapsed, source_id, created_by, change_reason, changed_via, approved_by)
    VALUES (p_company, d->>'name', public.register_import_ref(v_refs, d->>'security_class_id'), coalesce((d->>'returns_lapsed')::boolean, true),
            e->>'source_id', p_actor, v_reason, p_via, p_actor)
    RETURNING id INTO v_id;
    v_refs := v_refs || jsonb_build_object(e->>'ref', v_id);
  END LOOP;

  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_plan->'authorizations', '[]')) LOOP
    d := e->'data';
    INSERT INTO public.pool_authorizations (company_id, pool_id, quantity, authorized_on, expires_on, resolution, source_id, created_by, change_reason, changed_via, approved_by, source_document)
    VALUES (p_company, public.register_import_ref(v_refs, d->>'pool_id'), (d->>'quantity')::bigint, (d->>'authorized_on')::date,
            (d->>'expires_on')::date, d->>'resolution', e->>'source_id', p_actor, v_reason, p_via, p_actor, d->>'source_document');
  END LOOP;

  -- Operations in the plan's order (date, then the source's number): each through register_post,
  -- which numbers it and checks every rule. One failure aborts the whole publish.
  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_plan->'operations', '[]')) LOOP
    v_op := e->'op';
    IF v_op ? 'security_class_id' THEN
      v_op := jsonb_set(v_op, '{security_class_id}', to_jsonb(public.register_import_ref(v_refs, v_op->>'security_class_id')::text));
    END IF;
    v_op := v_op || jsonb_build_object('created_by', p_actor, 'approved_by', p_actor, 'changed_via', p_via, 'change_reason', v_reason);
    SELECT coalesce(jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object(
        'account_id', public.register_import_ref(v_refs, l->>'account_id'),
        'security_class_id', public.register_import_ref(v_refs, l->>'security_class_id'),
        'quantity', (l->>'quantity')::bigint,
        'pool_id', public.register_import_ref(v_refs, l->>'pool_id')
      )) ORDER BY ord), '[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(coalesce(e->'lines', '[]')) WITH ORDINALITY AS t(l, ord);
    BEGIN
      v_res := public.register_post(p_company, v_op, v_lines);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'movement % (%): %', e->>'source_id', coalesce(e->>'where', '?'), SQLERRM USING ERRCODE = SQLSTATE;
    END;
    IF (v_res->>'duplicate')::boolean THEN
      v_dup := v_dup + 1;
    ELSE
      v_posted := v_posted + 1;
      v_first := coalesce(least(v_first, (v_res->>'operation_number')::integer), (v_res->>'operation_number')::integer);
      v_last := greatest(coalesce(v_last, 0), (v_res->>'operation_number')::integer);
    END IF;
  END LOOP;

  v_counts := jsonb_build_object(
    'accounts', jsonb_array_length(coalesce(p_plan->'accounts', '[]')),
    'classes', jsonb_array_length(coalesce(p_plan->'classes', '[]')),
    'pools', jsonb_array_length(coalesce(p_plan->'pools', '[]')),
    'authorizations', jsonb_array_length(coalesce(p_plan->'authorizations', '[]')),
    'operations', v_posted,
    'operations_already_posted', v_dup
  );
  v_result := jsonb_build_object('batch_id', p_batch, 'created', v_counts, 'first_operation', v_first, 'last_operation', v_last, 'duplicate', false);
  UPDATE public.register_import_batches
  SET status = 'published', published_at = now(), published_by = p_actor, publish_result = v_result,
      updated_by = p_actor, changed_via = p_via, approved_by = p_actor, change_reason = v_reason, last_error = NULL, last_error_at = NULL
  WHERE company_id = p_company AND id = p_batch;
  RETURN v_result;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. RLS: company admins (aal2 when required) read; nobody else; only the service role writes.
-- ---------------------------------------------------------------------------
ALTER TABLE public.register_import_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_import_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_import_rows ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read their company's import mappings" ON public.register_import_mappings FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
CREATE POLICY "Admins read their company's import batches" ON public.register_import_batches FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
CREATE POLICY "Admins read their company's import files" ON public.register_import_files FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
CREATE POLICY "Admins read their company's staged rows" ON public.register_import_rows FOR SELECT TO authenticated USING (public.is_company_admin(company_id));

REVOKE ALL ON public.register_import_mappings, public.register_import_batches, public.register_import_files, public.register_import_rows FROM anon, authenticated;
GRANT SELECT ON public.register_import_mappings, public.register_import_batches, public.register_import_files, public.register_import_rows TO authenticated;
GRANT ALL ON public.register_import_mappings, public.register_import_batches, public.register_import_files, public.register_import_rows TO service_role;

REVOKE ALL ON FUNCTION public.register_import_publish(uuid, uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_import_publish(uuid, uuid, jsonb, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.register_import_ref(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_import_ref(jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.register_import_batches_guard(), public.register_import_files_guard(), public.register_import_rows_guard() FROM PUBLIC, anon, authenticated;
