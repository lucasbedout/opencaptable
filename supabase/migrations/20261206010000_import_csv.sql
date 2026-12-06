-- Cap-table import (ADR-0006): spreadsheets uploaded as CSV are kept as the drafts' source document.
UPDATE storage.buckets
SET allowed_mime_types = ARRAY[
  'application/pdf', 'image/png', 'image/jpeg',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv'
]
WHERE id = 'equity-documents';
