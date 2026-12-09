-- Durable, single-purchase commercial Stars pilot. Only the database owner provisions the scope.
SELECT pg_advisory_xact_lock(725190133);

CREATE TABLE public.telegram_live_pilot (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  bot_id bigint NOT NULL CHECK (bot_id>0),
  buyer_id bigint NOT NULL CHECK (buyer_id>0),
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions,
  max_stars bigint NOT NULL CHECK (max_stars BETWEEN 1 AND 999999999999),
  gateway_base_url text NOT NULL,
  terms_url text NOT NULL,
  provisioned_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON public.telegram_live_pilot FROM PUBLIC;

ALTER TABLE public.telegram_checkouts DROP CONSTRAINT telegram_checkouts_terms_version_check,
  ADD CONSTRAINT telegram_checkouts_terms_version_check CHECK (terms_version IN ('test-v1','live-v1')),
  DROP CONSTRAINT telegram_checkouts_invoice_state_check,
  ADD CONSTRAINT telegram_checkouts_invoice_state_check CHECK (
    invoice_state IN ('NOT_ATTEMPTED','DISPATCH_UNCERTAIN','SENT','REJECTED'));
-- Shared fence for refund intent, fulfillment and delivery.
CREATE TABLE public.telegram_refunds (
  order_id uuid PRIMARY KEY REFERENCES public.telegram_checkouts,
  actor_id uuid REFERENCES public.admin_users,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL CHECK (state IN ('REQUESTED','DISPATCHING','UNCERTAIN','REJECTED','CONFIRMED')),
  attempted_at timestamptz,
  finalized_at timestamptz,
  confirmation text CHECK (confirmation IN ('REFUND_API','REFUND_UPDATE','STARS_HISTORY')),
  CHECK ((state='CONFIRMED')=(confirmation IS NOT NULL))
);
REVOKE ALL ON public.telegram_refunds FROM PUBLIC;

CREATE UNIQUE INDEX telegram_one_live_checkout ON public.telegram_checkouts ((true)) WHERE terms_version='live-v1';

ALTER TABLE public.commerce_orders DROP CONSTRAINT commerce_orders_operation_key_check,
  ADD CONSTRAINT commerce_orders_operation_key_check CHECK (
    operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    OR operation_key ~ '^telegram-live/[0-9]+:[0-9]+:[A-Za-z0-9_-]{16}$'),
  DROP CONSTRAINT commerce_order_telegram_scope,
  ADD CONSTRAINT commerce_order_telegram_scope CHECK (
    (customer_id IS NOT NULL OR telegram_test OR operation_key LIKE 'telegram-live/%')
    AND (NOT (telegram_test OR operation_key LIKE 'telegram-live/%') OR
      (synthetic=telegram_test AND NOT internal_grant
        AND (status IN ('PAID_PENDING_FULFILLMENT','FULFILLED'))=(customer_id IS NOT NULL))));
ALTER TABLE public.commerce_order_events DROP CONSTRAINT commerce_order_events_reason_check,
  ADD CONSTRAINT commerce_order_events_reason_check CHECK (reason IN (
    'SYNTHETIC_CHECKOUT','SYNTHETIC_EXPOSURE','EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED',
    'EXPIRY_EXPOSED','CANCEL_EXPOSED','SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED',
    'OPERATIONAL_CHECKOUT','OWNER_PAYMENT_ATTEMPT','TELEGRAM_PRECHECKOUT','PAYMENT_VERIFIED',
    'FULFILLED','INTERNAL_GRANT','COMPLIMENTARY_GRANT'));

ALTER TABLE public.commerce_payment_facts DROP CONSTRAINT commerce_payment_verifier,
  ADD CONSTRAINT commerce_payment_verifier CHECK (
    (verification_method IN ('SYNTHETIC_FIXTURE','TELEGRAM_TEST','TELEGRAM_STARS') AND verifying_admin_id IS NULL)
    OR (verification_method='OWNER_VERIFIED' AND verifying_admin_id IS NOT NULL));

CREATE FUNCTION public.telegram_live_database() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT current_database()='shop_tns_telegram_pilot'
    AND inet_server_addr() IS NOT NULL;
$$;

CREATE FUNCTION public.telegram_realm_for_bot(bot bigint) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN public.telegram_test_database() THEN 'test'
    WHEN public.telegram_live_database() AND EXISTS (SELECT 1 FROM public.telegram_live_pilot WHERE bot_id=bot)
    THEN 'prod' END;
$$;

CREATE FUNCTION public.telegram_live_scope(bot bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('buyer',buyer_id::text,'version',plan_version_id,'maxStars',max_stars::text,
    'gateway',gateway_base_url,'terms',terms_url)
  FROM public.telegram_live_pilot WHERE bot_id=bot AND public.telegram_live_database();
$$;

CREATE FUNCTION public.telegram_verification(realm text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE realm WHEN 'test' THEN 'TELEGRAM_TEST' WHEN 'prod' THEN 'TELEGRAM_STARS' END;
$$;

CREATE FUNCTION public.telegram_merchant(realm text,bot bigint) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT (CASE realm WHEN 'test' THEN 'test-' WHEN 'prod' THEN 'live-' END)||bot;
$$;

CREATE FUNCTION public.telegram_live_invoice_rejected(bot bigint,checkout uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  UPDATE public.telegram_checkouts SET invoice_state='REJECTED'
  WHERE order_id=checkout AND bot_id=bot AND terms_version='live-v1'
    AND public.telegram_realm_for_bot(bot)='prod'
    AND invoice_state='DISPATCH_UNCERTAIN' AND precheckout_id IS NULL;
$$;


CREATE OR REPLACE FUNCTION public.telegram_reserve(bot bigint,buyer bigint,version_key uuid,operation text,approved text[],realm text,gateway_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  v public.plan_versions;
  quote jsonb;
  picked jsonb;
  checked timestamptz;
  customer_active boolean;
BEGIN
  PERFORM public.commerce_lock();
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM realm OR realm IS NULL THEN RETURN NULL; END IF;
  IF realm='prod' AND NOT EXISTS (
    SELECT 1 FROM public.telegram_live_pilot WHERE (bot_id,buyer_id,plan_version_id,gateway_base_url)=
      (bot,buyer,version_key,gateway_url)) THEN RETURN NULL; END IF;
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
  IF realm='prod' AND EXISTS (SELECT 1 FROM public.telegram_checkouts WHERE terms_version='live-v1')
    THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.plan_versions WHERE id=version_key AND currency='XTR'
    AND price_amount BETWEEN 1 AND 999999999999 AND duration_seconds>0;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF realm='prod' AND v.price_amount>(SELECT max_stars FROM public.telegram_live_pilot WHERE singleton)
    THEN RETURN NULL; END IF;
  quote := public.commerce_quote(v.plan_id,v.id,approved,realm='test');
  picked := quote->'candidate';
  IF (quote->>'planVersionId')::uuid IS DISTINCT FROM v.id OR picked IS NULL OR picked='null'::jsonb THEN RETURN NULL; END IF;
  checked := (quote->>'evaluatedAt')::timestamptz;
  INSERT INTO public.commerce_orders(operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
    price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
    credential_revision_id,created_at,payment_deadline,synthetic,telegram_test)
  VALUES((CASE realm WHEN 'test' THEN 'telegram:' ELSE 'telegram-live/' END)||bot||':'||buyer||':'||operation,v.plan_id,v.id,v.product_id,v.service_tier_id,v.duration_seconds,
    v.price_amount,v.currency,(quote->>'checkoutPolicyRevision')::integer,(quote->>'holdSeconds')::integer,
    (picked->>'safetyMarginSeconds')::integer,(picked->>'sourceId')::uuid,(picked->>'allowanceId')::uuid,
    (picked->>'profileId')::uuid,(picked->>'credentialRevisionId')::uuid,checked,
    checked+make_interval(secs=>(quote->>'holdSeconds')::integer),realm='test',realm='test') RETURNING * INTO o;
  INSERT INTO public.telegram_checkouts(order_id,bot_id,buyer_id,action_key,terms_version)
    VALUES(o.id,bot,buyer,operation,CASE realm WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END);
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'RESERVED','OPERATIONAL_CHECKOUT',checked);
  RETURN jsonb_build_object('id',o.id,'amount',o.price_amount,'duration',o.duration_seconds,
    'title',(SELECT p.name FROM public.plans p WHERE p.id=o.plan_id));
END $$;

CREATE OR REPLACE FUNCTION public.telegram_reserve(bot bigint,buyer bigint,version_key uuid,operation text,approved text[])
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_reserve(bot,buyer,version_key,operation,approved,'test',NULL);
$$;

CREATE OR REPLACE FUNCTION public.telegram_authorize(bot bigint,buyer bigint,checkout uuid,query_key text,
    amount bigint,currency_code text,approved text[],realm text,gateway_url text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t public.telegram_checkouts;
  o public.commerce_orders;
  verdict jsonb;
  checked timestamptz;
  customer_active boolean;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM realm OR realm IS NULL THEN RETURN false; END IF;
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  SELECT * INTO t FROM public.telegram_checkouts WHERE order_id=checkout AND (bot_id,buyer_id)=(bot,buyer) FOR UPDATE;
  IF NOT FOUND OR t.invoice_state NOT IN ('DISPATCH_UNCERTAIN','SENT') OR query_key IS NULL OR query_key='' THEN RETURN false; END IF;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=checkout FOR UPDATE;
  IF o.status<>'PENDING_PAYMENT' OR (o.price_amount,o.currency) IS DISTINCT FROM (amount,currency_code)
    OR o.payment_deadline<=clock_timestamp() THEN RETURN false; END IF;
  IF t.terms_version IS DISTINCT FROM (CASE realm WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END) OR
    (realm='prod' AND NOT EXISTS (SELECT 1 FROM public.telegram_live_pilot
      WHERE (bot_id,buyer_id,plan_version_id,gateway_base_url)=(bot,buyer,o.plan_version_id,gateway_url)
        AND o.price_amount<=max_stars)) THEN RETURN false; END IF;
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
  IF ((verdict->>'preliminaryCandidate')::boolean AND (verdict->>'syntheticOnly')::boolean=(realm='test')
    AND (realm='test' OR (verdict->>'preliminaryPublicInventoryEligible')::boolean) AND (verdict->>'profileId')::uuid=o.profile_id
    AND (verdict->>'allowanceId')::uuid=o.allowance_id) IS DISTINCT FROM true THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_payment_observations WHERE order_id=checkout) THEN RETURN false; END IF;
  IF t.precheckout_id IS NOT NULL THEN RETURN t.precheckout_id=query_key; END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_checkouts WHERE bot_id=bot AND precheckout_id=query_key) THEN RETURN false; END IF;
  UPDATE public.telegram_checkouts SET precheckout_id=query_key WHERE order_id=checkout;
  UPDATE public.commerce_orders SET exposure='POSSIBLE',attempt_id=gen_random_uuid() WHERE id=checkout;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED',CASE realm WHEN 'prod' THEN 'TELEGRAM_PRECHECKOUT' ELSE 'OWNER_PAYMENT_ATTEMPT' END,checked);
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_authorize(bot bigint,buyer bigint,checkout uuid,query_key text,
    amount bigint,currency_code text,approved text[])
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_authorize(bot,buyer,checkout,query_key,amount,currency_code,approved,'test',NULL);
$$;

CREATE OR REPLACE FUNCTION public.telegram_observe(realm text,bot bigint,event_id text,raw jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  checkout uuid;
  o public.commerce_orders;
  t public.telegram_checkouts;
  historic public.telegram_payment_observations;
  prior public.telegram_payment_observations;
  canonical jsonb := raw - 'origin';
  checksum text := encode(sha256(convert_to(raw::text,'UTF8')),'hex');
  charge text := coalesce(raw->>'charge','');
  decision text;
  result public.telegram_payment_observations;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO result FROM public.telegram_payment_observations
    WHERE (environment,bot_id,event_key,digest)=(realm,bot,event_id,checksum);
  IF FOUND THEN RETURN jsonb_build_object('id',result.order_id,'state',result.disposition,'replayed',true); END IF;
  IF realm=public.telegram_realm_for_bot(bot) AND raw->>'payload' ~ '^tns1_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    SELECT * INTO t FROM public.telegram_checkouts WHERE bot_id=bot AND terms_version=CASE realm WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END
      AND order_id=substring(raw->>'payload',6)::uuid;
    checkout := t.order_id;
  END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE id=checkout;
  SELECT * INTO historic FROM public.telegram_payment_observations
    WHERE environment=realm AND bot_id=bot AND event_key=event_id LIMIT 1;
  SELECT * INTO prior FROM public.telegram_payment_observations
    WHERE environment=realm AND bot_id=bot AND charge_id=charge AND charge<>''
      AND NOT (evidence->>'origin'='history' AND evidence->>'payload' IS NULL AND disposition='UNKNOWN_CHECKOUT'
        AND (evidence - CASE WHEN realm='prod' THEN ARRAY['origin','payload','time'] ELSE ARRAY['origin','payload'] END)
          =(raw - CASE WHEN realm='prod' THEN ARRAY['origin','payload','time'] ELSE ARRAY['origin','payload'] END))
    ORDER BY (disposition='MATCHED') DESC,recorded_at,id LIMIT 1;
  decision := CASE
    WHEN historic.id IS NOT NULL THEN 'EVENT_CONFLICT'
    WHEN prior.disposition='MATCHED' AND (prior.evidence-'origin'=canonical
      OR (realm='prod' AND prior.evidence->>'origin'<>raw->>'origin'
        AND (prior.evidence-ARRAY['origin','time'])=(raw-ARRAY['origin','time']))
      OR (raw->>'origin'='history' AND raw->>'payload' IS NULL
        AND (prior.evidence - CASE WHEN realm='prod' THEN ARRAY['origin','payload','time'] ELSE ARRAY['origin','payload'] END)
         =(raw - CASE WHEN realm='prod' THEN ARRAY['origin','payload','time'] ELSE ARRAY['origin','payload'] END))) THEN 'REPLAY'
    WHEN prior.id IS NOT NULL THEN 'CHARGE_CONFLICT'
    WHEN checkout IS NULL THEN 'UNKNOWN_CHECKOUT'
    WHEN t.precheckout_id IS NULL OR o.claim_state='RELEASED' THEN 'NO_AUTHORIZED_RESERVATION'
    WHEN EXISTS (SELECT 1 FROM public.telegram_payment_observations WHERE order_id=checkout AND disposition='MATCHED')
      THEN 'ADDITIONAL_PAYMENT'
    WHEN raw->>'buyer' IS DISTINCT FROM t.buyer_id::text THEN 'BUYER_MISMATCH'
    WHEN raw->>'currency' IS DISTINCT FROM 'XTR' OR raw->>'amount' IS DISTINCT FROM o.price_amount::text
      OR raw->>'fraction' IS DISTINCT FROM '0' THEN 'AMOUNT_MISMATCH'
    WHEN raw->>'eligible' IS DISTINCT FROM 'true' OR length(charge) NOT BETWEEN 1 AND 512
      OR NOT coalesce(raw->>'time' ~ '^[0-9]{1,11}$',false) THEN 'UNSUPPORTED_EVIDENCE'
    ELSE 'MATCHED' END;
  IF decision='MATCHED' AND NOT EXISTS (
    SELECT 1 FROM public.commerce_order_events a WHERE a.order_id=checkout AND a.event='EXPOSURE_AUTHORIZED'
      AND to_timestamp((raw->>'time')::bigint)>=date_trunc('second',a.occurred_at)
      AND to_timestamp((raw->>'time')::bigint)<=clock_timestamp()
  ) THEN decision := 'UNEXPECTED_PAYMENT_TIME'; END IF;
  INSERT INTO public.telegram_payment_observations(environment,bot_id,event_key,charge_id,evidence,digest,order_id,disposition)
    VALUES(realm,bot,event_id,charge,raw,checksum,checkout,decision);
  RETURN jsonb_build_object('id',checkout,'state',decision);
END $$;

CREATE OR REPLACE FUNCTION public.telegram_attach_payment(checkout uuid,customer uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  p public.telegram_payment_observations;
  payment uuid;
  checked timestamptz;
  merchant text;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO o FROM public.commerce_orders WHERE id=checkout FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF o.status='PAID_PENDING_FULFILLMENT' THEN RETURN o.customer_id=customer; END IF;
  SELECT * INTO p FROM public.telegram_payment_observations WHERE order_id=checkout AND disposition='MATCHED';
  IF NOT FOUND OR p.environment IS DISTINCT FROM public.telegram_realm_for_bot(p.bot_id)
    OR NOT EXISTS (SELECT 1 FROM public.telegram_checkouts t WHERE t.order_id=checkout AND t.bot_id=p.bot_id
      AND t.terms_version=CASE p.environment WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END)
    OR o.status NOT IN ('PENDING_PAYMENT','PAYMENT_RECONCILIATION') OR o.exposure<>'POSSIBLE'
    OR NOT EXISTS (SELECT 1 FROM public.telegram_customer_identities
      WHERE customer_id=customer AND telegram_user_id=(p.evidence->>'buyer')::bigint) THEN RETURN false; END IF;
  checked := clock_timestamp();
  merchant := public.telegram_merchant(p.environment,p.bot_id);
  UPDATE public.commerce_orders SET customer_id=customer,status='PAID_PENDING_FULFILLMENT',
    reason=CASE WHEN o.synthetic THEN 'SYNTHETIC_PAYMENT_VERIFIED' ELSE 'PAYMENT_VERIFIED' END,payment_closed_at=coalesce(payment_closed_at,checked) WHERE id=checkout;
  INSERT INTO public.commerce_payment_facts(order_id,claim_generation,customer_id,attempt_id,provider,merchant_realm,
    external_transaction_id,amount,currency,succeeded_at,received_at,verified_at,evidence_digest,verification_method)
  VALUES(checkout,o.claim_generation,customer,o.attempt_id,'telegram',merchant,
    encode(sha256(convert_to(p.charge_id,'UTF8')),'hex'),o.price_amount,o.currency,
    to_timestamp((p.evidence->>'time')::bigint),p.recorded_at,checked,p.digest,public.telegram_verification(p.environment)) RETURNING id INTO payment;
  INSERT INTO public.commerce_payment_events(provider,merchant_realm,event_id,payment_id,payload_digest,received_at)
    VALUES('telegram',merchant,p.id::text,payment,p.digest,p.recorded_at);
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'PAYMENT_VERIFIED',CASE WHEN o.synthetic THEN 'SYNTHETIC_PAYMENT_VERIFIED' ELSE 'PAYMENT_VERIFIED' END,checked);
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_checkout_maintenance(bot bigint)
RETURNS TABLE(id uuid,buyer_id text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  pending public.commerce_orders;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN; END IF;
  PERFORM public.commerce_lock();
  FOR pending IN SELECT o.* FROM public.commerce_orders o JOIN public.telegram_checkouts t ON t.order_id=o.id
    WHERE t.bot_id=bot AND t.terms_version=CASE public.telegram_realm_for_bot(bot) WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END AND o.status='PENDING_PAYMENT' AND o.payment_deadline<=clock_timestamp()
    ORDER BY o.payment_deadline LIMIT 25 FOR UPDATE OF o SKIP LOCKED
  LOOP
    PERFORM public.commerce_close_reservation(pending,false,clock_timestamp());
  END LOOP;
  RETURN QUERY
    WITH due AS (
      SELECT t.order_id FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
      JOIN public.telegram_payment_observations p ON p.order_id=t.order_id AND p.disposition='MATCHED'
      WHERE t.bot_id=bot AND p.environment=public.telegram_realm_for_bot(bot) AND p.bot_id=bot AND o.customer_id IS NULL AND t.next_retry_at<=clock_timestamp()
      ORDER BY t.next_retry_at,p.recorded_at LIMIT 10
    )
    UPDATE public.telegram_checkouts t SET next_retry_at=clock_timestamp()+interval '1 minute'
      FROM due WHERE t.order_id=due.order_id RETURNING t.order_id,t.buyer_id::text;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_order_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
  IF (OLD.telegram_test OR OLD.operation_key LIKE 'telegram-live/%') AND NEW.exposure='SYNTHETIC_UNPAID' THEN RAISE EXCEPTION 'Telegram payment requires reconciliation' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason'])
    OR (NEW.customer_id IS DISTINCT FROM OLD.customer_id AND NOT ((OLD.telegram_test OR OLD.operation_key LIKE 'telegram-live/%') AND OLD.customer_id IS NULL AND NEW.status='PAID_PENDING_FULFILLMENT'))
    OR (OLD.attempt_id IS NOT NULL AND NEW.attempt_id IS DISTINCT FROM OLD.attempt_id)
    OR (OLD.payment_closed_at IS NOT NULL AND NEW.payment_closed_at IS DISTINCT FROM OLD.payment_closed_at)
    OR NOT (
      (OLD.status='PENDING_PAYMENT' AND OLD.exposure='NEVER' AND NEW.status='PENDING_PAYMENT' AND NEW.exposure='POSSIBLE')
      OR (OLD.status='PENDING_PAYMENT' AND OLD.exposure=NEW.exposure AND NEW.status IN ('EXPIRED','CANCELLED','PAYMENT_RECONCILIATION'))
      OR (OLD.status='PAYMENT_RECONCILIATION' AND NEW.status IN ('EXPIRED','CANCELLED') AND NEW.exposure='SYNTHETIC_UNPAID')
      OR (OLD.status IN ('PENDING_PAYMENT','PAYMENT_RECONCILIATION') AND OLD.exposure='POSSIBLE'
        AND NEW.exposure='POSSIBLE' AND NEW.status='PAID_PENDING_FULFILLMENT' AND NEW.reason=CASE WHEN OLD.synthetic THEN 'SYNTHETIC_PAYMENT_VERIFIED' ELSE 'PAYMENT_VERIFIED' END)
      OR (OLD.status='PAID_PENDING_FULFILLMENT' AND NEW.exposure='POSSIBLE' AND NEW.status='FULFILLED' AND NEW.reason=CASE WHEN OLD.synthetic THEN 'SYNTHETIC_FULFILLED' ELSE 'FULFILLED' END)
    ) THEN RAISE EXCEPTION 'Invalid Order transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_fulfill_scoped(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[],fixture boolean, telegram_bot bigint)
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
  SELECT * INTO p FROM public.commerce_payment_facts WHERE id=payment_key AND exception IS NULL AND verification_method=CASE WHEN telegram_bot IS NOT NULL THEN public.telegram_verification(public.telegram_realm_for_bot(telegram_bot))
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
  IF (o.synthetic=fixture AND o.telegram_test=(telegram_bot IS NOT NULL AND fixture)
    AND (o.operation_key LIKE 'telegram-live/%')=(telegram_bot IS NOT NULL AND NOT fixture) AND NOT o.internal_grant AND o.status='PAID_PENDING_FULFILLMENT' AND o.claim_state='QUARANTINED' AND o.exposure='POSSIBLE'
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
      'paid:'||o.id,CASE WHEN fixture THEN 'Verified synthetic payment' WHEN telegram_bot IS NOT NULL THEN 'Verified Telegram Stars payment' ELSE 'Owner-verified payment' END,true,'SUBSCRIPTION',checked);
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
    WHERE p.order_id=o.id AND p.exception IS NULL AND (CASE WHEN o.telegram_test OR o.operation_key LIKE 'telegram-live/%' THEN EXISTS (
        SELECT 1 FROM public.telegram_payment_observations observation JOIN public.telegram_checkouts t
          ON (t.order_id,t.bot_id)=(observation.order_id,observation.bot_id)
        WHERE observation.order_id=o.id AND observation.environment=CASE WHEN o.telegram_test THEN 'test' ELSE 'prod' END
          AND p.verification_method=public.telegram_verification(observation.environment)
          AND p.provider='telegram' AND p.merchant_realm=public.telegram_merchant(observation.environment,observation.bot_id)
          AND observation.disposition='MATCHED' AND observation.digest=p.evidence_digest)
      ELSE p.verification_method IN ('OWNER_VERIFIED','SYNTHETIC_FIXTURE') AND (p.verification_method='SYNTHETIC_FIXTURE')=o.synthetic END) AND p.amount=o.price_amount AND p.amount>0 AND p.currency=o.currency
      AND (CASE WHEN o.telegram_test OR o.operation_key LIKE 'telegram-live/%' THEN p.succeeded_at>=date_trunc('second',a.occurred_at)
        ELSE p.succeeded_at>=a.occurred_at AND p.succeeded_at<o.payment_deadline END) AND p.verified_at=v.occurred_at
      AND EXISTS (SELECT 1 FROM public.commerce_payment_events event WHERE event.payment_id=p.id)
  ) THEN RAISE EXCEPTION 'Order requires verified payment' USING ERRCODE='23514'; END IF;
  IF o.status='FULFILLED' THEN
    IF (o.telegram_test OR o.operation_key LIKE 'telegram-live/%') AND NOT EXISTS (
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

CREATE OR REPLACE FUNCTION public.telegram_lease_fulfillment(bot bigint) RETURNS TABLE(order_id uuid,lease_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN; END IF;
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
      JOIN public.commerce_payment_facts p ON p.order_id=o.id AND p.verification_method=public.telegram_verification(public.telegram_realm_for_bot(bot))
      LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=o.id
      WHERE t.bot_id=bot AND o.status='PAID_PENDING_FULFILLMENT'
        AND NOT EXISTS (SELECT 1 FROM public.telegram_refunds r WHERE r.order_id=o.id)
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

CREATE OR REPLACE FUNCTION public.telegram_fulfill(bot bigint,checkout uuid,lease uuid,key_id uuid,key_digest text,approved text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  p public.commerce_payment_facts;
  t public.telegram_checkouts;
  w public.telegram_fulfillment_work;
  result jsonb;
  reason_code text;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN NULL; END IF;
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
  IF (o.telegram_test=(t.terms_version='test-v1') AND o.synthetic=o.telegram_test AND NOT o.internal_grant
      AND t.terms_version=CASE public.telegram_realm_for_bot(bot) WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END
      AND t.precheckout_id IS NOT NULL AND p.exception IS NULL AND p.verification_method=public.telegram_verification(public.telegram_realm_for_bot(bot))
      AND p.provider='telegram' AND p.merchant_realm=public.telegram_merchant(public.telegram_realm_for_bot(bot),bot) AND p.currency='XTR'
      AND p.succeeded_at<o.payment_deadline
      AND NOT public.telegram_payment_conflicted(checkout)
      AND NOT EXISTS (SELECT 1 FROM public.telegram_refunds r WHERE r.order_id=checkout)
      AND EXISTS (SELECT 1 FROM public.telegram_customer_identities i
        WHERE (i.telegram_user_id,i.customer_id)=(t.buyer_id,o.customer_id))
      AND EXISTS (SELECT 1 FROM public.telegram_payment_observations m
        JOIN public.commerce_payment_events pe ON pe.payment_id=p.id AND pe.event_id=m.id::text
        WHERE m.order_id=checkout AND m.environment=public.telegram_realm_for_bot(bot) AND m.bot_id=bot AND m.disposition='MATCHED'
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
      result:=public.commerce_fulfill_scoped(p.id,key_id,key_digest,approved,o.synthetic,bot);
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

CREATE OR REPLACE FUNCTION public.telegram_fulfillment_retry(bot bigint,checkout uuid,lease uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN; END IF;
  PERFORM public.commerce_lock();
  UPDATE public.telegram_fulfillment_work w SET
    reason=CASE WHEN attempts=8 THEN 'DATABASE_RETRY_EXHAUSTED' ELSE 'DATABASE_RETRY' END,
    next_attempt_at=CASE WHEN attempts<8 THEN clock_timestamp()
      +make_interval(secs=>least(900,15*(1<<attempts))) END
  FROM public.telegram_checkouts t WHERE t.order_id=w.order_id AND t.bot_id=bot AND w.order_id=checkout
    AND w.lease_token=lease AND w.reason='PROCESSING';
END $$;

CREATE OR REPLACE FUNCTION public.telegram_delivery_purchase(bot bigint,checkout uuid)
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
  WHERE public.telegram_realm_for_bot(bot) IS NOT NULL AND t.bot_id=bot AND o.id=checkout
    AND t.terms_version=CASE public.telegram_realm_for_bot(bot) WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END
    AND o.status='FULFILLED' AND o.claim_state='ALLOCATED' AND NOT public.telegram_payment_conflicted(o.id)
    AND NOT EXISTS (SELECT 1 FROM public.telegram_refunds r WHERE r.order_id=o.id)
    AND e.status='ACTIVE' AND e.revoked_at IS NULL AND e.activated_at<=statement_timestamp()
    AND e.expires_at>statement_timestamp()
  FOR SHARE OF c,e,s,a;
$$;

CREATE OR REPLACE FUNCTION public.telegram_begin_delivery(bot bigint,checkout uuid,key_identity uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  purchase record;
  key_generation integer;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN NULL; END IF;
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

CREATE OR REPLACE FUNCTION public.telegram_finish_delivery(bot bigint,checkout uuid,key_identity uuid,outcome text,message_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN; END IF;
  IF (outcome IN ('TELEGRAM_ACCEPTED','FAILED','UNCERTAIN') AND
      CASE WHEN outcome='TELEGRAM_ACCEPTED' THEN message_id>0 ELSE message_id IS NULL END) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid delivery outcome' USING ERRCODE='22023'; END IF;
  UPDATE public.telegram_credential_deliveries d SET state=outcome,resolved_at=clock_timestamp(),
    telegram_message_id=message_id
  FROM public.telegram_checkouts t,public.commerce_delivery_keys k
  WHERE t.bot_id=bot AND t.order_id=checkout AND d.order_id=checkout AND k.order_id=checkout
    AND k.generation=d.generation AND k.key_id=key_identity AND d.state='SENDING';
END $$;

CREATE OR REPLACE FUNCTION public.telegram_expire_deliveries(bot bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN; END IF;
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

CREATE OR REPLACE FUNCTION public.telegram_recover_key(bot bigint,buyer bigint,reference_code text,operation uuid,
  new_key uuid,key_digest text,approved text[]) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  checkout uuid;
  purchase record;
  prior public.telegram_credential_deliveries;
  result jsonb;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN NULL; END IF;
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
  IF public.telegram_realm_for_bot(bot)='test' THEN
    result:=public.commerce_reissue_key_fixture(purchase.customer_id,purchase.entitlement_id,prior.generation,
      operation,new_key,key_digest);
  ELSE
    result:=public.commerce_reissue_key_operational(purchase.customer_id,purchase.entitlement_id,prior.generation,
      operation,new_key,key_digest,approved,false);
  END IF;
  IF (result->>'created')::boolean THEN
    INSERT INTO public.telegram_credential_deliveries(order_id,generation) VALUES(checkout,prior.generation+1);
  END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_recover_key(bot bigint,buyer bigint,reference_code text,operation uuid,
  new_key uuid,key_digest text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_recover_key(bot,buyer,reference_code,operation,new_key,key_digest,ARRAY[]::text[])
  WHERE public.telegram_test_database();
$$;

CREATE OR REPLACE FUNCTION public.telegram_paid_references(bot bigint,buyer bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_agg(q.customer_reference ORDER BY q.created_at DESC),'[]'::jsonb)
  FROM (
    SELECT t.customer_reference,o.created_at FROM public.telegram_checkouts t
    JOIN public.commerce_orders o ON o.id=t.order_id
    JOIN public.telegram_customer_identities i ON (i.telegram_user_id,i.customer_id)=(t.buyer_id,o.customer_id)
    JOIN public.clients c ON c.id=i.customer_id AND c.active
    WHERE (t.bot_id,t.buyer_id)=(bot,buyer) AND t.terms_version=
      CASE public.telegram_realm_for_bot(bot) WHEN 'test' THEN 'test-v1' WHEN 'prod' THEN 'live-v1' END
      AND o.status IN ('PAID_PENDING_FULFILLMENT','FULFILLED')
    ORDER BY o.created_at DESC,o.id DESC LIMIT 5
  ) q;
$$;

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
        OR refund.state IN ('REQUESTED','REJECTED','UNCERTAIN')
        OR delivery.state IN ('FAILED','UNCERTAIN','RECOVERY_REQUIRED') OR public.telegram_payment_conflicted(o.id) OR EXISTS (SELECT 1 FROM public.telegram_payment_observations x
        WHERE x.order_id=o.id AND x.disposition NOT IN ('MATCHED','REPLAY'))
        OR (p.id IS NOT NULL AND (to_timestamp((p.evidence->>'time')::bigint)>=o.payment_deadline
          OR s.status<>'ACTIVE' OR s.expires_at<to_timestamp((p.evidence->>'time')::bigint)+make_interval(secs=>o.duration_seconds)
          OR NOT EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=o.source_id
            AND (r.current_profile_id,r.credential_revision_id)=(o.profile_id,o.credential_revision_id)))),false),
      'reference',t.customer_reference,'refundState',refund.state,'environment',CASE t.terms_version WHEN 'test-v1' THEN 'test' ELSE 'prod' END,'syntheticOnly',o.synthetic,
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
    LEFT JOIN public.telegram_refunds refund ON refund.order_id=o.id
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

CREATE OR REPLACE FUNCTION public.telegram_owned_orders(bot bigint,buyer bigint,realm text)
RETURNS TABLE(order_id uuid) LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.id FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
  LEFT JOIN public.telegram_customer_identities i ON i.telegram_user_id=buyer
  LEFT JOIN public.clients c ON c.id=i.customer_id
  WHERE realm=public.telegram_realm_for_bot(bot) AND (t.bot_id,t.buyer_id)=(bot,buyer)
    AND t.terms_version=CASE realm WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END AND (i.customer_id IS NULL OR c.active)
    AND (o.customer_id IS NULL OR o.customer_id=i.customer_id)
$$;

CREATE OR REPLACE FUNCTION public.telegram_confirm_recovery(bot bigint,buyer bigint,reference_code text,expected_generation integer,
  operation uuid,new_key uuid,key_digest text,approved text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE checkout uuid;
BEGIN
  PERFORM public.commerce_lock();
  SELECT t.order_id INTO checkout FROM public.telegram_owned_orders(bot,buyer,public.telegram_realm_for_bot(bot)) own
  JOIN public.telegram_checkouts t USING(order_id) WHERE t.customer_reference=reference_code;
  IF NOT FOUND OR expected_generation IS DISTINCT FROM
    (SELECT max(generation) FROM public.telegram_credential_deliveries WHERE order_id=checkout)
    THEN RETURN NULL; END IF;
  RETURN public.telegram_recover_key(bot,buyer,reference_code,operation,new_key,key_digest,approved);
END $$;

CREATE OR REPLACE FUNCTION public.telegram_confirm_recovery(bot bigint,buyer bigint,reference_code text,
  expected_generation integer,operation uuid,new_key uuid,key_digest text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_confirm_recovery(bot,buyer,reference_code,expected_generation,operation,new_key,key_digest,ARRAY[]::text[])
  WHERE public.telegram_test_database();
$$;

CREATE OR REPLACE FUNCTION public.telegram_customer_orders(bot bigint,buyer bigint,realm text,reference_code text,page_offset integer)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_agg(q.info ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb)
  FROM (
    SELECT o.created_at,o.id,jsonb_build_object(
      'reference',t.customer_reference,'product',coalesce(t.product_label,product.name),'tier',v.tier_snapshot->>'name','plan',coalesce(t.plan_label,plan.name),
      'historicalLabels',t.plan_label IS NULL,
      'duration',o.duration_seconds,'amount',o.price_amount::text,'currency',o.currency,'createdAt',o.created_at,
      'paidAt',coalesce(p.succeeded_at,to_timestamp((m.evidence->>'time')::bigint)),
      'state',CASE WHEN o.status='PENDING_PAYMENT' AND o.exposure='NEVER' AND o.payment_deadline<=statement_timestamp()
        THEN 'EXPIRED' ELSE o.status END,
      'payment',CASE WHEN refund.state='CONFIRMED' THEN 'REFUNDED'
        WHEN refund.state IS NOT NULL THEN 'REFUND_REVIEW' WHEN public.telegram_payment_conflicted(o.id) OR o.status='PAYMENT_RECONCILIATION' THEN 'RECONCILIATION'
        WHEN p.id IS NOT NULL THEN 'VERIFIED' WHEN m.id IS NOT NULL THEN 'ASSOCIATING'
        WHEN o.exposure='POSSIBLE' THEN 'VERIFYING' ELSE 'UNPAID' END,
      'fulfillment',CASE WHEN f.id IS NOT NULL THEN 'FULFILLED' WHEN w.order_id IS NOT NULL AND w.next_attempt_at IS NULL
        THEN 'ATTENTION' WHEN p.id IS NOT NULL THEN 'PENDING' ELSE 'NONE' END,
      'delivery',d.state,'generation',d.generation,'packageId',f.entitlement_id,'test',o.telegram_test,
      'recovery',CASE WHEN reference_code IS NOT NULL AND f.id IS NOT NULL THEN public.telegram_recovery_status(bot,o.id) END
    ) AS info
    FROM public.telegram_owned_orders(bot,buyer,realm) own
    JOIN public.commerce_orders o ON o.id=own.order_id JOIN public.telegram_checkouts t ON t.order_id=o.id
    JOIN public.plan_versions v ON v.id=o.plan_version_id JOIN public.plans plan ON plan.id=o.plan_id
    JOIN public.products product ON product.id=o.product_id
    LEFT JOIN public.commerce_payment_facts p ON p.order_id=o.id AND p.exception IS NULL
    LEFT JOIN public.telegram_refunds refund ON refund.order_id=o.id
    LEFT JOIN public.telegram_payment_observations m ON m.order_id=o.id AND m.disposition='MATCHED'
    LEFT JOIN public.commerce_fulfillments f ON f.order_id=o.id LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=o.id
    LEFT JOIN LATERAL (SELECT generation,state FROM public.telegram_credential_deliveries
      WHERE order_id=o.id ORDER BY generation DESC LIMIT 1) d ON true
    WHERE reference_code IS NULL OR t.customer_reference=reference_code
    ORDER BY o.created_at DESC,o.id DESC LIMIT 5 OFFSET greatest(0,page_offset)
  ) q
$$;

CREATE OR REPLACE FUNCTION public.telegram_reminder_preference(bot bigint,buyer bigint,realm text,setting boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF realm IS NULL OR realm IS DISTINCT FROM public.telegram_realm_for_bot(bot) OR NOT EXISTS (
    SELECT 1 FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id AND c.active
    WHERE i.telegram_user_id=buyer FOR SHARE OF c,i) THEN RETURN NULL; END IF;
  IF setting IS NOT NULL THEN
    INSERT INTO public.telegram_notification_preferences AS prefs VALUES(bot,buyer,setting)
    ON CONFLICT (bot_id,buyer_id) DO UPDATE SET reminders=excluded.reminders;
  END IF;
  RETURN coalesce((SELECT reminders FROM public.telegram_notification_preferences WHERE (bot_id,buyer_id)=(bot,buyer)),true);
END $$;

CREATE OR REPLACE FUNCTION public.telegram_schedule_expiry(checkout uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  INSERT INTO public.telegram_notifications(order_id,kind,discriminator,due_at,next_attempt_at)
  SELECT o.id,timing.kind,timing.offset_seconds,timing.due,timing.due
  FROM public.commerce_orders o JOIN public.commerce_fulfillments f ON f.order_id=o.id
  JOIN public.entitlements e ON e.id=f.entitlement_id
  LEFT JOIN LATERAL (SELECT early_offset,late_offset FROM public.telegram_reminder_policy
    WHERE minimum_duration<=o.duration_seconds ORDER BY minimum_duration DESC LIMIT 1) policy ON true
  CROSS JOIN LATERAL (VALUES ('EXPIRED',0,e.expires_at),
    ('REMINDER',policy.early_offset,e.expires_at-make_interval(secs=>policy.early_offset)),
    ('REMINDER',policy.late_offset,e.expires_at-make_interval(secs=>policy.late_offset))) timing(kind,offset_seconds,due)
  WHERE o.id=checkout AND timing.due>greatest(e.starts_at,e.created_at)
  ON CONFLICT (order_id,kind,discriminator) DO NOTHING
$$;

CREATE OR REPLACE FUNCTION public.telegram_record_notification() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE event_kind text; generation integer:=0; due timestamptz:=clock_timestamp();
BEGIN
  IF TG_TABLE_NAME='telegram_payment_observations' THEN
    IF NEW.environment IS DISTINCT FROM public.telegram_realm_for_bot(NEW.bot_id) OR NEW.order_id IS NULL THEN RETURN NEW; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.telegram_checkouts t WHERE t.order_id=NEW.order_id AND t.bot_id=NEW.bot_id
      AND t.buyer_id::text=NEW.evidence->>'buyer' AND NEW.evidence->>'eligible'='true') THEN RETURN NEW; END IF;
    event_kind:=CASE WHEN NEW.disposition='MATCHED' THEN 'PAYMENT' WHEN NEW.disposition<>'REPLAY' THEN 'RECONCILIATION' END;
  ELSIF TG_TABLE_NAME='telegram_fulfillment_work' THEN
    IF NEW.next_attempt_at IS NULL AND NEW.reason<>'FULFILLED' THEN event_kind:='FULFILLMENT_ATTENTION'; END IF;
  ELSE
    IF TG_OP='INSERT' AND NEW.generation=1 THEN PERFORM public.telegram_schedule_expiry(NEW.order_id); END IF;
    IF NEW.state IN ('FAILED','UNCERTAIN','RECOVERY_REQUIRED') THEN
      event_kind:='RECOVERY_REQUIRED'; generation:=NEW.generation;
    END IF;
  END IF;
  IF event_kind IS NOT NULL THEN
    INSERT INTO public.telegram_notifications(order_id,kind,discriminator,due_at,next_attempt_at)
    VALUES(NEW.order_id,event_kind,generation,due,due) ON CONFLICT (order_id,kind,discriminator) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_notification_useful(event public.telegram_notifications)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((
    SELECT CASE event.kind
      WHEN 'PAYMENT' THEN NOT public.telegram_payment_conflicted(o.id)
      WHEN 'RECONCILIATION' THEN o.status='PAYMENT_RECONCILIATION' OR public.telegram_payment_conflicted(o.id)
        OR NOT EXISTS (SELECT 1 FROM public.telegram_payment_observations m WHERE m.order_id=o.id AND m.disposition='MATCHED')
      WHEN 'FULFILLMENT_ATTENTION' THEN o.status='PAID_PENDING_FULFILLMENT' AND w.next_attempt_at IS NULL AND w.reason<>'FULFILLED'
      WHEN 'RECOVERY_REQUIRED' THEN e.status='ACTIVE' AND e.revoked_at IS NULL AND e.expires_at>statement_timestamp()
        AND event.discriminator=d.generation AND d.state IN ('FAILED','UNCERTAIN','RECOVERY_REQUIRED')
      WHEN 'REMINDER' THEN e.status='ACTIVE' AND e.revoked_at IS NULL AND e.starts_at<=statement_timestamp()
        AND e.expires_at>statement_timestamp() AND coalesce(prefs.reminders,true)
        AND NOT EXISTS (SELECT 1 FROM public.telegram_notifications later WHERE later.order_id=o.id
          AND later.kind='REMINDER' AND later.due_at>event.due_at AND later.due_at<=statement_timestamp())
      WHEN 'EXPIRED' THEN e.status IN ('ACTIVE','EXPIRED') AND e.revoked_at IS NULL AND e.expires_at<=statement_timestamp()
        AND e.expires_at>statement_timestamp()-interval '1 day'
    END
    FROM public.commerce_orders o JOIN public.telegram_checkouts t ON t.order_id=o.id
    LEFT JOIN public.telegram_customer_identities i ON i.telegram_user_id=t.buyer_id
    LEFT JOIN public.clients c ON c.id=i.customer_id
    LEFT JOIN public.commerce_fulfillments f ON f.order_id=o.id
    LEFT JOIN public.entitlements e ON e.id=f.entitlement_id AND e.client_id=i.customer_id
    LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=o.id
    LEFT JOIN public.telegram_notification_preferences prefs ON (prefs.bot_id,prefs.buyer_id)=(t.bot_id,t.buyer_id)
    LEFT JOIN LATERAL (SELECT generation,state FROM public.telegram_credential_deliveries
      WHERE order_id=o.id ORDER BY generation DESC LIMIT 1) d ON true
    WHERE o.id=event.order_id AND (o.customer_id IS NULL OR o.customer_id=i.customer_id)
      AND NOT EXISTS (SELECT 1 FROM public.telegram_refunds refund WHERE refund.order_id=o.id)
      AND (event.kind IN ('PAYMENT','RECONCILIATION','FULFILLMENT_ATTENTION') OR c.active)
  ),false)
$$;

CREATE OR REPLACE FUNCTION public.telegram_claim_notification(bot bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE event public.telegram_notifications; checkout public.telegram_checkouts;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN NULL; END IF;
  WITH stale AS (
    SELECT n.id FROM public.telegram_notifications n JOIN public.telegram_checkouts t USING(order_id)
    WHERE t.bot_id=bot AND n.state='SENDING' AND n.attempted_at<clock_timestamp()-interval '1 minute'
    ORDER BY n.attempted_at,n.id LIMIT 10 FOR UPDATE OF n SKIP LOCKED
  )
  UPDATE public.telegram_notifications n SET state='UNCERTAIN',reason='INTERRUPTED' FROM stale WHERE n.id=stale.id;
  FOR event IN
    SELECT n.* FROM public.telegram_notifications n JOIN public.telegram_checkouts t USING(order_id)
    WHERE t.bot_id=bot AND n.state='PENDING' AND n.next_attempt_at<=clock_timestamp()
    ORDER BY n.next_attempt_at,n.id LIMIT 10 FOR UPDATE OF n SKIP LOCKED
  LOOP
    IF NOT public.telegram_notification_useful(event) THEN
      UPDATE public.telegram_notifications SET state='SUPPRESSED',reason='OBSOLETE' WHERE id=event.id;
      CONTINUE;
    END IF;
    UPDATE public.telegram_notifications SET state='SENDING',attempts=attempts+1,attempted_at=clock_timestamp(),
      reason=NULL WHERE id=event.id RETURNING * INTO event;
    SELECT * INTO STRICT checkout FROM public.telegram_checkouts WHERE order_id=event.order_id;
    RETURN jsonb_build_object('id',event.id,'kind',event.kind,'attempt',event.attempts,'buyer',checkout.buyer_id::text,
      'reference',checkout.customer_reference,'test',checkout.terms_version='test-v1');
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_finish_notification(bot bigint,event_id uuid,attempt integer,outcome text,
  message bigint,retry_seconds integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS NULL THEN RETURN; END IF;
  IF (outcome IN ('ACCEPTED','FAILED','UNCERTAIN','RATE_LIMITED')
    AND CASE WHEN outcome='ACCEPTED' THEN message>0 ELSE message IS NULL END) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid notification outcome' USING ERRCODE='22023'; END IF;
  UPDATE public.telegram_notifications n SET
    state=CASE WHEN outcome='RATE_LIMITED' THEN CASE WHEN n.attempts<3 AND retry_seconds<=3600 THEN 'PENDING' ELSE 'FAILED' END ELSE outcome END,
    next_attempt_at=CASE WHEN outcome='RATE_LIMITED' AND n.attempts<3 AND retry_seconds<=3600 THEN clock_timestamp()+
      make_interval(secs=>greatest(15*(1<<n.attempts),least(3600,retry_seconds))) ELSE n.next_attempt_at END,
    reason=CASE outcome WHEN 'FAILED' THEN 'BOT_REJECTED' WHEN 'UNCERTAIN' THEN 'SEND_UNCERTAIN'
      WHEN 'RATE_LIMITED' THEN 'RATE_LIMITED' END,
    message_id=message
  FROM public.telegram_checkouts t WHERE t.order_id=n.order_id AND t.bot_id=bot
    AND n.id=event_id AND n.state='SENDING' AND n.attempts=attempt;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_notification_read(page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('data',coalesce(jsonb_agg(q.info ORDER BY q.due_at DESC,q.id DESC),'[]'::jsonb),
    'limit',page_limit,'offset',page_offset)
  FROM (
    SELECT n.id,n.due_at,jsonb_build_object('id',n.id,'orderId',n.order_id,'reference',t.customer_reference,
      'subscriptionId',f.entitlement_id,'environment',CASE t.terms_version WHEN 'test-v1' THEN 'test' ELSE 'prod' END,'kind',n.kind,'state',n.state,'attempts',n.attempts,
      'dueAt',n.due_at,'nextAttemptAt',CASE WHEN n.state='PENDING' THEN n.next_attempt_at END,'reason',n.reason) AS info
    FROM public.telegram_notifications n JOIN public.telegram_checkouts t USING(order_id)
    LEFT JOIN public.commerce_fulfillments f ON f.order_id=n.order_id
    ORDER BY n.due_at DESC,n.id DESC LIMIT least(100,greatest(0,page_limit)) OFFSET greatest(0,page_offset)
  ) q
$$;

CREATE OR REPLACE FUNCTION public.telegram_fulfillment_retry_request(checkout uuid,expected_lease uuid,approved text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  p public.commerce_payment_facts;
  t public.telegram_checkouts;
  w public.telegram_fulfillment_work;
  eligibility jsonb;
  checked timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO w FROM public.telegram_fulfillment_work WHERE order_id=checkout AND lease_token=expected_lease
    AND next_attempt_at IS NULL AND reason IN ('DATABASE_RETRY_EXHAUSTED','CUSTOMER_DISABLED','SOURCE_DISABLED',
      'ALLOWANCE_DISPUTED','COMPATIBILITY_LOST');
  IF NOT FOUND THEN RETURN '{"reason":"RETRY_UNAVAILABLE"}'; END IF;
  SELECT * INTO t FROM public.telegram_checkouts WHERE order_id=checkout;
  SELECT * INTO o FROM public.commerce_orders WHERE id=checkout AND status='PAID_PENDING_FULFILLMENT'
    AND claim_state='QUARANTINED' AND exposure='POSSIBLE' AND NOT internal_grant
    AND t.terms_version=CASE public.telegram_realm_for_bot(t.bot_id) WHEN 'test' THEN 'test-v1' WHEN 'prod' THEN 'live-v1' END;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.commerce_fulfillments WHERE order_id=checkout)
    OR EXISTS (SELECT 1 FROM public.telegram_refunds WHERE order_id=checkout)
    THEN RETURN '{"reason":"RETRY_UNAVAILABLE"}'; END IF;
  SELECT * INTO p FROM public.commerce_payment_facts WHERE order_id=checkout AND exception IS NULL
    AND verification_method=public.telegram_verification(public.telegram_realm_for_bot(t.bot_id))
    AND provider='telegram' AND merchant_realm=public.telegram_merchant(public.telegram_realm_for_bot(t.bot_id),t.bot_id)
    AND currency='XTR' AND succeeded_at<o.payment_deadline AND recorded_xid<>pg_current_xact_id();
  IF NOT FOUND OR public.telegram_payment_conflicted(checkout) OR t.precheckout_id IS NULL
    OR (o.customer_id,o.claim_generation,o.attempt_id,o.price_amount,o.currency)
      IS DISTINCT FROM (p.customer_id,p.claim_generation,p.attempt_id,p.amount,p.currency)
    OR NOT EXISTS (SELECT 1 FROM public.telegram_customer_identities i
      WHERE (i.telegram_user_id,i.customer_id)=(t.buyer_id,o.customer_id))
    OR NOT EXISTS (SELECT 1 FROM public.telegram_payment_observations m
      JOIN public.commerce_payment_events pe ON pe.payment_id=p.id AND pe.event_id=m.id::text
      WHERE m.order_id=checkout AND m.environment=public.telegram_realm_for_bot(t.bot_id) AND m.bot_id=t.bot_id AND m.disposition='MATCHED'
        AND m.digest=p.evidence_digest AND pe.payload_digest=m.digest
        AND m.evidence->>'buyer'=t.buyer_id::text AND m.evidence->>'payload'='tns1_'||checkout
        AND m.evidence->>'eligible'='true' AND m.evidence->>'fraction'='0'
        AND m.evidence->>'currency'=p.currency AND m.evidence->>'amount'=p.amount::text
        AND to_timestamp((m.evidence->>'time')::bigint)=p.succeeded_at
        AND p.external_transaction_id=encode(sha256(convert_to(m.charge_id,'UTF8')),'hex'))
    THEN RETURN '{"reason":"PAYMENT_RECONCILIATION"}'; END IF;
  PERFORM public.commerce_lock_catalog(o.plan_version_id);
  PERFORM 1 FROM public.clients WHERE id=o.customer_id AND active FOR SHARE;
  IF NOT FOUND THEN RETURN '{"reason":"CUSTOMER_DISABLED"}'; END IF;
  PERFORM 1 FROM public.sources WHERE id=o.source_id AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RETURN '{"reason":"SOURCE_DISABLED"}'; END IF;
  PERFORM 1 FROM public.source_readiness WHERE source_id=o.source_id
    AND (current_profile_id,credential_revision_id)=(o.profile_id,o.credential_revision_id) FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.commerce_order_events a
    WHERE (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
      AND p.succeeded_at>=date_trunc('second',a.occurred_at))
    THEN RETURN '{"reason":"INVALID_RESERVED_CLAIM"}'; END IF;
  checked:=clock_timestamp();
  IF checked>=p.succeeded_at+make_interval(secs=>o.duration_seconds)
    THEN RETURN '{"reason":"SUBSCRIPTION_INTERVAL_ELAPSED"}'; END IF;
  PERFORM public.commerce_check_endpoints(approved);
  eligibility:=public.commerce_compatibility_at(o.source_id,o.plan_version_id,approved,checked,
    0,p.succeeded_at,o.safety_margin_seconds);
  IF ((eligibility->>'capabilityCompatible')::boolean AND (eligibility->>'operationallyEligible')::boolean
    AND (eligibility->>'syntheticOnly')::boolean=o.synthetic AND eligibility->'inventoryReasons'=
      (CASE WHEN o.synthetic THEN '["SYNTHETIC_ONLY"]' ELSE '[]' END)::jsonb
    AND (eligibility->>'profileId')::uuid=o.profile_id AND (eligibility->>'allowanceId')::uuid=o.allowance_id
    AND EXISTS (SELECT 1 FROM public.products WHERE id=o.product_id AND status='ACTIVE')
    AND public.subscription_models_available(o.plan_version_id,o.product_id)) IS DISTINCT FROM true
    THEN RETURN '{"reason":"COMPATIBILITY_LOST"}'; END IF;

  DELETE FROM public.commerce_fulfillment_retries WHERE payment_id=p.id AND next_retry_at IS NULL
    AND reason IN ('CUSTOMER_DISABLED','SOURCE_DISABLED','ALLOWANCE_DISPUTED','COMPATIBILITY_LOST');
  DELETE FROM public.telegram_fulfillment_work WHERE order_id=checkout;
  RETURN jsonb_build_object('scheduled',true,'previousReason',w.reason,'previousAttempts',w.attempts);
END $$;

CREATE OR REPLACE FUNCTION public.telegram_admin_checkouts(page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('data',coalesce(jsonb_agg(entry.item || jsonb_build_object('retryToken',
    CASE WHEN entry.item->>'orderStatus'='PAID_PENDING_FULFILLMENT'
       AND entry.item->>'paymentState'='VERIFIED_PAID' AND entry.item->>'refundState' IS NULL
       AND c.active AND source.status='ACTIVE' AND payment.succeeded_at+make_interval(secs=>o.duration_seconds)>statement_timestamp()
       AND w.next_attempt_at IS NULL AND w.reason IN ('DATABASE_RETRY_EXHAUSTED','CUSTOMER_DISABLED','SOURCE_DISABLED',
         'ALLOWANCE_DISPUTED','COMPATIBILITY_LOST')
    THEN w.lease_token END) ORDER BY entry.ordinality),'[]'::jsonb),'limit',page_limit,'offset',page_offset)
  FROM jsonb_array_elements(public.telegram_commerce_read('checkouts',page_limit,page_offset)->'data')
    WITH ORDINALITY entry(item,ordinality)
  LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=(entry.item->>'id')::uuid
  LEFT JOIN public.commerce_orders o ON o.id=w.order_id
  LEFT JOIN public.clients c ON c.id=o.customer_id
  LEFT JOIN public.sources source ON source.id=o.source_id
  LEFT JOIN public.commerce_payment_facts payment ON payment.order_id=o.id AND payment.exception IS NULL
$$;

CREATE OR REPLACE FUNCTION public.admin_operations_overview(since timestamptz,until_at timestamptz,approved text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (isfinite(since) AND isfinite(until_at) AND until_at>since AND until_at-since<=interval '366 days') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid overview scope' USING ERRCODE='22023'; END IF;
  WITH active AS (
    SELECT e.id,e.client_id,e.expires_at,c.name AS customer_name
    FROM public.entitlements e JOIN public.clients c ON c.id=e.client_id
    WHERE e.commercial_kind='SUBSCRIPTION' AND e.status='ACTIVE' AND e.revoked_at IS NULL
      AND e.starts_at<=statement_timestamp() AND e.expires_at>statement_timestamp()
  ), attention AS (
    SELECT o.id,o.status,c.name AS customer_name,o.created_at,
      EXISTS (SELECT 1 FROM public.commerce_payment_facts p
        WHERE p.order_id=o.id AND p.exception IS NOT NULL) AS payment_exception,
      EXISTS (SELECT 1 FROM public.commerce_payment_facts p WHERE p.order_id=o.id AND NOT EXISTS
        (SELECT 1 FROM public.commerce_fulfillments f WHERE f.payment_id=p.id)) AS outstanding
    FROM public.commerce_orders o JOIN public.clients c ON c.id=o.customer_id
    WHERE NOT o.synthetic AND NOT o.internal_grant
  ), source_counts AS (
    SELECT status,count(*) AS count FROM public.sources GROUP BY status
  )
  SELECT jsonb_build_object('asOf',statement_timestamp(),
    'customers',(SELECT count(*) FROM public.clients),
    'activeCustomers',(SELECT count(*) FROM public.clients WHERE active),
    'activeSubscriptions',(SELECT count(*) FROM active),
    'expiringSubscriptions',(SELECT count(*) FROM active WHERE expires_at<=statement_timestamp()+interval '7 days'),
    'ordersNeedingAttention',(SELECT count(*) FROM attention WHERE outstanding OR status='PAYMENT_RECONCILIATION'),
    'paymentReconciliation',(SELECT count(*) FROM attention WHERE payment_exception OR status='PAYMENT_RECONCILIATION'),
    'outstandingOrders',(SELECT count(*) FROM attention WHERE outstanding),
    'eligibleAllowances',(SELECT count(DISTINCT allowance_id) FROM public.admin_operations_eligible_sources(approved)),
    'sourceInventory',(SELECT coalesce(jsonb_agg(to_jsonb(sc) ORDER BY status),'[]') FROM source_counts sc),
    'revenue',(SELECT coalesce(jsonb_agg(to_jsonb(paid) ORDER BY currency),'[]') FROM (
      SELECT p.currency,sum(p.amount)::text AS amount,count(*) AS payments
      FROM public.commerce_payment_facts p JOIN public.commerce_orders o ON o.id=p.order_id
      WHERE p.verification_method IN ('OWNER_VERIFIED','TELEGRAM_STARS') AND NOT o.synthetic AND NOT o.internal_grant
        AND p.exception IS NULL AND p.succeeded_at>=since AND p.succeeded_at<until_at GROUP BY p.currency
    ) paid),
    'orders',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY created_at DESC,id DESC),'[]') FROM (
      SELECT * FROM attention WHERE outstanding OR status='PAYMENT_RECONCILIATION'
      ORDER BY created_at DESC,id DESC LIMIT 5) q),
    'expiring',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY expires_at,id),'[]') FROM (
      SELECT * FROM active WHERE expires_at<=statement_timestamp()+interval '7 days' ORDER BY expires_at,id LIMIT 5) q),
    'sourceProblems',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.observed_at DESC NULLS LAST,q.id),'[]') FROM (
      SELECT s.id,s.name,d.observed_at,d.outcome AS discovery_issue
      FROM public.source_model_observations d JOIN public.sources s ON s.id=d.source_id
      JOIN public.source_readiness r ON r.source_id=s.id AND r.credential_revision_id=d.revision
      WHERE d.outcome<>'SUCCESS' AND d.observed_at>statement_timestamp()-interval '24 hours'
      UNION ALL
      SELECT s.id,s.name,max(o.recorded_at),'EXECUTION_PROBLEM'
      FROM public.subscription_execution_outcomes o JOIN public.subscription_executions x USING (request_id)
      JOIN public.sources s ON s.id=x.source_id JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
      JOIN public.source_readiness r ON r.source_id=s.id AND r.credential_revision_id=f.credential_revision_id
      WHERE NOT x.synthetic AND x.dispatch_id IS NOT NULL AND o.status IN ('failed','incomplete','timeout')
        AND o.recorded_at>statement_timestamp()-interval '24 hours'
      GROUP BY s.id,s.name
      ORDER BY observed_at DESC NULLS LAST,id LIMIT 5) q)) INTO result;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.telegram_live_database(),public.telegram_realm_for_bot(bigint),
  public.telegram_verification(text),public.telegram_merchant(text,bigint),
  public.telegram_live_scope(bigint),public.telegram_live_invoice_rejected(bigint,uuid),
  public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text),
  public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text),
  public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text,text[]),
  public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text,text[]) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.telegram_live_scope(bigint),public.telegram_live_invoice_rejected(bigint,uuid),
      public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text),
      public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text),
      public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text,text[]) TO source_admin;
  END IF;
END $$;
