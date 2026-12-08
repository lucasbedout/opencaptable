-- Application-level encryption of cap-table values (docs/encryption.md). Idempotent.
--
-- The app encrypts cap-table values with a key the database never sees (DATA_ENCRYPTION_KEY,
-- per-company keys by HKDF). The database stores "enc:v1:<iv>.<tag>.<ciphertext>" strings bound to
-- "<table>.<column>.<row id>". This migration:
--   1. turns the numeric cap-table columns of allocations into text (existing values are kept as
--      text: the app reads plaintext and enc:v1 values during the transition);
--   2. drops the CHECK constraints that inspected those values or the length of encrypted text
--      (the same bounds are enforced in lib/validation.ts, used by every write path);
--   3. rewrites the webhook trigger: it copies the stored (encrypted) values into the outbox and the
--      app renders the human summary when it sends (no key in SQL, so no plaintext in the outbox);
--   4. adds public.encrypt_backfill, used only by the app's one-off runner
--      (POST /api/ops/encrypt-existing) to replace plaintext values of existing rows, including
--      append-only tables, without writing audit rows, webhook events or a new updated_at.
-- jsonb columns (company_facts.value, pending_changes.args/preview/result, equity_audit_log
-- before/after, webhook_deliveries.payload) keep their type: an encrypted value is a JSON string.

-- ---------------------------------------------------------------------------
-- 1 + 2. allocations: numeric value columns become text; value checks move to the app.
-- ---------------------------------------------------------------------------
ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_shares_check;
ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_exercise_check;
ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_subscription_price_check;

ALTER TABLE public.allocations ALTER COLUMN exercised_shares DROP DEFAULT;
ALTER TABLE public.allocations ALTER COLUMN lapsed_shares DROP DEFAULT;
ALTER TABLE public.allocations ALTER COLUMN pending_exercise_shares DROP DEFAULT;

ALTER TABLE public.allocations
  ALTER COLUMN shares TYPE text USING shares::text,
  ALTER COLUMN strike_price TYPE text USING strike_price::text,
  ALTER COLUMN subscription_price TYPE text USING subscription_price::text,
  ALTER COLUMN exercised_shares TYPE text USING exercised_shares::text,
  ALTER COLUMN exercise_price TYPE text USING exercise_price::text,
  ALTER COLUMN lapsed_shares TYPE text USING lapsed_shares::text,
  ALTER COLUMN pending_exercise_shares TYPE text USING pending_exercise_shares::text;

-- The app always writes these (encrypted). The defaults only serve rows written outside the app
-- (seed data, a manual insert), which the app reads as plaintext.
ALTER TABLE public.allocations ALTER COLUMN exercised_shares SET DEFAULT '0';
ALTER TABLE public.allocations ALTER COLUMN lapsed_shares SET DEFAULT '0';
ALTER TABLE public.allocations ALTER COLUMN pending_exercise_shares SET DEFAULT '0';

COMMENT ON COLUMN public.allocations.shares IS 'Encrypted by the app (enc:v1, docs/encryption.md). Plaintext only for rows written before encryption or on a self-host without DATA_ENCRYPTION_KEY.';

-- documents: title and file name are encrypted; their length (1..300) is checked by the app.
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_title_check;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_file_name_check;

-- ---------------------------------------------------------------------------
-- Backfill switch: a transaction-local setting only encrypt_backfill sets. While it is on, the
-- append-only, immutability, audit, webhook and updated_at triggers let the value swap through
-- untouched (and unrecorded: an audit row would copy the plaintext).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.in_encrypt_backfill()
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('opencaptable.encrypt_backfill', true), '') = 'on';
$$;

CREATE OR REPLACE FUNCTION public.forbid_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND public.in_encrypt_backfill() THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only (% blocked)', TG_TABLE_NAME, TG_OP;
END;
$$;

CREATE OR REPLACE FUNCTION public.documents_only_supersede()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF public.in_encrypt_backfill() THEN
    RETURN NEW;
  END IF;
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

CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF public.in_encrypt_backfill() THEN
    RETURN NEW;
  END IF;
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- Same audit function as 20261207203000_documents_archive.sql, plus the backfill skip. Rows are
-- still copied whole: encrypted columns arrive as ciphertext, which is what the log should hold.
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
  IF public.in_encrypt_backfill() THEN
    RETURN coalesce(NEW, OLD);
  END IF;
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

-- ---------------------------------------------------------------------------
-- 3. Webhook outbox: same events as 20261208000500_webhooks.sql. Values that may be encrypted
-- (a grant's shares, a document's title, a draft's summary) are copied as stored, never cast or
-- cut; lib/field-codec.server.ts renderWebhookPayload decrypts them and writes the human summary
-- right before the request is sent.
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
  noise text[] := ARRAY['updated_at', 'updated_by', 'verified_at', 'changed_via', 'change_reason', 'approved_by', 'source_document', 'document_id'];
BEGIN
  IF public.in_encrypt_backfill() THEN
    RETURN NULL;
  END IF;
  BEGIN
    cid := (row_j->>'company_id')::uuid;
    IF cid IS NULL THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.webhook_endpoints e WHERE e.company_id = cid AND e.active) THEN
      RETURN NULL;
    END IF;

    IF TG_TABLE_NAME = 'allocations' THEN
      IF TG_OP = 'INSERT' THEN
        etype := 'grant.created';
        data := '{}'::jsonb;
      ELSIF TG_OP = 'UPDATE' THEN
        IF (old_j->>'cancelled_at') IS NULL AND (new_j->>'cancelled_at') IS NOT NULL THEN
          etype := 'grant.terminated';
          data := jsonb_build_object('reason', 'cancelled');
        ELSIF (old_j->>'termination_date') IS NULL AND (new_j->>'termination_date') IS NOT NULL THEN
          etype := 'grant.terminated';
          data := jsonb_build_object('reason', 'departure');
        ELSIF (new_j - noise) IS DISTINCT FROM (old_j - noise) THEN
          etype := 'grant.updated';
          data := jsonb_build_object(
            'changed_fields', (SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb)
                               FROM jsonb_object_keys(new_j - noise) k
                               WHERE (new_j->k) IS DISTINCT FROM (old_j->k)));
        END IF;
      END IF;
      IF etype IS NOT NULL THEN
        data := data || jsonb_build_object(
          'grant_id', row_j->>'id', 'holder_id', row_j->>'user_id', 'equity_type', row_j->>'equity_type',
          'shares', row_j->'shares', 'status', row_j->>'status', 'grant_date', row_j->>'grant_date',
          'termination_date', row_j->>'termination_date', 'cancelled_at', row_j->>'cancelled_at');
      END IF;

    ELSIF TG_TABLE_NAME = 'documents' THEN
      IF TG_OP = 'INSERT' THEN
        etype := 'document.uploaded';
      ELSIF TG_OP = 'UPDATE' AND (old_j->>'archived_at') IS NULL AND (new_j->>'archived_at') IS NOT NULL THEN
        etype := 'document.archived';
      END IF;
      IF etype IS NOT NULL THEN
        -- Metadata only: never the file, its storage path or its text.
        data := jsonb_build_object(
          'document_id', row_j->>'id', 'title', row_j->'title', 'folder', row_j->>'folder',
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
          'summary', row_j->'summary', 'change_id', row_j->>'id', 'tool', row_j->>'tool',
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
    RAISE WARNING 'webhook_emit (%): %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.webhook_emit() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. encrypt_backfill: replace plaintext values of one row of one company by the ciphertexts the
-- app computed. Service role only. Per column:
--   text columns   the new value must be an enc:v1 string; a value already encrypted is kept;
--   jsonb columns  the new value is a JSON string enc:v1 (whole value) or, for the audit log's
--                  before/after, the row copy with its encrypted fields; already encrypted kept.
-- Returns the number of rows changed (0 or 1).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.encrypt_backfill(p_table text, p_company uuid, p_id text, p_values jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  allowed jsonb := '{
    "allocations": {"shares":"text","strike_price":"text","subscription_price":"text","exercised_shares":"text","exercise_price":"text","lapsed_shares":"text","pending_exercise_shares":"text","pending_exercise_note":"text","change_reason":"text","source_document":"text"},
    "company_facts": {"value":"jsonb","note":"text","source_document":"text"},
    "pending_changes": {"args":"jsonb","summary":"text","preview":"jsonb","result":"jsonb","reason":"text","decision_note":"text","source_document":"text"},
    "documents": {"title":"text","file_name":"text","note":"text"},
    "equity_audit_log": {"before":"rowjson","after":"rowjson","reason":"text","source_document":"text"},
    "webhook_deliveries": {"payload":"jsonb"}
  }'::jsonb;
  cols jsonb := allowed->p_table;
  col text;
  kind text;
  sets text[] := ARRAY[]::text[];
  n integer;
BEGIN
  IF cols IS NULL THEN RAISE EXCEPTION 'encrypt_backfill: % is not an encrypted table', p_table; END IF;
  IF p_values IS NULL OR jsonb_typeof(p_values) <> 'object' THEN RAISE EXCEPTION 'encrypt_backfill: values must be an object'; END IF;
  FOR col IN SELECT jsonb_object_keys(p_values) LOOP
    kind := cols->>col;
    IF kind IS NULL THEN RAISE EXCEPTION 'encrypt_backfill: %.% is not an encrypted column', p_table, col; END IF;
    IF kind = 'text' THEN
      IF jsonb_typeof(p_values->col) <> 'string' OR NOT starts_with(p_values->>col, 'enc:v1:') THEN
        RAISE EXCEPTION 'encrypt_backfill: %.% must be an enc:v1 value', p_table, col;
      END IF;
      sets := sets || format('%1$I = CASE WHEN starts_with(coalesce(%1$I, ''''), ''enc:v1:'') THEN %1$I ELSE %2$L END', col, p_values->>col);
    ELSIF kind = 'jsonb' THEN
      IF jsonb_typeof(p_values->col) <> 'string' OR NOT starts_with(p_values->>col, 'enc:v1:') THEN
        RAISE EXCEPTION 'encrypt_backfill: %.% must be an enc:v1 value', p_table, col;
      END IF;
      sets := sets || format('%1$I = CASE WHEN jsonb_typeof(%1$I) = ''string'' AND starts_with(%1$I #>> ''{}'', ''enc:v1:'') THEN %1$I ELSE %2$L::jsonb END', col, (p_values->col)::text);
    ELSE
      -- rowjson: an audited row copy, its encrypted fields replaced by the app.
      IF jsonb_typeof(p_values->col) <> 'object' THEN
        RAISE EXCEPTION 'encrypt_backfill: %.% must be an object', p_table, col;
      END IF;
      sets := sets || format('%1$I = %2$L::jsonb', col, (p_values->col)::text);
    END IF;
  END LOOP;
  IF cardinality(sets) = 0 THEN RETURN 0; END IF;

  PERFORM set_config('opencaptable.encrypt_backfill', 'on', true);
  EXECUTE format('UPDATE public.%I SET %s WHERE company_id = $1 AND id::text = $2', p_table, array_to_string(sets, ', '))
    USING p_company, p_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('opencaptable.encrypt_backfill', 'off', true);
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.encrypt_backfill(text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.encrypt_backfill(text, uuid, text, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.in_encrypt_backfill() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.in_encrypt_backfill() TO authenticated, service_role;
