-- Pay first, buy second. A plan can be given an auto-buy rule. When such a plan is out of stock the buyer still gets a
-- QR code; only after the exact amount arrives in time does the Backend buy one key from the configured supplier, wait
-- for it to be imported and approved (054, 055), and turn the waiting request into an ordinary paid SePay order, which
-- the existing fulfillment delivers. Anything that goes wrong leaves the transfer in the existing review queue, where
-- an Admin decides about the refund. Nothing here refunds money.

CREATE TABLE public.sepay_autobuy_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions,
  enabled boolean NOT NULL,
  offer_id uuid NOT NULL REFERENCES public.procurement_offers,
  account_id uuid NOT NULL REFERENCES public.procurement_accounts,
  max_cost_minor bigint NOT NULL CHECK (max_cost_minor BETWEEN 1 AND 9007199254740991),
  daily_limit integer NOT NULL CHECK (daily_limit BETWEEN 1 AND 100000),
  max_open integer NOT NULL CHECK (max_open BETWEEN 1 AND 1000),
  set_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX sepay_autobuy_rules_latest ON public.sepay_autobuy_rules(plan_version_id,seq DESC);

CREATE TABLE public.sepay_autobuy_orders (
  reference text PRIMARY KEY REFERENCES public.sepay_source_requests,
  rule_id uuid NOT NULL REFERENCES public.sepay_autobuy_rules,
  account text NOT NULL CHECK (account ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  bank_code text NOT NULL CHECK (length(bank_code) BETWEEN 1 AND 32),
  bank_name text NOT NULL CHECK (length(bank_name) BETWEEN 1 AND 128),
  account_name text NOT NULL CHECK (length(account_name) BETWEEN 1 AND 128),
  sub_account text CHECK (length(sub_account) BETWEEN 1 AND 128),
  gateway_url text NOT NULL CHECK (length(gateway_url) BETWEEN 1 AND 2048),
  opened_at timestamptz NOT NULL,
  deadline timestamptz NOT NULL CHECK (deadline>opened_at AND deadline<=opened_at+interval '1 hour'),
  state text NOT NULL DEFAULT 'awaiting_payment'
    CHECK (state IN ('awaiting_payment','paid','quoting','buying','done','failed')),
  reason text CHECK (reason ~ '^[A-Z][A-Z0-9_]{1,79}$'),
  transaction_id text,
  paid_at timestamptz,
  quote_request uuid REFERENCES public.procurement_connector_tests,
  job_id uuid UNIQUE REFERENCES public.procurement_jobs,
  next_check_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (account,transaction_id) REFERENCES public.sepay_transfers,
  CHECK (state NOT IN ('paid','quoting','buying','done') OR (transaction_id IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE INDEX sepay_autobuy_work ON public.sepay_autobuy_orders(next_check_at)
  WHERE state IN ('paid','quoting','buying');

-- A key bought for a waiting buyer is theirs, from its import until it has been delivered or the Admin has decided
-- to refund. Ordinary checkout does not offer it, and no other order (retry, grant, checkout) may reserve it.
CREATE FUNCTION public.sepay_autobuy_holder(source_key uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.reference FROM public.procurement_job_sources l JOIN public.sepay_autobuy_orders b ON b.job_id=l.job_id
  WHERE l.source_id=source_key AND (b.state='buying' OR (b.state='done' AND EXISTS (
    SELECT 1 FROM public.sepay_orders s WHERE s.reference=b.reference AND s.status IN ('paid','review'))))
  LIMIT 1;
$$;

CREATE FUNCTION public.sepay_autobuy_holds(source_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.sepay_autobuy_holder(source_key) IS NOT NULL;
$$;

CREATE FUNCTION public.sepay_autobuy_guard_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE holder text:=public.sepay_autobuy_holder(NEW.source_id);
BEGIN
  IF holder IS NOT NULL AND NEW.operation_key NOT LIKE 'sepay:'||holder||':%' THEN
    RAISE EXCEPTION 'Source is held for a paid auto-buy order' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sepay_autobuy_guard_reservation BEFORE INSERT ON public.commerce_orders
  FOR EACH ROW EXECUTE FUNCTION public.sepay_autobuy_guard_reservation();

-- 1: the worker asks this before it prepares and again before it sends a purchase. A purchase made for a buyer may
-- only go out while that buyer is still waiting for it.
CREATE OR REPLACE FUNCTION public.procurement_job_binding_block(j public.procurement_jobs) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.procurement_account_bindings;
BEGIN
  IF EXISTS (SELECT 1 FROM public.sepay_autobuy_orders o WHERE o.job_id=j.id AND NOT (o.state='buying'
      AND clock_timestamp()<o.paid_at+interval '25 minutes'
      AND EXISTS (SELECT 1 FROM public.sepay_transfer_dispositions d WHERE (d.account,d.transaction_id)=(o.account,o.transaction_id)
        AND d.status='review' AND d.reference IS NULL AND d.conflict_digest IS NULL))) THEN
    RETURN 'AUTO_BUY_WITHDRAWN';
  END IF;
  IF j.connector_binding_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT b FROM public.procurement_account_bindings WHERE id=j.connector_binding_id;
  IF b.revoked_at IS NOT NULL THEN RETURN 'CONNECTOR_BINDING_REVOKED'; END IF;
  IF b.scope<>'CREATE' THEN RETURN 'CONNECTOR_BINDING_READ_ONLY'; END IF;
  IF NOT public.procurement_connector_approved(j.connector_revision_id,b.environment,'CREATE') THEN RETURN 'CONNECTOR_NOT_APPROVED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.procurement_connector_revisions r WHERE r.id=j.connector_revision_id
      AND public.procurement_denomination_matches(j.wallet_id,r)) THEN
    RETURN 'CONNECTOR_DENOMINATION_MISMATCH';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.sepay_source(version_key uuid, approved text[], checked timestamptz, deadline timestamptz,
  reserved public.commerce_orders DEFAULT NULL, source_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH evaluated AS MATERIALIZED (
    SELECT s.id,r.credential_revision_id, public.commerce_compatibility_base(s.id,version_key,approved,
      checked,0,deadline,reserved.safety_margin_seconds) AS verdict
    FROM public.plan_versions v
    JOIN public.source_capability_profiles cp ON cp.product_id=v.product_id
    JOIN public.source_readiness r ON r.current_profile_id=cp.id
    JOIN public.sources s ON s.id=r.source_id
    JOIN public.source_identity_bindings b ON b.source_id=s.id
    WHERE v.id=version_key AND s.status='ACTIVE' AND (source_key IS NULL OR s.id=source_key)
      AND (source_key IS NOT NULL OR reserved.id IS NOT NULL OR NOT public.sepay_autobuy_holds(s.id))
      AND (reserved.id IS NULL OR (s.id,cp.id,r.credential_revision_id,b.allowance_id)=
        (reserved.source_id,reserved.profile_id,reserved.credential_revision_id,reserved.allowance_id))
      AND NOT EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=b.allowance_id
        AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED') AND o.id IS DISTINCT FROM reserved.id)
  )
  SELECT candidate.verdict||jsonb_build_object('credentialRevisionId',candidate.credential_revision_id)
  FROM evaluated candidate
  JOIN public.source_identity_bindings b ON b.source_id=candidate.id
  JOIN public.source_provider_policies policy ON (policy.provider,policy.realm)=(b.provider,b.realm)
  JOIN public.source_profile_reviews review ON review.profile_id=(candidate.verdict->>'profileId')::uuid AND review.verdict='APPROVED'
  JOIN public.plan_versions v ON v.id=version_key
  WHERE (candidate.verdict->>'preliminaryPublicInventoryEligible')::boolean AND NOT policy.synthetic
    AND NOT public.source_recheck_blocked(candidate.id)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(ARRAY['IDENTITY','INDEPENDENCE','PRODUCT_TIER','AGENT_CAPABILITY','ALLOWANCE_RESET',
        'SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION',CASE WHEN v.model_access_policy='INHERIT_SOURCE'
          THEN 'RESPONSES_PROTOCOL' ELSE 'MODEL_MAPPINGS' END]) AS required(kind)
      WHERE NOT EXISTS (SELECT 1 FROM public.source_profile_evidence e
        WHERE e.profile_id=review.profile_id AND e.kind=required.kind AND e.method='OWNER_REVIEW'
          AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,review.verified_at,checked,policy.max_evidence_age_seconds)
          AND e.valid_until>(candidate.verdict->>'requiredValidUntil')::timestamptz))
  ORDER BY (candidate.verdict->>'sourceType'='MANUAL') DESC,(candidate.verdict->>'validityOrder')::numeric,
    (candidate.verdict->>'inventoryPriority')::integer,candidate.id LIMIT 1;
$$;

CREATE FUNCTION public.sepay_autobuy_view(b public.sepay_autobuy_orders) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('reference',w.reference,'channel',w.channel,'planName',w.plan_name,
    'amountVnd',w.amount_vnd::text,'expiresAt',b.deadline,'gatewayUrl',b.gateway_url,
    'account',b.account,'bankCode',b.bank_code,'bankName',b.bank_name,'accountName',b.account_name,'subAccount',b.sub_account,
    'reason',b.reason,
    'status',CASE
      WHEN d.status='refunded' THEN 'refunded'
      WHEN d.status='refund_pending' THEN 'refund_pending'
      WHEN b.state='awaiting_payment' AND b.deadline<=statement_timestamp() THEN 'expired'
      WHEN b.state='awaiting_payment' THEN 'pending'
      WHEN b.state='failed' THEN 'review'
      ELSE 'preparing' END))
  FROM public.sepay_source_requests w
  -- The matched payment speaks for the order; a refund is only final once no other transfer for it is open.
  LEFT JOIN LATERAL (SELECT CASE WHEN x.status='refunded' AND EXISTS (SELECT 1 FROM public.sepay_transfers ot
        JOIN public.sepay_transfer_dispositions ox USING(account,transaction_id)
        WHERE ot.account=b.account AND ot.code=b.reference AND ox.reference IS NULL AND ox.status<>'refunded')
      THEN 'review' ELSE x.status END AS status
    FROM public.sepay_transfers t JOIN public.sepay_transfer_dispositions x USING(account,transaction_id)
    WHERE t.account=b.account AND t.code=b.reference AND x.reference IS NULL
    ORDER BY (t.transaction_id=b.transaction_id) DESC NULLS LAST,(x.status='refunded'),t.received_at LIMIT 1) d ON true
  WHERE w.reference=b.reference;
$$;

-- Gives up on buying for this buyer and hands the money question to the Admin. An unsent purchase is cancelled so it
-- cannot spend anything afterwards.
CREATE FUNCTION public.sepay_autobuy_fail(b public.sepay_autobuy_orders, why text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  IF b.job_id IS NOT NULL THEN
    SELECT * INTO j FROM public.procurement_jobs WHERE id=b.job_id FOR UPDATE;
    -- A worker's lease does not protect it: its next step re-reads the job under this row lock.
    IF j.state IN ('REQUESTED','BUDGET_HELD') AND j.dispatch_prepared_at IS NULL THEN
      PERFORM public.procurement_finish_unsent(j,'CANCELLED','AUTO_BUY_GAVE_UP');
    END IF;
  END IF;
  UPDATE public.sepay_autobuy_orders SET state='failed',reason=why,updated_at=clock_timestamp() WHERE reference=b.reference;
  UPDATE public.sepay_transfer_dispositions SET reason='AUTO_BUY_'||why,alerted_at=NULL
    WHERE (account,transaction_id)=(b.account,b.transaction_id) AND status='review' AND reference IS NULL;
  PERFORM public.procurement_alert_enqueue('JOB','AUTO_BUY_FAILED','auto-buy:'||b.reference,b.job_id,
    jsonb_build_object('reference',b.reference,'why',why));
END $$;

CREATE FUNCTION public.sepay_autobuy(action text, request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  b public.sepay_autobuy_orders;
  rule public.sepay_autobuy_rules;
  w public.sepay_source_requests;
  t public.sepay_transfers;
  d public.sepay_transfer_dispositions;
  j public.procurement_jobs;
  q public.procurement_quotes;
  test public.procurement_connector_tests;
  v public.plan_versions;
  reserved public.commerce_orders;
  offer public.procurement_offers;
  actor uuid;
  plan_key uuid;
  checked timestamptz;
  opened timestamptz;
  approved text[];
  picked jsonb;
  result jsonb;
  source_key uuid;
  item record;
  why text;
  n integer;
BEGIN
  IF jsonb_typeof(request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid auto-buy request' USING ERRCODE='22023'; END IF;

  IF action IN ('settings','set') THEN
    actor:=(request->>'actorId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN' FOR SHARE) THEN
      RAISE EXCEPTION 'SePay operator unavailable' USING ERRCODE='42501';
    END IF;
  END IF;

  IF action='settings' THEN
    RETURN jsonb_build_object(
      'plans',(SELECT coalesce(jsonb_agg(jsonb_build_object('planVersionId',pv.id,'name',p.name,'version',pv.version,
          'rule',(SELECT jsonb_build_object('enabled',r.enabled,'offerId',r.offer_id,'accountId',r.account_id,
              'maxCostVnd',r.max_cost_minor::text,'dailyLimit',r.daily_limit,'maxOpen',r.max_open,'since',r.created_at)
            FROM public.sepay_autobuy_rules r WHERE r.plan_version_id=pv.id ORDER BY r.seq DESC LIMIT 1),
          'choices',(SELECT coalesce(jsonb_agg(jsonb_build_object('offerId',o.id,'accountId',a.id,'title',o.title,
              'supplier',s.name,'account',a.label,'autoApprove',coalesce((SELECT ar.enabled FROM public.procurement_auto_approve_rules ar
                WHERE ar.supplier_id=s.id ORDER BY ar.seq DESC LIMIT 1),false)) ORDER BY s.name,o.title,a.label),'[]')
            FROM public.procurement_offers o JOIN public.procurement_suppliers s ON s.id=o.supplier_id AND s.purchase_mode='API'
            JOIN public.procurement_accounts a ON a.supplier_id=s.id
            WHERE o.currency='VND' AND pv.id=ANY(o.plan_version_ids))) ORDER BY p.name,pv.version),'[]')
        FROM public.plan_versions pv JOIN public.plans p ON p.id=pv.plan_id
        WHERE public.commerce_catalog_available(pv.id)),
      'recent',(SELECT coalesce(jsonb_agg(x.row ORDER BY x.at DESC),'[]') FROM (
        SELECT public.sepay_autobuy_view(o)||jsonb_build_object('state',o.state,'paidAt',o.paid_at) AS row,o.updated_at AS at
        FROM public.sepay_autobuy_orders o WHERE o.state<>'awaiting_payment' OR o.deadline>statement_timestamp()
        ORDER BY o.updated_at DESC LIMIT 30) x));
  END IF;

  IF action='set' THEN
    PERFORM pg_advisory_xact_lock(725190157);
    plan_key:=(request->>'planVersionId')::uuid;
    SELECT o.* INTO offer FROM public.procurement_offers o
      JOIN public.procurement_suppliers s ON s.id=o.supplier_id AND s.purchase_mode='API'
      JOIN public.procurement_accounts a ON a.supplier_id=s.id AND a.id=(request->>'accountId')::uuid
      WHERE o.id=(request->>'offerId')::uuid AND o.currency='VND' AND plan_key=ANY(o.plan_version_ids);
    IF NOT FOUND THEN RAISE EXCEPTION 'Offer does not serve this plan' USING ERRCODE='23514'; END IF;
    IF (request->>'enabled')::boolean AND EXISTS (SELECT 1 FROM public.plan_versions pv
        WHERE pv.id=ANY(offer.plan_version_ids) AND pv.model_access_policy<>'INHERIT_SOURCE') THEN
      RETURN '{"status":"conflict","reason":"PLAN_NEEDS_MODEL_MAPPING"}';
    END IF;
    IF (request->>'enabled')::boolean AND NOT coalesce((SELECT ar.enabled FROM public.procurement_auto_approve_rules ar
        WHERE ar.supplier_id=offer.supplier_id ORDER BY ar.seq DESC LIMIT 1),false) THEN
      RETURN '{"status":"conflict","reason":"AUTO_APPROVAL_OFF"}';
    END IF;
    INSERT INTO public.sepay_autobuy_rules(plan_version_id,enabled,offer_id,account_id,max_cost_minor,daily_limit,max_open,set_by)
    VALUES(plan_key,(request->>'enabled')::boolean,offer.id,(request->>'accountId')::uuid,(request->>'maxCostVnd')::bigint,
      (request->>'dailyLimit')::integer,(request->>'maxOpen')::integer,actor) RETURNING * INTO rule;
    RETURN jsonb_build_object('status','ok','enabled',rule.enabled,'since',rule.created_at);
  END IF;

  -- What the buyer sees for a reference, or null when auto-buy has nothing to say about it.
  IF action='view' THEN
    SELECT o.* INTO b FROM public.sepay_autobuy_orders o JOIN public.sepay_source_requests r ON r.reference=o.reference
    WHERE o.reference=request->>'reference' AND o.state<>'done'
      AND (r.channel,r.owner,r.bot_id) IS NOT DISTINCT FROM (request->>'channel',request->>'owner',(request->>'botId')::bigint);
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN public.sepay_autobuy_view(b);
  END IF;

  -- Opens a pay-first checkout for a request that found no stock, if the plan's rule and limits allow one now.
  IF action='offer' THEN
    PERFORM public.commerce_lock();
    PERFORM pg_advisory_xact_lock(725190157);
    SELECT * INTO w FROM public.sepay_source_requests WHERE reference=request->>'reference' AND order_reference IS NULL
      AND (channel,owner,bot_id) IS NOT DISTINCT FROM (request->>'channel',request->>'owner',(request->>'botId')::bigint);
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO b FROM public.sepay_autobuy_orders WHERE reference=w.reference;
    IF FOUND THEN RETURN public.sepay_autobuy_view(b); END IF;
    checked:=clock_timestamp();
    IF w.expires_at<=checked+interval '1 hour' THEN RETURN NULL; END IF;
    SELECT * INTO rule FROM public.sepay_autobuy_rules WHERE plan_version_id=w.plan_version_id ORDER BY seq DESC LIMIT 1;
    IF NOT FOUND OR NOT rule.enabled THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=rule.set_by AND active AND role='ADMIN') THEN RETURN NULL; END IF;
    IF NOT public.commerce_catalog_available(w.plan_version_id) THEN RETURN NULL; END IF;
    IF NOT coalesce((SELECT pp.enabled FROM public.sepay_plan_prices pp
        WHERE pp.plan_version_id=w.plan_version_id ORDER BY pp.seq DESC LIMIT 1),true) THEN RETURN NULL; END IF;
    SELECT * INTO STRICT offer FROM public.procurement_offers WHERE id=rule.offer_id;
    IF EXISTS (SELECT 1 FROM public.plan_versions pv
        WHERE pv.id=ANY(offer.plan_version_ids) AND pv.model_access_policy<>'INHERIT_SOURCE') THEN RETURN NULL; END IF;
    IF NOT coalesce((SELECT ar.enabled FROM public.procurement_auto_approve_rules ar
        WHERE ar.supplier_id=offer.supplier_id ORDER BY ar.seq DESC LIMIT 1),false) THEN RETURN NULL; END IF;
    IF (SELECT stop_new_purchases OR emergency_connection_stop FROM public.procurement_controls WHERE singleton) THEN RETURN NULL; END IF;
    IF (public.procurement_current_policy(rule.account_id)).id IS NULL THEN RETURN NULL; END IF;
    SELECT count(*) INTO n FROM public.sepay_autobuy_orders o JOIN public.sepay_autobuy_rules r ON r.id=o.rule_id
      WHERE r.plan_version_id=w.plan_version_id
        AND (o.state IN ('paid','quoting','buying') OR (o.state='awaiting_payment' AND o.deadline>checked));
    IF n>=rule.max_open THEN RETURN NULL; END IF;
    SELECT count(*) INTO n FROM public.sepay_autobuy_orders o JOIN public.sepay_autobuy_rules r ON r.id=o.rule_id
      WHERE r.plan_version_id=w.plan_version_id
        AND ((o.paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=(checked AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
          OR (o.state='awaiting_payment' AND o.deadline>checked));
    IF n>=rule.daily_limit THEN RETURN NULL; END IF;
    opened:=date_trunc('second',checked);
    INSERT INTO public.sepay_autobuy_orders(reference,rule_id,account,bank_code,bank_name,account_name,sub_account,gateway_url,opened_at,deadline)
    VALUES(w.reference,rule.id,request->>'account',request->>'bankCode',request->>'bankName',request->>'accountName',
      nullif(request->>'subAccount',''),request->>'gatewayUrl',opened,opened+interval '15 minutes') RETURNING * INTO b;
    RETURN public.sepay_autobuy_view(b);
  END IF;

  -- Matches bank transfers that no ordinary order claimed to the pay-first checkouts waiting for them.
  IF action='payments' THEN
    PERFORM public.commerce_lock();
    FOR b IN SELECT o.* FROM public.sepay_autobuy_orders o
      WHERE o.state='awaiting_payment' AND EXISTS (SELECT 1 FROM public.sepay_transfers x
        JOIN public.sepay_transfer_dispositions y USING(account,transaction_id)
        WHERE x.account=o.account AND x.code=o.reference AND y.status='review' AND y.reference IS NULL)
    LOOP
      SELECT x.* INTO t FROM public.sepay_transfers x JOIN public.sepay_transfer_dispositions y USING(account,transaction_id)
        WHERE x.account=b.account AND x.code=b.reference AND y.status='review' AND y.reference IS NULL
        ORDER BY x.received_at,x.transaction_id LIMIT 1;
      SELECT * INTO STRICT d FROM public.sepay_transfer_dispositions WHERE (account,transaction_id)=(t.account,t.transaction_id);
      SELECT * INTO STRICT w FROM public.sepay_source_requests WHERE reference=b.reference;
      why:=CASE
        WHEN d.conflict_digest IS NOT NULL THEN 'TRANSFER_CONFLICT'
        WHEN b.sub_account IS NOT NULL AND b.sub_account IS DISTINCT FROM t.sub_account THEN 'BANK_SCOPE_MISMATCH'
        WHEN t.occurred_at<b.opened_at THEN 'BEFORE_CHECKOUT'
        WHEN t.occurred_at>=b.deadline THEN 'LATE_PAYMENT'
        WHEN t.amount_vnd<>w.amount_vnd THEN 'AMOUNT_MISMATCH' END;
      b.transaction_id:=t.transaction_id;
      UPDATE public.sepay_autobuy_orders SET transaction_id=t.transaction_id WHERE reference=b.reference;
      IF why IS NOT NULL THEN
        PERFORM public.sepay_autobuy_fail(b,why);
      ELSE
        UPDATE public.sepay_autobuy_orders SET state='paid',paid_at=t.received_at,next_check_at=clock_timestamp(),
          updated_at=clock_timestamp() WHERE reference=b.reference;
        -- Being handled: no "needs review" page to the Admin unless it fails.
        UPDATE public.sepay_transfer_dispositions SET reason='AUTO_BUY_IN_PROGRESS',alerted_at=clock_timestamp()
          WHERE (account,transaction_id)=(t.account,t.transaction_id);
      END IF;
    END LOOP;
    RETURN '{}';
  END IF;

  -- The next purchase that needs a step from the Backend.
  IF action='work' THEN
    SELECT o.* INTO b FROM public.sepay_autobuy_orders o
      WHERE o.state IN ('paid','quoting','buying') AND o.next_check_at<=clock_timestamp()
      ORDER BY o.next_check_at,o.reference LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE public.sepay_autobuy_orders SET next_check_at=clock_timestamp()+interval '4 seconds' WHERE reference=b.reference;
    SELECT * INTO STRICT rule FROM public.sepay_autobuy_rules WHERE id=b.rule_id;
    RETURN jsonb_build_object('reference',b.reference,'state',b.state,'actor',rule.set_by,
      'offerId',rule.offer_id,'accountId',rule.account_id,
      'target',public.procurement_quote_target(rule.account_id,rule.offer_id));
  END IF;

  -- One state transition for one purchase. request: reference, approvedEndpoints and, from 'paid', either
  -- quoteRequest (queued with the worker), quoteId (read by the Backend) or error.
  IF action='advance' THEN
    PERFORM public.commerce_lock();
    SELECT * INTO b FROM public.sepay_autobuy_orders WHERE reference=request->>'reference' FOR UPDATE;
    IF NOT FOUND OR b.state NOT IN ('paid','quoting','buying') THEN RETURN '{"state":"idle"}'; END IF;
    SELECT * INTO STRICT rule FROM public.sepay_autobuy_rules WHERE id=b.rule_id;
    SELECT * INTO STRICT w FROM public.sepay_source_requests WHERE reference=b.reference;
    checked:=clock_timestamp();
    SELECT * INTO STRICT d FROM public.sepay_transfer_dispositions WHERE (account,transaction_id)=(b.account,b.transaction_id);
    why:=CASE
      WHEN d.status<>'review' OR d.reference IS NOT NULL THEN 'ADMIN_TOOK_OVER'
      WHEN d.conflict_digest IS NOT NULL THEN 'TRANSFER_CONFLICT'
      WHEN request->>'error' ~ '^[A-Z][A-Z0-9_]{1,60}$' THEN request->>'error'
      WHEN checked>=b.paid_at+interval '25 minutes' THEN 'TIMEOUT' END;

    IF why IS NULL AND b.state IN ('paid','quoting') THEN
      IF b.state='paid' AND request ? 'quoteRequest' THEN
        UPDATE public.sepay_autobuy_orders SET state='quoting',quote_request=(request->>'quoteRequest')::uuid,
          updated_at=checked WHERE reference=b.reference;
        RETURN '{"state":"quoting"}';
      END IF;
      IF b.state='quoting' THEN
        SELECT * INTO STRICT test FROM public.procurement_connector_tests WHERE id=b.quote_request;
        IF test.state IN ('QUEUED','RUNNING') THEN RETURN '{"state":"quoting"}'; END IF;
        IF test.state<>'PASSED' THEN why:='QUOTE_FAILED';
        ELSE SELECT * INTO q FROM public.procurement_quotes WHERE id=(test.result#>>'{quote,id}')::uuid; END IF;
      ELSIF request ? 'quoteId' THEN
        SELECT * INTO q FROM public.procurement_quotes WHERE id=(request->>'quoteId')::uuid;
      ELSE
        RETURN jsonb_build_object('state',b.state);
      END IF;
      IF why IS NULL THEN
        IF q.id IS NULL OR (q.offer_id,q.account_id,q.quantity,q.currency) IS DISTINCT FROM (rule.offer_id,rule.account_id,1,'VND') THEN
          why:='QUOTE_FAILED';
        ELSIF q.total_minor>rule.max_cost_minor THEN
          why:='PRICE_ABOVE_LIMIT';
        -- A late bank notification can pay a QR whose place was already given away, so the limits are counted again.
        ELSIF NOT (SELECT r.enabled FROM public.sepay_autobuy_rules r WHERE r.plan_version_id=w.plan_version_id ORDER BY r.seq DESC LIMIT 1) THEN
          why:='RULE_OFF';
        ELSIF (SELECT count(*) FROM public.sepay_autobuy_orders o JOIN public.sepay_autobuy_rules r ON r.id=o.rule_id
            JOIN public.procurement_jobs pj ON pj.id=o.job_id
            WHERE r.plan_version_id=w.plan_version_id
              AND (pj.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=(checked AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
              AND (pj.dispatch_prepared_at IS NOT NULL OR pj.state IN ('REQUESTED','BUDGET_HELD')))
            >=(SELECT r.daily_limit FROM public.sepay_autobuy_rules r WHERE r.plan_version_id=w.plan_version_id ORDER BY r.seq DESC LIMIT 1) THEN
          why:='DAILY_LIMIT';
        ELSIF (SELECT count(*) FROM public.sepay_autobuy_orders o JOIN public.sepay_autobuy_rules r ON r.id=o.rule_id
            WHERE r.plan_version_id=w.plan_version_id AND o.state='buying')
            >=(SELECT r.max_open FROM public.sepay_autobuy_rules r WHERE r.plan_version_id=w.plan_version_id ORDER BY r.seq DESC LIMIT 1) THEN
          why:='TOO_MANY_OPEN';
        ELSE
          BEGIN
            result:=public.procurement_create_batch(rule.set_by,q.id,1,rule.max_cost_minor,'VND',b.paid_at+interval '25 minutes');
          EXCEPTION WHEN sqlstate '42501' OR sqlstate '55000' OR sqlstate '23514' OR sqlstate '22023' OR sqlstate 'P0002' THEN
            result:=jsonb_build_object('state','UNAVAILABLE','reason','PURCHASE_REFUSED');
          END;
          IF result->>'state'='PREPARING' THEN
            UPDATE public.sepay_autobuy_orders SET state='buying',job_id=(result->>'jobId')::uuid,updated_at=checked
              WHERE reference=b.reference;
            RETURN '{"state":"buying"}';
          END IF;
          why:=coalesce(nullif(result->>'reason',''),'PURCHASE_REFUSED');
          IF why !~ '^[A-Z][A-Z0-9_]{1,60}$' THEN why:='PURCHASE_REFUSED'; END IF;
        END IF;
      END IF;
    END IF;

    IF why IS NULL AND b.state='buying' THEN
      SELECT * INTO STRICT j FROM public.procurement_jobs WHERE id=b.job_id;
      SELECT it.source_id,it.state,it.reason,ai.outcome AS import_outcome,aa.outcome AS approve_outcome INTO item
      FROM public.procurement_job_items it
      LEFT JOIN public.procurement_auto_imports ai ON (ai.job_id,ai.supplier_item_id)=(it.job_id,it.supplier_item_id)
      LEFT JOIN public.procurement_auto_approvals aa ON (aa.job_id,aa.supplier_item_id)=(it.job_id,it.supplier_item_id)
      WHERE it.job_id=b.job_id ORDER BY it.ordinal LIMIT 1;
      why:=CASE
        WHEN j.state IN ('REJECTED_FINAL','CANCELLED','CLOSED') THEN 'SUPPLIER_DID_NOT_SELL'
        WHEN j.state='RECONCILE_REVIEW' OR j.overrun THEN 'PURCHASE_NEEDS_CHECK'
        WHEN item.state IN ('FAILED','DUPLICATE','MISSING') THEN 'KEY_UNUSABLE'
        WHEN item.import_outcome='FAILED' THEN 'KEY_FAILED_CHECK'
        WHEN item.approve_outcome='FAILED' THEN 'KEY_NOT_APPROVED' END;
      IF why IS NULL THEN
        source_key:=item.source_id;
        IF source_key IS NULL OR NOT EXISTS (SELECT 1 FROM public.source_readiness r JOIN public.source_profile_reviews pr
            ON pr.profile_id=r.current_profile_id AND pr.verdict='APPROVED' WHERE r.source_id=source_key) THEN
          RETURN '{"state":"buying"}';
        END IF;
        approved:=ARRAY(SELECT e FROM jsonb_array_elements_text(coalesce(request->'approvedEndpoints','[]')) AS e WHERE e LIKE 'https://%');
        SELECT * INTO STRICT v FROM public.plan_versions WHERE id=w.plan_version_id;
        PERFORM public.commerce_lock_catalog(v.id);
        picked:=public.sepay_source(v.id,approved,checked,checked+interval '10 seconds',NULL,source_key);
        IF picked IS NULL THEN
          why:='KEY_NOT_SELLABLE';
        ELSE
          reserved:=public.sepay_reserve(v,b.reference,w.amount_vnd,picked,b.opened_at,b.deadline);
          INSERT INTO public.sepay_orders(reference,order_id,channel,owner,bot_id,account,gateway_url,plan_name,
            bank_code,bank_name,account_name,sub_account,status,requested_source,operator_retry_at)
          VALUES(b.reference,reserved.id,w.channel,w.owner,w.bot_id,b.account,b.gateway_url,w.plan_name,
            b.bank_code,b.bank_name,b.account_name,b.sub_account,'paid',source_key,checked);
          UPDATE public.sepay_transfer_dispositions SET reference=b.reference,status='accepted',reason=NULL,alerted_at=NULL
            WHERE (account,transaction_id)=(b.account,b.transaction_id);
          UPDATE public.sepay_source_requests SET order_reference=b.reference WHERE reference=b.reference;
          UPDATE public.sepay_autobuy_orders SET state='done',reason=NULL,updated_at=checked WHERE reference=b.reference;
          RETURN '{"state":"done"}';
        END IF;
      END IF;
    END IF;

    IF why IS NULL THEN RETURN jsonb_build_object('state',b.state); END IF;
    PERFORM public.sepay_autobuy_fail(b,why);
    RETURN jsonb_build_object('state','failed','reason',why);
  END IF;

  RAISE EXCEPTION 'Unknown auto-buy action' USING ERRCODE='22023';
END $$;

-- Same as migration 053, plus: a request with a pay-first checkout never becomes an ordinary checkout on the same
-- reference, and a finished pay-first request is not reused for the buyer's next attempt.
CREATE OR REPLACE FUNCTION public.sepay_source_request(action text, request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  waiting public.sepay_source_requests;
  result jsonb;
  channel_key text:=request->>'channel';
  owner_key text:=request->>'owner';
  reference_key text:=request->>'reference';
  bot bigint:=(request->>'botId')::bigint;
  version_key uuid:=(request->>'planVersionId')::uuid;
  amount bigint:=(request->>'amountVnd')::bigint;
  checked timestamptz;
  may_open boolean:=coalesce((request->>'mayOpen')::boolean,false);
  page_offset integer:=coalesce((request->>'sourceOffset')::integer,0);
BEGIN
  IF action='queue' THEN
    IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=(request->>'actorId')::uuid AND active AND role='ADMIN') THEN
      RAISE EXCEPTION 'SePay operator unavailable' USING ERRCODE='42501';
    END IF;
    checked:=statement_timestamp();
    RETURN jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object('reference',q.reference,'planName',q.plan_name,
        'planVersionId',q.plan_version_id,'amountVnd',q.amount_vnd::text,'channel',q.channel,'createdAt',q.created_at,
        'expiresAt',q.expires_at) ORDER BY q.created_at,q.reference),'[]') FROM (
          SELECT * FROM public.sepay_source_requests WHERE order_reference IS NULL AND expires_at>checked
          ORDER BY created_at,reference LIMIT 50 OFFSET page_offset
        ) q),
      'total', (SELECT count(*) FROM public.sepay_source_requests WHERE order_reference IS NULL AND expires_at>checked)
    );
  END IF;

  IF NOT coalesce(
    (channel_key='web' AND bot IS NULL AND owner_key ~ '^[a-f0-9]{64}$')
    OR (channel_key='telegram' AND bot>0 AND owner_key ~ '^[1-9][0-9]{0,15}$'
      AND coalesce(request->>'chatId',owner_key)=owner_key),false) THEN
    RAISE EXCEPTION 'Invalid SePay buyer identity' USING ERRCODE='22023';
  END IF;

  IF action='history' THEN
    result:=public.sepay_checkout(action,request);
    RETURN (SELECT coalesce(jsonb_agg(r.item ORDER BY r.created_at DESC,r.item->>'reference'),'[]') FROM (
      SELECT item,(item->>'createdAt')::timestamptz AS created_at FROM jsonb_array_elements(result) item
      UNION ALL
      SELECT jsonb_build_object('reference',w.reference,'planName',w.plan_name,
        'status',coalesce((SELECT public.sepay_autobuy_view(ab)->>'status' FROM public.sepay_autobuy_orders ab
            WHERE ab.reference=w.reference AND ab.state<>'done'),
          CASE WHEN w.expires_at<=statement_timestamp() THEN 'source_request_expired' ELSE 'awaiting_source' END)),
        w.created_at
      FROM public.sepay_source_requests w WHERE channel_key='telegram' AND w.channel='telegram'
        AND w.bot_id=bot AND w.owner=owner_key AND w.order_reference IS NULL
      ORDER BY created_at DESC LIMIT 12
    ) r);
  END IF;

  IF action NOT IN ('create','lookup') OR (reference_key ~ '^SE[A-F0-9]{20}$') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid SePay source request' USING ERRCODE='22023';
  END IF;

  PERFORM public.commerce_lock();
  checked:=clock_timestamp();
  SELECT * INTO waiting FROM public.sepay_source_requests WHERE reference=reference_key;
  IF FOUND AND (waiting.channel,waiting.owner,waiting.bot_id) IS DISTINCT FROM (channel_key,owner_key,bot) THEN
    RETURN CASE WHEN action='lookup' THEN '{"status":"not_found"}'::jsonb ELSE '{"status":"conflict"}'::jsonb END;
  END IF;
  IF waiting.order_reference IS NOT NULL THEN
    RETURN public.sepay_checkout('lookup',request||jsonb_build_object('reference',waiting.order_reference));
  END IF;

  IF waiting.reference IS NULL THEN
    IF action='lookup' THEN RETURN public.sepay_checkout('lookup',request); END IF;
    IF channel_key='telegram' THEN
      SELECT * INTO waiting FROM public.sepay_source_requests w
      WHERE w.channel='telegram' AND w.owner=owner_key AND w.bot_id=bot AND w.plan_version_id=version_key
        AND w.amount_vnd=amount AND w.order_reference IS NULL AND expires_at>checked
        -- A pay-first checkout that expired or failed is finished: the buyer's next click opens a new request.
        AND NOT EXISTS (SELECT 1 FROM public.sepay_autobuy_orders ab WHERE ab.reference=w.reference
          AND (ab.state='failed' OR (ab.state='awaiting_payment' AND ab.deadline<=checked)))
      ORDER BY created_at DESC LIMIT 1;
    END IF;
  END IF;

  IF waiting.reference IS NULL THEN
    result:=public.sepay_checkout('create',request);
    IF result->>'reason' IS DISTINCT FROM 'NO_STOCK' OR NOT may_open THEN RETURN result; END IF;
    INSERT INTO public.sepay_source_requests(reference,channel,owner,bot_id,plan_version_id,plan_name,amount_vnd,created_at,expires_at)
    SELECT reference_key,channel_key,owner_key,bot,version_key,p.name,amount,checked,checked+interval '24 hours'
    FROM public.plan_versions v JOIN public.plans p ON p.id=v.plan_id WHERE v.id=version_key
    RETURNING * INTO waiting;
  ELSIF waiting.expires_at>checked AND may_open
    AND NOT EXISTS (SELECT 1 FROM public.sepay_autobuy_orders ab WHERE ab.reference=waiting.reference)
    AND (waiting.plan_version_id,waiting.amount_vnd)=(version_key,amount) THEN
    result:=public.sepay_checkout('create',request||jsonb_build_object('reference',waiting.reference));
    -- Telegram reuses a buyer's open order for the plan; one opened at another price is not this request's order.
    IF result->>'status'='pending' AND (result->>'amountVnd')::bigint=waiting.amount_vnd THEN
      UPDATE public.sepay_source_requests SET order_reference=result->>'reference' WHERE reference=waiting.reference;
      RETURN result;
    END IF;
  END IF;

  RETURN jsonb_build_object('reference',waiting.reference,'channel',waiting.channel,
    'status',CASE WHEN waiting.expires_at<=checked THEN 'source_request_expired' ELSE 'awaiting_source' END,
    'planName',waiting.plan_name,'amountVnd',waiting.amount_vnd::text,'expiresAt',waiting.expires_at);
END $$;

REVOKE ALL ON TABLE public.sepay_autobuy_rules, public.sepay_autobuy_orders FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sepay_autobuy_holder(uuid), public.sepay_autobuy_guard_reservation(), public.sepay_autobuy_holds(uuid), public.sepay_autobuy_view(public.sepay_autobuy_orders),
  public.sepay_autobuy_fail(public.sepay_autobuy_orders,text), public.sepay_autobuy(text,jsonb) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.sepay_autobuy(text,jsonb) TO source_admin;
  END IF;
END $$;
