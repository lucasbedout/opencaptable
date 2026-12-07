-- Archive (soft hide) for documents. Owners can hide a junk or wrong upload without deleting it.
--
-- * documents.archived_at / archived_by. archived_at set = archived. archived_by is whoever last
--   changed the archive state (archive or restore), so the audit log names them both ways.
-- * Nothing is deleted: the no-delete / no-truncate triggers stay, the file stays in Storage.
-- * Holders never see an archived document (can_read_document). Admins still can.
-- * Every archive / restore lands in equity_audit_log, attributed to archived_by.
-- Idempotent: safe to run twice.

ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS archived_by text;
COMMENT ON COLUMN public.documents.archived_at IS 'Set when an owner archived (hid) the document. Null = visible. Never deleted.';
COMMENT ON COLUMN public.documents.archived_by IS 'Who last archived or restored the document (actor string).';
CREATE INDEX IF NOT EXISTS documents_company_archived_idx ON public.documents (company_id, archived_at);

-- Documents stay immutable except for the version chain (superseded_*) and the archive state.
-- changed_via may change only together with the archive state (it records the channel of that act).
CREATE OR REPLACE FUNCTION public.documents_only_supersede()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (to_jsonb(NEW) - 'superseded_at' - 'superseded_by' - 'archived_at' - 'archived_by' - 'changed_via')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'superseded_at' - 'superseded_by' - 'archived_at' - 'archived_by' - 'changed_via') THEN
    RAISE EXCEPTION 'documents are immutable: upload a new version instead';
  END IF;
  IF NEW.changed_via IS DISTINCT FROM OLD.changed_via AND NEW.archived_at IS NOT DISTINCT FROM OLD.archived_at THEN
    RAISE EXCEPTION 'documents are immutable: upload a new version instead';
  END IF;
  RETURN NEW;
END;
$$;

-- Same audit function as 20261206000000_multi_company.sql, plus: an archive state change is
-- attributed to archived_by.
CREATE OR REPLACE FUNCTION public.audit_equity_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_j jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  old_j jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  row_j jsonb := coalesce(new_j, old_j);
  db_role text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
    session_user
  );
  actor text;
  attributed boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    actor := coalesce(new_j->>'updated_by', new_j->>'created_by');
    attributed := actor IS NOT NULL;
  ELSIF TG_OP = 'UPDATE'
    AND ((new_j->>'archived_at') IS DISTINCT FROM (old_j->>'archived_at')) THEN
    actor := new_j->>'archived_by';
    attributed := actor IS NOT NULL;
  ELSIF TG_OP = 'UPDATE'
    AND ((new_j->>'updated_by') IS DISTINCT FROM (old_j->>'updated_by')
      OR (new_j->>'change_reason') IS DISTINCT FROM (old_j->>'change_reason')
      OR (new_j->>'changed_via') IS DISTINCT FROM (old_j->>'changed_via')
      OR (new_j->>'removed_by') IS DISTINCT FROM (old_j->>'removed_by')
      OR (new_j->>'superseded_by') IS DISTINCT FROM (old_j->>'superseded_by')) THEN
    actor := coalesce(new_j->>'updated_by', new_j->>'removed_by', new_j->>'superseded_by');
    attributed := actor IS NOT NULL;
  END IF;

  INSERT INTO public.equity_audit_log
    (company_id, actor, action, entity, entity_id, before, after, source_document, reason, via, approved_by, document_id)
  VALUES (
    (row_j->>'company_id')::uuid,
    coalesce(actor, 'unattributed:' || db_role),
    TG_OP,
    TG_TABLE_NAME,
    row_j->>'id',
    old_j,
    new_j,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE row_j->>'source_document' END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE coalesce(row_j->>'change_reason', row_j->>'note') END,
    CASE WHEN attributed THEN row_j->>'changed_via' END,
    CASE WHEN attributed THEN row_j->>'approved_by' END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE nullif(row_j->>'document_id', '')::uuid END
  );
  RETURN coalesce(NEW, OLD);
END;
$$;

-- Admins of the document's company, and the holder it is linked to in that company, unless the
-- document is archived (holders never see an archived document; admins still do).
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
          AND EXISTS (
            SELECT 1
            FROM public.document_links l
            LEFT JOIN public.allocations a ON a.id = l.allocation_id AND a.company_id = l.company_id
            WHERE l.document_id = d.id
              AND l.company_id = d.company_id
              AND l.removed_at IS NULL
              AND (l.profile_id = auth.uid() OR a.user_id = auth.uid())
          )
        )
      )
  );
$$;
REVOKE ALL ON FUNCTION public.can_read_document(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_document(uuid) TO authenticated, service_role;
