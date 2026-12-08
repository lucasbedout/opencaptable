-- Alert on direct database access (Jeremy's rule: the operator never reads cap tables, and every
-- direct look at the production database is logged and announced).
--
-- The app never logs in as `postgres`: it goes through PostgREST (`authenticator`) and Supabase
-- services use their own roles. A login as `postgres` is a person or a tool: the Supabase dashboard
-- SQL editor, the Management API, the CLI, psql with the database password.
-- On such a login this trigger writes a row in private.db_access_log and asks the app (pg_net,
-- asynchronous) to email the founder. Superusers (Supabase's own platform role) do not fire event
-- triggers.
--
-- Safety: a failing login trigger would refuse every login. Everything is wrapped in an EXCEPTION
-- block, returns at once for any other role, and never raises. Idempotent.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.db_access_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  role text NOT NULL,
  application text,
  client_addr inet
);
REVOKE ALL ON private.db_access_log FROM PUBLIC, anon, authenticated;

-- alert_url and alert_secret are set by the operator after deploy (they only let someone trigger an
-- alert email, nothing else).
CREATE TABLE IF NOT EXISTS private.ops_config (key text PRIMARY KEY, value text NOT NULL);
REVOKE ALL ON private.ops_config FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.on_login() RETURNS event_trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  who text := session_user;
  app text;
  url text;
  secret text;
BEGIN
  IF who IS DISTINCT FROM 'postgres' THEN
    RETURN;
  END IF;
  BEGIN
    app := left(coalesce(current_setting('application_name', true), ''), 200);
    INSERT INTO private.db_access_log (role, application, client_addr) VALUES (who, app, inet_client_addr());
    SELECT value INTO url FROM private.ops_config WHERE key = 'alert_url';
    SELECT value INTO secret FROM private.ops_config WHERE key = 'alert_secret';
    IF url IS NOT NULL AND secret IS NOT NULL THEN
      PERFORM net.http_post(
        url := url,
        body := jsonb_build_object('role', who, 'application', app, 'at', now()),
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
        timeout_milliseconds := 5000
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Never block a login because of the alert.
    NULL;
  END;
END;
$$;
REVOKE ALL ON FUNCTION private.on_login() FROM PUBLIC, anon, authenticated;

DROP EVENT TRIGGER IF EXISTS db_access_alert;
CREATE EVENT TRIGGER db_access_alert ON login EXECUTE FUNCTION private.on_login();
