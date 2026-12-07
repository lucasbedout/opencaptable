-- Cap-table import files get their own document type, "import_source", and are admin-only.
--
-- Before: an uploaded import file was stored as a "register" (or "grant_letters") document and, once
-- its drafts were applied, linked to every imported grant. A linked holder can read a document, so
-- every holder could open the whole cap-table file. Now:
--   1. documents.folder accepts 'import_source';
--   2. can_read_document never lets a holder read an import_source document, linked or not;
--   3. files already uploaded by the importer are reclassified as import_source.
-- Idempotent. Nothing is deleted; the reclassification is recorded by the audit trigger.

-- 1. The new folder.
-- Drop the folder check whatever its name (it was declared inline on the column).
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.documents'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%folder%'
  LOOP
    EXECUTE format('ALTER TABLE public.documents DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE public.documents ADD CONSTRAINT documents_folder_check
  CHECK (folder IN ('bylaws', 'meetings', 'plans', 'grant_letters', 'register', 'fundraising', 'other', 'import_source'));

-- 2. Admins of the document's company, and the holder it is linked to in that company, except
-- import files (a whole cap table): admins only.
CREATE OR REPLACE FUNCTION public.can_read_document(doc uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.documents d
    WHERE d.id = doc
      AND (
        public.is_company_admin(d.company_id)
        OR (
          d.folder <> 'import_source'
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

-- 3. Files the importer stored before this migration (title "Import: <file>", fixed note).
-- documents are immutable except for supersession: lift that trigger for this one update only.
ALTER TABLE public.documents DISABLE TRIGGER documents_immutable;
UPDATE public.documents
SET folder = 'import_source'
WHERE folder IN ('register', 'grant_letters')
  AND note = 'Uploaded for a cap-table import'
  AND title LIKE 'Import: %';
ALTER TABLE public.documents ENABLE TRIGGER documents_immutable;
