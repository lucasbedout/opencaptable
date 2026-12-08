-- Shareholder register, part 2: movements (ADR-0007).
--
-- register_operations  one movement of the registre des mouvements de titres: kind, effective date,
--                      posting time, legal sequence number, source id, ratio and rounding, price,
--                      evidence and approver. Numbers are gapless per company and given when the
--                      operation is posted; a correction points at the operation it corrects.
-- register_lines       the sides of an operation: account, class, signed quantity (+ credit,
--                      - debit), and for pool rights the pool and the effect on it.
--
-- register_post() posts all sides of one operation in ONE transaction, after the checks below, and
-- is the only writer. Balances are never stored: holdings on a date are the sum of the lines of
-- posted operations effective on or before it (ties in operation-number order). Posting refuses
-- any operation that would make a balance negative on ANY date, including through a backdated
-- entry. A pending exercise has lines but no number and counts nowhere until it is completed;
-- completing it posts it once (a second completion fails).
--
-- Rows are append-only. The only update allowed is pending -> posted / withdrawn on an exercise.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.register_counters (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id),
  last_operation_number integer NOT NULL DEFAULT 0 CHECK (last_operation_number >= 0)
);
COMMENT ON TABLE public.register_counters IS 'Last legal sequence number per company. Locked by every posting: postings of one company are serialized.';

CREATE TABLE public.register_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  operation_number integer CHECK (operation_number IS NULL OR operation_number > 0),
  kind text NOT NULL CHECK (kind IN ('issuance', 'transfer', 'conversion', 'split', 'exercise', 'cancellation', 'correction')),
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('pending', 'posted', 'withdrawn')),
  effective_date date NOT NULL,
  posted_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  source_id text CHECK (source_id IS NULL OR char_length(source_id) BETWEEN 1 AND 200),
  description text CHECK (description IS NULL OR char_length(description) <= 2000),
  security_class_id uuid,
  ratio_numerator bigint CHECK (ratio_numerator IS NULL OR ratio_numerator > 0),
  ratio_denominator bigint CHECK (ratio_denominator IS NULL OR ratio_denominator > 0),
  rounding text CHECK (rounding IS NULL OR rounding IN ('down', 'up', 'nearest')),
  unit_price numeric(20, 6) CHECK (unit_price IS NULL OR unit_price >= 0),
  nominal_value_after numeric(20, 6) CHECK (nominal_value_after IS NULL OR nominal_value_after >= 0),
  evidence_document_id uuid,
  corrects_operation_id uuid,
  approved_by text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL,
  changed_via text,
  change_reason text,
  source_document text,
  UNIQUE (company_id, id),
  UNIQUE (company_id, operation_number),
  CONSTRAINT register_operations_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT register_operations_evidence_fkey FOREIGN KEY (company_id, evidence_document_id) REFERENCES public.documents(company_id, id),
  CONSTRAINT register_operations_corrects_fkey FOREIGN KEY (company_id, corrects_operation_id) REFERENCES public.register_operations(company_id, id),
  CONSTRAINT register_operations_number_when_posted CHECK ((status = 'posted') = (operation_number IS NOT NULL AND posted_at IS NOT NULL)),
  CONSTRAINT register_operations_pending_only_exercise CHECK (status = 'posted' OR kind = 'exercise'),
  CONSTRAINT register_operations_ratio_pair CHECK ((ratio_numerator IS NULL) = (ratio_denominator IS NULL)),
  CONSTRAINT register_operations_correction_link CHECK ((kind = 'correction') = (corrects_operation_id IS NOT NULL))
);
CREATE UNIQUE INDEX register_operations_source_idx ON public.register_operations (company_id, source_id) WHERE source_id IS NOT NULL;
CREATE UNIQUE INDEX register_operations_one_correction_idx ON public.register_operations (company_id, corrects_operation_id) WHERE corrects_operation_id IS NOT NULL;
CREATE INDEX register_operations_date_idx ON public.register_operations (company_id, effective_date, operation_number);
COMMENT ON COLUMN public.register_operations.operation_number IS 'Legal sequence number (numero d''ordre), gapless per company, given at posting.';
COMMENT ON COLUMN public.register_operations.effective_date IS 'Date the movement takes effect (date of the decision / transfer order). Holdings on a date use it.';
COMMENT ON COLUMN public.register_operations.posted_at IS 'When the operation was entered in the register (number given).';

CREATE TABLE public.register_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  operation_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  account_id uuid NOT NULL,
  security_class_id uuid NOT NULL,
  quantity bigint NOT NULL CHECK (quantity <> 0),
  pool_id uuid,
  pool_effect text CHECK (pool_effect IS NULL OR pool_effect IN ('grant', 'return', 'forfeit', 'exercise')),
  reverses_line_id uuid,
  UNIQUE (company_id, id),
  UNIQUE (operation_id, line_no),
  CONSTRAINT register_lines_operation_fkey FOREIGN KEY (company_id, operation_id) REFERENCES public.register_operations(company_id, id),
  CONSTRAINT register_lines_account_fkey FOREIGN KEY (company_id, account_id) REFERENCES public.shareholder_accounts(company_id, id),
  CONSTRAINT register_lines_class_fkey FOREIGN KEY (company_id, security_class_id) REFERENCES public.security_classes(company_id, id),
  CONSTRAINT register_lines_pool_fkey FOREIGN KEY (company_id, pool_id) REFERENCES public.share_pools(company_id, id),
  CONSTRAINT register_lines_reverses_fkey FOREIGN KEY (company_id, reverses_line_id) REFERENCES public.register_lines(company_id, id),
  CONSTRAINT register_lines_pool_pair CHECK ((pool_id IS NULL) = (pool_effect IS NULL))
);
CREATE INDEX register_lines_account_idx ON public.register_lines (company_id, account_id, security_class_id);
CREATE INDEX register_lines_pool_idx ON public.register_lines (company_id, pool_id) WHERE pool_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Append-only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_operations_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'register operations are never deleted: post a correction';
  END IF;
  -- Only a pending exercise moves, once, to posted or withdrawn; nothing else on the row changes
  -- except what posting sets (number, posting time, effective date, approver, evidence).
  IF OLD.status <> 'pending' OR NEW.status NOT IN ('posted', 'withdrawn') THEN
    RAISE EXCEPTION 'register operation % is final: post a correction', coalesce(OLD.operation_number::text, OLD.id::text);
  END IF;
  IF (NEW.id, NEW.company_id, NEW.kind, NEW.recorded_at, NEW.source_id, NEW.security_class_id, NEW.ratio_numerator,
      NEW.ratio_denominator, NEW.rounding, NEW.unit_price, NEW.nominal_value_after, NEW.corrects_operation_id, NEW.created_by)
     IS DISTINCT FROM
     (OLD.id, OLD.company_id, OLD.kind, OLD.recorded_at, OLD.source_id, OLD.security_class_id, OLD.ratio_numerator,
      OLD.ratio_denominator, OLD.rounding, OLD.unit_price, OLD.nominal_value_after, OLD.corrects_operation_id, OLD.created_by) THEN
    RAISE EXCEPTION 'only the status, date, approver and evidence of a pending exercise can change';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER register_operations_guard BEFORE UPDATE OR DELETE ON public.register_operations
  FOR EACH ROW EXECUTE FUNCTION public.register_operations_guard();
CREATE TRIGGER register_operations_no_truncate BEFORE TRUNCATE ON public.register_operations
  FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation();
CREATE TRIGGER register_operations_audit AFTER INSERT OR UPDATE ON public.register_operations
  FOR EACH ROW EXECUTE FUNCTION public.audit_equity_change();

CREATE TRIGGER register_lines_append_only BEFORE UPDATE OR DELETE ON public.register_lines
  FOR EACH ROW EXECUTE FUNCTION public.forbid_mutation();
CREATE TRIGGER register_lines_no_truncate BEFORE TRUNCATE ON public.register_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.forbid_mutation();
CREATE TRIGGER register_counters_no_delete BEFORE DELETE ON public.register_counters
  FOR EACH ROW EXECUTE FUNCTION public.forbid_delete();

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------
-- q * num / den with the operation's rounding (down = toward zero for the absolute value).
CREATE OR REPLACE FUNCTION public.register_round(q numeric, num bigint, den bigint, mode text)
RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT (sign(q) * CASE coalesce(mode, 'down')
    WHEN 'up' THEN ceil(abs(q) * num / den)
    WHEN 'nearest' THEN round(abs(q) * num / den)
    ELSE floor(abs(q) * num / den)
  END)::bigint;
$$;

-- Fails when, for one of the given (account, class) pairs, the running balance over posted
-- operations, in effective-date then number order, goes below zero on any date.
CREATE OR REPLACE FUNCTION public.register_assert_no_negative(p_company uuid, p_pairs jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE bad record;
BEGIN
  WITH pairs AS (
    SELECT DISTINCT (p->>'account_id')::uuid AS account_id, (p->>'security_class_id')::uuid AS security_class_id
    FROM jsonb_array_elements(p_pairs) p
  ),
  per_op AS (
    SELECT l.account_id, l.security_class_id, o.effective_date, o.operation_number, sum(l.quantity) AS q
    FROM public.register_lines l
    JOIN public.register_operations o ON o.id = l.operation_id AND o.company_id = l.company_id
    JOIN pairs p ON p.account_id = l.account_id AND p.security_class_id = l.security_class_id
    WHERE l.company_id = p_company AND o.status = 'posted'
    GROUP BY 1, 2, 3, 4
  ),
  running AS (
    SELECT *, sum(q) OVER (PARTITION BY account_id, security_class_id ORDER BY effective_date, operation_number) AS balance
    FROM per_op
  )
  SELECT r.*, a.account_number, c.code INTO bad
  FROM running r
  JOIN public.shareholder_accounts a ON a.id = r.account_id
  JOIN public.security_classes c ON c.id = r.security_class_id
  WHERE r.balance < 0
  ORDER BY r.effective_date, r.operation_number
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'negative balance: account % would hold % % on % (after operation %)',
      bad.account_number, bad.balance, bad.code, bad.effective_date, bad.operation_number
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- Fails when a pool grant is not covered by the authorizations open on its date. Replays the
-- pool's posted grants and returns in order (the same rule as allocatePool in
-- lib/register/ledger.ts): an authorization is open from authorized_on through expires_on; a grant
-- draws on open ones, the one expiring first first; rights returned go back to the open
-- authorization expiring last, or lapse when none is open. p_from is kept for the callers; the
-- whole history is replayed since a backdated grant can change what later ones may draw on.
CREATE OR REPLACE FUNCTION public.register_assert_pool(p_company uuid, p_pool uuid, p_from date)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  ids uuid[]; qty numeric[]; lft numeric[]; froms date[]; tos date[];
  m record; i integer; need numeric; take numeric;
BEGIN
  SELECT coalesce(array_agg(id ORDER BY coalesce(expires_on, 'infinity'::date), authorized_on, id), '{}'),
         coalesce(array_agg(quantity ORDER BY coalesce(expires_on, 'infinity'::date), authorized_on, id), '{}'),
         coalesce(array_agg(authorized_on ORDER BY coalesce(expires_on, 'infinity'::date), authorized_on, id), '{}'),
         coalesce(array_agg(coalesce(expires_on, 'infinity'::date) ORDER BY coalesce(expires_on, 'infinity'::date), authorized_on, id), '{}')
    INTO ids, qty, froms, tos
    FROM public.pool_authorizations WHERE company_id = p_company AND pool_id = p_pool;
  lft := qty;
  FOR m IN
    SELECT o.effective_date AS d,
           coalesce(sum(abs(l.quantity)) FILTER (WHERE l.pool_effect = 'grant'), 0) AS granted,
           coalesce(sum(abs(l.quantity)) FILTER (WHERE l.pool_effect = 'return'), 0) AS returned
    FROM public.register_lines l
    JOIN public.register_operations o ON o.id = l.operation_id AND o.company_id = l.company_id
    WHERE l.company_id = p_company AND l.pool_id = p_pool AND o.status = 'posted'
      AND l.pool_effect IN ('grant', 'return')
    GROUP BY o.effective_date, o.operation_number
    ORDER BY o.effective_date, o.operation_number
  LOOP
    need := m.returned;
    FOR i IN REVERSE coalesce(array_length(ids, 1), 0) .. 1 LOOP
      EXIT WHEN need = 0;
      IF froms[i] <= m.d AND tos[i] >= m.d THEN
        take := least(need, qty[i] - lft[i]); lft[i] := lft[i] + take; need := need - take;
      END IF;
    END LOOP;
    need := m.granted;
    FOR i IN 1 .. coalesce(array_length(ids, 1), 0) LOOP
      EXIT WHEN need = 0;
      IF froms[i] <= m.d AND tos[i] >= m.d THEN
        take := least(need, lft[i]); lft[i] := lft[i] - take; need := need - take;
      END IF;
    END LOOP;
    IF need > 0 THEN
      RAISE EXCEPTION 'pool over-granted: % more than the authorizations open on % allow', need, m.d
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Posting
-- ---------------------------------------------------------------------------
-- p_op:    { kind, effective_date, source_id?, description?, security_class_id?, ratio_numerator?,
--            ratio_denominator?, rounding?, unit_price?, nominal_value_after?, evidence_document_id?,
--            corrects_operation_id?, pending?, approved_by, created_by, changed_via?, change_reason?,
--            source_document? }
-- p_lines: [{ account_id, security_class_id, quantity, pool_id? }]  (split: [], computed here;
--            correction: the replacement lines only, the reversal is computed here)
-- Returns  { id, operation_number, status, duplicate }. A known source_id returns the existing
-- operation with duplicate = true and posts nothing (safe retries).
CREATE OR REPLACE FUNCTION public.register_post(p_company uuid, p_op jsonb, p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_kind text := p_op->>'kind';
  v_date date := (p_op->>'effective_date')::date;
  v_pending boolean := coalesce((p_op->>'pending')::boolean, false);
  v_num bigint := (p_op->>'ratio_numerator')::bigint;
  v_den bigint := (p_op->>'ratio_denominator')::bigint;
  v_round text := p_op->>'rounding';
  v_class uuid := (p_op->>'security_class_id')::uuid;
  v_corrects uuid := (p_op->>'corrects_operation_id')::uuid;
  v_existing record;
  v_orig record;
  v_number integer;
  v_id uuid := gen_random_uuid();
  v_line jsonb;
  v_lines jsonb := coalesce(p_lines, '[]'::jsonb);
  v_no integer := 0;
  r record;
  v_src_class uuid;
  v_dst_class uuid;
BEGIN
  IF p_company IS NULL THEN RAISE EXCEPTION 'company required'; END IF;
  IF v_kind = 'correction' AND v_date IS NULL THEN
    -- By default a correction takes effect on the corrected operation's date: history on every date
    -- then shows the corrected state, while its own number and posting time show when it was entered.
    SELECT effective_date INTO v_date FROM public.register_operations WHERE company_id = p_company AND id = v_corrects;
  END IF;
  IF v_date IS NULL THEN RAISE EXCEPTION 'effective_date required'; END IF;
  IF coalesce(p_op->>'approved_by', '') = '' OR coalesce(p_op->>'created_by', '') = '' THEN
    RAISE EXCEPTION 'approved_by and created_by are required';
  END IF;
  IF v_pending AND v_kind <> 'exercise' THEN RAISE EXCEPTION 'only an exercise can be pending'; END IF;

  -- Serialize every posting of this company, and hold the sequence.
  INSERT INTO public.register_counters (company_id) VALUES (p_company) ON CONFLICT (company_id) DO NOTHING;
  PERFORM 1 FROM public.register_counters WHERE company_id = p_company FOR UPDATE;

  IF p_op->>'source_id' IS NOT NULL THEN
    SELECT id, operation_number, status INTO v_existing FROM public.register_operations
    WHERE company_id = p_company AND source_id = p_op->>'source_id';
    IF FOUND THEN
      RETURN jsonb_build_object('id', v_existing.id, 'operation_number', v_existing.operation_number,
                                'status', v_existing.status, 'duplicate', true);
    END IF;
  END IF;

  -- Lines generated here
  IF v_kind = 'split' THEN
    IF jsonb_array_length(v_lines) > 0 THEN RAISE EXCEPTION 'a split computes its own lines'; END IF;
    IF v_class IS NULL OR v_num IS NULL THEN RAISE EXCEPTION 'a split needs security_class_id and a ratio'; END IF;
    SELECT jsonb_agg(jsonb_build_object('account_id', b.account_id, 'security_class_id', v_class,
             'quantity', public.register_round(b.balance, v_num, v_den, v_round) - b.balance) ORDER BY a.account_number)
      INTO v_lines
    FROM (
      SELECT l.account_id, sum(l.quantity) AS balance
      FROM public.register_lines l JOIN public.register_operations o ON o.id = l.operation_id
      WHERE l.company_id = p_company AND l.security_class_id = v_class AND o.status = 'posted' AND o.effective_date <= v_date
      GROUP BY l.account_id HAVING sum(l.quantity) <> 0
    ) b JOIN public.shareholder_accounts a ON a.id = b.account_id
    WHERE public.register_round(b.balance, v_num, v_den, v_round) <> b.balance;
    v_lines := coalesce(v_lines, '[]'::jsonb);
    IF jsonb_array_length(v_lines) = 0 THEN RAISE EXCEPTION 'nothing to split: no holder of this class on %', v_date; END IF;
  ELSIF v_kind = 'correction' THEN
    SELECT * INTO v_orig FROM public.register_operations WHERE company_id = p_company AND id = v_corrects;
    IF NOT FOUND THEN RAISE EXCEPTION 'the operation to correct is not in this company'; END IF;
    IF v_orig.status <> 'posted' THEN RAISE EXCEPTION 'only a posted operation can be corrected'; END IF;
    -- Reversal of every original line (same pool, same effect), then the replacement lines.
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', l.account_id, 'security_class_id', l.security_class_id,
             'quantity', -l.quantity, 'pool_id', l.pool_id, 'pool_effect', l.pool_effect, 'reverses_line_id', l.id) ORDER BY l.line_no), '[]'::jsonb)
             || v_lines
      INTO v_lines
    FROM public.register_lines l WHERE l.company_id = p_company AND l.operation_id = v_corrects;
  END IF;

  IF jsonb_array_length(v_lines) = 0 THEN RAISE EXCEPTION 'an operation needs at least one line'; END IF;

  -- Every class must exist on the date; nothing new is credited to a retired class.
  FOR r IN
    SELECT DISTINCT c.id, c.code, c.created_on, c.retired_on, (l->>'quantity')::bigint > 0 AS credit
    FROM jsonb_array_elements(v_lines) l
    JOIN public.security_classes c ON c.company_id = p_company AND c.id = (l->>'security_class_id')::uuid
  LOOP
    IF r.created_on > v_date THEN RAISE EXCEPTION 'class % does not exist yet on %', r.code, v_date; END IF;
    IF r.credit AND r.retired_on IS NOT NULL AND r.retired_on <= v_date AND v_kind NOT IN ('correction', 'split') THEN
      RAISE EXCEPTION 'class % is retired since %', r.code, r.retired_on;
    END IF;
  END LOOP;

  -- Kind rules
  IF v_kind = 'issuance' THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE (l->>'quantity')::bigint <= 0) THEN
      RAISE EXCEPTION 'an issuance only credits';
    END IF;
  ELSIF v_kind = 'cancellation' THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE (l->>'quantity')::bigint >= 0) THEN
      RAISE EXCEPTION 'a cancellation only debits';
    END IF;
  ELSIF v_kind = 'transfer' THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_lines) l GROUP BY l->>'security_class_id'
      HAVING sum((l->>'quantity')::bigint) <> 0 OR min((l->>'quantity')::bigint) > 0 OR max((l->>'quantity')::bigint) < 0
    ) THEN
      RAISE EXCEPTION 'a transfer debits and credits the same quantity of each class';
    END IF;
  ELSIF v_kind IN ('conversion', 'exercise') THEN
    -- One source class (debits) and one target class (credits); per holder,
    -- target = round(source * ratio). An exercise uses the right's own terms by default.
    SELECT min(l->>'security_class_id') FILTER (WHERE (l->>'quantity')::bigint < 0),
           min(l->>'security_class_id') FILTER (WHERE (l->>'quantity')::bigint > 0)
      INTO v_src_class, v_dst_class
    FROM jsonb_array_elements(v_lines) l;
    IF v_src_class IS NULL OR v_dst_class IS NULL OR v_src_class = v_dst_class OR (
      SELECT count(DISTINCT l->>'security_class_id') FROM jsonb_array_elements(v_lines) l) <> 2 THEN
      RAISE EXCEPTION 'a % debits one class and credits another', v_kind;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l
               WHERE ((l->>'security_class_id')::uuid = v_src_class) <> ((l->>'quantity')::bigint < 0)) THEN
      RAISE EXCEPTION 'a % debits one class and credits another', v_kind;
    END IF;
    IF v_kind = 'exercise' THEN
      SELECT c.* INTO r FROM public.security_classes c WHERE c.company_id = p_company AND c.id = v_src_class;
      IF r.category <> 'right' OR r.underlying_class_id IS DISTINCT FROM v_dst_class THEN
        RAISE EXCEPTION 'an exercise turns a right into its underlying share class';
      END IF;
      v_num := coalesce(v_num, r.exercise_ratio_numerator);
      v_den := coalesce(v_den, r.exercise_ratio_denominator);
    END IF;
    IF v_num IS NULL THEN RAISE EXCEPTION 'a % needs its ratio', v_kind; END IF;
    IF EXISTS (
      SELECT 1 FROM (
        SELECT l->>'account_id' AS acct,
               sum(CASE WHEN (l->>'quantity')::bigint < 0 THEN -(l->>'quantity')::bigint ELSE 0 END) AS src,
               sum(CASE WHEN (l->>'quantity')::bigint > 0 THEN (l->>'quantity')::bigint ELSE 0 END) AS dst
        FROM jsonb_array_elements(v_lines) l GROUP BY 1
      ) x WHERE x.dst <> public.register_round(x.src, v_num, v_den, v_round)
    ) THEN
      RAISE EXCEPTION 'each holder must receive round(quantity x %/%) (%) of the new class', v_num, v_den, coalesce(v_round, 'down');
    END IF;
  ELSIF v_kind = 'split' THEN
    NULL; -- computed above
  ELSIF v_kind = 'correction' THEN
    NULL; -- reversal computed above; replacement lines are checked by the balance rules below
  ELSE
    RAISE EXCEPTION 'unknown kind %', v_kind;
  END IF;

  -- Number and insert
  IF NOT v_pending THEN
    UPDATE public.register_counters SET last_operation_number = last_operation_number + 1
    WHERE company_id = p_company RETURNING last_operation_number INTO v_number;
  END IF;

  INSERT INTO public.register_operations (
    id, company_id, operation_number, kind, status, effective_date, posted_at, source_id, description,
    security_class_id, ratio_numerator, ratio_denominator, rounding, unit_price, nominal_value_after,
    evidence_document_id, corrects_operation_id, approved_by, created_by, changed_via, change_reason, source_document
  ) VALUES (
    v_id, p_company, v_number, v_kind, CASE WHEN v_pending THEN 'pending' ELSE 'posted' END, v_date,
    CASE WHEN v_pending THEN NULL ELSE now() END, p_op->>'source_id', p_op->>'description',
    v_class, v_num, v_den, v_round, (p_op->>'unit_price')::numeric, (p_op->>'nominal_value_after')::numeric,
    (p_op->>'evidence_document_id')::uuid, v_corrects, p_op->>'approved_by', p_op->>'created_by',
    p_op->>'changed_via', p_op->>'change_reason', p_op->>'source_document'
  );

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    v_no := v_no + 1;
    INSERT INTO public.register_lines (company_id, operation_id, line_no, account_id, security_class_id, quantity, pool_id, pool_effect, reverses_line_id)
    VALUES (
      p_company, v_id, v_no, (v_line->>'account_id')::uuid, (v_line->>'security_class_id')::uuid, (v_line->>'quantity')::bigint,
      (v_line->>'pool_id')::uuid,
      CASE
        WHEN v_line->>'pool_id' IS NULL THEN NULL
        WHEN v_line ? 'pool_effect' THEN v_line->>'pool_effect'
        WHEN v_kind = 'issuance' THEN 'grant'
        WHEN v_kind = 'exercise' THEN 'exercise'
        WHEN v_kind = 'cancellation' THEN
          CASE WHEN (SELECT returns_lapsed FROM public.share_pools WHERE company_id = p_company AND id = (v_line->>'pool_id')::uuid)
               THEN 'return' ELSE 'forfeit' END
        ELSE NULL
      END,
      (v_line->>'reverses_line_id')::uuid
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM public.register_lines l WHERE l.operation_id = v_id AND l.pool_id IS NOT NULL AND l.pool_effect IS NULL) THEN
    RAISE EXCEPTION 'a pool can only be named on an issuance, an exercise, a cancellation or a correction';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.register_lines l JOIN public.share_pools p ON p.company_id = l.company_id AND p.id = l.pool_id
    WHERE l.operation_id = v_id AND p.security_class_id <> l.security_class_id
  ) THEN
    RAISE EXCEPTION 'a pool line must be in the pool''s own class';
  END IF;

  IF NOT v_pending THEN
    PERFORM public.register_assert_no_negative(p_company, (
      SELECT jsonb_agg(jsonb_build_object('account_id', account_id, 'security_class_id', security_class_id))
      FROM public.register_lines WHERE operation_id = v_id));
    FOR r IN SELECT DISTINCT pool_id FROM public.register_lines WHERE operation_id = v_id AND pool_id IS NOT NULL LOOP
      PERFORM public.register_assert_pool(p_company, r.pool_id, v_date);
    END LOOP;
  END IF;

  RETURN jsonb_build_object('id', v_id, 'operation_number', v_number,
                            'status', CASE WHEN v_pending THEN 'pending' ELSE 'posted' END, 'duplicate', false);
END;
$$;

-- Complete a pending exercise: posts it once, with its number. A second call fails.
CREATE OR REPLACE FUNCTION public.register_complete_exercise(p_company uuid, p_operation uuid, p_approved_by text,
  p_effective_date date DEFAULT NULL, p_evidence_document_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_op record; v_number integer; r record;
BEGIN
  IF coalesce(p_approved_by, '') = '' THEN RAISE EXCEPTION 'approved_by required'; END IF;
  INSERT INTO public.register_counters (company_id) VALUES (p_company) ON CONFLICT (company_id) DO NOTHING;
  PERFORM 1 FROM public.register_counters WHERE company_id = p_company FOR UPDATE;
  SELECT * INTO v_op FROM public.register_operations WHERE company_id = p_company AND id = p_operation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'exercise not found in this company' USING ERRCODE = 'no_data_found'; END IF;
  IF v_op.status <> 'pending' THEN
    RAISE EXCEPTION 'this exercise is already % (operation %)', v_op.status, v_op.operation_number USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.register_counters SET last_operation_number = last_operation_number + 1
  WHERE company_id = p_company RETURNING last_operation_number INTO v_number;
  UPDATE public.register_operations SET
    status = 'posted', operation_number = v_number, posted_at = now(),
    effective_date = coalesce(p_effective_date, effective_date),
    approved_by = p_approved_by, approved_at = now(),
    evidence_document_id = coalesce(p_evidence_document_id, evidence_document_id)
  WHERE id = p_operation;
  PERFORM public.register_assert_no_negative(p_company, (
    SELECT jsonb_agg(jsonb_build_object('account_id', account_id, 'security_class_id', security_class_id))
    FROM public.register_lines WHERE operation_id = p_operation));
  FOR r IN SELECT DISTINCT pool_id FROM public.register_lines WHERE operation_id = p_operation AND pool_id IS NOT NULL LOOP
    PERFORM public.register_assert_pool(p_company, r.pool_id, coalesce(p_effective_date, v_op.effective_date));
  END LOOP;
  RETURN jsonb_build_object('id', p_operation, 'operation_number', v_number, 'status', 'posted');
END;
$$;

CREATE OR REPLACE FUNCTION public.register_withdraw_exercise(p_company uuid, p_operation uuid, p_approved_by text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM public.register_operations WHERE company_id = p_company AND id = p_operation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'exercise not found in this company' USING ERRCODE = 'no_data_found'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'this exercise is already %', v_status USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.register_operations SET status = 'withdrawn', approved_by = p_approved_by, approved_at = now() WHERE id = p_operation;
  RETURN jsonb_build_object('id', p_operation, 'status', 'withdrawn');
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Access
-- ---------------------------------------------------------------------------
-- A holder reads the lines on their own account(s) and the operations those lines belong to.
CREATE OR REPLACE FUNCTION public.owns_register_account(account uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.shareholder_accounts a
    WHERE a.id = account AND a.user_id = auth.uid() AND public.is_member(a.company_id)
  );
$$;
CREATE OR REPLACE FUNCTION public.can_read_register_operation(op uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.register_operations o
    WHERE o.id = op AND (
      public.is_company_admin(o.company_id)
      OR EXISTS (SELECT 1 FROM public.register_lines l WHERE l.operation_id = o.id AND public.owns_register_account(l.account_id))
    )
  );
$$;

ALTER TABLE public.register_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.register_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and parties read register operations" ON public.register_operations
  FOR SELECT TO authenticated USING (public.can_read_register_operation(id));
CREATE POLICY "Admins read register lines, holders their own" ON public.register_lines
  FOR SELECT TO authenticated USING (public.is_company_admin(company_id) OR public.owns_register_account(account_id));
-- register_counters: no policy. Service role only.

REVOKE ALL ON public.register_counters, public.register_operations, public.register_lines FROM anon, authenticated;
GRANT SELECT ON public.register_operations, public.register_lines TO authenticated;
GRANT ALL ON public.register_counters, public.register_operations, public.register_lines TO service_role;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['owns_register_account(uuid)', 'can_read_register_operation(uuid)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'register_post(uuid, jsonb, jsonb)', 'register_complete_exercise(uuid, uuid, text, date, uuid)',
    'register_withdraw_exercise(uuid, uuid, text)', 'register_assert_no_negative(uuid, jsonb)',
    'register_assert_pool(uuid, uuid, date)', 'register_round(numeric, bigint, bigint, text)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
