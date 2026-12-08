-- Signed outbound webhooks (docs/webhooks.md). Idempotent.
--
--   webhook_endpoints   one row per URL a company registered. The signing secret is stored
--                       AES-256-GCM encrypted (lib/secrets.server.ts), bound to company and endpoint.
--                       No policy: service role only (like agent_tokens), read through /api/admin/webhooks.
--   webhook_deliveries  the outbox. One row per (event, endpoint). Admins of the company may read
--                       their own rows (like pending_changes). No write grant for user sessions.
--
-- Events are emitted by AFTER triggers on the tables the app already writes (allocations, documents,
-- company_members, pending_changes), in the same transaction as the write, so every write path
-- (admin UI, agents in live mode, applied drafts, imports) emits the same events. The trigger body
-- swallows its own errors: an outbox failure never breaks or rolls back the original write.
-- Delivery is asynchronous (lib/webhooks/deliver.server.ts, /api/cron/webhooks).

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  url text NOT NULL CHECK (char_length(url) BETWEEN 8 AND 2048),
  description text CHECK (description IS NULL OR char_length(description) <= 200),
  events text[] NOT NULL CHECK (
    cardinality(events) BETWEEN 1 AND 20
    AND events <@ ARRAY[
      'change.drafted', 'change.applied', 'change.rejected',
      'grant.created', 'grant.updated', 'grant.terminated',
      'document.uploaded', 'document.archived',
      'member.added', 'member.removed'
    ]::text[]
  ),
  secret_ciphertext text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  disabled_reason text CHECK (disabled_reason IS NULL OR char_length(disabled_reason) <= 300),
  UNIQUE (company_id, id)
);
CREATE INDEX IF NOT EXISTS webhook_endpoints_company_idx ON public.webhook_endpoints (company_id, created_at);

CREATE TABLE IF NOT EXISTS public.webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  endpoint_id uuid NOT NULL,
  event_id text NOT NULL CHECK (event_id ~ '^evt_[0-9a-f-]{36}$'),
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz DEFAULT now(),
  last_status_code integer,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  -- A delivery can only point to an endpoint of its own company.
  CONSTRAINT webhook_deliveries_endpoint_fkey FOREIGN KEY (company_id, endpoint_id)
    REFERENCES public.webhook_endpoints (company_id, id)
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON public.webhook_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS webhook_deliveries_company_idx ON public.webhook_deliveries (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_deliveries_endpoint_idx ON public.webhook_deliveries (endpoint_id, created_at DESC);

-- company_id never changes after insert (same rule as every tenant table).
DROP TRIGGER IF EXISTS webhook_endpoints_company_immutable ON public.webhook_endpoints;
CREATE TRIGGER webhook_endpoints_company_immutable BEFORE UPDATE ON public.webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable();
DROP TRIGGER IF EXISTS webhook_deliveries_company_immutable ON public.webhook_deliveries;
CREATE TRIGGER webhook_deliveries_company_immutable BEFORE UPDATE ON public.webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable();

-- ---------------------------------------------------------------------------
-- 2. RLS and privileges
-- ---------------------------------------------------------------------------
ALTER TABLE public.webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read their company's webhook deliveries" ON public.webhook_deliveries;
CREATE POLICY "Admins read their company's webhook deliveries" ON public.webhook_deliveries
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));
-- webhook_endpoints: no policy at all (it holds the encrypted secret). Service role only.

REVOKE ALL ON public.webhook_endpoints, public.webhook_deliveries FROM anon, authenticated;
GRANT SELECT ON public.webhook_deliveries TO authenticated;
GRANT ALL ON public.webhook_endpoints, public.webhook_deliveries TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Emitting events (outbox, same transaction as the write)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.webhook_emit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_j jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  old_j jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  row_j jsonb := coalesce(new_j, old_j);
  cid uuid;
  etype text;
  data jsonb;
  evt text;
  grant_label text;
  noise text[] := ARRAY['updated_at', 'updated_by', 'verified_at', 'changed_via', 'change_reason', 'approved_by', 'source_document', 'document_id'];
BEGIN
  BEGIN
    cid := (row_j->>'company_id')::uuid;
    IF cid IS NULL THEN RETURN NULL; END IF;
    -- Nothing to do when the company has no active endpoint (the common case: one indexed lookup).
    IF NOT EXISTS (SELECT 1 FROM public.webhook_endpoints e WHERE e.company_id = cid AND e.active) THEN
      RETURN NULL;
    END IF;

    IF TG_TABLE_NAME = 'allocations' THEN
      grant_label := 'Grant of ' || coalesce(row_j->>'shares', '?') || ' ' || coalesce(row_j->>'equity_type', '');
      IF TG_OP = 'INSERT' THEN
        etype := 'grant.created';
        data := jsonb_build_object('summary', grant_label || ' created');
      ELSIF TG_OP = 'UPDATE' THEN
        IF (old_j->>'cancelled_at') IS NULL AND (new_j->>'cancelled_at') IS NOT NULL THEN
          etype := 'grant.terminated';
          data := jsonb_build_object('summary', grant_label || ' cancelled', 'reason', 'cancelled');
        ELSIF (old_j->>'termination_date') IS NULL AND (new_j->>'termination_date') IS NOT NULL THEN
          etype := 'grant.terminated';
          data := jsonb_build_object('summary', grant_label || ': holder departure recorded', 'reason', 'departure');
        ELSIF (new_j - noise) IS DISTINCT FROM (old_j - noise) THEN
          etype := 'grant.updated';
          data := jsonb_build_object(
            'summary', grant_label || ' updated',
            'changed_fields', (SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb)
                               FROM jsonb_object_keys(new_j - noise) k
                               WHERE (new_j->k) IS DISTINCT FROM (old_j->k)));
        END IF;
      END IF;
      IF etype IS NOT NULL THEN
        data := data || jsonb_build_object(
          'grant_id', row_j->>'id', 'holder_id', row_j->>'user_id', 'equity_type', row_j->>'equity_type',
          'shares', (row_j->>'shares')::bigint, 'status', row_j->>'status', 'grant_date', row_j->>'grant_date',
          'termination_date', row_j->>'termination_date', 'cancelled_at', row_j->>'cancelled_at');
      END IF;

    ELSIF TG_TABLE_NAME = 'documents' THEN
      IF TG_OP = 'INSERT' THEN
        etype := 'document.uploaded';
        data := jsonb_build_object('summary', 'Document "' || left(row_j->>'title', 200) || '" uploaded');
      ELSIF TG_OP = 'UPDATE' AND (old_j->>'archived_at') IS NULL AND (new_j->>'archived_at') IS NOT NULL THEN
        etype := 'document.archived';
        data := jsonb_build_object('summary', 'Document "' || left(row_j->>'title', 200) || '" archived');
      END IF;
      IF etype IS NOT NULL THEN
        -- Metadata only: never the file, its storage path or its text.
        data := data || jsonb_build_object(
          'document_id', row_j->>'id', 'title', left(row_j->>'title', 200), 'folder', row_j->>'folder',
          'mime_type', row_j->>'mime_type', 'size_bytes', (row_j->>'size_bytes')::bigint, 'replaces_id', row_j->>'replaces_id');
      END IF;

    ELSIF TG_TABLE_NAME = 'company_members' THEN
      IF TG_OP = 'INSERT' THEN
        etype := 'member.added';
        data := jsonb_build_object('summary', 'Member added as ' || coalesce(row_j->>'role', 'holder'));
      ELSIF TG_OP = 'DELETE' THEN
        etype := 'member.removed';
        data := jsonb_build_object('summary', 'Member removed (' || coalesce(row_j->>'role', 'holder') || ')');
      END IF;
      IF etype IS NOT NULL THEN
        data := data || jsonb_build_object('member_id', row_j->>'user_id', 'membership_id', row_j->>'id', 'role', row_j->>'role');
      END IF;

    ELSIF TG_TABLE_NAME = 'pending_changes' THEN
      IF TG_OP = 'INSERT' AND row_j->>'status' = 'pending' THEN
        etype := 'change.drafted';
      ELSIF TG_OP = 'UPDATE' AND (old_j->>'status') IS DISTINCT FROM (new_j->>'status') THEN
        etype := CASE new_j->>'status' WHEN 'applied' THEN 'change.applied' WHEN 'rejected' THEN 'change.rejected' END;
      END IF;
      IF etype IS NOT NULL THEN
        data := jsonb_build_object(
          'summary', left(row_j->>'summary', 500), 'change_id', row_j->>'id', 'tool', row_j->>'tool',
          'status', row_j->>'status', 'proposed_by', row_j->>'proposed_by', 'decided_by', row_j->>'decided_by',
          'batch_id', row_j->>'batch_id', 'target_entity', row_j->>'target_entity', 'target_id', row_j->>'target_id');
      END IF;
    END IF;

    IF etype IS NULL THEN RETURN NULL; END IF;
    evt := 'evt_' || gen_random_uuid()::text;
    INSERT INTO public.webhook_deliveries (company_id, endpoint_id, event_id, event_type, payload)
    SELECT e.company_id, e.id, evt, etype,
           jsonb_build_object(
             'id', evt,
             'type', etype,
             'created_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'company_id', cid,
             'data', data)
    FROM public.webhook_endpoints e
    WHERE e.company_id = cid AND e.active AND etype = ANY (e.events);
  EXCEPTION WHEN OTHERS THEN
    -- Never break the write that fired this trigger.
    RAISE WARNING 'webhook_emit (%): %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.webhook_emit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS allocations_webhook ON public.allocations;
CREATE TRIGGER allocations_webhook AFTER INSERT OR UPDATE ON public.allocations
  FOR EACH ROW EXECUTE FUNCTION public.webhook_emit();
DROP TRIGGER IF EXISTS documents_webhook ON public.documents;
CREATE TRIGGER documents_webhook AFTER INSERT OR UPDATE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.webhook_emit();
DROP TRIGGER IF EXISTS company_members_webhook ON public.company_members;
CREATE TRIGGER company_members_webhook AFTER INSERT OR DELETE ON public.company_members
  FOR EACH ROW EXECUTE FUNCTION public.webhook_emit();
DROP TRIGGER IF EXISTS pending_changes_webhook ON public.pending_changes;
CREATE TRIGGER pending_changes_webhook AFTER INSERT OR UPDATE ON public.pending_changes
  FOR EACH ROW EXECUTE FUNCTION public.webhook_emit();

-- ---------------------------------------------------------------------------
-- 4. Cron: which companies have deliveries due (ids only). Service role only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.webhook_due_companies(p_limit integer DEFAULT 50)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT company_id FROM (
    SELECT company_id, min(next_attempt_at) AS due
    FROM public.webhook_deliveries
    WHERE status = 'pending' AND next_attempt_at <= now()
    GROUP BY company_id
  ) d
  ORDER BY due
  LIMIT greatest(1, least(p_limit, 500));
$$;
REVOKE ALL ON FUNCTION public.webhook_due_companies(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webhook_due_companies(integer) TO service_role;
