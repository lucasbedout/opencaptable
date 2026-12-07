-- Multi-company tenancy (ADR-0006).
--
-- One database can now hold several companies. Every row of company data carries company_id,
-- and every read policy is scoped by membership. A self-hosted install is one company: when this
-- migration runs on a database that already holds data, everything is moved into one default
-- company, its admins become admins of it and every other profile becomes a holder.
--
-- Design:
--   companies        one row per company (tenant).
--   company_members  (company_id, user_id) with role owner | admin | holder, plus the holder's
--                    name and email as that company knows them. A person (auth user + profile) can
--                    belong to several companies; profiles stay global and hold identity only.
--   company_id       NOT NULL on every tenant table. Composite foreign keys (company_id, x_id) make
--                    it impossible for a row to point at another company's row.
--   RLS              read-only for user sessions, scoped by is_member(company) and
--                    is_company_admin(company). Writes go through the server (service role), which
--                    filters every query by the caller's company (lib/tenant.ts).
--   MFA              companies.require_mfa: admins of such a company only get admin powers with an
--                    aal2 session (TOTP verified). Enforced here and in the server.
--   Storage          object paths start with "<company_id>/". Storage reads are scoped by the same
--                    document access rule; writes are service role only.

-- ---------------------------------------------------------------------------
-- 1. Companies and memberships
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  short_name text NOT NULL CHECK (char_length(short_name) BETWEEN 1 AND 80),
  country text CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$'),
  plan text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'self_host')),
  require_mfa boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.companies IS 'Tenants. Every row of company data carries company_id.';
COMMENT ON COLUMN public.companies.require_mfa IS 'Owners and admins need an aal2 (TOTP) session to use admin powers.';

CREATE TABLE IF NOT EXISTS public.company_members (
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  role text NOT NULL DEFAULT 'holder' CHECK (role IN ('owner', 'admin', 'holder')),
  email text NOT NULL,
  full_name text,
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  change_reason text,
  source_document text,
  document_id uuid,
  changed_via text,
  approved_by text,
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX IF NOT EXISTS company_members_user_idx ON public.company_members (user_id);
CREATE INDEX IF NOT EXISTS company_members_email_idx ON public.company_members (company_id, lower(email));
COMMENT ON TABLE public.company_members IS 'Who belongs to which company, with which role. Name and email as this company knows the holder.';

-- ---------------------------------------------------------------------------
-- 2. company_id on every tenant table (nullable first, backfilled below, then NOT NULL)
-- ---------------------------------------------------------------------------
ALTER TABLE public.allocations      ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.company_facts    ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.documents        ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.document_links   ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.pending_changes  ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.agent_tokens     ADD COLUMN IF NOT EXISTS company_id uuid;
ALTER TABLE public.equity_audit_log ADD COLUMN IF NOT EXISTS company_id uuid;

ALTER TABLE public.agent_tokens ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE public.pending_changes ADD COLUMN IF NOT EXISTS batch_id uuid;
COMMENT ON COLUMN public.pending_changes.batch_id IS 'Drafts created together (one cap-table import) share a batch id.';

-- ---------------------------------------------------------------------------
-- 3. Backfill: an existing single-company install becomes one default company
-- ---------------------------------------------------------------------------
-- Append-only and audit triggers would reject or log the backfill: switch them off for it.
ALTER TABLE public.allocations      DISABLE TRIGGER USER;
ALTER TABLE public.company_facts    DISABLE TRIGGER USER;
ALTER TABLE public.documents        DISABLE TRIGGER USER;
ALTER TABLE public.document_links   DISABLE TRIGGER USER;
ALTER TABLE public.pending_changes  DISABLE TRIGGER USER;
ALTER TABLE public.equity_audit_log DISABLE TRIGGER USER;
ALTER TABLE public.profiles         DISABLE TRIGGER USER;

DO $$
DECLARE
  cid uuid;
  has_data boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.profiles)
      OR EXISTS (SELECT 1 FROM public.allocations)
      OR EXISTS (SELECT 1 FROM public.company_facts)
      OR EXISTS (SELECT 1 FROM public.documents)
      OR EXISTS (SELECT 1 FROM public.agent_tokens)
      OR EXISTS (SELECT 1 FROM public.equity_audit_log)
    INTO has_data;
  IF NOT has_data THEN
    RETURN;
  END IF;

  -- Self-host upgrade: the deployment keeps its name from NEXT_PUBLIC_COMPANY_NAME (env wins in
  -- self-host mode), so a neutral name is enough here. MFA stays opt-in for existing installs.
  INSERT INTO public.companies (name, short_name, plan, require_mfa)
  VALUES ('Default company', 'Company', 'self_host', false)
  RETURNING id INTO cid;

  INSERT INTO public.company_members
    (company_id, user_id, role, email, full_name, created_at, updated_by, change_reason, source_document, changed_via, approved_by)
  SELECT cid, p.id,
         CASE WHEN p.role = 'admin' THEN 'admin' ELSE 'holder' END,
         p.email, p.full_name, coalesce(p.created_at, now()),
         p.updated_by, p.change_reason, p.source_document, p.changed_via, p.approved_by
  FROM public.profiles p;

  -- The earliest admin owns the company.
  UPDATE public.company_members SET role = 'owner'
  WHERE company_id = cid AND user_id = (
    SELECT user_id FROM public.company_members WHERE company_id = cid AND role = 'admin'
    ORDER BY created_at, user_id LIMIT 1
  );

  -- The document a profile change rested on moves to the membership.
  UPDATE public.company_members m SET document_id = p.document_id
  FROM public.profiles p WHERE p.id = m.user_id AND m.company_id = cid;

  UPDATE public.allocations      SET company_id = cid WHERE company_id IS NULL;
  UPDATE public.company_facts    SET company_id = cid WHERE company_id IS NULL;
  UPDATE public.documents        SET company_id = cid WHERE company_id IS NULL;
  UPDATE public.document_links   SET company_id = cid WHERE company_id IS NULL;
  UPDATE public.pending_changes  SET company_id = cid WHERE company_id IS NULL;
  UPDATE public.agent_tokens     SET company_id = cid WHERE company_id IS NULL;
  UPDATE public.equity_audit_log SET company_id = cid WHERE company_id IS NULL;
END $$;

ALTER TABLE public.allocations      ENABLE TRIGGER USER;
ALTER TABLE public.company_facts    ENABLE TRIGGER USER;
ALTER TABLE public.documents        ENABLE TRIGGER USER;
ALTER TABLE public.document_links   ENABLE TRIGGER USER;
ALTER TABLE public.pending_changes  ENABLE TRIGGER USER;
ALTER TABLE public.equity_audit_log ENABLE TRIGGER USER;
ALTER TABLE public.profiles         ENABLE TRIGGER USER;

ALTER TABLE public.allocations      ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.company_facts    ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.documents        ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.document_links   ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.pending_changes  ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.agent_tokens     ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.equity_audit_log ALTER COLUMN company_id SET NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Keys: a row can never point at another company's row
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  ALTER TABLE public.allocations   ADD CONSTRAINT allocations_company_id_id_key   UNIQUE (company_id, id);
  ALTER TABLE public.company_facts ADD CONSTRAINT company_facts_company_id_id_key UNIQUE (company_id, id);
  ALTER TABLE public.documents     ADD CONSTRAINT documents_company_id_id_key     UNIQUE (company_id, id);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

ALTER TABLE public.allocations      ADD CONSTRAINT allocations_company_fkey      FOREIGN KEY (company_id) REFERENCES public.companies(id);
ALTER TABLE public.company_facts    ADD CONSTRAINT company_facts_company_fkey    FOREIGN KEY (company_id) REFERENCES public.companies(id);
ALTER TABLE public.documents        ADD CONSTRAINT documents_company_fkey        FOREIGN KEY (company_id) REFERENCES public.companies(id);
ALTER TABLE public.document_links   ADD CONSTRAINT document_links_company_fkey   FOREIGN KEY (company_id) REFERENCES public.companies(id);
ALTER TABLE public.pending_changes  ADD CONSTRAINT pending_changes_company_fkey  FOREIGN KEY (company_id) REFERENCES public.companies(id);
ALTER TABLE public.agent_tokens     ADD CONSTRAINT agent_tokens_company_fkey     FOREIGN KEY (company_id) REFERENCES public.companies(id);
ALTER TABLE public.equity_audit_log ADD CONSTRAINT equity_audit_log_company_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id);

-- Grants belong to a member of the same company.
ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_user_id_fkey;
ALTER TABLE public.allocations ADD CONSTRAINT allocations_member_fkey
  FOREIGN KEY (company_id, user_id) REFERENCES public.company_members(company_id, user_id);

-- Documents a row rests on: same company.
ALTER TABLE public.allocations DROP CONSTRAINT IF EXISTS allocations_document_id_fkey;
ALTER TABLE public.allocations ADD CONSTRAINT allocations_document_fkey
  FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id);
ALTER TABLE public.company_facts DROP CONSTRAINT IF EXISTS company_facts_document_id_fkey;
ALTER TABLE public.company_facts ADD CONSTRAINT company_facts_document_fkey
  FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id);
ALTER TABLE public.pending_changes DROP CONSTRAINT IF EXISTS pending_changes_document_id_fkey;
ALTER TABLE public.pending_changes ADD CONSTRAINT pending_changes_document_fkey
  FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id);
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_replaces_id_fkey;
ALTER TABLE public.documents ADD CONSTRAINT documents_replaces_fkey
  FOREIGN KEY (company_id, replaces_id) REFERENCES public.documents(company_id, id);
ALTER TABLE public.company_members ADD CONSTRAINT company_members_document_fkey
  FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id);

-- Profiles are global identity: they no longer point at a company's document.
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_document_id_fkey;
UPDATE public.profiles SET document_id = NULL WHERE document_id IS NOT NULL;
COMMENT ON COLUMN public.profiles.document_id IS 'Deprecated (ADR-0006): see company_members.document_id.';
COMMENT ON COLUMN public.profiles.role IS 'Deprecated (ADR-0006): roles live in company_members.role.';

-- Links: the document, the grant, the holder and the fact all belong to the link's company.
ALTER TABLE public.document_links DROP CONSTRAINT IF EXISTS document_links_document_id_fkey;
ALTER TABLE public.document_links DROP CONSTRAINT IF EXISTS document_links_allocation_id_fkey;
ALTER TABLE public.document_links DROP CONSTRAINT IF EXISTS document_links_profile_id_fkey;
ALTER TABLE public.document_links DROP CONSTRAINT IF EXISTS document_links_company_fact_id_fkey;
ALTER TABLE public.document_links ADD CONSTRAINT document_links_document_fkey
  FOREIGN KEY (company_id, document_id) REFERENCES public.documents(company_id, id);
ALTER TABLE public.document_links ADD CONSTRAINT document_links_allocation_fkey
  FOREIGN KEY (company_id, allocation_id) REFERENCES public.allocations(company_id, id);
ALTER TABLE public.document_links ADD CONSTRAINT document_links_member_fkey
  FOREIGN KEY (company_id, profile_id) REFERENCES public.company_members(company_id, user_id);
ALTER TABLE public.document_links ADD CONSTRAINT document_links_fact_fkey
  FOREIGN KEY (company_id, company_fact_id) REFERENCES public.company_facts(company_id, id);

-- Token names are unique per company, not globally.
ALTER TABLE public.agent_tokens DROP CONSTRAINT IF EXISTS agent_tokens_name_key;
ALTER TABLE public.agent_tokens ADD CONSTRAINT agent_tokens_company_name_key UNIQUE (company_id, name);

-- New uploads live under "<company_id>/". Older self-host files keep their path (the server
-- reads them through the company-scoped documents row).
CREATE OR REPLACE FUNCTION public.documents_path_in_company()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT starts_with(NEW.storage_path, NEW.company_id::text || '/') THEN
    RAISE EXCEPTION 'storage_path must start with the company id';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS documents_path_in_company ON public.documents;
CREATE TRIGGER documents_path_in_company BEFORE INSERT ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.documents_path_in_company();

-- company_id never changes once set.
CREATE OR REPLACE FUNCTION public.company_id_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION '%.company_id cannot change', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['allocations','company_facts','documents','document_links','pending_changes','agent_tokens','company_members']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_company_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.company_id_immutable()', t || '_company_immutable', t);
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS allocations_company_idx ON public.allocations (company_id, user_id);
CREATE INDEX IF NOT EXISTS company_facts_company_key_idx ON public.company_facts (company_id, key, effective_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS documents_company_idx ON public.documents (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS document_links_company_idx ON public.document_links (company_id, document_id);
CREATE INDEX IF NOT EXISTS pending_changes_company_idx ON public.pending_changes (company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS equity_audit_log_company_idx ON public.equity_audit_log (company_id, id DESC);
CREATE INDEX IF NOT EXISTS agent_tokens_company_idx ON public.agent_tokens (company_id);

-- ---------------------------------------------------------------------------
-- 5. Audit: every entry belongs to the company of the row it describes
-- ---------------------------------------------------------------------------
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

-- Profiles are global identity with no company: their changes are audited through the membership.
DROP TRIGGER IF EXISTS profiles_audit ON public.profiles;
DROP TRIGGER IF EXISTS company_members_audit ON public.company_members;
CREATE TRIGGER company_members_audit AFTER INSERT OR UPDATE OR DELETE ON public.company_members
  FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();
DROP TRIGGER IF EXISTS company_members_updated_at ON public.company_members;
CREATE TRIGGER company_members_updated_at BEFORE UPDATE ON public.company_members
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- A login email change (profiles.email) follows into every membership of that person.
CREATE OR REPLACE FUNCTION public.profiles_sync_member_email()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.company_members SET email = NEW.email WHERE user_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS profiles_sync_member_email ON public.profiles;
CREATE TRIGGER profiles_sync_member_email AFTER UPDATE OF email ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_sync_member_email();

-- ---------------------------------------------------------------------------
-- 6. Usage caps, encrypted LLM keys, rate limits (service role only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_usage (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  period date NOT NULL,                 -- first day of the month (UTC)
  documents integer NOT NULL DEFAULT 0 CHECK (documents >= 0),
  pages integer NOT NULL DEFAULT 0 CHECK (pages >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, period)
);

CREATE TABLE IF NOT EXISTS public.company_secrets (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id),
  provider text NOT NULL CHECK (provider IN ('anthropic', 'openai', 'gateway')),
  ciphertext text NOT NULL,             -- AES-256-GCM, base64 "iv.tag.data", key from SECRETS_ENCRYPTION_KEY
  key_hint text NOT NULL,               -- last 4 characters, for display
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.company_secrets IS 'A company''s own LLM key, encrypted at rest. Never returned to a browser.';

CREATE TABLE IF NOT EXISTS public.rate_limits (
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

-- Atomic usage reservation: true and counted when the company stays within its monthly cap.
CREATE OR REPLACE FUNCTION public.reserve_import_usage(p_company uuid, p_documents integer, p_pages integer, p_max_documents integer, p_max_pages integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p date := date_trunc('month', now() AT TIME ZONE 'utc')::date;
  ok boolean;
BEGIN
  INSERT INTO public.company_usage (company_id, period) VALUES (p_company, p) ON CONFLICT DO NOTHING;
  UPDATE public.company_usage
     SET documents = documents + p_documents, pages = pages + p_pages, updated_at = now()
   WHERE company_id = p_company AND period = p
     AND documents + p_documents <= p_max_documents
     AND pages + p_pages <= p_max_pages
  RETURNING true INTO ok;
  RETURN coalesce(ok, false);
END;
$$;

-- Fixed-window counter: true while the bucket stays within p_max hits per window.
CREATE OR REPLACE FUNCTION public.rate_limit_hit(p_bucket text, p_max integer, p_window_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  w timestamptz := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  n integer;
BEGIN
  INSERT INTO public.rate_limits (bucket, window_start, hits) VALUES (p_bucket, w, 1)
  ON CONFLICT (bucket, window_start) DO UPDATE SET hits = public.rate_limits.hits + 1
  RETURNING hits INTO n;
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limits WHERE window_start < now() - interval '2 days';
  END IF;
  RETURN n <= p_max;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Access helpers (security definer, stable, search_path pinned)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_member(company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.company_members m
    WHERE m.company_id = company AND m.user_id = auth.uid()
  );
$$;

-- Owner or admin of the company, with a TOTP-verified (aal2) session when the company requires it.
CREATE OR REPLACE FUNCTION public.is_company_admin(company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.company_members m
    JOIN public.companies c ON c.id = m.company_id
    WHERE m.company_id = company
      AND m.user_id = auth.uid()
      AND m.role IN ('owner', 'admin')
      AND (NOT c.require_mfa OR coalesce(auth.jwt()->>'aal', 'aal1') = 'aal2')
  );
$$;

-- An admin may see the profile of someone in a company they administer.
CREATE OR REPLACE FUNCTION public.can_read_profile(profile uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT profile = auth.uid() OR EXISTS (
    SELECT 1 FROM public.company_members m
    WHERE m.user_id = profile AND public.is_company_admin(m.company_id)
  );
$$;

-- Admins of the document's company, and the holder it is linked to in that company.
CREATE OR REPLACE FUNCTION public.can_read_document(doc uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.documents d
    WHERE d.id = doc
      AND (
        public.is_company_admin(d.company_id)
        OR (
          public.is_member(d.company_id)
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

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['is_member(uuid)', 'is_company_admin(uuid)', 'can_read_profile(uuid)', 'can_read_document(uuid)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['reserve_import_usage(uuid, integer, integer, integer, integer)', 'rate_limit_hit(text, integer, integer)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 8. Row Level Security: drop every old policy, recreate them scoped by membership
-- ---------------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN (
      'profiles', 'allocations', 'company_facts', 'equity_audit_log', 'agent_tokens', 'documents',
      'document_links', 'pending_changes', 'companies', 'company_members', 'company_usage',
      'company_secrets', 'rate_limits')
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.is_admin();

ALTER TABLE public.companies       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_usage   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.allocations     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_facts   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equity_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_tokens    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_links  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_changes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Members read their companies" ON public.companies
  FOR SELECT TO authenticated USING (public.is_member(id));

CREATE POLICY "Own membership, or admins read their company's members" ON public.company_members
  FOR SELECT TO authenticated USING (user_id = auth.uid() OR public.is_company_admin(company_id));

CREATE POLICY "Own profile, or admins read their members' profiles" ON public.profiles
  FOR SELECT TO authenticated USING (public.can_read_profile(id));

CREATE POLICY "Holders read own grants, admins read their company's" ON public.allocations
  FOR SELECT TO authenticated
  USING ((user_id = auth.uid() AND public.is_member(company_id)) OR public.is_company_admin(company_id));

CREATE POLICY "Members read their company's facts" ON public.company_facts
  FOR SELECT TO authenticated USING (public.is_member(company_id));

CREATE POLICY "Admins read their company's audit log" ON public.equity_audit_log
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));

CREATE POLICY "Admins and linked holders read documents" ON public.documents
  FOR SELECT TO authenticated USING (public.can_read_document(id));

CREATE POLICY "Admins and linked holders read links" ON public.document_links
  FOR SELECT TO authenticated USING (removed_at IS NULL AND public.can_read_document(document_id));

CREATE POLICY "Admins read their company's drafted changes" ON public.pending_changes
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));

CREATE POLICY "Admins read their company's usage" ON public.company_usage
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id));

-- agent_tokens, company_secrets, rate_limits: no policy at all. Service role only.

-- Table privileges: user sessions only ever read. Every write goes through the server.
REVOKE ALL ON public.companies, public.company_members, public.company_usage, public.company_secrets,
  public.rate_limits, public.profiles, public.allocations, public.company_facts, public.equity_audit_log,
  public.agent_tokens, public.documents, public.document_links, public.pending_changes FROM anon, authenticated;
GRANT SELECT ON public.companies, public.company_members, public.company_usage, public.profiles,
  public.allocations, public.company_facts, public.equity_audit_log, public.documents, public.document_links,
  public.pending_changes TO authenticated;
GRANT ALL ON public.companies, public.company_members, public.company_usage, public.company_secrets,
  public.rate_limits, public.profiles, public.allocations, public.company_facts, public.equity_audit_log,
  public.agent_tokens, public.documents, public.document_links, public.pending_changes TO service_role;
REVOKE ALL ON SEQUENCE public.equity_audit_log_id_seq FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Storage: tenant prefix. Reads follow the document rule; writes are service role only.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Tenant documents: readable by admins and linked holders" ON storage.objects;
CREATE POLICY "Tenant documents: readable by admins and linked holders" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'equity-documents'
    AND EXISTS (
      SELECT 1 FROM public.documents d
      WHERE d.storage_path = storage.objects.name
        AND d.company_id::text = (storage.foldername(storage.objects.name))[1]
        AND public.can_read_document(d.id)
    )
  );
-- No INSERT / UPDATE / DELETE policy on this bucket: uploads use signed upload URLs that the
-- server issues for a path under the caller's company prefix.
