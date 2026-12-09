-- Invitations must be accepted (anti-abuse). A membership created for someone else (an admin
-- invite, "add member" with a grant, an import, an agent's upsert_holder / import_grant) starts as
-- 'invited': until the person accepts, RLS and the app treat them as NOT a member of that company
-- (no grants, no documents, no company facts, nothing). Accept -> 'active'. Decline -> the row is
-- removed (or kept as 'declined' when the admin already recorded equity for them: equity is never
-- deleted) and the company cannot invite that address again for 30 days.
-- Also: a per-recipient cap on invite emails across all companies (HMAC of the address only), and
-- the invite wording left in logins' metadata by older invites is removed. Idempotent.

-- ---------------------------------------------------------------------------
-- 1. company_members.status. Existing rows (production) stay 'active'; new rows default to
--    'invited', so a path that forgets to say otherwise fails closed. The company creator, self-host
--    sign-ins and the seed write 'active' explicitly.
-- ---------------------------------------------------------------------------
ALTER TABLE public.company_members ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE public.company_members ADD COLUMN IF NOT EXISTS accepted_at timestamptz;
ALTER TABLE public.company_members DROP CONSTRAINT IF EXISTS company_members_status_check;
ALTER TABLE public.company_members
  ADD CONSTRAINT company_members_status_check CHECK (status IN ('invited', 'active', 'declined'));
ALTER TABLE public.company_members ALTER COLUMN status SET DEFAULT 'invited';
COMMENT ON COLUMN public.company_members.status IS
  'invited: created by someone else, not accepted yet (not a member for RLS and the app). active: a member. declined: refused, kept only because equity was recorded for them.';
CREATE INDEX IF NOT EXISTS company_members_user_status_idx ON public.company_members (user_id, status);

-- ---------------------------------------------------------------------------
-- 2. Access helpers: only an ACTIVE membership counts.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_member(company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.company_members m
    WHERE m.company_id = company AND m.user_id = auth.uid() AND m.status = 'active'
  );
$$;

-- Owner or admin of the company (active), with a verified (aal2) session when the company requires it.
CREATE OR REPLACE FUNCTION public.is_company_admin(company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.company_members m
    JOIN public.companies c ON c.id = m.company_id
    WHERE m.company_id = company
      AND m.user_id = auth.uid()
      AND m.status = 'active'
      AND m.role IN ('owner', 'admin')
      AND (NOT c.require_mfa OR coalesce(auth.jwt()->>'aal', 'aal1') = 'aal2')
  );
$$;

-- A person reads their own membership only once it is active (an invitation is read by the app,
-- server side). Admins read every member of their company, invited ones included.
DROP POLICY IF EXISTS "Own membership, or admins read their company's members" ON public.company_members;
CREATE POLICY "Own membership, or admins read their company's members" ON public.company_members
  FOR SELECT TO authenticated USING ((user_id = auth.uid() AND status = 'active') OR public.is_company_admin(company_id));

-- ---------------------------------------------------------------------------
-- 3. Declines: a company cannot invite an address again for 30 days after it was declined.
--    Stores a hash of (company, address), never the address.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.invite_declines (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  email_hash text NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  declined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, email_hash)
);
ALTER TABLE public.invite_declines ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role reads or writes.
REVOKE ALL ON public.invite_declines FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.invite_email_hash(p_company uuid, p_email text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT encode(sha256(convert_to(p_company::text || ':' || lower(trim(p_email)), 'UTF8')), 'hex');
$$;

-- True when this address declined an invitation from this company less than 30 days ago.
CREATE OR REPLACE FUNCTION public.invite_declined_recently(p_company uuid, p_email text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.invite_declines d
    WHERE d.company_id = p_company
      AND d.email_hash = public.invite_email_hash(p_company, p_email)
      AND d.declined_at > now() - interval '30 days'
  );
$$;

-- Backstop for every write path: no new invitation (insert, or a declined row invited again) for an
-- address that declined less than 30 days ago. The app checks first, with a clearer answer.
CREATE OR REPLACE FUNCTION public.company_members_invite_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'invited'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'invited')
     AND public.invite_declined_recently(NEW.company_id, NEW.email) THEN
    RAISE EXCEPTION 'This person declined an invitation from this company. You can invite them again 30 days after they declined.'
      USING ERRCODE = 'P0001', HINT = 'invite_declined';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS company_members_invite_guard ON public.company_members;
CREATE TRIGGER company_members_invite_guard BEFORE INSERT OR UPDATE OF status ON public.company_members
  FOR EACH ROW EXECUTE FUNCTION public.company_members_invite_guard();

-- Decline one invitation of one login, atomically: record the decline, then remove the membership.
-- When equity was already recorded for the person (allocations / document links / register account
-- reference the membership), the row stays as 'declined' instead: equity is never deleted.
-- Returns 'removed', 'kept' or 'not_found'. Audited by the members trigger (the update names the
-- person, then the delete).
CREATE OR REPLACE FUNCTION public.decline_invitation(p_company uuid, p_user uuid, p_actor text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m public.company_members%ROWTYPE;
BEGIN
  SELECT * INTO m FROM public.company_members
   WHERE company_id = p_company AND user_id = p_user AND status = 'invited'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  INSERT INTO public.invite_declines (company_id, email_hash)
  VALUES (p_company, public.invite_email_hash(p_company, m.email))
  ON CONFLICT (company_id, email_hash) DO UPDATE SET declined_at = now();
  UPDATE public.company_members
     SET status = 'declined', updated_by = left(p_actor, 200), changed_via = 'invitation', change_reason = 'Declined the invitation'
   WHERE company_id = p_company AND user_id = p_user;
  BEGIN
    DELETE FROM public.company_members WHERE company_id = p_company AND user_id = p_user;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN 'kept';
  END;
  IF random() < 0.01 THEN
    DELETE FROM public.invite_declines WHERE declined_at < now() - interval '60 days';
  END IF;
  RETURN 'removed';
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Per-recipient cap on invite emails, across ALL companies (lib/invite-limits.ts
--    inviteRecipientDecision): 1 per 24 hours and 3 per 7 days per address. Stores an HMAC-SHA256 of
--    the lowercased address keyed with a server secret (the app computes it), never the address.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.invite_recipient_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_hmac text NOT NULL CHECK (recipient_hmac ~ '^[0-9a-f]{64}$'),
  -- pending / sent: counted; failed (not delivered) and paused (held back): not counted.
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'paused')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invite_recipient_emails_hmac_created ON public.invite_recipient_emails (recipient_hmac, created_at DESC);
ALTER TABLE public.invite_recipient_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.invite_recipient_emails FROM anon, authenticated;

-- Count one invite email to this recipient and return the counts (this one included), serialized per
-- recipient so two companies inviting the same address at once both see the other.
CREATE OR REPLACE FUNCTION public.reserve_invite_recipient(p_hmac text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_id uuid;
  n_day integer;
  n_week integer;
BEGIN
  IF p_hmac IS NULL OR p_hmac !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'reserve_invite_recipient: bad hmac' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_recipient:' || p_hmac, 0));
  INSERT INTO public.invite_recipient_emails (recipient_hmac) VALUES (p_hmac) RETURNING id INTO new_id;
  SELECT count(*) FILTER (WHERE e.created_at > now() - interval '24 hours'),
         count(*)
    INTO n_day, n_week
    FROM public.invite_recipient_emails e
   WHERE e.recipient_hmac = p_hmac
     AND e.status IN ('pending', 'sent')
     AND e.created_at > now() - interval '7 days';
  RETURN jsonb_build_object('id', new_id, 'sent_last_24h', n_day, 'sent_last_7d', n_week);
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_invite_recipient(p_id uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_status NOT IN ('sent', 'failed', 'paused') THEN
    RAISE EXCEPTION 'settle_invite_recipient: bad status' USING ERRCODE = '22023';
  END IF;
  UPDATE public.invite_recipient_emails SET status = p_status WHERE id = p_id;
  IF random() < 0.01 THEN
    DELETE FROM public.invite_recipient_emails WHERE created_at < now() - interval '30 days';
  END IF;
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'invite_declined_recently(uuid, text)',
    'decline_invitation(uuid, uuid, text)',
    'reserve_invite_recipient(text)',
    'settle_invite_recipient(uuid, text)',
    'company_members_invite_guard()'
  ]
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Invite wording left in logins' metadata by older invites: removed now, so a later ordinary
--    sign-in email never names an inviter or a company. The app now removes it right after each
--    invite email (lib/magic-link.server.ts) and at sign-in.
-- ---------------------------------------------------------------------------
UPDATE auth.users
   SET raw_user_meta_data = raw_user_meta_data - 'invite_company' - 'invite_from'
 WHERE raw_user_meta_data ?| ARRAY['invite_company', 'invite_from'];
