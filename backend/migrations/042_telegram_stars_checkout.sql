-- Telegram test purchases share the existing canonical allowance index.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.commerce_orders ALTER COLUMN customer_id DROP NOT NULL,
  ADD COLUMN telegram_test boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT commerce_order_telegram_scope CHECK (
    (customer_id IS NOT NULL OR telegram_test)
    AND (NOT telegram_test OR (synthetic AND NOT internal_grant AND status<>'FULFILLED'
      AND (status='PAID_PENDING_FULFILLMENT')=(customer_id IS NOT NULL))));
ALTER TABLE public.commerce_payment_facts DROP CONSTRAINT commerce_payment_facts_check1,
  ADD CONSTRAINT commerce_payment_verifier CHECK (
    (verification_method IN ('SYNTHETIC_FIXTURE','TELEGRAM_TEST') AND verifying_admin_id IS NULL)
    OR (verification_method='OWNER_VERIFIED' AND verifying_admin_id IS NOT NULL));

CREATE TABLE public.telegram_checkouts (
  order_id uuid PRIMARY KEY REFERENCES public.commerce_orders,
  bot_id bigint NOT NULL CHECK (bot_id>0),
  buyer_id bigint NOT NULL CHECK (buyer_id>0),
  action_key text NOT NULL,
  terms_version text NOT NULL CHECK (terms_version='test-v1'),
  invoice_state text NOT NULL DEFAULT 'NOT_ATTEMPTED' CHECK (
    invoice_state IN ('NOT_ATTEMPTED','DISPATCH_UNCERTAIN','SENT')),
  invoice_message_id bigint,
  precheckout_id text,
  approval_confirmed_at timestamptz,
  next_retry_at timestamptz NOT NULL DEFAULT '-infinity',
  UNIQUE(bot_id,buyer_id,action_key),
  UNIQUE(bot_id,precheckout_id),
  CHECK ((invoice_state='SENT')=(invoice_message_id IS NOT NULL))
);

CREATE TABLE public.telegram_payment_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment text NOT NULL CHECK (environment IN ('test','prod')),
  bot_id bigint NOT NULL CHECK (bot_id>0),
  event_key text NOT NULL,
  charge_id text NOT NULL,
  evidence jsonb NOT NULL,
  digest text NOT NULL,
  order_id uuid REFERENCES public.telegram_checkouts,
  disposition text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(environment,bot_id,event_key,digest)
);
CREATE UNIQUE INDEX telegram_matched_charge ON public.telegram_payment_observations(environment,bot_id,charge_id)
  WHERE disposition='MATCHED';
CREATE UNIQUE INDEX telegram_matched_order ON public.telegram_payment_observations(order_id)
  WHERE disposition='MATCHED';
CREATE INDEX telegram_observed_charge ON public.telegram_payment_observations(environment,bot_id,charge_id);
CREATE INDEX telegram_observed_order ON public.telegram_payment_observations(order_id);
CREATE TRIGGER telegram_payment_evidence_immutable BEFORE UPDATE OR DELETE ON public.telegram_payment_observations
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.telegram_reserve(bot bigint,buyer bigint,version_key uuid,operation text,approved text[])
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
  quote := public.commerce_quote(v.plan_id,v.id,approved,false);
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

-- Fence dispatch before the network call. An uncertain dispatch cannot be retried under the same action.
CREATE FUNCTION public.telegram_dispatch(checkout uuid,message_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE public.telegram_checkouts t
    SET invoice_state=CASE WHEN message_id IS NULL THEN 'DISPATCH_UNCERTAIN' ELSE 'SENT' END,
        invoice_message_id=message_id
  FROM public.commerce_orders o WHERE o.id=t.order_id AND t.order_id=checkout
    AND ((message_id IS NULL AND t.invoice_state='NOT_ATTEMPTED'
          AND o.status='PENDING_PAYMENT' AND o.payment_deadline>clock_timestamp())
      OR (message_id>0 AND t.invoice_state='DISPATCH_UNCERTAIN'));
  RETURN FOUND;
END $$;

CREATE FUNCTION public.telegram_authorize(bot bigint,buyer bigint,checkout uuid,query_key text,
    amount bigint,currency_code text,approved text[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t public.telegram_checkouts;
  o public.commerce_orders;
  verdict jsonb;
  checked timestamptz;
  customer_active boolean;
BEGIN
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
  IF ((verdict->>'preliminaryPublicInventoryEligible')::boolean AND (verdict->>'profileId')::uuid=o.profile_id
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

CREATE FUNCTION public.telegram_note_approval(bot bigint,query_key text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  UPDATE public.telegram_checkouts SET approval_confirmed_at=clock_timestamp()
  WHERE bot_id=bot AND precheckout_id=query_key AND approval_confirmed_at IS NULL;
$$;

-- Append even mismatched evidence. A later conflicting event cannot erase or replace the first match.
CREATE FUNCTION public.telegram_observe(realm text,bot bigint,event_id text,raw jsonb)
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
  IF realm='test' AND raw->>'payload' ~ '^tns1_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    SELECT * INTO t FROM public.telegram_checkouts WHERE bot_id=bot AND order_id=substring(raw->>'payload',6)::uuid;
    checkout := t.order_id;
  END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE id=checkout;
  SELECT * INTO historic FROM public.telegram_payment_observations
    WHERE environment=realm AND bot_id=bot AND event_key=event_id LIMIT 1;
  SELECT * INTO prior FROM public.telegram_payment_observations
    WHERE environment=realm AND bot_id=bot AND charge_id=charge AND charge<>''
      AND NOT (evidence->>'origin'='history' AND evidence->>'payload' IS NULL AND disposition='UNKNOWN_CHECKOUT'
        AND (evidence - ARRAY['origin','payload'])=(raw - ARRAY['origin','payload']))
    ORDER BY (disposition='MATCHED') DESC,recorded_at,id LIMIT 1;
  decision := CASE
    WHEN historic.id IS NOT NULL THEN 'EVENT_CONFLICT'
    WHEN prior.disposition='MATCHED' AND (prior.evidence-'origin'=canonical
      OR (raw->>'origin'='history' AND raw->>'payload' IS NULL
        AND (prior.evidence - ARRAY['origin','payload'])=(raw - ARRAY['origin','payload']))) THEN 'REPLAY'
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

CREATE FUNCTION public.telegram_attach_payment(checkout uuid,customer uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  p public.telegram_payment_observations;
  payment uuid;
  checked timestamptz;
  merchant text;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO o FROM public.commerce_orders WHERE id=checkout AND telegram_test FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF o.status='PAID_PENDING_FULFILLMENT' THEN RETURN o.customer_id=customer; END IF;
  SELECT * INTO p FROM public.telegram_payment_observations WHERE order_id=checkout AND disposition='MATCHED';
  IF NOT FOUND OR o.status NOT IN ('PENDING_PAYMENT','PAYMENT_RECONCILIATION') OR o.exposure<>'POSSIBLE'
    OR NOT EXISTS (SELECT 1 FROM public.telegram_customer_identities
      WHERE customer_id=customer AND telegram_user_id=(p.evidence->>'buyer')::bigint) THEN RETURN false; END IF;
  checked := clock_timestamp();
  merchant := 'test-'||p.bot_id;
  UPDATE public.commerce_orders SET customer_id=customer,status='PAID_PENDING_FULFILLMENT',
    reason='SYNTHETIC_PAYMENT_VERIFIED',payment_closed_at=coalesce(payment_closed_at,checked) WHERE id=checkout;
  INSERT INTO public.commerce_payment_facts(order_id,claim_generation,customer_id,attempt_id,provider,merchant_realm,
    external_transaction_id,amount,currency,succeeded_at,received_at,verified_at,evidence_digest,verification_method)
  VALUES(checkout,o.claim_generation,customer,o.attempt_id,'telegram',merchant,
    encode(sha256(convert_to(p.charge_id,'UTF8')),'hex'),o.price_amount,o.currency,
    to_timestamp((p.evidence->>'time')::bigint),p.recorded_at,checked,p.digest,'TELEGRAM_TEST') RETURNING id INTO payment;
  INSERT INTO public.commerce_payment_events(provider,merchant_realm,event_id,payment_id,payload_digest,received_at)
    VALUES('telegram',merchant,p.id::text,payment,p.digest,p.recorded_at);
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'PAYMENT_VERIFIED','SYNTHETIC_PAYMENT_VERIFIED',checked);
  RETURN true;
END $$;

CREATE FUNCTION public.telegram_checkout_maintenance(bot bigint)
RETURNS TABLE(id uuid,buyer_id text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  pending public.commerce_orders;
BEGIN
  PERFORM public.commerce_lock();
  FOR pending IN SELECT o.* FROM public.commerce_orders o JOIN public.telegram_checkouts t ON t.order_id=o.id
    WHERE t.bot_id=bot AND o.status='PENDING_PAYMENT' AND o.payment_deadline<=clock_timestamp()
    ORDER BY o.payment_deadline LIMIT 25 FOR UPDATE OF o SKIP LOCKED
  LOOP
    PERFORM public.commerce_close_reservation(pending,false,clock_timestamp());
  END LOOP;
  RETURN QUERY
    WITH due AS (
      SELECT t.order_id FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
      JOIN public.telegram_payment_observations p ON p.order_id=t.order_id AND p.disposition='MATCHED'
      WHERE t.bot_id=bot AND o.customer_id IS NULL AND t.next_retry_at<=clock_timestamp()
      ORDER BY t.next_retry_at,p.recorded_at LIMIT 10
    )
    UPDATE public.telegram_checkouts t SET next_retry_at=clock_timestamp()+interval '1 minute'
      FROM due WHERE t.order_id=due.order_id RETURNING t.order_id,t.buyer_id::text;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_order_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
  IF OLD.telegram_test AND NEW.exposure='SYNTHETIC_UNPAID' THEN RAISE EXCEPTION 'Telegram payment requires reconciliation' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason'])
    OR (NEW.customer_id IS DISTINCT FROM OLD.customer_id AND NOT (OLD.telegram_test AND OLD.customer_id IS NULL AND NEW.status='PAID_PENDING_FULFILLMENT'))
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

CREATE FUNCTION public.telegram_commerce_read(kind text,page_limit integer,page_offset integer)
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
        WHEN p.id IS NOT NULL THEN 'VERIFIED_PAID'
        WHEN o.exposure='POSSIBLE' THEN 'UNRESOLVED' ELSE 'UNPAID' END,
      'requiresReview', o.status='PAYMENT_RECONCILIATION' OR EXISTS (SELECT 1 FROM public.telegram_payment_observations x
        WHERE x.order_id=o.id AND x.disposition NOT IN ('MATCHED','REPLAY'))
        OR (p.id IS NOT NULL AND (to_timestamp((p.evidence->>'time')::bigint)>=o.payment_deadline
          OR s.status<>'ACTIVE' OR s.expires_at<to_timestamp((p.evidence->>'time')::bigint)+make_interval(secs=>o.duration_seconds)
          OR NOT EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=o.source_id
            AND (r.current_profile_id,r.credential_revision_id)=(o.profile_id,o.credential_revision_id)))),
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
    LEFT JOIN public.telegram_payment_observations p ON p.order_id=o.id AND p.disposition='MATCHED';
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

REVOKE ALL ON TABLE public.telegram_checkouts,public.telegram_payment_observations FROM PUBLIC;
REVOKE ALL ON FUNCTION public.telegram_reserve(bigint,bigint,uuid,text,text[]),
  public.telegram_dispatch(uuid,bigint),
  public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[]),
  public.telegram_note_approval(bigint,text),
  public.telegram_observe(text,bigint,text,jsonb),
  public.telegram_attach_payment(uuid,uuid),
  public.telegram_checkout_maintenance(bigint),
  public.telegram_commerce_read(text,integer,integer) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.telegram_reserve(bigint,bigint,uuid,text,text[]),
      public.telegram_dispatch(uuid,bigint),
      public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[]),
      public.telegram_note_approval(bigint,text),
      public.telegram_observe(text,bigint,text,jsonb),
      public.telegram_attach_payment(uuid,uuid),
      public.telegram_checkout_maintenance(bigint),
      public.telegram_commerce_read(text,integer,integer) TO source_admin;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_dashboard_orders(order_key uuid,page_limit integer,page_offset integer,blocking_only boolean,customer_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000 AND blocking_only IS NOT NULL) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  IF order_key IS NOT NULL THEN
    SELECT public.commerce_order_summary(o)||jsonb_build_object(
      'customerName',c.name,'planName',pl.name,'version',pv.version) INTO result
    FROM public.commerce_orders o JOIN public.clients c ON c.id=o.customer_id
    JOIN public.plans pl ON pl.id=o.plan_id JOIN public.plan_versions pv ON pv.id=o.plan_version_id
    WHERE o.id=order_key AND (customer_key IS NULL OR o.customer_id=customer_key);
    IF NOT FOUND THEN RAISE EXCEPTION 'Order unavailable' USING ERRCODE='P0002'; END IF;
    RETURN result;
  END IF;
  SELECT coalesce(jsonb_agg(public.commerce_order_summary(q)||jsonb_build_object(
    'customerName',c.name,'planName',pl.name,'version',pv.version) ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb) INTO result
  FROM (SELECT * FROM public.commerce_orders WHERE customer_id IS NOT NULL AND (customer_key IS NULL OR customer_id=customer_key)
      AND (NOT blocking_only OR claim_state IN ('RESERVED','QUARANTINED'))
    ORDER BY created_at DESC,id DESC LIMIT page_limit OFFSET page_offset) q
  JOIN public.clients c ON c.id=q.customer_id
  JOIN public.plans pl ON pl.id=q.plan_id JOIN public.plan_versions pv ON pv.id=q.plan_version_id;
  RETURN jsonb_build_object('data',result,'limit',page_limit,'offset',page_offset);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_payment_result(p public.commerce_payment_facts) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('paymentId',p.id,'orderId',p.order_id,'customerId',p.customer_id,
    'automaticFulfillment',p.exception IS NULL AND p.verification_method<>'TELEGRAM_TEST','exception',p.exception,'syntheticOnly',p.verification_method IN ('SYNTHETIC_FIXTURE','TELEGRAM_TEST'));
$$;
