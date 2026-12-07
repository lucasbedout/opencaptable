-- Register evidence and valuations (ADR-0007, step 4).
--
--   register_evidence    links a register record (operation, account, class, pool authorization,
--                        valuation) to a stored document: signed original, signature evidence,
--                        minutes, supporting document. It keeps the document's SHA-256 as it was
--                        when linked, so a later check shows whether the stored file still matches.
--   register_valuations  dated values per class (financing round, appraisal, board decision...),
--                        append-only: a correction is a new row that replaces the earlier one.
--
-- Admins (aal2 when required) read; only the service role writes; nothing is deleted.

CREATE TABLE public.register_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  entity text NOT NULL CHECK (entity IN ('operation', 'account', 'class', 'authorization', 'valuation')),
  entity_id uuid NOT NULL,
  document_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('signed_original', 'signature_evidence', 'minutes', 'supporting')),
  signed_on date,
  signers text CHECK (signers IS NULL OR char_length(signers) <= 1000),
  signature_method text CHECK (signature_method IS NULL OR signature_method IN ('handwritten', 'electronic_simple', 'electronic_advanced', 'electronic_qualified')),
  -- e.g. the e-signature provider's envelope id, or where the paper original is kept
  signature_reference text CHECK (signature_reference IS NULL OR char_length(signature_reference) <= 500),
  sha256_at_link text NOT NULL CHECK (sha256_at_link ~ '^[0-9a-f]{64}$'),
  note text CHECK (note IS NULL OR char_length(note) <= 2000),
  removed_at timestamptz,
  removed_by text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  change_reason text,
  changed_via text,
  approved_by text,
  UNIQUE (company_id, id),
  CONSTRAINT register_evidence_document_fkey FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT register_evidence_removed CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX register_evidence_entity_idx ON public.register_evidence (company_id, entity, entity_id);
CREATE UNIQUE INDEX register_evidence_once_idx ON public.register_evidence (company_id, entity, entity_id, document_id, role) WHERE removed_at IS NULL;

CREATE TABLE public.register_valuations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  security_class_id uuid NOT NULL,
  valued_on date NOT NULL,
  price_per_unit numeric(20, 6) NOT NULL CHECK (price_per_unit >= 0),
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$'),
  method text NOT NULL CHECK (method IN ('financing_round', 'independent_appraisal', 'board_decision', 'formula', 'transaction', 'other')),
  basis text CHECK (basis IS NULL OR char_length(basis) <= 2000),
  replaces_id uuid,
  source_id text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 200),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  change_reason text,
  changed_via text,
  approved_by text,
  UNIQUE (company_id, id),
  CONSTRAINT register_valuations_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT register_valuations_replaces_fkey FOREIGN KEY (company_id, replaces_id) REFERENCES public.register_valuations(company_id, id)
);
CREATE UNIQUE INDEX register_valuations_replaced_once_idx ON public.register_valuations (company_id, replaces_id) WHERE replaces_id IS NOT NULL;
CREATE UNIQUE INDEX register_valuations_source_idx ON public.register_valuations (company_id, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX register_valuations_class_idx ON public.register_valuations (company_id, security_class_id, valued_on);

-- The linked record must exist in the same company (entity_id cannot carry a composite key).
CREATE OR REPLACE FUNCTION public.register_evidence_check()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Only a removal is recorded; the link itself never changes.
    IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
       OR (to_jsonb(NEW) - ARRAY['removed_at', 'removed_by', 'change_reason', 'changed_via'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['removed_at', 'removed_by', 'change_reason', 'changed_via']) THEN
      RAISE EXCEPTION 'an evidence link never changes: remove it and link again' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  ok := CASE NEW.entity
    WHEN 'operation' THEN EXISTS (SELECT 1 FROM public.register_operations WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'account' THEN EXISTS (SELECT 1 FROM public.shareholder_accounts WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'class' THEN EXISTS (SELECT 1 FROM public.security_classes WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'authorization' THEN EXISTS (SELECT 1 FROM public.pool_authorizations WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'valuation' THEN EXISTS (SELECT 1 FROM public.register_valuations WHERE company_id = NEW.company_id AND id = NEW.entity_id)
  END;
  IF NOT ok THEN RAISE EXCEPTION '% % is not in this company', NEW.entity, NEW.entity_id USING ERRCODE = 'foreign_key_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.documents WHERE company_id = NEW.company_id AND id = NEW.document_id AND sha256 = NEW.sha256_at_link) THEN
    RAISE EXCEPTION 'sha256_at_link must be the document''s recorded hash' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER register_evidence_check BEFORE INSERT OR UPDATE ON public.register_evidence FOR EACH ROW EXECUTE FUNCTION public.register_evidence_check();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['register_evidence', 'register_valuations']
  LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change()', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable()', t || '_company_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.forbid_delete()', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation()', t || '_no_truncate', t);
  END LOOP;
END $$;
CREATE TRIGGER register_valuations_append_only BEFORE UPDATE ON public.register_valuations FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();

ALTER TABLE public.register_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_valuations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read their company's register evidence" ON public.register_evidence FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
CREATE POLICY "Admins read their company's valuations" ON public.register_valuations FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
REVOKE ALL ON public.register_evidence, public.register_valuations FROM anon, authenticated;
GRANT SELECT ON public.register_evidence, public.register_valuations TO authenticated;
GRANT ALL ON public.register_evidence, public.register_valuations TO service_role;
REVOKE ALL ON FUNCTION public.register_evidence_check() FROM PUBLIC, anon, authenticated;
