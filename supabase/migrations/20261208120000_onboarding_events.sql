-- Onboarding funnel: one row per step a person reached (or failed), so we see where people stop
-- between signup and a working second factor. Step names, a scrubbed error message and the browser
-- family only: never a cap-table value, an email or a token. Service role only (no policies).
-- Idempotent.
CREATE TABLE IF NOT EXISTS public.onboarding_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT now(),
  company_id uuid REFERENCES public.companies (id) ON DELETE SET NULL,
  user_id uuid NOT NULL,
  step text NOT NULL CHECK (
    step IN (
      'signed_in', 'company_created', 'onboarding_viewed', 'upload_ok', 'upload_error', 'drafts_created',
      'mfa_page_viewed', 'mfa_enroll_started', 'mfa_enroll_error', 'mfa_verified', 'first_apply'
    )
  ),
  ok boolean NOT NULL DEFAULT true,
  detail text CHECK (detail IS NULL OR char_length(detail) <= 300),
  user_agent text CHECK (user_agent IS NULL OR char_length(user_agent) <= 60)
);
CREATE INDEX IF NOT EXISTS onboarding_events_at ON public.onboarding_events (at DESC);
CREATE INDEX IF NOT EXISTS onboarding_events_user ON public.onboarding_events (user_id, at DESC);
ALTER TABLE public.onboarding_events ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server code) reads or writes.
REVOKE ALL ON public.onboarding_events FROM anon, authenticated;

-- The funnel, per day: how many distinct people reached each step (and how many failed it).
-- security_invoker: reading the view needs the same rights as the table (service role only).
CREATE OR REPLACE VIEW public.onboarding_funnel WITH (security_invoker = true) AS
SELECT
  date_trunc('day', at)::date AS day,
  step,
  count(DISTINCT user_id) FILTER (WHERE ok) AS people_ok,
  count(DISTINCT user_id) FILTER (WHERE NOT ok) AS people_failed,
  count(*) AS events
FROM public.onboarding_events
GROUP BY 1, 2;
REVOKE ALL ON public.onboarding_funnel FROM anon, authenticated;
