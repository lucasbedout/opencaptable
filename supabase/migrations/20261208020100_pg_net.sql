-- The direct-access alert (20261208020000) posts through pg_net. Supabase projects do not always have
-- it installed; without it the alert is only logged (the login trigger never fails). Idempotent.
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
