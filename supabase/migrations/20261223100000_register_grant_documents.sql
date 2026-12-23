-- A signed document per register grant.
--
-- register_evidence gains the entity 'grant': a register line with pool_effect 'grant'. One issuance
-- can hold many people's grants, so evidence on the operation cannot say whose letter is signed.
-- A grant with an active 'signed_original' is signed; without one it still counts and is shown as
-- pending signature.
--
-- Access: a holder may open the signed original of a grant on their own account (an admin linked it
-- to that grant). Documents linked to the account or to the operation stay admin-only.

ALTER TABLE public.register_evidence DROP CONSTRAINT IF EXISTS register_evidence_entity_check;
ALTER TABLE public.register_evidence ADD CONSTRAINT register_evidence_entity_check
  CHECK (entity IN ('operation', 'account', 'class', 'authorization', 'valuation', 'grant'));

CREATE OR REPLACE FUNCTION public.register_evidence_check()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Only a removal is recorded; the link itself never changes.
    IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
       OR (to_jsonb(NEW) - ARRAY['removed_at', 'removed_by', 'change_reason', 'changed_via'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['removed_at', 'removed_by', 'change_reason', 'changed_via']) THEN
      RAISE EXCEPTION 'register: an evidence link never changes (remove it and link again)' USING ERRCODE = 'OC409';
    END IF;
    RETURN NEW;
  END IF;
  ok := CASE NEW.entity
    WHEN 'operation' THEN EXISTS (SELECT 1 FROM public.register_operations WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'account' THEN EXISTS (SELECT 1 FROM public.shareholder_accounts WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'class' THEN EXISTS (SELECT 1 FROM public.security_classes WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'authorization' THEN EXISTS (SELECT 1 FROM public.pool_authorizations WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'valuation' THEN EXISTS (SELECT 1 FROM public.register_valuations WHERE company_id = NEW.company_id AND id = NEW.entity_id)
    WHEN 'grant' THEN EXISTS (SELECT 1 FROM public.register_lines WHERE company_id = NEW.company_id AND id = NEW.entity_id AND pool_effect = 'grant')
  END;
  IF NOT ok THEN RAISE EXCEPTION 'register: linked record is not in this company' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.documents WHERE company_id = NEW.company_id AND id = NEW.document_id AND sha256 = NEW.sha256_at_link) THEN
    RAISE EXCEPTION 'register: sha256_at_link must be the document''s recorded hash' USING ERRCODE = 'OC409';
  END IF;
  RETURN NEW;
END;
$$;

-- Same rule as before (20261207203000_documents_archive), plus the signed original of an own grant.
CREATE OR REPLACE FUNCTION public.can_read_document(doc uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.documents d
    WHERE d.id = doc
      AND (
        public.is_company_admin(d.company_id)
        OR (
          d.archived_at IS NULL
          -- import files (a whole cap table) stay admin-only (20261207201000_import_source_documents)
          AND d.folder <> 'import_source'
          AND public.is_member(d.company_id)
          AND (
            EXISTS (
              SELECT 1
              FROM public.document_links l
              LEFT JOIN public.allocations a ON a.id = l.allocation_id AND a.company_id = l.company_id
              WHERE l.document_id = d.id
                AND l.company_id = d.company_id
                AND l.removed_at IS NULL
                AND (l.profile_id = auth.uid() OR a.user_id = auth.uid())
            )
            OR EXISTS (
              SELECT 1
              FROM public.register_evidence e
              WHERE e.document_id = d.id
                AND e.company_id = d.company_id
                AND e.entity = 'grant'
                AND e.role = 'signed_original'
                AND e.removed_at IS NULL
                AND public.owns_register_line(e.entity_id)
            )
          )
        )
      )
  );
$$;
REVOKE ALL ON FUNCTION public.can_read_document(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_document(uuid) TO authenticated, service_role;
