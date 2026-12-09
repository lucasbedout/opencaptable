-- Invite email caps (anti-abuse, lib/invite-limits.ts). One row per invite email the app tries to
-- send, so a fresh account cannot use our domain to email strangers. Stores the recipient's domain
-- only, never the address or a name. Service role only. Idempotent.
CREATE TABLE IF NOT EXISTS public.invite_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  recipient_domain text NOT NULL CHECK (length(recipient_domain) BETWEEN 1 AND 253),
  -- pending: counted, decision not recorded yet; sent / failed: counted; paused: held back, not counted.
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'paused')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invite_emails_company_created ON public.invite_emails (company_id, created_at DESC);
ALTER TABLE public.invite_emails ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server code, through tenantDb) reads or writes.
REVOKE ALL ON public.invite_emails FROM anon, authenticated;

-- Count one invite email for a company and return the counts the app decides on (this one included).
-- Insert then count under a per-company lock: two invites at the same moment always see different
-- counts, so a burst cannot slip past the cap. The app then records the outcome with
-- settle_invite_email ('paused' rows stop counting).
CREATE OR REPLACE FUNCTION public.reserve_invite_email(p_company uuid, p_domain text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  created timestamptz;
  new_id uuid;
  n_day integer;
  n_first integer;
  doms text[];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_emails:' || p_company::text, 0));
  SELECT c.created_at INTO created FROM public.companies c WHERE c.id = p_company;
  IF created IS NULL THEN
    RAISE EXCEPTION 'reserve_invite_email: unknown company' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.invite_emails (company_id, recipient_domain)
  VALUES (p_company, left(lower(coalesce(nullif(trim(p_domain), ''), 'unknown')), 253))
  RETURNING id INTO new_id;
  SELECT count(*) FILTER (WHERE e.created_at > now() - interval '24 hours'),
         count(*) FILTER (WHERE e.created_at < created + interval '7 days'),
         array_agg(DISTINCT e.recipient_domain) FILTER (WHERE e.created_at > now() - interval '24 hours')
    INTO n_day, n_first, doms
    FROM public.invite_emails e
   WHERE e.company_id = p_company AND e.status <> 'paused';
  RETURN jsonb_build_object(
    'id', new_id,
    'company_created_at', created,
    'now', now(),
    'sent_last_24h', n_day,
    'sent_first_week', n_first,
    'domains_last_24h', to_jsonb(coalesce(doms, ARRAY[]::text[]))
  );
END;
$$;

-- Record the outcome of a reserved invite email. Scoped to the company: an id from another company
-- changes nothing.
CREATE OR REPLACE FUNCTION public.settle_invite_email(p_company uuid, p_id uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_status NOT IN ('sent', 'failed', 'paused') THEN
    RAISE EXCEPTION 'settle_invite_email: bad status' USING ERRCODE = '22023';
  END IF;
  UPDATE public.invite_emails SET status = p_status WHERE id = p_id AND company_id = p_company;
  IF random() < 0.01 THEN
    DELETE FROM public.invite_emails WHERE created_at < now() - interval '30 days';
  END IF;
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['reserve_invite_email(uuid, text)', 'settle_invite_email(uuid, uuid, text)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
