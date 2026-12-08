-- OCF (Open Cap Format) import: the uploaded package (.zip, or a manifest .json) is staged while the
-- admin previews it and kept as the drafts' source document, like a spreadsheet import.
-- Adds the two MIME types to the private bucket's allow-list. Idempotent: keeps every type already
-- allowed (other migrations may add theirs) and adds each new one once.
UPDATE storage.buckets
SET allowed_mime_types = (
  SELECT array_agg(DISTINCT t ORDER BY t)
  FROM unnest(coalesce(allowed_mime_types, ARRAY[]::text[]) || ARRAY['application/zip', 'application/json']) AS t
)
WHERE id = 'equity-documents';
