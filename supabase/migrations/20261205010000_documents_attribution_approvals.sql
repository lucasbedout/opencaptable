-- Documents, write attribution ("via MCP (Claude)") and the approval inbox for agent writes.
--
-- 1. Attribution: every equity row records HOW it was changed (changed_via: 'mcp:<client>',
--    'api', 'admin-ui') and, for agent proposals, WHO approved it. The audit trigger copies both
--    into equity_audit_log, together with the document the change rests on.
-- 2. Documents: files live in the private Storage bucket "equity-documents". Only the service
--    role touches the bucket; the app hands out short-lived signed URLs after its own access
--    check. Each file links to a grant, a person or a company fact. Never hard-deleted: a new
--    version supersedes the old one.
-- 3. Approval inbox: agent tokens default to mode 'approval'. Their writes become
--    pending_changes that an admin applies or rejects. 'live' is an explicit per-token opt-in.
--
-- Additive only: old code keeps working against this schema.

-- ---------------------------------------------------------------------------
-- 1. Attribution columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.allocations
  ADD COLUMN IF NOT EXISTS changed_via text,
  ADD COLUMN IF NOT EXISTS approved_by text;
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS changed_via text,
  ADD COLUMN IF NOT EXISTS approved_by text;
ALTER TABLE public.company_facts
  ADD COLUMN IF NOT EXISTS changed_via text,
  ADD COLUMN IF NOT EXISTS approved_by text;
ALTER TABLE public.equity_audit_log
  ADD COLUMN IF NOT EXISTS via text,
  ADD COLUMN IF NOT EXISTS approved_by text,
  ADD COLUMN IF NOT EXISTS document_id uuid;

COMMENT ON COLUMN public.allocations.changed_via IS 'Channel of the last attributed write: mcp:<client name> | api | admin-ui.';
COMMENT ON COLUMN public.equity_audit_log.via IS 'Channel of the change: mcp:<client name> | api | admin-ui. NULL for unattributed or older rows.';

ALTER TABLE public.agent_tokens
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'approval',
  ADD COLUMN IF NOT EXISTS client_name text;
DO $$ BEGIN
  ALTER TABLE public.agent_tokens
    ADD CONSTRAINT agent_tokens_mode_check CHECK (mode IN ('approval', 'live'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMENT ON COLUMN public.agent_tokens.mode IS 'approval (default): writes become pending_changes. live: writes apply immediately.';
COMMENT ON COLUMN public.agent_tokens.client_name IS 'Last MCP clientInfo.name seen at initialize (e.g. "claude-code"). Shown as "via MCP (<client>)".';

-- Audit trigger: same attribution rule as before, plus via / approved_by / document_id.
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
    AND ((new_j->>'updated_by') IS DISTINCT FROM (old_j->>'updated_by')
      OR (new_j->>'change_reason') IS DISTINCT FROM (old_j->>'change_reason')
      OR (new_j->>'changed_via') IS DISTINCT FROM (old_j->>'changed_via')
      OR (new_j->>'removed_by') IS DISTINCT FROM (old_j->>'removed_by')
      OR (new_j->>'superseded_by') IS DISTINCT FROM (old_j->>'superseded_by')) THEN
    actor := coalesce(new_j->>'updated_by', new_j->>'removed_by', new_j->>'superseded_by');
    attributed := actor IS NOT NULL;
  END IF;

  INSERT INTO public.equity_audit_log
    (actor, action, entity, entity_id, before, after, source_document, reason, via, approved_by, document_id)
  VALUES (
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

-- ---------------------------------------------------------------------------
-- 2. Documents
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folder text NOT NULL CHECK (folder IN ('bylaws', 'meetings', 'plans', 'grant_letters', 'register', 'fundraising', 'other')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 300),
  storage_path text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  replaces_id uuid REFERENCES public.documents(id),
  superseded_at timestamptz,
  superseded_by text,
  created_by text NOT NULL,
  changed_via text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_folder_idx ON public.documents (folder, created_at DESC);
CREATE INDEX IF NOT EXISTS documents_sha256_idx ON public.documents (sha256);
CREATE UNIQUE INDEX IF NOT EXISTS documents_one_successor_idx ON public.documents (replaces_id) WHERE replaces_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.document_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.documents(id),
  allocation_id uuid REFERENCES public.allocations(id),
  profile_id uuid REFERENCES public.profiles(id),
  company_fact_id uuid REFERENCES public.company_facts(id),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by text,
  CONSTRAINT document_links_one_target CHECK (num_nonnulls(allocation_id, profile_id, company_fact_id) = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS document_links_active_unique
  ON public.document_links (document_id, coalesce(allocation_id, profile_id, company_fact_id))
  WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS document_links_allocation_idx ON public.document_links (allocation_id) WHERE allocation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS document_links_profile_idx ON public.document_links (profile_id) WHERE profile_id IS NOT NULL;

-- The document a grant / fact / holder change rests on.
ALTER TABLE public.allocations ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES public.documents(id);
ALTER TABLE public.company_facts ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES public.documents(id);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES public.documents(id);

-- Never hard-deleted. Documents only change to record that a newer version supersedes them.
DROP TRIGGER IF EXISTS documents_no_delete ON public.documents;
CREATE TRIGGER documents_no_delete BEFORE DELETE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();
DROP TRIGGER IF EXISTS documents_no_truncate ON public.documents;
CREATE TRIGGER documents_no_truncate BEFORE TRUNCATE ON public.documents
  FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation();
DROP TRIGGER IF EXISTS document_links_no_delete ON public.document_links;
CREATE TRIGGER document_links_no_delete BEFORE DELETE ON public.document_links
  FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();
DROP TRIGGER IF EXISTS document_links_no_truncate ON public.document_links;
CREATE TRIGGER document_links_no_truncate BEFORE TRUNCATE ON public.document_links
  FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation();

CREATE OR REPLACE FUNCTION public.documents_only_supersede()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (to_jsonb(NEW) - 'superseded_at' - 'superseded_by') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at' - 'superseded_by') THEN
    RAISE EXCEPTION 'documents are immutable: upload a new version instead';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS documents_immutable ON public.documents;
CREATE TRIGGER documents_immutable BEFORE UPDATE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.documents_only_supersede();

DROP TRIGGER IF EXISTS documents_audit ON public.documents;
CREATE TRIGGER documents_audit AFTER INSERT OR UPDATE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();
DROP TRIGGER IF EXISTS document_links_audit ON public.document_links;
CREATE TRIGGER document_links_audit AFTER INSERT OR UPDATE ON public.document_links
  FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();

-- Who may see a document: admins, and the holder it is linked to (through their grant or profile).
CREATE OR REPLACE FUNCTION public.can_read_document(doc uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin() OR EXISTS (
    SELECT 1
    FROM public.document_links l
    LEFT JOIN public.allocations a ON a.id = l.allocation_id
    WHERE l.document_id = doc
      AND l.removed_at IS NULL
      AND auth.uid() IS NOT NULL
      AND (l.profile_id = auth.uid() OR a.user_id = auth.uid())
  );
$$;
REVOKE ALL ON FUNCTION public.can_read_document(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_document(uuid) TO authenticated, service_role;

ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins and linked holders read documents" ON public.documents;
CREATE POLICY "Admins and linked holders read documents" ON public.documents
  FOR SELECT TO authenticated USING (public.can_read_document(id));

DROP POLICY IF EXISTS "Admins and linked holders read links" ON public.document_links;
CREATE POLICY "Admins and linked holders read links" ON public.document_links
  FOR SELECT TO authenticated USING (removed_at IS NULL AND public.can_read_document(document_id));

-- Writes go through the service role only. The schema's default privileges grant ALL to anon and
-- authenticated on new tables: take that back explicitly.
REVOKE ALL ON public.documents, public.document_links FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.documents, public.document_links FROM authenticated;
GRANT SELECT ON public.documents, public.document_links TO authenticated;
GRANT ALL ON public.documents, public.document_links TO service_role;

-- Private bucket. No storage.objects policies: only the service role can read or write it.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'equity-documents', 'equity-documents', false, 26214400,
  ARRAY['application/pdf', 'image/png', 'image/jpeg',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 3. Approval inbox
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pending_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tool text NOT NULL,
  args jsonb NOT NULL,
  summary text NOT NULL,
  preview jsonb NOT NULL,              -- { entity, entity_id, before, after, impact }
  target_entity text,
  target_id text,
  target_version text,                 -- row updated_at / latest fact id when proposed: stale check
  proposed_by text NOT NULL,           -- agent:<token name>
  proposed_via text,                   -- mcp:<client> | api
  source_document text,
  document_id uuid REFERENCES public.documents(id),
  reason text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'applied', 'rejected', 'expired', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  decided_by text,
  decided_at timestamptz,
  decision_note text,
  result jsonb
);
CREATE INDEX IF NOT EXISTS pending_changes_status_idx ON public.pending_changes (status, created_at DESC);

DROP TRIGGER IF EXISTS pending_changes_no_delete ON public.pending_changes;
CREATE TRIGGER pending_changes_no_delete BEFORE DELETE ON public.pending_changes
  FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();
DROP TRIGGER IF EXISTS pending_changes_no_truncate ON public.pending_changes;
CREATE TRIGGER pending_changes_no_truncate BEFORE TRUNCATE ON public.pending_changes
  FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation();

ALTER TABLE public.pending_changes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read pending changes" ON public.pending_changes;
CREATE POLICY "Admins read pending changes" ON public.pending_changes
  FOR SELECT TO authenticated USING (public.is_admin());
REVOKE ALL ON public.pending_changes FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.pending_changes FROM authenticated;
GRANT SELECT ON public.pending_changes TO authenticated;
GRANT ALL ON public.pending_changes TO service_role;
