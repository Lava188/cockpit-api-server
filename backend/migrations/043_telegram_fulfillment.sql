-- Telegram fulfillment extends the shared Commerce writer. Its only payment channel is isolated Stars test.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.commerce_orders DROP CONSTRAINT commerce_order_telegram_scope,
  ADD CONSTRAINT commerce_order_telegram_scope CHECK (
    (customer_id IS NOT NULL OR telegram_test)
    AND (NOT telegram_test OR (synthetic AND NOT internal_grant
      AND (status IN ('PAID_PENDING_FULFILLMENT','FULFILLED'))=(customer_id IS NOT NULL))));

ALTER TABLE public.telegram_checkouts ADD COLUMN customer_reference text NOT NULL
  DEFAULT upper(left(replace(gen_random_uuid()::text,'-',''),20)) UNIQUE;

CREATE FUNCTION public.telegram_test_database() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT current_database()='shop_tns_telegram_test'
    AND coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false);
$$;

CREATE TABLE public.telegram_fulfillment_work (
  order_id uuid PRIMARY KEY REFERENCES public.telegram_checkouts,
  attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 8),
  lease_token uuid NOT NULL,
  attempted_at timestamptz NOT NULL,
  next_attempt_at timestamptz,
  reason text NOT NULL CHECK (reason IN ('PROCESSING','DATABASE_RETRY','DATABASE_RETRY_EXHAUSTED',
    'PAYMENT_RECONCILIATION','INVALID_RESERVED_CLAIM','CUSTOMER_DISABLED','SOURCE_DISABLED',
    'ALLOWANCE_DISPUTED','COMPATIBILITY_LOST','SUBSCRIPTION_INTERVAL_ELAPSED','FULFILLED')),
  CHECK ((next_attempt_at IS NOT NULL)=(reason IN ('PROCESSING','DATABASE_RETRY')))
);

CREATE TABLE public.telegram_credential_deliveries (
  order_id uuid NOT NULL,
  generation integer NOT NULL,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN
    ('PENDING','SENDING','TELEGRAM_ACCEPTED','FAILED','UNCERTAIN','RECOVERY_REQUIRED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempted_at timestamptz,
  resolved_at timestamptz,
  telegram_message_id bigint CHECK (telegram_message_id>0),
  PRIMARY KEY (order_id,generation),
  FOREIGN KEY (order_id,generation) REFERENCES public.commerce_delivery_keys(order_id,generation),
  CHECK ((state='TELEGRAM_ACCEPTED')=(telegram_message_id IS NOT NULL)),
  CHECK ((state IN ('PENDING','SENDING'))=(resolved_at IS NULL)),
  CHECK (state NOT IN ('SENDING','TELEGRAM_ACCEPTED','FAILED','UNCERTAIN') OR attempted_at IS NOT NULL)
);
CREATE INDEX telegram_delivery_open ON public.telegram_credential_deliveries
  (coalesce(attempted_at,created_at)) WHERE state IN ('PENDING','SENDING');

CREATE FUNCTION public.telegram_test_stock(plan_key uuid,approved text[]) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_quote(plan_key,NULL,approved,true)-'candidate'
  WHERE public.telegram_test_database();
$$;

CREATE OR REPLACE FUNCTION public.telegram_reserve(bot bigint,buyer bigint,version_key uuid,operation text,approved text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  v public.plan_versions;
  quote jsonb;
  picked jsonb;
  checked timestamptz;
  customer_active boolean;
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN NULL; END IF;
  PERFORM public.commerce_lock();
  IF (bot>0 AND buyer>0 AND operation ~ '^[A-Za-z0-9_-]{16}$') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid Telegram checkout identity' USING ERRCODE='22023';
  END IF;
  SELECT c.active INTO customer_active FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id
    WHERE i.telegram_user_id=buyer FOR SHARE OF c;
  IF customer_active IS FALSE THEN RETURN NULL; END IF;
  SELECT existing.* INTO o FROM public.telegram_checkouts t JOIN public.commerce_orders existing ON existing.id=t.order_id
    WHERE (t.bot_id,t.buyer_id,t.action_key)=(bot,buyer,operation);
  IF FOUND THEN
    IF o.plan_version_id<>version_key THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id',o.id,'amount',o.price_amount,'duration',o.duration_seconds,
      'title',(SELECT p.name FROM public.plans p WHERE p.id=o.plan_id));
  END IF;
  SELECT * INTO v FROM public.plan_versions WHERE id=version_key AND currency='XTR'
    AND price_amount BETWEEN 1 AND 999999999999 AND duration_seconds>0;
  IF NOT FOUND THEN RETURN NULL; END IF;
  quote := public.commerce_quote(v.plan_id,v.id,approved,true);
  picked := quote->'candidate';
  IF (quote->>'planVersionId')::uuid IS DISTINCT FROM v.id OR picked IS NULL OR picked='null'::jsonb THEN RETURN NULL; END IF;
  checked := (quote->>'evaluatedAt')::timestamptz;
  INSERT INTO public.commerce_orders(operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
    price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
    credential_revision_id,created_at,payment_deadline,synthetic,telegram_test)
  VALUES('telegram:'||bot||':'||buyer||':'||operation,v.plan_id,v.id,v.product_id,v.service_tier_id,v.duration_seconds,
    v.price_amount,v.currency,(quote->>'checkoutPolicyRevision')::integer,(quote->>'holdSeconds')::integer,
    (picked->>'safetyMarginSeconds')::integer,(picked->>'sourceId')::uuid,(picked->>'allowanceId')::uuid,
    (picked->>'profileId')::uuid,(picked->>'credentialRevisionId')::uuid,checked,
    checked+make_interval(secs=>(quote->>'holdSeconds')::integer),true,true) RETURNING * INTO o;
  INSERT INTO public.telegram_checkouts(order_id,bot_id,buyer_id,action_key,terms_version)
    VALUES(o.id,bot,buyer,operation,'test-v1');
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'RESERVED','OPERATIONAL_CHECKOUT',checked);
  RETURN jsonb_build_object('id',o.id,'amount',o.price_amount,'duration',o.duration_seconds,
    'title',(SELECT p.name FROM public.plans p WHERE p.id=o.plan_id));
END $$;

CREATE OR REPLACE FUNCTION public.telegram_authorize(bot bigint,buyer bigint,checkout uuid,query_key text,
    amount bigint,currency_code text,approved text[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t public.telegram_checkouts;
  o public.commerce_orders;
  verdict jsonb;
  checked timestamptz;
  customer_active boolean;
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN false; END IF;
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  SELECT * INTO t FROM public.telegram_checkouts WHERE order_id=checkout AND (bot_id,buyer_id)=(bot,buyer) FOR UPDATE;
  IF NOT FOUND OR t.invoice_state='NOT_ATTEMPTED' OR query_key IS NULL OR query_key='' THEN RETURN false; END IF;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=checkout FOR UPDATE;
  IF o.status<>'PENDING_PAYMENT' OR (o.price_amount,o.currency) IS DISTINCT FROM (amount,currency_code)
    OR o.payment_deadline<=clock_timestamp() THEN RETURN false; END IF;
  SELECT c.active INTO customer_active FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id
    WHERE i.telegram_user_id=buyer FOR SHARE OF c;
  IF customer_active IS FALSE THEN RETURN false; END IF;
  PERFORM public.commerce_lock_catalog(o.plan_version_id);
  PERFORM s.id FROM public.sources s WHERE s.id=o.source_id FOR SHARE;
  checked := clock_timestamp();
  IF o.payment_deadline<=checked OR NOT public.commerce_catalog_available(o.plan_version_id)
    OR NOT EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=o.source_id
       AND r.credential_revision_id=o.credential_revision_id)
    THEN RETURN false; END IF;
  verdict := public.commerce_compatibility_at(o.source_id,o.plan_version_id,approved,checked,
    o.hold_seconds,o.payment_deadline,o.safety_margin_seconds);
  IF ((verdict->>'preliminaryCandidate')::boolean AND (verdict->>'syntheticOnly')::boolean AND (verdict->>'profileId')::uuid=o.profile_id
    AND (verdict->>'allowanceId')::uuid=o.allowance_id) IS DISTINCT FROM true THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_payment_observations WHERE order_id=checkout) THEN RETURN false; END IF;
  IF t.precheckout_id IS NOT NULL THEN RETURN t.precheckout_id=query_key; END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_checkouts WHERE bot_id=bot AND precheckout_id=query_key) THEN RETURN false; END IF;
  UPDATE public.telegram_checkouts SET precheckout_id=query_key WHERE order_id=checkout;
  UPDATE public.commerce_orders SET exposure='POSSIBLE',attempt_id=gen_random_uuid() WHERE id=checkout;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED','OWNER_PAYMENT_ATTEMPT',checked);
  RETURN true;
END $$;

CREATE FUNCTION public.commerce_fulfill_scoped(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[],fixture boolean, telegram_bot bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  p public.commerce_payment_facts%ROWTYPE;
  o public.commerce_orders%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  customer_active boolean;
  result jsonb;
  checked timestamptz;
  expires timestamptz;
  cause text;
  entitlement_key uuid:=gen_random_uuid();
  assignment_key uuid:=gen_random_uuid();
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved_endpoints);
  IF (new_key IS NOT NULL AND key_digest ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid fulfillment key metadata' USING ERRCODE='22023'; END IF;
  SELECT * INTO p FROM public.commerce_payment_facts WHERE id=payment_key AND exception IS NULL AND verification_method=CASE WHEN telegram_bot IS NOT NULL THEN 'TELEGRAM_TEST'
    WHEN fixture THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_VERIFIED' END;
  IF NOT FOUND OR p.recorded_xid=pg_current_xact_id()
  THEN RAISE EXCEPTION 'Committed canonical verified payment required' USING ERRCODE='23514'; END IF;
  SELECT * INTO f FROM public.commerce_fulfillments WHERE payment_id=p.id;
  IF FOUND THEN RETURN public.commerce_fulfillment_result(f,false); END IF;
  SELECT reason INTO cause FROM public.commerce_fulfillment_retries WHERE payment_id=p.id AND next_retry_at IS NULL;
  IF FOUND THEN RETURN jsonb_build_object('outcome','REVIEW','orderId',p.order_id,'reason',cause); END IF;

  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=p.order_id;
  SELECT active INTO customer_active FROM public.clients WHERE id=o.customer_id FOR SHARE;
  PERFORM public.commerce_lock_catalog(o.plan_version_id);
  PERFORM id FROM public.sources WHERE id=o.source_id FOR SHARE;
  PERFORM source_id FROM public.source_readiness WHERE source_id=o.source_id FOR SHARE;
  PERFORM pp.provider FROM public.source_provider_policies pp JOIN public.source_identity_bindings b
    ON (b.provider,b.realm)=(pp.provider,pp.realm) WHERE b.source_id=o.source_id FOR SHARE OF pp;
  PERFORM u.id FROM public.source_allowance_units u WHERE u.id=o.allowance_id FOR SHARE;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=p.order_id FOR UPDATE;
  checked:=clock_timestamp();
  expires:=p.succeeded_at+make_interval(secs=>o.duration_seconds);
  IF (o.synthetic=fixture AND o.telegram_test=(telegram_bot IS NOT NULL) AND NOT o.internal_grant AND o.status='PAID_PENDING_FULFILLMENT' AND o.claim_state='QUARANTINED' AND o.exposure='POSSIBLE'
    AND (o.customer_id,o.claim_generation,o.attempt_id,o.price_amount,o.currency)=
        (p.customer_id,p.claim_generation,p.attempt_id,p.amount,p.currency)
    AND p.amount>0 AND p.succeeded_at<o.payment_deadline
    AND EXISTS (SELECT 1 FROM public.commerce_order_events event
      WHERE (event.order_id,event.claim_generation,event.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
      AND p.succeeded_at>=CASE WHEN telegram_bot IS NULL THEN event.occurred_at ELSE date_trunc('second',event.occurred_at) END)) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Inconsistent paid claim' USING ERRCODE='23514'; END IF;

  result:=public.commerce_compatibility_at(o.source_id,o.plan_version_id,approved_endpoints,checked,
    0,p.succeeded_at,o.safety_margin_seconds);
  cause:=CASE
    WHEN customer_active IS DISTINCT FROM true THEN 'CUSTOMER_DISABLED'
    WHEN checked>=expires THEN 'SUBSCRIPTION_INTERVAL_ELAPSED'
    WHEN result->'operationalReasons' ? 'SOURCE_INACTIVE' THEN 'SOURCE_DISABLED'
    WHEN result->'operationalReasons' ? 'ALLOWANCE_REVIEW_REQUIRED' THEN 'ALLOWANCE_DISPUTED'
    WHEN ((result->>'capabilityCompatible')::boolean AND (result->>'operationallyEligible')::boolean
      AND (result->>'syntheticOnly')::boolean=fixture AND result->'inventoryReasons'=(CASE WHEN fixture THEN '["SYNTHETIC_ONLY"]' ELSE '[]' END)::jsonb
      AND (result->>'profileId')::uuid=o.profile_id AND (result->>'allowanceId')::uuid=o.allowance_id
      AND EXISTS (SELECT 1 FROM public.products WHERE id=o.product_id AND status='ACTIVE')
      AND public.subscription_models_available(o.plan_version_id,o.product_id)) IS DISTINCT FROM true THEN 'COMPATIBILITY_LOST'
  END;
  IF cause IS NOT NULL THEN
    INSERT INTO public.commerce_fulfillment_retries(payment_id,attempt_count,reason) VALUES(p.id,1,cause)
    ON CONFLICT (payment_id) DO UPDATE SET next_retry_at=NULL,reason=excluded.reason;
    RETURN jsonb_build_object('outcome','REVIEW','orderId',o.id,'reason',cause);
  END IF;

  SET CONSTRAINTS public.commerce_fulfillment_deadline DEFERRED;
  INSERT INTO public.source_assignments(id,client_id,source_id,created_at,created_by)
    VALUES(assignment_key,o.customer_id,o.source_id,checked,CASE WHEN fixture THEN 'SYNTHETIC_FULFILLMENT' ELSE 'OPERATIONAL_FULFILLMENT' END);
  -- Timestamp the start of activation after compatibility and assignment work.
  checked:=clock_timestamp();
  IF checked>=expires THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  INSERT INTO public.entitlements(id,client_id,plan_version_id,status,starts_at,expires_at,activated_at,
    grant_reference,grant_reason,grant_immediate,commercial_kind,created_at)
    VALUES(entitlement_key,o.customer_id,o.plan_version_id,'ACTIVE',p.succeeded_at,expires,checked,
      'paid:'||o.id,CASE WHEN fixture THEN 'Verified synthetic payment' ELSE 'Owner-verified payment' END,true,'SUBSCRIPTION',checked);
  INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch,created_at)
    VALUES(new_key,o.customer_id,key_digest,expires,'RESTRICTED',entitlement_key,false,checked);
  INSERT INTO public.commerce_fulfillments(order_id,claim_generation,payment_id,customer_id,entitlement_id,
    plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id,assignment_id,initial_key_id,fulfilled_at)
    VALUES(o.id,o.claim_generation,p.id,o.customer_id,entitlement_key,o.plan_version_id,o.product_id,
      o.source_id,o.allowance_id,o.profile_id,o.credential_revision_id,assignment_key,new_key,checked) RETURNING * INTO f;
  INSERT INTO public.commerce_delivery_keys(order_id,generation,key_id,created_at) VALUES(o.id,1,new_key,checked);
  UPDATE public.commerce_orders SET status='FULFILLED',reason=CASE WHEN fixture THEN 'SYNTHETIC_FULFILLED' ELSE 'FULFILLED' END WHERE id=o.id;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'FULFILLED',CASE WHEN fixture THEN 'SYNTHETIC_FULFILLED' ELSE 'FULFILLED' END,checked);
  IF clock_timestamp()>=expires THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  RETURN public.commerce_fulfillment_result(f,true);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_fulfill_scoped(payment_key uuid,new_key uuid,key_digest text,
  approved_endpoints text[],fixture boolean) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_fulfill_scoped(payment_key,new_key,key_digest,approved_endpoints,fixture,NULL);
$$;


CREATE FUNCTION public.telegram_payment_conflicted(checkout uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.telegram_payment_observations matched
    JOIN public.telegram_payment_observations adverse
      ON (adverse.environment,adverse.bot_id)=(matched.environment,matched.bot_id)
      AND (adverse.order_id=checkout OR adverse.charge_id=matched.charge_id OR adverse.event_key=matched.event_key)
    WHERE matched.order_id=checkout AND matched.disposition='MATCHED'
      AND adverse.disposition NOT IN ('MATCHED','REPLAY')
      -- History may omit the invoice payload. Task 3.3 accepts an otherwise identical later match.
      AND NOT (adverse.disposition='UNKNOWN_CHECKOUT' AND adverse.evidence->>'origin'='history'
        AND adverse.evidence->>'payload' IS NULL
        AND (adverse.evidence-ARRAY['origin','payload'])=(matched.evidence-ARRAY['origin','payload']))
  );
$$;

CREATE FUNCTION public.telegram_lease_fulfillment(bot bigint) RETURNS TABLE(order_id uuid,lease_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN; END IF;
  PERFORM public.commerce_lock();
  WITH exhausted AS (
    SELECT w.order_id FROM public.telegram_fulfillment_work w JOIN public.telegram_checkouts t USING(order_id)
    WHERE t.bot_id=bot AND w.attempts=8 AND w.next_attempt_at<=clock_timestamp()
    ORDER BY w.next_attempt_at LIMIT 10
  )
  UPDATE public.telegram_fulfillment_work w SET next_attempt_at=NULL,reason='DATABASE_RETRY_EXHAUSTED'
  FROM exhausted x WHERE w.order_id=x.order_id;
  RETURN QUERY
    WITH due AS (
      SELECT o.id FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
      JOIN public.commerce_payment_facts p ON p.order_id=o.id AND p.verification_method='TELEGRAM_TEST'
      LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=o.id
      WHERE t.bot_id=bot AND o.status='PAID_PENDING_FULFILLMENT'
        AND (w.order_id IS NULL OR (w.attempts<8 AND w.next_attempt_at<=clock_timestamp()))
      ORDER BY w.next_attempt_at NULLS FIRST,p.verified_at,o.id LIMIT 5
    )
    INSERT INTO public.telegram_fulfillment_work AS w(order_id,attempts,lease_token,attempted_at,next_attempt_at,reason)
    SELECT id,1,gen_random_uuid(),clock_timestamp(),clock_timestamp()+interval '2 minutes','PROCESSING' FROM due
    ON CONFLICT ON CONSTRAINT telegram_fulfillment_work_pkey DO UPDATE SET attempts=w.attempts+1,
      lease_token=excluded.lease_token,attempted_at=excluded.attempted_at,next_attempt_at=excluded.next_attempt_at,
      reason='PROCESSING'
    RETURNING w.order_id,w.lease_token;
END $$;

CREATE FUNCTION public.telegram_fulfill(bot bigint,checkout uuid,lease uuid,key_id uuid,key_digest text,approved text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  p public.commerce_payment_facts;
  t public.telegram_checkouts;
  w public.telegram_fulfillment_work;
  result jsonb;
  reason_code text;
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN NULL; END IF;
  PERFORM public.commerce_lock();
  SELECT * INTO t FROM public.telegram_checkouts WHERE order_id=checkout AND bot_id=bot;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=checkout;
  IF o.status='FULFILLED' THEN
    RETURN (SELECT public.commerce_fulfillment_result(f,false) FROM public.commerce_fulfillments f WHERE f.order_id=checkout);
  END IF;
  SELECT * INTO w FROM public.telegram_fulfillment_work WHERE order_id=checkout AND lease_token=lease
    AND reason='PROCESSING' AND next_attempt_at>clock_timestamp();
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO p FROM public.commerce_payment_facts WHERE order_id=checkout;
  IF (o.telegram_test AND o.synthetic AND NOT o.internal_grant AND t.terms_version='test-v1'
      AND t.precheckout_id IS NOT NULL AND p.exception IS NULL AND p.verification_method='TELEGRAM_TEST'
      AND p.provider='telegram' AND p.merchant_realm='test-'||bot AND p.currency='XTR'
      AND p.succeeded_at<o.payment_deadline
      AND NOT public.telegram_payment_conflicted(checkout)
      AND EXISTS (SELECT 1 FROM public.telegram_customer_identities i
        WHERE (i.telegram_user_id,i.customer_id)=(t.buyer_id,o.customer_id))
      AND EXISTS (SELECT 1 FROM public.telegram_payment_observations m
        JOIN public.commerce_payment_events pe ON pe.payment_id=p.id AND pe.event_id=m.id::text
        WHERE m.order_id=checkout AND m.environment='test' AND m.bot_id=bot AND m.disposition='MATCHED'
          AND m.digest=p.evidence_digest AND pe.payload_digest=m.digest
          AND m.evidence->>'buyer'=t.buyer_id::text AND m.evidence->>'payload'='tns1_'||checkout
          AND m.evidence->>'eligible'='true' AND m.evidence->>'fraction'='0'
          AND m.evidence->>'currency'=p.currency AND m.evidence->>'amount'=p.amount::text
          AND to_timestamp((m.evidence->>'time')::bigint)=p.succeeded_at
          AND p.external_transaction_id=encode(sha256(convert_to(m.charge_id,'UTF8')),'hex'))
      AND EXISTS (SELECT 1 FROM public.plan_versions v WHERE v.id=o.plan_version_id
        AND (v.plan_id,v.product_id,v.service_tier_id,v.duration_seconds,v.price_amount,v.currency)=
            (o.plan_id,o.product_id,o.tier_id,o.duration_seconds,o.price_amount,o.currency)))
      IS DISTINCT FROM true THEN
    reason_code:='PAYMENT_RECONCILIATION';
  ELSIF (o.status='PAID_PENDING_FULFILLMENT' AND o.claim_state='QUARANTINED' AND o.exposure='POSSIBLE'
    AND (o.id,o.customer_id,o.claim_generation,o.attempt_id,o.price_amount,o.currency)=
      (p.order_id,p.customer_id,p.claim_generation,p.attempt_id,p.amount,p.currency)
    AND EXISTS (SELECT 1 FROM public.commerce_order_events a WHERE
      (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
      AND p.succeeded_at>=date_trunc('second',a.occurred_at))
    AND EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=o.source_id
      AND (r.current_profile_id,r.credential_revision_id)=(o.profile_id,o.credential_revision_id)))
    IS DISTINCT FROM true THEN
    reason_code:='INVALID_RESERVED_CLAIM';
  ELSE
    BEGIN
      result:=public.commerce_fulfill_scoped(p.id,key_id,key_digest,approved,true,bot);
      reason_code:=CASE WHEN result->>'outcome'='FULFILLED' THEN 'FULFILLED' ELSE result->>'reason' END;
      IF (result->>'created')::boolean THEN
        INSERT INTO public.telegram_credential_deliveries(order_id,generation) VALUES(checkout,1);
      END IF;
    EXCEPTION WHEN SQLSTATE 'P0020' THEN
      reason_code:='SUBSCRIPTION_INTERVAL_ELAPSED';
    END;
  END IF;
  UPDATE public.telegram_fulfillment_work SET reason=reason_code,next_attempt_at=NULL WHERE order_id=checkout;
  RETURN coalesce(result,jsonb_build_object('outcome','REVIEW','reason',reason_code));
END $$;

CREATE FUNCTION public.telegram_fulfillment_retry(bot bigint,checkout uuid,lease uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN; END IF;
  PERFORM public.commerce_lock();
  UPDATE public.telegram_fulfillment_work w SET
    reason=CASE WHEN attempts=8 THEN 'DATABASE_RETRY_EXHAUSTED' ELSE 'DATABASE_RETRY' END,
    next_attempt_at=CASE WHEN attempts<8 THEN clock_timestamp()
      +make_interval(secs=>least(900,15*(1<<attempts))) END
  FROM public.telegram_checkouts t WHERE t.order_id=w.order_id AND t.bot_id=bot AND w.order_id=checkout
    AND w.lease_token=lease AND w.reason='PROCESSING';
END $$;

-- Scoped to the paid Customer's original Buyer identity and current local Bot.
CREATE FUNCTION public.telegram_delivery_purchase(bot bigint,checkout uuid)
RETURNS TABLE(customer_id uuid,buyer_id bigint,entitlement_id uuid,reference text,product text,tier text,
  plan text,starts_at timestamptz,expires_at timestamptz)
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.customer_id,t.buyer_id,e.id,t.customer_reference,p.name,st.name,pl.name,e.starts_at,e.expires_at
  FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
  JOIN public.telegram_customer_identities i ON (i.telegram_user_id,i.customer_id)=(t.buyer_id,o.customer_id)
  JOIN public.clients c ON c.id=i.customer_id AND c.active
  JOIN public.commerce_fulfillments f ON f.order_id=o.id
  JOIN public.entitlements e ON (e.id,e.client_id)=(f.entitlement_id,c.id)
  JOIN public.source_assignments a ON a.id=f.assignment_id AND a.ended_at IS NULL
  JOIN public.sources s ON s.id=f.source_id AND s.status='ACTIVE' AND s.expires_at>statement_timestamp()
  JOIN public.source_readiness r ON r.source_id=s.id
    AND (r.current_profile_id,r.credential_revision_id)=(f.profile_id,f.credential_revision_id)
  JOIN public.products p ON p.id=o.product_id JOIN public.service_tiers st ON st.id=o.tier_id
  JOIN public.plans pl ON pl.id=o.plan_id
  WHERE public.telegram_test_database() AND t.bot_id=bot AND o.id=checkout AND o.telegram_test
    AND o.status='FULFILLED' AND o.claim_state='ALLOCATED' AND NOT public.telegram_payment_conflicted(o.id)
    AND e.status='ACTIVE' AND e.revoked_at IS NULL AND e.activated_at<=statement_timestamp()
    AND e.expires_at>statement_timestamp()
  FOR SHARE OF c,e,s,a;
$$;

CREATE FUNCTION public.telegram_begin_delivery(bot bigint,checkout uuid,key_identity uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  purchase record;
  key_generation integer;
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN NULL; END IF;
  PERFORM public.commerce_lock();
  SELECT * INTO purchase FROM public.telegram_delivery_purchase(bot,checkout);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT d.generation INTO key_generation FROM public.commerce_delivery_keys d
    JOIN public.api_keys k ON k.id=d.key_id
    WHERE d.order_id=checkout AND d.key_id=key_identity AND k.active AND k.revoked_at IS NULL
      AND k.expires_at>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM public.commerce_delivery_keys later
        WHERE later.order_id=checkout AND later.generation>d.generation)
    FOR SHARE OF k;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.telegram_credential_deliveries d SET state='SENDING',attempted_at=clock_timestamp()
    WHERE (d.order_id,d.generation)=(checkout,key_generation) AND d.state='PENDING'
      AND d.created_at>clock_timestamp()-interval '1 minute';
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('buyer',purchase.buyer_id::text,'reference',purchase.reference,
    'product',purchase.product,'tier',purchase.tier,'plan',purchase.plan,
    'startsAt',purchase.starts_at,'expiresAt',purchase.expires_at);
END $$;

CREATE FUNCTION public.telegram_finish_delivery(bot bigint,checkout uuid,key_identity uuid,outcome text,message_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN; END IF;
  IF (outcome IN ('TELEGRAM_ACCEPTED','FAILED','UNCERTAIN') AND
      CASE WHEN outcome='TELEGRAM_ACCEPTED' THEN message_id>0 ELSE message_id IS NULL END) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid delivery outcome' USING ERRCODE='22023'; END IF;
  UPDATE public.telegram_credential_deliveries d SET state=outcome,resolved_at=clock_timestamp(),
    telegram_message_id=message_id
  FROM public.telegram_checkouts t,public.commerce_delivery_keys k
  WHERE t.bot_id=bot AND t.order_id=checkout AND d.order_id=checkout AND k.order_id=checkout
    AND k.generation=d.generation AND k.key_id=key_identity AND d.state='SENDING';
END $$;

CREATE FUNCTION public.telegram_expire_deliveries(bot bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN; END IF;
  WITH stale AS (
    SELECT d.order_id,d.generation FROM public.telegram_credential_deliveries d
    JOIN public.telegram_checkouts t ON t.order_id=d.order_id
    WHERE t.bot_id=bot AND d.state IN ('PENDING','SENDING')
      AND coalesce(d.attempted_at,d.created_at)<=clock_timestamp()-interval '1 minute'
    ORDER BY d.created_at LIMIT 25 FOR UPDATE OF d SKIP LOCKED
  )
  UPDATE public.telegram_credential_deliveries d SET
    state=CASE WHEN d.state='SENDING' THEN 'UNCERTAIN' ELSE 'RECOVERY_REQUIRED' END,resolved_at=clock_timestamp()
  FROM stale s WHERE (d.order_id,d.generation)=(s.order_id,s.generation);
END $$;

CREATE FUNCTION public.telegram_recover_key(bot bigint,buyer bigint,reference_code text,operation uuid,
  new_key uuid,key_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  checkout uuid;
  purchase record;
  prior public.telegram_credential_deliveries;
  result jsonb;
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN NULL; END IF;
  PERFORM public.commerce_lock();
  SELECT order_id INTO checkout FROM public.telegram_checkouts
    WHERE (bot_id,buyer_id,customer_reference)=(bot,buyer,reference_code);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO purchase FROM public.telegram_delivery_purchase(bot,checkout);
  IF NOT FOUND OR purchase.buyer_id<>buyer THEN RETURN NULL; END IF;
  SELECT * INTO prior FROM public.telegram_credential_deliveries WHERE order_id=checkout
    ORDER BY generation DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR prior.generation>=6 OR prior.state IN ('PENDING','SENDING')
    OR prior.resolved_at>clock_timestamp()-interval '1 minute'
    OR EXISTS (SELECT 1 FROM public.commerce_delivery_keys d WHERE d.order_id=checkout AND d.reissue_operation=operation)
    THEN RETURN NULL; END IF;
  result:=public.commerce_reissue_key_fixture(purchase.customer_id,purchase.entitlement_id,prior.generation,
    operation,new_key,key_digest);
  IF (result->>'created')::boolean THEN
    INSERT INTO public.telegram_credential_deliveries(order_id,generation) VALUES(checkout,prior.generation+1);
  END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.telegram_paid_references(bot bigint,buyer bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_agg(q.customer_reference ORDER BY q.created_at DESC),'[]'::jsonb)
  FROM (
    SELECT t.customer_reference,o.created_at FROM public.telegram_checkouts t
    JOIN public.commerce_orders o ON o.id=t.order_id
    JOIN public.telegram_customer_identities i ON (i.telegram_user_id,i.customer_id)=(t.buyer_id,o.customer_id)
    JOIN public.clients c ON c.id=i.customer_id AND c.active
    WHERE public.telegram_test_database() AND (t.bot_id,t.buyer_id)=(bot,buyer)
      AND o.status IN ('PAID_PENDING_FULFILLMENT','FULFILLED')
    ORDER BY o.created_at DESC,o.id DESC LIMIT 5
  ) q;
$$;

CREATE OR REPLACE FUNCTION public.commerce_assert_fulfillment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  order_key uuid;
BEGIN
  IF TG_TABLE_NAME='commerce_orders' THEN
    order_key:=NEW.id;
  ELSIF TG_TABLE_NAME='entitlements' THEN
    IF NEW.grant_actor IS NOT NULL THEN RETURN NULL; END IF;
    SELECT order_id INTO order_key FROM public.commerce_fulfillments WHERE entitlement_id=NEW.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Paid Subscription requires fulfillment' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='commerce_delivery_keys' THEN
    order_key:=NEW.order_id;
    IF NOT EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f JOIN public.entitlements e ON e.id=f.entitlement_id
      JOIN public.api_keys k ON k.id=NEW.key_id
      WHERE f.order_id=order_key AND k.client_id=e.client_id AND k.expires_at=e.expires_at
        AND k.policy_type='RESTRICTED' AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id
        AND (NEW.generation=1 OR EXISTS (SELECT 1 FROM public.commerce_delivery_keys prior
          JOIN public.api_keys previous_key ON previous_key.id=prior.key_id
          WHERE prior.order_id=order_key AND prior.generation=NEW.generation-1
            AND NOT previous_key.active AND previous_key.revoked_at IS NOT NULL))
    ) THEN RAISE EXCEPTION 'Invalid credential generation provenance' USING ERRCODE='23514'; END IF;
  ELSE
    order_key:=NEW.order_id;
  END IF;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=order_key;
  IF o.internal_grant OR o.reason='COMPLIMENTARY_GRANT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f
      JOIN public.entitlements e ON e.id=f.entitlement_id
      JOIN public.commerce_delivery_keys d ON (d.order_id,d.generation,d.key_id)=(o.id,1,f.initial_key_id)
      JOIN public.commerce_order_events a ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'FULFILLED')
      WHERE f.order_id=o.id AND f.payment_id IS NULL AND e.grant_actor IS NULL
        AND a.reason=o.reason AND e.commercial_kind='SUBSCRIPTION'
        AND CASE WHEN o.internal_grant THEN e.grant_reference='internal:'||o.id
          ELSE o.claim_state='ALLOCATED' AND f.allowance_id IS NOT NULL AND f.profile_id IS NOT NULL
            AND e.grant_reference IN (o.operation_key||':auto',o.operation_key||':'||o.source_id)
            AND EXISTS (SELECT 1 FROM public.plan_versions v WHERE v.id=o.plan_version_id
              AND (v.price_amount,v.currency)=(o.price_amount,o.currency))
          END
        AND e.starts_at=e.activated_at AND e.activated_at=f.fulfilled_at AND a.occurred_at=f.fulfilled_at
        AND e.expires_at=e.starts_at+make_interval(secs=>o.duration_seconds)
    ) THEN RAISE EXCEPTION 'Incomplete subscription grant provenance' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  IF o.status IN ('PAID_PENDING_FULFILLMENT','FULFILLED') AND NOT EXISTS (
    SELECT 1 FROM public.commerce_payment_facts p JOIN public.commerce_order_events a
      ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
    JOIN public.commerce_order_events v
      ON (v.order_id,v.claim_generation,v.event)=(o.id,o.claim_generation,'PAYMENT_VERIFIED')
    WHERE p.order_id=o.id AND p.exception IS NULL AND (CASE WHEN o.telegram_test THEN p.verification_method='TELEGRAM_TEST' AND EXISTS (
        SELECT 1 FROM public.telegram_payment_observations observation WHERE observation.order_id=o.id
          AND observation.disposition='MATCHED' AND observation.digest=p.evidence_digest)
      ELSE p.verification_method<>'TELEGRAM_TEST' AND (p.verification_method='SYNTHETIC_FIXTURE')=o.synthetic END) AND p.amount=o.price_amount AND p.amount>0 AND p.currency=o.currency
      AND (CASE WHEN o.telegram_test THEN p.succeeded_at>=date_trunc('second',a.occurred_at)
        ELSE p.succeeded_at>=a.occurred_at AND p.succeeded_at<o.payment_deadline END) AND p.verified_at=v.occurred_at
      AND EXISTS (SELECT 1 FROM public.commerce_payment_events event WHERE event.payment_id=p.id)
  ) THEN RAISE EXCEPTION 'Order requires verified payment' USING ERRCODE='23514'; END IF;
  IF o.status='FULFILLED' THEN
    IF o.telegram_test AND NOT EXISTS (
      SELECT 1 FROM public.telegram_credential_deliveries d WHERE (d.order_id,d.generation)=(o.id,1)
    ) THEN RAISE EXCEPTION 'Telegram delivery obligation required' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f
      JOIN public.commerce_payment_facts p ON p.id=f.payment_id AND p.exception IS NULL
      JOIN public.entitlements e ON e.id=f.entitlement_id
      JOIN public.commerce_delivery_keys d ON (d.order_id,d.generation,d.key_id)=(o.id,1,f.initial_key_id)
      JOIN public.api_keys k ON k.id=d.key_id
      JOIN public.commerce_order_events a ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'FULFILLED')
      WHERE f.order_id=o.id AND o.claim_state='ALLOCATED' AND e.grant_actor IS NULL
        AND e.grant_reference='paid:'||o.id AND e.commercial_kind='SUBSCRIPTION'
        AND e.starts_at=p.succeeded_at AND e.expires_at=e.starts_at+make_interval(secs=>o.duration_seconds)
        AND e.activated_at=f.fulfilled_at AND a.occurred_at=f.fulfilled_at AND e.activated_at>=p.verified_at
        AND k.client_id=e.client_id AND k.expires_at=e.expires_at AND k.policy_type='RESTRICTED'
        AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id
    ) THEN RAISE EXCEPTION 'Incomplete fulfillment provenance' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME IN ('entitlements','commerce_fulfillments') THEN
    RAISE EXCEPTION 'Fulfillment requires an allocated Order' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_commerce_read(kind text,page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000
    AND kind IN ('checkouts','observations')) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid Telegram commerce page' USING ERRCODE='22023';
  END IF;
  IF kind='checkouts' THEN
    SELECT jsonb_agg(jsonb_build_object('id',o.id,'orderStatus',o.status,'claimState',o.claim_state,
      'invoiceState',t.invoice_state,'paymentState',CASE
        WHEN public.telegram_payment_conflicted(o.id) THEN 'RECONCILIATION_REQUIRED'
        WHEN fact.id IS NOT NULL THEN 'VERIFIED_PAID'
        WHEN p.id IS NOT NULL THEN 'VERIFIED_AWAITING_ASSOCIATION'
        WHEN o.exposure='POSSIBLE' THEN 'UNRESOLVED' ELSE 'UNPAID' END,
      'requiresReview', coalesce(o.status='PAYMENT_RECONCILIATION' OR work.reason NOT IN ('PROCESSING','DATABASE_RETRY','FULFILLED')
        OR delivery.state IN ('FAILED','UNCERTAIN','RECOVERY_REQUIRED') OR public.telegram_payment_conflicted(o.id) OR EXISTS (SELECT 1 FROM public.telegram_payment_observations x
        WHERE x.order_id=o.id AND x.disposition NOT IN ('MATCHED','REPLAY'))
        OR (p.id IS NOT NULL AND (to_timestamp((p.evidence->>'time')::bigint)>=o.payment_deadline
          OR s.status<>'ACTIVE' OR s.expires_at<to_timestamp((p.evidence->>'time')::bigint)+make_interval(secs=>o.duration_seconds)
          OR NOT EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=o.source_id
            AND (r.current_profile_id,r.credential_revision_id)=(o.profile_id,o.credential_revision_id)))),false),
      'reference',t.customer_reference,'environment','test','syntheticOnly',true,
      'fulfillmentState',CASE WHEN receipt.id IS NOT NULL THEN 'FULFILLED' WHEN work.reason='PROCESSING' AND work.next_attempt_at>statement_timestamp() THEN 'PROCESSING'
        WHEN work.next_attempt_at IS NOT NULL OR o.status='PAID_PENDING_FULFILLMENT' AND work.order_id IS NULL THEN 'AWAITING_FULFILLMENT'
        WHEN work.order_id IS NOT NULL THEN 'NEEDS_ATTENTION' ELSE 'NOT_STARTED' END,
      'fulfillmentAttempts',coalesce(work.attempts,0),'lastFulfillmentAttemptAt',work.attempted_at,'nextFulfillmentAttemptAt',work.next_attempt_at,
      'fulfillmentReason',work.reason,'fulfilledAt',receipt.fulfilled_at,'subscriptionId',receipt.entitlement_id,
      'allowanceId',o.allowance_id,'allocationId',receipt.id,'assignmentId',receipt.assignment_id,
      'keyId',delivery.key_id,'deliveryGeneration',delivery.generation,'deliveryState',coalesce(delivery.state,'NOT_STARTED'),
      'deliveryAttemptedAt',delivery.attempted_at,'deliveryResolvedAt',delivery.resolved_at,
      'customerId',coalesce(o.customer_id,i.customer_id),'customerName',c.name,'planName',plan.name,'planVersionId',o.plan_version_id,
      'sourceId',o.source_id,'sourceName',s.name,'amount',o.price_amount::text,'durationSeconds',o.duration_seconds,
      'chargeId',p.charge_id,'eventTime',to_timestamp((p.evidence->>'time')::bigint),
      'paymentDeadline',o.payment_deadline,'approvalConfirmedAt',t.approval_confirmed_at,'termsVersion',t.terms_version)
      ORDER BY o.created_at DESC,o.id DESC) INTO result
    FROM (SELECT entry.* FROM public.telegram_checkouts t JOIN public.commerce_orders entry ON entry.id=t.order_id
      ORDER BY entry.created_at DESC,entry.id DESC LIMIT page_limit OFFSET page_offset) o
    JOIN public.telegram_checkouts t ON t.order_id=o.id
    JOIN public.plans plan ON plan.id=o.plan_id JOIN public.sources s ON s.id=o.source_id
    LEFT JOIN public.telegram_customer_identities i ON i.telegram_user_id=t.buyer_id
    LEFT JOIN public.clients c ON c.id=coalesce(o.customer_id,i.customer_id)
    LEFT JOIN public.telegram_payment_observations p ON p.order_id=o.id AND p.disposition='MATCHED'
    LEFT JOIN public.commerce_payment_facts fact ON fact.order_id=o.id
    LEFT JOIN public.telegram_fulfillment_work work ON work.order_id=o.id
    LEFT JOIN public.commerce_fulfillments receipt ON receipt.order_id=o.id
    LEFT JOIN LATERAL (
      SELECT d.*,k.key_id FROM public.telegram_credential_deliveries d
      JOIN public.commerce_delivery_keys k USING(order_id,generation)
      WHERE d.order_id=o.id ORDER BY d.generation DESC LIMIT 1
    ) delivery ON true;
  ELSE
    SELECT jsonb_agg(jsonb_build_object('id',p.id,'checkoutId',p.order_id,'environment',p.environment,
      'botId',p.bot_id::text,'buyerId',p.evidence->>'buyer','chargeId',p.charge_id,'amount',p.evidence->>'amount',
      'currency',p.evidence->>'currency','eventKey',p.event_key,'origin',p.evidence->>'origin',
      'eventTime',p.evidence->>'time','recordedAt',p.recorded_at,'disposition',p.disposition)
      ORDER BY p.recorded_at DESC,p.id DESC) INTO result
    FROM (SELECT * FROM public.telegram_payment_observations
      ORDER BY recorded_at DESC,id DESC LIMIT page_limit OFFSET page_offset) p;
  END IF;
  RETURN jsonb_build_object('data',coalesce(result,'[]'::jsonb),'limit',page_limit,'offset',page_offset);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_fulfillment_result(f public.commerce_fulfillments,created boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('outcome','FULFILLED','created',created,'orderId',f.order_id,'customerId',f.customer_id,
    'paymentId',f.payment_id,'allocationId',f.id,'entitlementId',f.entitlement_id,'fulfilledAt',f.fulfilled_at,
    'keyId',d.key_id,'generation',d.generation,
    'keyLifecycle',public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,statement_timestamp()),
    'subscriptionLifecycle',public.admin_subscription_lifecycle(e.status,e.revoked_at,e.expires_at,false,statement_timestamp()),
    'delivery',CASE
      WHEN d.acknowledged_at IS NOT NULL THEN 'ACKNOWLEDGED' WHEN d.authorized_at IS NOT NULL THEN 'UNCERTAIN' ELSE 'REQUIRED' END)
    || CASE WHEN EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.id=f.order_id
      AND o.reason='COMPLIMENTARY_GRANT') THEN '{"grantOrigin":"COMPLIMENTARY"}'::jsonb ELSE '{}'::jsonb END
    || CASE WHEN tg.state IS NOT NULL THEN jsonb_build_object('telegramDeliveryState',tg.state) ELSE '{}'::jsonb END
  FROM public.commerce_delivery_keys d JOIN public.api_keys k ON k.id=d.key_id
  JOIN public.entitlements e ON e.id=f.entitlement_id
  LEFT JOIN public.telegram_credential_deliveries tg USING(order_id,generation) WHERE d.order_id=f.order_id ORDER BY d.generation DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.commerce_dashboard_fulfillment(kind text,identity_key uuid,page_limit integer,page_offset integer,
  customer_key uuid,order_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE data jsonb;
BEGIN
  IF (kind IN ('payments','obligations','allocations') AND page_limit BETWEEN 1 AND 100
    AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid fulfillment page' USING ERRCODE='22023'; END IF;
  IF kind='allocations' THEN
    SELECT coalesce(jsonb_agg(q.metadata ORDER BY q.fulfilled_at DESC,q.id DESC),'[]'::jsonb) INTO data FROM (
      SELECT f.fulfilled_at,f.id,public.commerce_fulfillment_result(f,false)||jsonb_build_object(
        'sourceId',f.source_id,'allowanceId',f.allowance_id,'claimGeneration',f.claim_generation,
        'customerName',c.name,'sourceName',s.name,'planVersionId',f.plan_version_id,'assignmentId',f.assignment_id,'syntheticOnly',o.synthetic,'internalGrant',o.internal_grant,'credentialRevisionId',f.credential_revision_id) AS metadata
      FROM public.commerce_fulfillments f JOIN public.commerce_orders o ON o.id=f.order_id
      JOIN public.clients c ON c.id=f.customer_id JOIN public.sources s ON s.id=f.source_id
      WHERE (identity_key IS NULL OR f.order_id=identity_key)
        AND (customer_key IS NULL OR f.customer_id=customer_key) AND (order_key IS NULL OR f.order_id=order_key)
      ORDER BY f.fulfilled_at DESC,f.id DESC LIMIT page_limit OFFSET page_offset
    ) q;
  ELSE
    SELECT coalesce(jsonb_agg(q.metadata ORDER BY q.verified_at DESC,q.id DESC),'[]'::jsonb) INTO data FROM (
      SELECT p.verified_at,p.id,public.commerce_payment_result(p)||jsonb_build_object(
        'customerName',c.name,'provider',p.provider,'merchantRealm',p.merchant_realm,'amount',p.amount::text,'currency',p.currency,
        'succeededAt',p.succeeded_at,'receivedAt',p.received_at,'verifiedAt',p.verified_at,'verificationMethod',p.verification_method,'verifyingAdminId',p.verifying_admin_id,
        'fulfillment',CASE WHEN f.id IS NOT NULL THEN 'FULFILLED' WHEN p.exception IS NOT NULL OR
          (r.payment_id IS NOT NULL AND r.next_retry_at IS NULL) OR
          (tw.order_id IS NOT NULL AND tw.next_attempt_at IS NULL) THEN 'REVIEW' ELSE 'OUTSTANDING' END,
        'reason',CASE WHEN f.id IS NULL THEN coalesce(p.exception,tw.reason,r.reason) END,
        'nextRetryAt',CASE WHEN f.id IS NULL THEN coalesce(tw.next_attempt_at,r.next_retry_at) END) AS metadata
      FROM public.commerce_payment_facts p JOIN public.clients c ON c.id=p.customer_id
      LEFT JOIN public.commerce_fulfillments f ON f.payment_id=p.id
      LEFT JOIN public.commerce_fulfillment_retries r ON r.payment_id=p.id
      LEFT JOIN public.telegram_fulfillment_work tw ON tw.order_id=p.order_id
      WHERE (identity_key IS NULL OR p.id=identity_key) AND (kind<>'obligations' OR f.id IS NULL)
        AND (customer_key IS NULL OR p.customer_id=customer_key) AND (order_key IS NULL OR p.order_id=order_key)
      ORDER BY p.verified_at DESC,p.id DESC LIMIT page_limit OFFSET page_offset
    ) q;
  END IF;
  IF identity_key IS NOT NULL THEN
    IF jsonb_array_length(data)=0 THEN RAISE EXCEPTION 'Fulfillment metadata unavailable' USING ERRCODE='P0002'; END IF;
    RETURN data->0;
  END IF;
  RETURN jsonb_build_object('data',data,'limit',page_limit,'offset',page_offset);
END $$;

REVOKE ALL ON TABLE public.telegram_fulfillment_work,public.telegram_credential_deliveries FROM PUBLIC;
REVOKE ALL ON FUNCTION public.telegram_test_stock(uuid,text[]),
    public.telegram_lease_fulfillment(bigint),
    public.telegram_fulfill(bigint,uuid,uuid,uuid,text,text[]),
    public.telegram_fulfillment_retry(bigint,uuid,uuid),
    public.telegram_begin_delivery(bigint,uuid,uuid),
    public.telegram_finish_delivery(bigint,uuid,uuid,text,bigint),
    public.telegram_expire_deliveries(bigint),
    public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text),
    public.telegram_paid_references(bigint,bigint),
    public.telegram_test_database(),
    public.telegram_payment_conflicted(uuid),
    public.telegram_delivery_purchase(bigint,uuid),
    public.commerce_fulfill_scoped(uuid,uuid,text,text[],boolean,bigint) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.telegram_test_stock(uuid,text[]),
    public.telegram_lease_fulfillment(bigint),
    public.telegram_fulfill(bigint,uuid,uuid,uuid,text,text[]),
    public.telegram_fulfillment_retry(bigint,uuid,uuid),
    public.telegram_begin_delivery(bigint,uuid,uuid),
    public.telegram_finish_delivery(bigint,uuid,uuid,text,bigint),
    public.telegram_expire_deliveries(bigint),
    public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text),
    public.telegram_paid_references(bigint,bigint) TO source_admin;
  END IF;
END $$;
