-- Every cap-table import file is an import_source document (admins only), whatever its title or note.
--
-- 20261207201000_import_source_documents reclassified importer files by title AND note. Files
-- uploaded between that migration and the deploy of the new importer, or with another title or note,
-- stayed in "register" / "grant_letters" (QA #17: four CSV files still in "register"). A holder linked
-- to an imported grant can read a document of those folders, so a whole cap table could leak.
--
-- The importer only ever stored its file one way (git history of lib/import/import.server.ts):
-- title "Import: <file name>", note "Uploaded for a cap-table import", folder "register" (sheet) or
-- "grant_letters" (PDF), later "import_source". A document is an import file when ANY of these holds:
--   1. its note is the importer's note;
--   2. its title is exactly the importer's title for its own file name ("Import: " || file_name, cut
--      at 300 characters as the importer did);
--   3. it is the source of a draft of an import batch (pending_changes with a batch_id and tool
--      import_grant, document_id column or args.document_id), whatever the draft's status. Only the
--      importer sets batch_id, so a grant letter cited by a single agent import_grant call is not
--      touched.
-- Idempotent (only rows not yet import_source change). Nothing is deleted; each change is recorded
-- by the audit trigger. Storage paths do not change (the folder is a column, not a path rule).

ALTER TABLE public.documents DISABLE TRIGGER documents_immutable;

UPDATE public.documents d
SET folder = 'import_source'
WHERE d.folder <> 'import_source'
  AND (
    d.note = 'Uploaded for a cap-table import'
    OR d.title = left('Import: ' || d.file_name, 300)
    OR EXISTS (
      SELECT 1
      FROM public.pending_changes p
      WHERE p.company_id = d.company_id
        AND p.batch_id IS NOT NULL
        AND p.tool = 'import_grant'
        AND (p.document_id = d.id OR p.args ->> 'document_id' = d.id::text)
    )
  );

ALTER TABLE public.documents ENABLE TRIGGER documents_immutable;
