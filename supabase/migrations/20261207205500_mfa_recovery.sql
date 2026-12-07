-- Authenticator (TOTP) recovery.
--
-- * mfa_recovery_codes: single-use recovery codes, one set per login. Only an HMAC of each code is
--   stored (keyed with a server secret, see lib/mfa-recovery.ts), never the code. A login's codes
--   are its own: they are not company data, so the table has no company_id.
-- * Service role only: RLS on with no policy, and no table privilege for anon / authenticated.
--   The server routes (/api/mfa/*) read and write it for the signed-in user only.
-- * mfa_replace_recovery_codes: swap a login's whole set atomically (old codes stop working).
-- * mfa_revoke_sessions: sign a login out everywhere (optionally keeping one session), used after
--   an authenticator reset. Supabase's admin signOut needs the user's own JWT, which an owner
--   resetting someone else does not have.
-- Idempotent: safe to run twice.

CREATE TABLE IF NOT EXISTS public.mfa_recovery_codes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  CONSTRAINT mfa_recovery_codes_hash_shape CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT mfa_recovery_codes_user_hash_key UNIQUE (user_id, code_hash)
);
COMMENT ON TABLE public.mfa_recovery_codes IS 'Single-use authenticator recovery codes. HMAC-SHA256 only, never the code. Service role only.';
CREATE INDEX IF NOT EXISTS mfa_recovery_codes_user_idx ON public.mfa_recovery_codes (user_id) WHERE used_at IS NULL;

ALTER TABLE public.mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
-- No policy on purpose: user sessions never read or write this table.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mfa_recovery_codes'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.mfa_recovery_codes', r.policyname);
  END LOOP;
END $$;
REVOKE ALL ON public.mfa_recovery_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.mfa_recovery_codes TO service_role;

-- Replace a login's codes in one transaction: every older code (used or not) is gone.
CREATE OR REPLACE FUNCTION public.mfa_replace_recovery_codes(p_user uuid, p_hashes text[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF p_user IS NULL THEN RAISE EXCEPTION 'user required'; END IF;
  DELETE FROM public.mfa_recovery_codes WHERE user_id = p_user;
  IF p_hashes IS NULL OR cardinality(p_hashes) = 0 THEN RETURN 0; END IF;
  INSERT INTO public.mfa_recovery_codes (user_id, code_hash)
  SELECT p_user, h FROM unnest(p_hashes) AS h;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- Sign a login out of every session except p_keep (null = all). Refresh tokens go with their
-- session (ON DELETE CASCADE), and getUser() refuses an access token whose session is gone.
CREATE OR REPLACE FUNCTION public.mfa_revoke_sessions(p_user uuid, p_keep uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE n integer;
BEGIN
  IF p_user IS NULL THEN RAISE EXCEPTION 'user required'; END IF;
  DELETE FROM auth.sessions WHERE user_id = p_user AND (p_keep IS NULL OR id <> p_keep);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['mfa_replace_recovery_codes(uuid, text[])', 'mfa_revoke_sessions(uuid, uuid)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
