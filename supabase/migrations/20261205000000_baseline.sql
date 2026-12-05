-- Baseline schema for the equity dashboard (schema only, no data).
--
-- Replaces the 2026-02 to 2026-12 migration history, which mixed schema changes with seed data.
-- Generated from the production schema on 2026-12-05 with `supabase db dump --schema public`,
-- keeping only this app's tables (profiles, allocations, company_facts, equity_audit_log,
-- agent_tokens). Tables of other apps sharing the same project are not part of this repo.
--
-- Production already has all of this: there, this version is marked applied with
-- `supabase migration repair --status applied 20261205000000` instead of being run.

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

CREATE SCHEMA IF NOT EXISTS "public";

ALTER SCHEMA "public" OWNER TO "pg_database_owner";

COMMENT ON SCHEMA "public" IS 'standard public schema';

CREATE OR REPLACE FUNCTION "public"."audit_equity_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  new_j jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  old_j jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  row_j jsonb := coalesce(new_j, old_j);
  db_role text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
    session_user
  );
  actor text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    actor := coalesce(new_j->>'updated_by', new_j->>'created_by');
  ELSIF TG_OP = 'UPDATE'
    AND ((new_j->>'updated_by') IS DISTINCT FROM (old_j->>'updated_by')
      OR (new_j->>'change_reason') IS DISTINCT FROM (old_j->>'change_reason')) THEN
    actor := new_j->>'updated_by';
  END IF;

INSERT INTO public.equity_audit_log (actor, action, entity, entity_id, before, after, source_document, reason)
  VALUES (
    coalesce(actor, 'unattributed:' || db_role),
    TG_OP,
    TG_TABLE_NAME,
    row_j->>'id',
    old_j,
    new_j,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE row_j->>'source_document' END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE coalesce(row_j->>'change_reason', row_j->>'note') END
  );
  RETURN coalesce(NEW, OLD);
END;
$$;

ALTER FUNCTION "public"."audit_equity_change"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."forbid_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% blocked)', TG_TABLE_NAME, TG_OP;
END;
$$;

ALTER FUNCTION "public"."forbid_mutation"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."handle_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
  begin
    new.updated_at = now();
    return new;
  end;
  $$;

ALTER FUNCTION "public"."handle_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  );
$$;

ALTER FUNCTION "public"."is_admin"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";

CREATE TABLE IF NOT EXISTS "public"."agent_tokens" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "token_hash" "text" NOT NULL,
    "scopes" "text"[] DEFAULT '{read}'::"text"[] NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_used_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    CONSTRAINT "agent_tokens_scopes_check" CHECK (("scopes" <@ ARRAY['read'::"text", 'write'::"text"]))
);

ALTER TABLE "public"."agent_tokens" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."allocations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "grant_date" "date" NOT NULL,
    "shares" integer NOT NULL,
    "equity_type" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "strike_price" numeric(10,2) NOT NULL,
    "status" "text" DEFAULT 'promised'::"text" NOT NULL,
    "grant_reference" "text",
    "vesting_start_date" "date",
    "signature_date" "date",
    "cliff_months" integer,
    "vesting_months" integer,
    "vesting_yearly_pct" numeric[],
    "subscription_price" numeric(10,2),
    "termination_date" "date",
    "cancelled_at" "date",
    "source_document" "text",
    "change_reason" "text",
    "verified_at" timestamp with time zone,
    "updated_by" "text",
    "exercised_shares" integer DEFAULT 0 NOT NULL,
    "exercise_date" "date",
    "exercise_price" numeric(12,4),
    "lapsed_shares" integer DEFAULT 0 NOT NULL,
    "lapsed_date" "date",
    CONSTRAINT "allocations_cliff_months_check" CHECK ((("cliff_months" IS NULL) OR ("cliff_months" >= 0))),
    CONSTRAINT "allocations_equity_type_check" CHECK (("equity_type" = ANY (ARRAY['BSPCE'::"text", 'BSA'::"text", 'SO'::"text"]))),
    CONSTRAINT "allocations_exercise_check" CHECK ((("exercised_shares" >= 0) AND ("lapsed_shares" >= 0) AND (("exercised_shares" + "lapsed_shares") <= "shares") AND (("exercised_shares" = 0) OR ("exercise_date" IS NOT NULL)) AND (("lapsed_shares" = 0) OR ("lapsed_date" IS NOT NULL)) AND (("exercise_price" IS NULL) OR ("exercise_price" >= (0)::numeric)))),
    CONSTRAINT "allocations_shares_check" CHECK (("shares" > 0)),
    CONSTRAINT "allocations_status_check" CHECK (("status" = ANY (ARRAY['signed'::"text", 'promised'::"text"]))),
    CONSTRAINT "allocations_subscription_price_check" CHECK ((("subscription_price" IS NULL) OR ("subscription_price" >= (0)::numeric))),
    CONSTRAINT "allocations_vesting_months_check" CHECK ((("vesting_months" IS NULL) OR ("vesting_months" > 0)))
);

ALTER TABLE "public"."allocations" OWNER TO "postgres";

COMMENT ON COLUMN "public"."allocations"."grant_date" IS 'Board / grant date. Rows imported before verification may hold the vesting reference date instead (verified_at IS NULL).';

COMMENT ON COLUMN "public"."allocations"."vesting_start_date" IS 'Date vesting is counted from. NULL => grant_date.';

COMMENT ON COLUMN "public"."allocations"."cliff_months" IS 'NULL => company_facts.default_vesting.';

COMMENT ON COLUMN "public"."allocations"."vesting_yearly_pct" IS 'Per-year vesting %, e.g. {10,20,30,40}. NULL => company default.';

COMMENT ON COLUMN "public"."allocations"."cancelled_at" IS 'Soft cancellation. Cancelled grants are excluded from every total.';

COMMENT ON COLUMN "public"."allocations"."verified_at" IS 'Set when the row was confirmed against a signed document. NULL => legacy/unverified.';

CREATE TABLE IF NOT EXISTS "public"."company_facts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "key" "text" NOT NULL,
    "value" "jsonb" NOT NULL,
    "effective_date" "date" NOT NULL,
    "source_document" "text",
    "note" "text",
    "created_by" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "company_facts_key_check" CHECK (("key" = ANY (ARRAY['share_price'::"text", 'fmv_per_share'::"text", 'valuation'::"text", 'fully_diluted_shares'::"text", 'esop_pool_shares'::"text", 'default_vesting'::"text", 'strike_tiers'::"text", 'funding_rounds'::"text", 'projection_scenarios'::"text"])))
);

ALTER TABLE "public"."company_facts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."equity_audit_log" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "actor" "text" NOT NULL,
    "action" "text" NOT NULL,
    "entity" "text" NOT NULL,
    "entity_id" "text",
    "before" "jsonb",
    "after" "jsonb",
    "source_document" "text",
    "reason" "text"
);

ALTER TABLE "public"."equity_audit_log" OWNER TO "postgres";

CREATE SEQUENCE IF NOT EXISTS "public"."equity_audit_log_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE "public"."equity_audit_log_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."equity_audit_log_id_seq" OWNED BY "public"."equity_audit_log"."id";

CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "full_name" "text",
    "avatar_url" "text",
    "role" "text" DEFAULT 'user'::"text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "updated_by" "text",
    "change_reason" "text",
    "source_document" "text",
    CONSTRAINT "profiles_role_check" CHECK (("role" = ANY (ARRAY['user'::"text", 'admin'::"text"])))
);

ALTER TABLE "public"."profiles" OWNER TO "postgres";

ALTER TABLE ONLY "public"."equity_audit_log" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."equity_audit_log_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."agent_tokens"
    ADD CONSTRAINT "agent_tokens_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."agent_tokens"
    ADD CONSTRAINT "agent_tokens_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_tokens"
    ADD CONSTRAINT "agent_tokens_token_hash_key" UNIQUE ("token_hash");

ALTER TABLE ONLY "public"."allocations"
    ADD CONSTRAINT "allocations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."company_facts"
    ADD CONSTRAINT "company_facts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."equity_audit_log"
    ADD CONSTRAINT "equity_audit_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_email_key" UNIQUE ("email");

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");

CREATE INDEX "allocations_grant_date_idx" ON "public"."allocations" USING "btree" ("grant_date");

CREATE INDEX "allocations_user_active_idx" ON "public"."allocations" USING "btree" ("user_id") WHERE ("cancelled_at" IS NULL);

CREATE INDEX "allocations_user_id_idx" ON "public"."allocations" USING "btree" ("user_id");

CREATE INDEX "company_facts_key_effective_idx" ON "public"."company_facts" USING "btree" ("key", "effective_date" DESC, "created_at" DESC);

CREATE INDEX "equity_audit_log_entity_idx" ON "public"."equity_audit_log" USING "btree" ("entity", "entity_id", "created_at" DESC);

CREATE OR REPLACE TRIGGER "allocations_audit" AFTER INSERT OR DELETE OR UPDATE ON "public"."allocations" FOR EACH ROW EXECUTE FUNCTION "public"."audit_equity_change"();

CREATE OR REPLACE TRIGGER "allocations_updated_at" BEFORE UPDATE ON "public"."allocations" FOR EACH ROW EXECUTE FUNCTION "public"."handle_updated_at"();

CREATE OR REPLACE TRIGGER "company_facts_append_only" BEFORE DELETE OR UPDATE ON "public"."company_facts" FOR EACH ROW EXECUTE FUNCTION "public"."forbid_mutation"();

CREATE OR REPLACE TRIGGER "company_facts_audit" AFTER INSERT ON "public"."company_facts" FOR EACH ROW EXECUTE FUNCTION "public"."audit_equity_change"();

CREATE OR REPLACE TRIGGER "company_facts_no_truncate" BEFORE TRUNCATE ON "public"."company_facts" FOR EACH STATEMENT EXECUTE FUNCTION "public"."forbid_mutation"();

CREATE OR REPLACE TRIGGER "equity_audit_log_append_only" BEFORE DELETE OR UPDATE ON "public"."equity_audit_log" FOR EACH ROW EXECUTE FUNCTION "public"."forbid_mutation"();

CREATE OR REPLACE TRIGGER "equity_audit_log_no_truncate" BEFORE TRUNCATE ON "public"."equity_audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "public"."forbid_mutation"();

CREATE OR REPLACE TRIGGER "profiles_audit" AFTER INSERT OR UPDATE OF "email", "full_name", "role" ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."audit_equity_change"();

CREATE OR REPLACE TRIGGER "profiles_updated_at" BEFORE UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."handle_updated_at"();

ALTER TABLE ONLY "public"."allocations"
    ADD CONSTRAINT "allocations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

CREATE POLICY "Admins can read audit log" ON "public"."equity_audit_log" FOR SELECT USING ("public"."is_admin"());

CREATE POLICY "Authenticated can read company facts" ON "public"."company_facts" FOR SELECT TO "authenticated" USING (true);

CREATE POLICY "Only admins can delete allocations" ON "public"."allocations" FOR DELETE USING ("public"."is_admin"());

CREATE POLICY "Only admins can insert allocations" ON "public"."allocations" FOR INSERT WITH CHECK ("public"."is_admin"());

CREATE POLICY "Only admins can update allocations" ON "public"."allocations" FOR UPDATE USING ("public"."is_admin"());

CREATE POLICY "Users can insert own non-admin profile" ON "public"."profiles" FOR INSERT WITH CHECK ((("auth"."uid"() = "id") AND ("role" = 'user'::"text")));

CREATE POLICY "Users can update own profile (not role)" ON "public"."profiles" FOR UPDATE USING (("auth"."uid"() = "id")) WITH CHECK ((("auth"."uid"() = "id") AND ("role" = ( SELECT "p"."role"
   FROM "public"."profiles" "p"
  WHERE ("p"."id" = "auth"."uid"())))));

CREATE POLICY "Users view own or admin views all" ON "public"."allocations" FOR SELECT USING ((("auth"."uid"() = "user_id") OR "public"."is_admin"()));

CREATE POLICY "Users view own or admin views all" ON "public"."profiles" FOR SELECT USING ((("auth"."uid"() = "id") OR "public"."is_admin"()));

ALTER TABLE "public"."agent_tokens" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."allocations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."company_facts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."equity_audit_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";

GRANT ALL ON FUNCTION "public"."audit_equity_change"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_equity_change"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_equity_change"() TO "service_role";

GRANT ALL ON FUNCTION "public"."forbid_mutation"() TO "anon";
GRANT ALL ON FUNCTION "public"."forbid_mutation"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."forbid_mutation"() TO "service_role";

GRANT ALL ON FUNCTION "public"."handle_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."is_admin"() TO "anon";
GRANT ALL ON FUNCTION "public"."is_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_admin"() TO "service_role";

GRANT ALL ON TABLE "public"."agent_tokens" TO "service_role";

GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."allocations" TO "authenticated";
GRANT ALL ON TABLE "public"."allocations" TO "service_role";

GRANT SELECT,MAINTAIN ON TABLE "public"."company_facts" TO "authenticated";
GRANT ALL ON TABLE "public"."company_facts" TO "service_role";

GRANT SELECT,MAINTAIN ON TABLE "public"."equity_audit_log" TO "authenticated";
GRANT ALL ON TABLE "public"."equity_audit_log" TO "service_role";

GRANT ALL ON SEQUENCE "public"."equity_audit_log_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."equity_audit_log_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."equity_audit_log_id_seq" TO "service_role";

GRANT SELECT,MAINTAIN ON TABLE "public"."profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."profiles" TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";
