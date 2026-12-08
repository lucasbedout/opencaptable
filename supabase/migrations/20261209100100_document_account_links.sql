-- A document can be linked to a shareholder account (ADR-0007 register), as it already can be to a
-- grant, a member or a company fact. Used by the admin "Documents by person" page and by the agent
-- tool link_document (account_number).
--
-- Access: an account link is admin-only. can_read_document is NOT extended: a holder whose login is
-- attached to the account does not read a document through this link, and holders never see the
-- link rows themselves (policy below). Admins read everything in their company, as before.
--
-- Conventions kept: composite foreign key with company_id (no link to another company's account),
-- exactly one target per link, company_id immutable, never deleted, every insert and update written
-- to equity_audit_log by the existing triggers.

ALTER TABLE public.document_links ADD COLUMN IF NOT EXISTS shareholder_account_id uuid;

ALTER TABLE public.document_links DROP CONSTRAINT IF EXISTS document_links_account_fkey;
ALTER TABLE public.document_links ADD CONSTRAINT document_links_account_fkey
  FOREIGN KEY (company_id, shareholder_account_id) REFERENCES public.shareholder_accounts(company_id, id);

ALTER TABLE public.document_links DROP CONSTRAINT IF EXISTS document_links_one_target;
ALTER TABLE public.document_links ADD CONSTRAINT document_links_one_target
  CHECK (num_nonnulls(allocation_id, profile_id, company_fact_id, shareholder_account_id) = 1);

DROP INDEX IF EXISTS public.document_links_active_unique;
CREATE UNIQUE INDEX document_links_active_unique
  ON public.document_links (document_id, coalesce(allocation_id, profile_id, company_fact_id, shareholder_account_id))
  WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS document_links_account_idx
  ON public.document_links (company_id, shareholder_account_id) WHERE shareholder_account_id IS NOT NULL;

-- A link only ever changes to record its removal, once. Its document, target and company never
-- change (a new link is made instead), so the audit log of a link reads as created, then removed.
CREATE OR REPLACE FUNCTION public.document_links_only_remove()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.removed_at IS NOT NULL
     OR (to_jsonb(NEW) - 'removed_at' - 'removed_by') IS DISTINCT FROM (to_jsonb(OLD) - 'removed_at' - 'removed_by') THEN
    RAISE EXCEPTION 'document links are immutable: remove the link and create a new one';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS document_links_only_remove ON public.document_links;
CREATE TRIGGER document_links_only_remove BEFORE UPDATE ON public.document_links
  FOR EACH ROW EXECUTE FUNCTION public.document_links_only_remove();

-- Holders read the links of documents they can read, except account links (admins only).
DROP POLICY IF EXISTS "Admins and linked holders read links" ON public.document_links;
CREATE POLICY "Admins and linked holders read links" ON public.document_links
  FOR SELECT TO authenticated
  USING (
    removed_at IS NULL
    AND public.can_read_document(document_id)
    AND (shareholder_account_id IS NULL OR public.is_company_admin(company_id))
  );
