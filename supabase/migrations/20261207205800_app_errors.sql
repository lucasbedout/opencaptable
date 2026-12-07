-- Error monitoring without a third-party service: server and browser errors land here (service role
-- only), grouped by fingerprint; the first occurrence of a new fingerprint triggers an alert
-- (lib/monitoring.server.ts). Messages are scrubbed of emails, tokens and ids before they are stored.
-- Idempotent.
CREATE TABLE IF NOT EXISTS public.app_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK (source IN ('server', 'client')),
  fingerprint text NOT NULL,
  message text NOT NULL,
  path text,
  digest text,
  route_type text,
  stack text,
  user_agent text,
  release text,
  alerted boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS app_errors_fingerprint_created ON public.app_errors (fingerprint, created_at DESC);
CREATE INDEX IF NOT EXISTS app_errors_created ON public.app_errors (created_at DESC);
ALTER TABLE public.app_errors ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server code) reads or writes.
REVOKE ALL ON public.app_errors FROM anon, authenticated;
