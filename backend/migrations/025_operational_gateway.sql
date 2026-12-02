-- Operational authority shares the existing order, allowance and execution ledgers.
-- Historical fixture entry points keep their signatures and remain separately granted.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.commerce_orders DROP CONSTRAINT commerce_orders_synthetic_check,
  DROP CONSTRAINT commerce_orders_check8, DROP CONSTRAINT commerce_orders_reason_check,
  ADD COLUMN internal_grant boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT commerce_orders_fulfillment_scope_check CHECK (
    CASE WHEN internal_grant THEN NOT synthetic AND status='FULFILLED' AND exposure='NEVER'
      AND reason='INTERNAL_GRANT' AND price_amount=0
    ELSE (status NOT IN ('PAID_PENDING_FULFILLMENT','FULFILLED') OR exposure='POSSIBLE')
      AND reason IS DISTINCT FROM 'INTERNAL_GRANT' END),
  ADD CHECK (reason IN ('EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED','EXPIRY_EXPOSED','CANCEL_EXPOSED',
    'SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED','PAYMENT_VERIFIED','FULFILLED','INTERNAL_GRANT'));

ALTER TABLE public.commerce_order_events DROP CONSTRAINT commerce_order_events_reason_check,
  ADD CHECK (reason IN ('SYNTHETIC_CHECKOUT','SYNTHETIC_EXPOSURE','EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED',
    'EXPIRY_EXPOSED','CANCEL_EXPOSED','SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED',
    'OPERATIONAL_CHECKOUT','OWNER_PAYMENT_ATTEMPT','PAYMENT_VERIFIED','FULFILLED','INTERNAL_GRANT'));

ALTER TABLE public.commerce_payment_facts DROP CONSTRAINT commerce_payment_facts_verification_method_check,
  ADD COLUMN verifying_admin_id uuid REFERENCES public.admin_users,
  ADD CHECK ((verification_method='SYNTHETIC_FIXTURE' AND verifying_admin_id IS NULL)
    OR (verification_method='OWNER_VERIFIED' AND verifying_admin_id IS NOT NULL));

ALTER TABLE public.commerce_fulfillments ALTER COLUMN payment_id DROP NOT NULL;
ALTER TABLE public.subscription_executions DROP CONSTRAINT subscription_executions_synthetic_check,
  ADD COLUMN internal_grant boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT (synthetic AND internal_grant));
ALTER TABLE public.subscription_execution_outcomes DROP CONSTRAINT subscription_execution_outcomes_synthetic_check,
  ADD COLUMN cached_input_tokens bigint CHECK (cached_input_tokens IS NULL OR (input_tokens IS NOT NULL AND cached_input_tokens BETWEEN 0 AND input_tokens)),
  ADD COLUMN reasoning_output_tokens bigint CHECK (reasoning_output_tokens IS NULL OR (output_tokens IS NOT NULL AND reasoning_output_tokens BETWEEN 0 AND output_tokens)),
  ADD COLUMN reported_model text CHECK (reported_model ~ '^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,199}$'),
  ADD COLUMN request_flushed boolean,
  ADD COLUMN protocol_issue text CHECK (protocol_issue ~ '^[A-Z][A-Z0-9_]{0,63}$');

CREATE OR REPLACE FUNCTION public.commerce_order_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-ARRAY['status','claim_state','exposure','attempt_id','payment_closed_at','reason']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['status','claim_state','exposure','attempt_id','payment_closed_at','reason'])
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
  IF o.internal_grant THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f
      JOIN public.entitlements e ON e.id=f.entitlement_id
      JOIN public.commerce_delivery_keys d ON (d.order_id,d.generation,d.key_id)=(o.id,1,f.initial_key_id)
      JOIN public.commerce_order_events a ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'FULFILLED')
      WHERE f.order_id=o.id AND f.payment_id IS NULL AND e.grant_actor IS NULL
        AND e.grant_reference='internal:'||o.id AND e.commercial_kind='SUBSCRIPTION'
        AND e.starts_at=e.activated_at AND e.activated_at=f.fulfilled_at AND a.occurred_at=f.fulfilled_at
        AND e.expires_at=e.starts_at+make_interval(secs=>o.duration_seconds)
    ) THEN RAISE EXCEPTION 'Incomplete internal grant provenance' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  IF o.status IN ('PAID_PENDING_FULFILLMENT','FULFILLED') AND NOT EXISTS (
    SELECT 1 FROM public.commerce_payment_facts p JOIN public.commerce_order_events a
      ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
    JOIN public.commerce_order_events v
      ON (v.order_id,v.claim_generation,v.event)=(o.id,o.claim_generation,'PAYMENT_VERIFIED')
    WHERE p.order_id=o.id AND p.exception IS NULL AND (p.verification_method='SYNTHETIC_FIXTURE')=o.synthetic AND p.amount=o.price_amount AND p.amount>0 AND p.currency=o.currency
      AND p.succeeded_at>=a.occurred_at AND p.succeeded_at<o.payment_deadline AND p.verified_at=v.occurred_at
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

CREATE OR REPLACE FUNCTION public.commerce_assert_fulfillment_deadline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz;
BEGIN
  IF NEW.payment_id IS NULL THEN
    SELECT expires_at INTO STRICT expiry FROM public.entitlements WHERE id=NEW.entitlement_id;
  ELSE
  SELECT p.succeeded_at+make_interval(secs=>o.duration_seconds) INTO STRICT expiry
  FROM public.commerce_payment_facts p JOIN public.commerce_orders o
    ON (o.id,o.claim_generation)=(p.order_id,p.claim_generation)
  WHERE p.id=NEW.payment_id;
  END IF;
  IF clock_timestamp()>=expiry THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_payment_result(p public.commerce_payment_facts) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('paymentId',p.id,'orderId',p.order_id,'customerId',p.customer_id,
    'automaticFulfillment',p.exception IS NULL,'exception',p.exception,'syntheticOnly',p.verification_method='SYNTHETIC_FIXTURE');
$$;

CREATE OR REPLACE FUNCTION public.commerce_fulfillment_read(kind text,identity_key uuid,page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE data jsonb;
BEGIN
  IF (kind IN ('payments','obligations','allocations') AND page_limit BETWEEN 1 AND 100
    AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid fulfillment page' USING ERRCODE='22023'; END IF;
  IF kind='allocations' THEN
    SELECT coalesce(jsonb_agg(q.metadata ORDER BY q.fulfilled_at DESC,q.id DESC),'[]'::jsonb) INTO data FROM (
      SELECT f.fulfilled_at,f.id,public.commerce_fulfillment_result(f,false)||jsonb_build_object(
        'sourceId',f.source_id,'allowanceId',f.allowance_id,'claimGeneration',f.claim_generation,
        'planVersionId',f.plan_version_id,'assignmentId',f.assignment_id,'syntheticOnly',o.synthetic,'internalGrant',o.internal_grant,'credentialRevisionId',f.credential_revision_id) AS metadata
      FROM public.commerce_fulfillments f JOIN public.commerce_orders o ON o.id=f.order_id WHERE identity_key IS NULL OR f.order_id=identity_key
      ORDER BY f.fulfilled_at DESC,f.id DESC LIMIT page_limit OFFSET page_offset
    ) q;
  ELSE
    SELECT coalesce(jsonb_agg(q.metadata ORDER BY q.verified_at DESC,q.id DESC),'[]'::jsonb) INTO data FROM (
      SELECT p.verified_at,p.id,public.commerce_payment_result(p)||jsonb_build_object(
        'provider',p.provider,'merchantRealm',p.merchant_realm,'amount',p.amount::text,'currency',p.currency,
        'succeededAt',p.succeeded_at,'receivedAt',p.received_at,'verifiedAt',p.verified_at,'verificationMethod',p.verification_method,'verifyingAdminId',p.verifying_admin_id,
        'fulfillment',CASE WHEN f.id IS NOT NULL THEN 'FULFILLED' WHEN p.exception IS NOT NULL OR
          (r.payment_id IS NOT NULL AND r.next_retry_at IS NULL) THEN 'REVIEW' ELSE 'OUTSTANDING' END,
        'reason',CASE WHEN f.id IS NULL THEN coalesce(p.exception,r.reason) END,'nextRetryAt',CASE WHEN f.id IS NULL THEN r.next_retry_at END) AS metadata
      FROM public.commerce_payment_facts p
      LEFT JOIN public.commerce_fulfillments f ON f.payment_id=p.id
      LEFT JOIN public.commerce_fulfillment_retries r ON r.payment_id=p.id
      WHERE (identity_key IS NULL OR p.id=identity_key) AND (kind<>'obligations' OR f.id IS NULL)
      ORDER BY p.verified_at DESC,p.id DESC LIMIT page_limit OFFSET page_offset
    ) q;
  END IF;
  IF identity_key IS NOT NULL THEN
    IF jsonb_array_length(data)=0 THEN RAISE EXCEPTION 'Fulfillment metadata unavailable' USING ERRCODE='P0002'; END IF;
    RETURN data->0;
  END IF;
  RETURN jsonb_build_object('data',data,'limit',page_limit,'offset',page_offset);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_order_summary(o public.commerce_orders) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('orderId',o.id,'customerId',o.customer_id,'planId',o.plan_id,'planVersionId',o.plan_version_id,
    'productId',o.product_id,'tierId',o.tier_id,'priceAmount',o.price_amount::text,'currency',o.currency,
    'durationSeconds',o.duration_seconds,'checkoutPolicyRevision',o.policy_revision,'holdSeconds',o.hold_seconds,
    'safetyMarginSeconds',o.safety_margin_seconds,'createdAt',o.created_at,'paymentDeadline',o.payment_deadline,
    'sourceId',o.source_id,'allowanceId',o.allowance_id,'profileId',o.profile_id,'claimGeneration',o.claim_generation,
    'status',o.status,'claimState',o.claim_state,'paymentExposure',o.exposure,'paymentClosedAt',o.payment_closed_at,
     'paymentFactCount',(SELECT count(*) FROM public.commerce_payment_facts WHERE order_id=o.id),
    'outstandingPaymentCount',(SELECT count(*) FROM public.commerce_payment_facts p WHERE p.order_id=o.id
       AND NOT EXISTS (SELECT 1 FROM public.commerce_fulfillments f WHERE f.payment_id=p.id)),
    'fulfillment',(SELECT public.commerce_fulfillment_result(f,false) FROM public.commerce_fulfillments f WHERE f.order_id=o.id),
    'reason',o.reason,'syntheticOnly',o.synthetic,'internalGrant',o.internal_grant,'reviewRequired',o.claim_state='QUARANTINED' OR
      (o.claim_state='RESERVED' AND NOT EXISTS (
        SELECT 1 FROM public.sources s JOIN public.source_readiness r ON r.source_id=s.id
        JOIN public.source_allowance_units u ON u.id=o.allowance_id
        WHERE s.id=o.source_id AND s.status='ACTIVE' AND NOT u.review_required AND r.current_profile_id=o.profile_id
          AND r.credential_revision_id=o.credential_revision_id)));
$$;

CREATE FUNCTION public.commerce_checkout_scoped(customer_key uuid, version_key uuid, operation text, approved_endpoints text[],fixture boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  active_customer boolean;
  o public.commerce_orders%ROWTYPE;
  version public.plan_versions%ROWTYPE;
  quote jsonb;
  picked jsonb;
  checked timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  IF (operation ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' AND version_key IS NOT NULL) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid checkout request' USING ERRCODE='22023'; END IF;
  SELECT active INTO active_customer FROM public.clients WHERE id=customer_key FOR SHARE;
  IF active_customer IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Customer unavailable' USING ERRCODE='23514';
  END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE customer_id=customer_key AND operation_key=operation;
  IF FOUND THEN
    IF o.plan_version_id<>version_key OR o.synthetic<>fixture OR o.internal_grant THEN RAISE EXCEPTION 'Checkout replay conflict' USING ERRCODE='23505'; END IF;
    RETURN public.commerce_order_summary(o)||jsonb_build_object('outcome','REPLAY');
  END IF;
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan Version unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT fixture AND version.price_amount<=0 THEN RETURN jsonb_build_object('outcome','FREE_PURCHASE_UNAVAILABLE'); END IF;
  quote := public.commerce_quote(version.plan_id,version_key,approved_endpoints,fixture);
  IF (quote->>'planVersionId')::uuid IS DISTINCT FROM version_key
    THEN RETURN jsonb_build_object('outcome','STALE_PLAN_VERSION'); END IF;
  picked := quote->'candidate';
  IF picked IS NULL OR picked='null'::jsonb THEN
    RETURN jsonb_build_object('outcome',CASE WHEN quote->>'unavailableReason'='CATALOG_NOT_FOR_NEW_SALE'
      THEN 'CATALOG_NOT_FOR_NEW_SALE' ELSE 'OUT_OF_STOCK' END);
  END IF;
  checked := (quote->>'evaluatedAt')::timestamptz;
  INSERT INTO public.commerce_orders(customer_id,operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
    price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
    credential_revision_id,created_at,payment_deadline,synthetic)
  VALUES(customer_key,operation,version.plan_id,version.id,version.product_id,version.service_tier_id,version.duration_seconds,
    version.price_amount,version.currency,(quote->>'checkoutPolicyRevision')::integer,(quote->>'holdSeconds')::integer,
    (picked->>'safetyMarginSeconds')::integer,(picked->>'sourceId')::uuid,(picked->>'allowanceId')::uuid,
    (picked->>'profileId')::uuid,(picked->>'credentialRevisionId')::uuid,
    checked,checked+make_interval(secs=>(quote->>'holdSeconds')::integer),fixture)
  RETURNING * INTO o;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(o.id,o.claim_generation,'RESERVED',CASE WHEN fixture THEN 'SYNTHETIC_CHECKOUT' ELSE 'OPERATIONAL_CHECKOUT' END,checked);
  RETURN public.commerce_order_summary(o)||jsonb_build_object('outcome','RESERVED');
END $$;

CREATE OR REPLACE FUNCTION public.commerce_checkout_fixture(customer_key uuid,version_key uuid,operation text,approved_endpoints text[])
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_checkout_scoped(customer_key,version_key,operation,approved_endpoints,true);
$$;

CREATE FUNCTION public.commerce_checkout_operational(customer_key uuid,version_key uuid,operation text,approved_endpoints text[])
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_checkout_scoped(customer_key,version_key,operation,ARRAY(SELECT endpoint FROM unnest(approved_endpoints) endpoint WHERE endpoint LIKE 'https://%'),false);
$$;

CREATE FUNCTION public.commerce_expose_scoped(customer_key uuid, order_key uuid, generation uuid, attempt uuid, approved_endpoints text[],fixture boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  checked timestamptz;
  result jsonb;
  revision uuid;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved_endpoints);
  IF attempt IS NULL THEN RAISE EXCEPTION 'Invalid attempt' USING ERRCODE='22023'; END IF;
  PERFORM id FROM public.clients WHERE id=customer_key AND active FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE id=order_key AND claim_generation=generation AND customer_id=customer_key
    AND synthetic=fixture AND NOT internal_grant;
  IF NOT FOUND OR o.status<>'PENDING_PAYMENT' THEN RETURN false; END IF;
  PERFORM public.commerce_lock_catalog(o.plan_version_id);
  PERFORM id FROM public.sources WHERE id=o.source_id FOR SHARE;
  SELECT credential_revision_id INTO revision FROM public.source_readiness WHERE source_id=o.source_id;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=order_key AND claim_generation=generation FOR UPDATE;
  checked := clock_timestamp();
  IF o.status<>'PENDING_PAYMENT' OR checked>=o.payment_deadline OR revision IS DISTINCT FROM o.credential_revision_id
    THEN RETURN false; END IF;
  result := public.commerce_compatibility_at(o.source_id,o.plan_version_id,approved_endpoints,checked,
    o.hold_seconds,o.payment_deadline,o.safety_margin_seconds);
  IF ((result->>'preliminaryCandidate')::boolean AND (result->>'syntheticOnly')::boolean=fixture
    AND (result->>'profileId')::uuid=o.profile_id) IS DISTINCT FROM true THEN RETURN false; END IF;
  IF o.exposure='POSSIBLE' THEN RETURN o.attempt_id=attempt; END IF;
  UPDATE public.commerce_orders SET exposure='POSSIBLE',attempt_id=attempt WHERE id=o.id AND claim_generation=generation;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(o.id,generation,'EXPOSURE_AUTHORIZED',CASE WHEN fixture THEN 'SYNTHETIC_EXPOSURE' ELSE 'OWNER_PAYMENT_ATTEMPT' END,checked);
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_expose_fixture(customer_key uuid,order_key uuid,generation uuid,attempt uuid,approved_endpoints text[])
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_expose_scoped(customer_key,order_key,generation,attempt,approved_endpoints,true);
$$;

CREATE FUNCTION public.commerce_expose_operational(customer_key uuid,order_key uuid,generation uuid,attempt uuid,approved_endpoints text[])
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_expose_scoped(customer_key,order_key,generation,attempt,ARRAY(SELECT endpoint FROM unnest(approved_endpoints) endpoint WHERE endpoint LIKE 'https://%'),false);
$$;

CREATE FUNCTION public.commerce_verify_payment_scoped(customer_key uuid,order_key uuid,generation uuid,attempt uuid,
  provider_key text,realm_key text,transaction_key text,event_key text,paid_amount bigint,paid_currency text,
  succeeded timestamptz,digest text,actor uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  p public.commerce_payment_facts%ROWTYPE;
  receipt timestamptz:=clock_timestamp();
  checked timestamptz;
  authorized timestamptz;
  existing_event public.commerce_payment_events%ROWTYPE;
  cause text;
BEGIN
  PERFORM public.commerce_lock();
  IF (provider_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$' AND realm_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'
    AND transaction_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$' AND event_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
    AND digest ~ '^[a-f0-9]{64}$' AND paid_amount>=0 AND paid_currency ~ '^[A-Z]{3}$'
    AND isfinite(succeeded) AND succeeded<=receipt) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid synthetic verification input' USING ERRCODE='22023'; END IF;
  IF actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN' FOR SHARE) THEN
    RAISE EXCEPTION 'Verifying Admin unavailable' USING ERRCODE='23514';
  END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE id=order_key AND synthetic=(actor IS NULL) AND NOT internal_grant
    AND (customer_id,claim_generation,attempt_id)=(customer_key,generation,attempt) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment attempt unavailable' USING ERRCODE='P0002'; END IF;
  SELECT occurred_at INTO STRICT authorized FROM public.commerce_order_events
    WHERE order_id=o.id AND claim_generation=o.claim_generation AND event='EXPOSURE_AUTHORIZED';
  SELECT * INTO existing_event FROM public.commerce_payment_events
    WHERE (provider,merchant_realm,event_id)=(provider_key,realm_key,event_key);
  SELECT * INTO p FROM public.commerce_payment_facts
    WHERE (provider,merchant_realm,external_transaction_id)=(provider_key,realm_key,transaction_key);
  IF (existing_event.payment_id IS NOT NULL AND
      (existing_event.payment_id,existing_event.payload_digest) IS DISTINCT FROM (p.id,digest))
     OR (p.id IS NOT NULL AND (p.order_id,p.claim_generation,p.customer_id,p.attempt_id,p.amount,p.currency,p.succeeded_at)
      IS DISTINCT FROM (order_key,generation,customer_key,attempt,paid_amount,paid_currency,succeeded))
  THEN RAISE EXCEPTION 'Conflicting synthetic payment identity' USING ERRCODE='23505'; END IF;
  IF existing_event.payment_id IS NOT NULL THEN
    RETURN public.commerce_payment_result(p) || CASE WHEN actor IS NOT NULL THEN '{"replayed":true}'::jsonb ELSE '{}'::jsonb END;
  END IF;

  checked:=clock_timestamp();
  IF p.id IS NULL THEN
    cause:=CASE
      WHEN EXISTS (SELECT 1 FROM public.commerce_payment_facts WHERE order_id=o.id AND exception IS NULL) THEN 'ADDITIONAL_PAYMENT'
      WHEN o.claim_state='RELEASED' THEN 'CLAIM_RELEASED'
      WHEN succeeded<authorized THEN 'PAYMENT_BEFORE_AUTHORIZATION'
      WHEN succeeded>=o.payment_deadline THEN 'PAYMENT_AFTER_DEADLINE'
      WHEN o.price_amount=0 THEN 'FREE_PURCHASE_UNAVAILABLE'
      WHEN paid_amount<>o.price_amount THEN 'PRICE_MISMATCH'
      WHEN paid_currency<>o.currency THEN 'CURRENCY_MISMATCH'
    END;
    INSERT INTO public.commerce_payment_facts(order_id,claim_generation,customer_id,attempt_id,provider,merchant_realm,
      external_transaction_id,amount,currency,succeeded_at,received_at,verified_at,evidence_digest,exception,verification_method,verifying_admin_id)
    VALUES(o.id,generation,customer_key,attempt,provider_key,realm_key,transaction_key,paid_amount,paid_currency,
      succeeded,receipt,checked,digest,cause,CASE WHEN actor IS NULL THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_VERIFIED' END,actor) RETURNING * INTO p;
    IF cause IS NULL THEN
      UPDATE public.commerce_orders SET status='PAID_PENDING_FULFILLMENT',reason=CASE WHEN actor IS NULL THEN 'SYNTHETIC_PAYMENT_VERIFIED' ELSE 'PAYMENT_VERIFIED' END,
        payment_closed_at=coalesce(payment_closed_at,checked) WHERE id=o.id;
      INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
        VALUES(o.id,generation,'PAYMENT_VERIFIED',CASE WHEN actor IS NULL THEN 'SYNTHETIC_PAYMENT_VERIFIED' ELSE 'PAYMENT_VERIFIED' END,checked);
    END IF;
  END IF;
  INSERT INTO public.commerce_payment_events(provider,merchant_realm,event_id,payment_id,payload_digest,received_at)
    VALUES(provider_key,realm_key,event_key,p.id,digest,receipt);
  RETURN public.commerce_payment_result(p);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_verify_payment_fixture(customer_key uuid,order_key uuid,generation uuid,attempt uuid,provider_key text,realm_key text,transaction_key text,event_key text,paid_amount bigint,paid_currency text,succeeded timestamptz,digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  
  RETURN public.commerce_verify_payment_scoped(customer_key,order_key,generation,attempt,provider_key,realm_key,transaction_key,event_key,paid_amount,paid_currency,succeeded,digest,NULL);
END $$;

CREATE FUNCTION public.commerce_verify_payment_operational(customer_key uuid,order_key uuid,generation uuid,attempt uuid,provider_key text,realm_key text,transaction_key text,event_key text,paid_amount bigint,paid_currency text,succeeded timestamptz,digest text,actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Verifying Admin required' USING ERRCODE='22023'; END IF;
  RETURN public.commerce_verify_payment_scoped(customer_key,order_key,generation,attempt,provider_key,realm_key,transaction_key,event_key,paid_amount,paid_currency,succeeded,digest,actor);
END $$;

CREATE FUNCTION public.commerce_fulfill_scoped(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[],fixture boolean)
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
  SELECT * INTO p FROM public.commerce_payment_facts WHERE id=payment_key AND exception IS NULL AND (verification_method='SYNTHETIC_FIXTURE')=fixture;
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
  IF (o.synthetic=fixture AND NOT o.internal_grant AND o.status='PAID_PENDING_FULFILLMENT' AND o.claim_state='QUARANTINED' AND o.exposure='POSSIBLE'
    AND (o.customer_id,o.claim_generation,o.attempt_id,o.price_amount,o.currency)=
        (p.customer_id,p.claim_generation,p.attempt_id,p.amount,p.currency)
    AND p.amount>0 AND p.succeeded_at<o.payment_deadline
    AND EXISTS (SELECT 1 FROM public.commerce_order_events event
      WHERE (event.order_id,event.claim_generation,event.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
      AND p.succeeded_at>=event.occurred_at)) IS DISTINCT FROM true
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

CREATE OR REPLACE FUNCTION public.commerce_fulfill_fixture(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[])
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_fulfill_scoped(payment_key,new_key,key_digest,approved_endpoints,true);
$$;

CREATE FUNCTION public.commerce_fulfill_operational(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[])
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_fulfill_scoped(payment_key,new_key,key_digest,ARRAY(SELECT endpoint FROM unnest(approved_endpoints) endpoint WHERE endpoint LIKE 'https://%'),false);
$$;

CREATE FUNCTION public.commerce_expire_scoped(batch_limit integer,fixture boolean) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  retry public.commerce_expiration_retries%ROWTYPE;
  cutoff timestamptz;
  checked timestamptz;
  failed_at timestamptz;
  failure_code text;
  failures integer := 0;
  metadata_failures integer := 0;
  processed integer := 0;
  counter integer;
  delay_seconds integer;
  backoff_deferred boolean;
BEGIN
  PERFORM public.commerce_lock();
  IF (batch_limit BETWEEN 1 AND 100) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid batch size' USING ERRCODE='22023'; END IF;
  cutoff := clock_timestamp();

  SELECT EXISTS (
    SELECT 1 FROM public.commerce_expiration_retries r
    JOIN public.commerce_orders pending ON (pending.id,pending.claim_generation)=(r.order_id,r.claim_generation)
    WHERE r.resolved_at IS NULL AND r.next_retry_at>cutoff
      AND pending.synthetic=fixture AND pending.status='PENDING_PAYMENT' AND pending.payment_deadline<=cutoff
  ) INTO backoff_deferred;

  -- Skip rows held outside the advisory protocol. Cap the number of candidates
  -- locked and attempted, and order by the next time each candidate is eligible.
  FOR o IN
    SELECT ready.* FROM public.commerce_orders ready
    LEFT JOIN public.commerce_expiration_retries r
      ON (ready.id,ready.claim_generation)=(r.order_id,r.claim_generation)
    WHERE ready.synthetic=fixture AND ready.status='PENDING_PAYMENT' AND ready.payment_deadline<=cutoff
      AND (r.order_id IS NULL OR (r.resolved_at IS NULL AND r.next_retry_at<=cutoff))
    ORDER BY coalesce(r.next_retry_at,ready.payment_deadline),ready.payment_deadline,ready.id
    LIMIT batch_limit FOR UPDATE OF ready SKIP LOCKED
  LOOP
    checked := clock_timestamp();
    EXIT WHEN checked>=cutoff+interval '5 seconds';
    IF o.synthetic<>fixture OR o.status<>'PENDING_PAYMENT' OR o.payment_deadline>checked THEN CONTINUE; END IF;
    SELECT * INTO retry FROM public.commerce_expiration_retries
      WHERE order_id=o.id AND claim_generation=o.claim_generation;
    IF FOUND AND (retry.resolved_at IS NOT NULL OR retry.next_retry_at>checked) THEN CONTINUE; END IF;

    failure_code := NULL;
    BEGIN
      PERFORM public.commerce_close_reservation(o,false,checked);
      UPDATE public.commerce_expiration_retries SET resolved_at=checked
        WHERE order_id=o.id AND claim_generation=o.claim_generation AND resolved_at IS NULL;
      processed := processed+1;
    EXCEPTION WHEN integrity_constraint_violation OR data_exception OR lock_not_available OR raise_exception THEN
      -- This savepoint rolls back the lifecycle update and event together.
      -- Cancellation, transaction failures, and unexpected schema errors propagate.
      failure_code := CASE left(SQLSTATE,2) WHEN '23' THEN 'CONSTRAINT' WHEN '22' THEN 'DATA'
        WHEN '55' THEN 'LOCK_UNAVAILABLE' ELSE 'TRANSITION_REJECTED' END;
    END;

    IF failure_code IS NOT NULL THEN
      failures := failures+1;
      failed_at := clock_timestamp();
      counter := least(coalesce(retry.failure_count,0)+1,1000000);
      delay_seconds := (ARRAY[30,60,120,240,300])[least(counter,5)];
      BEGIN
        INSERT INTO public.commerce_expiration_retries(order_id,claim_generation,failure_count,first_failed_at,
          last_failed_at,next_retry_at,last_error_code)
        VALUES(o.id,o.claim_generation,counter,failed_at,failed_at,failed_at+make_interval(secs=>delay_seconds),failure_code)
        ON CONFLICT (order_id,claim_generation) DO UPDATE SET failure_count=excluded.failure_count,
          last_failed_at=excluded.last_failed_at,next_retry_at=excluded.next_retry_at,last_error_code=excluded.last_error_code
        WHERE commerce_expiration_retries.resolved_at IS NULL;
      EXCEPTION WHEN integrity_constraint_violation OR data_exception OR lock_not_available OR raise_exception THEN
        -- Backoff was not persisted. Keep the Order blocking, and continue
        -- with the remaining candidates in this bounded batch.
        metadata_failures := metadata_failures+1;
      END;
    END IF;
  END LOOP;

  PERFORM set_config('commerce.expiration_cycle',jsonb_build_object('processed',processed,
    'orderFailures',failures,'metadataFailures',metadata_failures,'backoffDeferred',backoff_deferred)::text,true);
  RETURN processed;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_expire_fixture(batch_limit integer)
RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_expire_scoped(batch_limit,true);
$$;

CREATE FUNCTION public.commerce_expire_operational(batch_limit integer)
RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_expire_scoped(batch_limit,false);
$$;

-- Only the dedicated local test realm may back this auditable grant.
-- The same blocking-allowance index covers commercial reservations and grants.
CREATE FUNCTION public.commerce_grant_internal(customer_key uuid,version_key uuid,source_key uuid,
  operation text,actor uuid,new_key uuid,key_digest text,approved_endpoints text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  version public.plan_versions%ROWTYPE;
  hold public.checkout_policies%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  revision uuid;
  verdict jsonb;
  checked timestamptz;
  expires timestamptz;
  entitlement_key uuid:=gen_random_uuid();
  assignment_key uuid:=gen_random_uuid();
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved_endpoints);
  IF (operation ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' AND key_digest ~ '^[a-f0-9]{64}$'
    AND new_key IS NOT NULL AND EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN'))
    IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid internal grant' USING ERRCODE='22023'; END IF;
  PERFORM id FROM public.clients WHERE id=customer_key AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer unavailable' USING ERRCODE='23514'; END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE customer_id=customer_key AND operation_key=operation;
  IF FOUND THEN
    IF NOT o.internal_grant OR (o.plan_version_id,o.source_id) IS DISTINCT FROM (version_key,source_key) THEN
      RAISE EXCEPTION 'Internal grant replay conflict' USING ERRCODE='23505';
    END IF;
    SELECT * INTO STRICT f FROM public.commerce_fulfillments WHERE order_id=o.id;
    RETURN public.commerce_fulfillment_result(f,false);
  END IF;
  PERFORM public.commerce_lock_catalog(version_key);
  SELECT * INTO STRICT version FROM public.plan_versions WHERE id=version_key;
  SELECT * INTO STRICT hold FROM public.checkout_policies ORDER BY revision DESC LIMIT 1;
  PERFORM s.id FROM public.sources s JOIN public.source_identity_bindings b ON b.source_id=s.id
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm)
    WHERE s.id=source_key AND p.synthetic AND b.realm='operational_test'
      AND s.base_url ~ '^http://127[.]0[.]0[.]1:[0-9]{1,5}/[A-Za-z0-9/_-]+$'
    FOR SHARE OF s,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Internal Source scope unavailable' USING ERRCODE='23514'; END IF;
  SELECT credential_revision_id INTO revision FROM public.source_readiness WHERE source_id=source_key FOR SHARE;
  checked:=clock_timestamp();
  verdict:=public.commerce_compatibility_at(source_key,version_key,approved_endpoints,checked,0);
  IF ((verdict->>'preliminaryCandidate')::boolean AND (verdict->>'syntheticOnly')::boolean) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Internal Source ineligible' USING ERRCODE='23514'; END IF;
  expires:=checked+make_interval(secs=>version.duration_seconds);
  INSERT INTO public.commerce_orders(customer_id,operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
    price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
    credential_revision_id,created_at,payment_deadline,synthetic,internal_grant,status,payment_closed_at,reason)
  VALUES(customer_key,operation,version.plan_id,version.id,version.product_id,version.service_tier_id,version.duration_seconds,
    0,version.currency,hold.revision,hold.hold_seconds,(verdict->>'safetyMarginSeconds')::integer,source_key,
    (verdict->>'allowanceId')::uuid,(verdict->>'profileId')::uuid,revision,checked,
    checked+make_interval(secs=>hold.hold_seconds),false,true,'FULFILLED',checked,'INTERNAL_GRANT') RETURNING * INTO o;
  INSERT INTO public.source_assignments(id,client_id,source_id,created_at,created_by)
    VALUES(assignment_key,customer_key,source_key,checked,'OPERATIONAL_INTERNAL_GRANT');
  INSERT INTO public.entitlements(id,client_id,plan_version_id,status,starts_at,expires_at,activated_at,
    grant_reference,grant_reason,grant_immediate,commercial_kind,created_at)
    VALUES(entitlement_key,customer_key,version_key,'ACTIVE',checked,expires,checked,
      'internal:'||o.id,'Owner-authorized internal grant',true,'SUBSCRIPTION',checked);
  INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch,created_at)
    VALUES(new_key,customer_key,key_digest,expires,'RESTRICTED',entitlement_key,false,checked);
  INSERT INTO public.commerce_fulfillments(order_id,claim_generation,customer_id,entitlement_id,
    plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id,assignment_id,initial_key_id,fulfilled_at)
    VALUES(o.id,o.claim_generation,customer_key,entitlement_key,version_key,o.product_id,source_key,o.allowance_id,
      o.profile_id,revision,assignment_key,new_key,checked) RETURNING * INTO f;
  INSERT INTO public.commerce_delivery_keys(order_id,generation,key_id,created_at) VALUES(o.id,1,new_key,checked);
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'FULFILLED','INTERNAL_GRANT',checked);
  RETURN public.commerce_fulfillment_result(f,true);
END $$;

CREATE FUNCTION public.subscription_execution_candidate_scoped(who uuid,key_identity uuid,allocation uuid,
  requested text,approved text[],scope text)
RETURNS TABLE(model_id uuid,mapped_model text,checked_at timestamptz,valid_until timestamptz)
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  f public.commerce_fulfillments%ROWTYPE;
  e public.entitlements%ROWTYPE;
  o public.commerce_orders%ROWTYPE;
  k public.api_keys%ROWTYPE;
  p public.commerce_payment_facts%ROWTYPE;
  src public.sources%ROWTYPE;
  verdict jsonb;
  evidence_until timestamptz;
  start_at timestamptz;
BEGIN
  SELECT * INTO f FROM public.commerce_fulfillments WHERE id=allocation AND customer_id=who;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO STRICT k FROM public.api_keys WHERE id=key_identity AND client_id=who;
  PERFORM public.commerce_lock_catalog(f.plan_version_id);
  SELECT * INTO STRICT src FROM public.sources WHERE id=f.source_id FOR SHARE;
  PERFORM source_id FROM public.source_readiness WHERE source_id=f.source_id FOR SHARE;
  PERFORM pp.provider FROM public.source_provider_policies pp JOIN public.source_identity_bindings b
    ON (b.provider,b.realm)=(pp.provider,pp.realm) WHERE b.source_id=f.source_id FOR SHARE OF pp;
  PERFORM id FROM public.source_allowance_units WHERE id=f.allowance_id FOR SHARE;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=f.order_id FOR SHARE;
  SELECT * INTO p FROM public.commerce_payment_facts WHERE id=f.payment_id;
  SELECT * INTO STRICT e FROM public.entitlements WHERE id=f.entitlement_id FOR SHARE;
  PERFORM id FROM public.source_assignments WHERE id=f.assignment_id AND client_id=who
    AND source_id=f.source_id AND ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  checked_at:=clock_timestamp();
  IF (scope IN ('fixture','commercial','internal') AND o.synthetic=(scope='fixture')
    AND o.internal_grant=(scope='internal')) IS DISTINCT FROM true THEN RETURN; END IF;
  IF o.internal_grant THEN
    IF p.id IS NOT NULL OR k.policy_type<>'RESTRICTED' OR NOT EXISTS (
      SELECT 1 FROM public.source_identity_bindings b WHERE b.source_id=f.source_id AND b.realm='operational_test'
    ) THEN RETURN; END IF;
    start_at:=f.fulfilled_at;
  ELSE
    IF (p.id IS NOT NULL AND p.exception IS NULL AND
      (p.verification_method='SYNTHETIC_FIXTURE')=o.synthetic) IS DISTINCT FROM true THEN RETURN; END IF;
    start_at:=p.succeeded_at;
  END IF;
  IF NOT coalesce(k.active AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>checked_at)
    AND ((k.policy_type='UNIVERSAL' AND k.auto_switch)
      OR (k.policy_type IN ('UNIVERSAL','RESTRICTED') AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id))
    AND o.status='FULFILLED' AND o.claim_state='ALLOCATED'
    AND public.commerce_paid_interval_eligible(e.commercial_kind,e.status,e.activated_at,e.starts_at,e.expires_at,e.revoked_at,checked_at)
    AND f.fulfilled_at=e.activated_at AND e.starts_at=start_at
    AND CASE WHEN scope<>'commercial' THEN src.base_url ~ '^http://127[.]0[.]0[.]1:[0-9]{1,5}/[A-Za-z0-9/_-]+$'
      ELSE src.base_url LIKE 'https://%' END
    AND EXISTS (SELECT 1 FROM public.products WHERE id=f.product_id AND status='ACTIVE')
    AND EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=f.source_id
      AND (r.current_profile_id,r.credential_revision_id)=(f.profile_id,f.credential_revision_id)),false)
  THEN RETURN; END IF;
  verdict:=public.commerce_compatibility_at(f.source_id,f.plan_version_id,approved,checked_at,
    0,start_at,o.safety_margin_seconds);
  IF NOT coalesce((verdict->>'capabilityCompatible')::boolean AND (verdict->>'operationallyEligible')::boolean
      AND (verdict->>'syntheticOnly')::boolean=(scope<>'commercial')
      AND verdict->'inventoryReasons' <@ (CASE WHEN scope='commercial' THEN '["HISTORICAL_OWNER"]'
        ELSE '["HISTORICAL_OWNER","SYNTHETIC_ONLY"]' END)::jsonb
      AND (verdict->>'profileId')::uuid=f.profile_id AND (verdict->>'allowanceId')::uuid=f.allowance_id,false)
    OR EXISTS (SELECT 1 FROM public.source_identity_bindings b JOIN public.source_assignments a ON a.source_id=b.source_id
      WHERE b.allowance_id=f.allowance_id AND a.client_id<>who)
  THEN RETURN; END IF;
  SELECT min(least(ev.valid_until,ev.observed_at+make_interval(secs=>policy.max_evidence_age_seconds))) INTO evidence_until
    FROM public.source_profile_evidence ev JOIN public.source_profile_reviews r ON r.profile_id=ev.profile_id AND r.verdict='APPROVED'
    JOIN public.source_identity_bindings b ON b.source_id=f.source_id
    JOIN public.source_provider_policies policy ON (policy.provider,policy.realm)=(b.provider,b.realm)
    WHERE ev.profile_id=f.profile_id AND ev.method=CASE WHEN scope='commercial' THEN 'OWNER_REVIEW' ELSE 'SYNTHETIC_FIXTURE' END AND
      public.source_evidence_current(ev.observed_at,ev.submitted_at,ev.valid_until,r.verified_at,checked_at,policy.max_evidence_age_seconds);
  valid_until:=least(e.expires_at,k.expires_at,evidence_until,(verdict->>'verifiedValidUntil')::timestamptz);
  SELECT m.id,mapping.upstream_model_id INTO model_id,mapped_model FROM public.plan_version_models rights
    JOIN public.product_models m ON m.id=rights.product_model_id AND m.product_id=f.product_id
    JOIN public.source_profile_models mapping ON mapping.profile_id=f.profile_id AND mapping.product_model_id=m.id
    WHERE rights.plan_version_id=f.plan_version_id AND m.public_model_id=requested AND m.status='ACTIVE'
      AND m.protocol='OPENAI_RESPONSES';
  IF FOUND AND evidence_until IS NOT NULL AND valid_until>checked_at THEN RETURN NEXT; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.subscription_execution_candidate(who uuid,key_identity uuid,allocation uuid,
  requested text,approved text[]) RETURNS TABLE(model_id uuid,mapped_model text,checked_at timestamptz,valid_until timestamptz)
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.subscription_execution_candidate_scoped(who,key_identity,allocation,requested,approved,'fixture');
$$;

CREATE FUNCTION public.subscription_admit_scoped(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,
  requested text,digest text,streaming boolean,timeout_ms integer,approved text[],replay_only boolean,scope text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  x public.subscription_executions%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  eligible record;
  picked uuid;
  rejection text;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF (rid IS NOT NULL AND eid IS NOT NULL AND owner_id IS NOT NULL AND who IS NOT NULL AND key_identity IS NOT NULL
    AND requested ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' AND digest ~ '^[a-f0-9]{64}$'
    AND streaming IS NOT NULL AND timeout_ms BETWEEN 10 AND 3600000 AND replay_only IS NOT NULL AND scope IN ('fixture','commercial','internal')) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid admission metadata' USING ERRCODE='22023'; END IF;
  SELECT * INTO x FROM public.subscription_executions WHERE request_id=rid;
  IF FOUND THEN
    IF (x.execution_id,x.process_id,x.customer_id,x.key_id,x.public_model,x.body_digest,x.stream,x.synthetic,x.internal_grant)
      IS DISTINCT FROM (eid,owner_id,who,key_identity,requested,digest,streaming,scope='fixture',scope='internal')
    THEN RAISE EXCEPTION 'Conflicting execution replay' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('requestId',x.request_id,'executionId',x.execution_id,'deadline',x.deadline);
  END IF;
  IF replay_only THEN RETURN NULL; END IF;
  IF NOT public.subscription_execution_lock_identity(who,key_identity) THEN
    RETURN CASE WHEN scope='fixture' THEN NULL ELSE jsonb_build_object('denied','customer_unavailable') END;
  END IF;
  -- This VOLATILE function takes a new READ COMMITTED snapshot for this
  -- query after identity locks. A structural shortlist must not filter on
  -- the outer statement's time. The evaluator checks time after row waits.
  FOR picked IN
    SELECT receipt.id
    FROM public.api_keys k
    JOIN public.commerce_fulfillments receipt ON receipt.customer_id=k.client_id
    JOIN public.entitlements e ON (e.id,e.client_id)=(receipt.entitlement_id,receipt.customer_id)
    JOIN public.plan_versions v ON (v.id,v.product_id)=(receipt.plan_version_id,receipt.product_id)
    WHERE k.id=key_identity AND k.client_id=who
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (
        SELECT 1 FROM public.entitlements preferred
        WHERE (preferred.id,preferred.client_id)=(k.preferred_entitlement_id,who)))
      AND ((k.policy_type='UNIVERSAL' AND k.auto_switch)
        OR (k.policy_type IN ('RESTRICTED','UNIVERSAL') AND NOT k.auto_switch AND e.id=k.preferred_entitlement_id))
      AND v.commercial_kind='SUBSCRIPTION' AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND EXISTS (
        SELECT 1 FROM public.plan_version_models rights
        JOIN public.product_models model ON (model.id,model.product_id)=(rights.product_model_id,rights.product_id)
        WHERE (rights.plan_version_id,rights.product_id)=(v.id,v.product_id)
          AND rights.commercial_kind='SUBSCRIPTION' AND model.public_model_id=requested)
    ORDER BY coalesce(e.id=k.preferred_entitlement_id,false) DESC,e.expires_at,e.created_at,e.id
  LOOP
    SELECT * INTO eligible FROM public.subscription_execution_candidate_scoped(who,key_identity,picked,requested,approved,scope);
    IF FOUND THEN
      SELECT * INTO STRICT f FROM public.commerce_fulfillments WHERE id=picked;
      INSERT INTO public.api_requests(id,client_id,api_key_id,endpoint,requested_model,status,
        source_id,source_assignment_id,billing_status,created_at)
      VALUES(rid,who,key_identity,'/v1/responses',requested,'started',f.source_id,f.assignment_id,
        'SUBSCRIPTION_NOT_APPLICABLE',eligible.checked_at);
      INSERT INTO public.subscription_executions(request_id,execution_id,process_id,customer_id,key_id,
        allocation_id,source_id,assignment_id,plan_version_id,profile_id,model_id,public_model,upstream_model,
        body_digest,stream,admitted_at,deadline,synthetic,internal_grant)
      VALUES(rid,eid,owner_id,who,key_identity,f.id,f.source_id,f.assignment_id,f.plan_version_id,f.profile_id,
        eligible.model_id,requested,eligible.mapped_model,digest,streaming,eligible.checked_at,
        least(eligible.valid_until,eligible.checked_at+timeout_ms*interval '1 millisecond'),scope='fixture',scope='internal')
      RETURNING * INTO x;
      RETURN jsonb_build_object('requestId',rid,'executionId',eid,'deadline',x.deadline);
    END IF;
  END LOOP;
  IF scope='fixture' THEN RETURN NULL; END IF;
  -- Diagnostic only. The locked candidate and dispatch claim are the only
  -- authorities that can admit or release an encrypted envelope.
  SELECT CASE
    WHEN NOT k.active OR k.revoked_at IS NOT NULL OR k.expires_at<=clock_timestamp() THEN 'api_key_unavailable'
    WHEN e.id IS NULL THEN 'subscription_access_denied'
    WHEN e.status='REVOKED' OR e.revoked_at IS NOT NULL THEN 'entitlement_revoked'
    WHEN e.status<>'ACTIVE' OR e.activated_at IS NULL OR e.starts_at>clock_timestamp() THEN 'entitlement_inactive'
    WHEN e.expires_at<=clock_timestamp() THEN 'entitlement_expired'
    WHEN receipt.id IS NULL OR o.synthetic OR o.internal_grant<>(scope='internal') OR a.id IS NULL THEN 'allocation_unavailable'
    WHEN m.id IS NULL THEN 'model_unauthorized'
    WHEN m.protocol<>'OPENAI_RESPONSES' THEN 'unsupported_protocol'
    WHEN s.expires_at<=clock_timestamp() THEN 'source_expired'
    WHEN s.id IS NULL OR s.status<>'ACTIVE' THEN 'source_unavailable'
    WHEN r.credential_revision_id IS DISTINCT FROM receipt.credential_revision_id THEN 'source_revision_changed'
    ELSE 'source_unavailable' END INTO rejection
  FROM public.api_keys k
  LEFT JOIN public.entitlements e ON (e.id,e.client_id)=(k.preferred_entitlement_id,k.client_id)
  LEFT JOIN public.commerce_fulfillments receipt ON receipt.entitlement_id=e.id AND receipt.customer_id=k.client_id
  LEFT JOIN public.commerce_orders o ON o.id=receipt.order_id
  LEFT JOIN public.source_assignments a ON (a.id,a.client_id,a.source_id)=(receipt.assignment_id,k.client_id,receipt.source_id)
    AND a.ended_at IS NULL
  LEFT JOIN public.sources s ON s.id=receipt.source_id
  LEFT JOIN public.source_readiness r ON r.source_id=receipt.source_id
  LEFT JOIN LATERAL (
    SELECT pm.id,pm.protocol FROM public.plan_version_models rights
    JOIN public.product_models pm ON pm.id=rights.product_model_id
    WHERE rights.plan_version_id=e.plan_version_id AND pm.public_model_id=requested AND pm.status='ACTIVE'
  ) m ON true
  WHERE (k.id,k.client_id)=(key_identity,who) AND NOT k.auto_switch;
  RETURN jsonb_build_object('denied',coalesce(rejection,'subscription_access_denied'));
END $$;

CREATE OR REPLACE FUNCTION public.subscription_admit_fixture(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,requested text,digest text,streaming boolean,timeout_ms integer,approved text[],replay_only boolean)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_admit_scoped(rid,eid,owner_id,who,key_identity,requested,digest,streaming,timeout_ms,approved,replay_only,'fixture');
$$;

CREATE FUNCTION public.subscription_admit_operational(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,requested text,digest text,streaming boolean,timeout_ms integer,approved text[],replay_only boolean,internal_only boolean)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_admit_scoped(rid,eid,owner_id,who,key_identity,requested,digest,streaming,timeout_ms,approved,replay_only,CASE WHEN internal_only THEN 'internal' WHEN NOT internal_only THEN 'commercial' END);
$$;

CREATE FUNCTION public.subscription_dispatch_scoped(rid uuid,eid uuid,owner_id uuid,digest text,approved text[],scope text)
RETURNS TABLE(dispatch_id uuid,deadline timestamptz,public_model text,upstream_model text,
  id uuid,assignment_id uuid,base_url text,supported_models text[],credential bytea,nonce bytea,auth_tag bytea,key_version text)
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE x public.subscription_executions%ROWTYPE;
  eligible record;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  SELECT * INTO x FROM public.subscription_executions WHERE request_id=rid AND execution_id=eid
    AND process_id=owner_id AND body_digest=digest
    AND synthetic=(scope='fixture') AND internal_grant=(scope='internal') FOR UPDATE;
  IF NOT FOUND OR x.dispatch_id IS NOT NULL OR x.admitted_xid=pg_current_xact_id() THEN RETURN; END IF;
  PERFORM 1 FROM public.api_requests WHERE api_requests.id=rid AND status='started' FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.subscription_execution_outcomes WHERE request_id=rid) THEN RETURN; END IF;
  IF NOT public.subscription_execution_lock_identity(x.customer_id,x.key_id) THEN RETURN; END IF;
  SELECT * INTO eligible FROM public.subscription_execution_candidate_scoped(x.customer_id,x.key_id,x.allocation_id,x.public_model,approved,scope);
  IF NOT FOUND OR (eligible.model_id,eligible.mapped_model) IS DISTINCT FROM (x.model_id,x.upstream_model)
    OR eligible.checked_at>=x.deadline THEN RETURN; END IF;
  UPDATE public.subscription_executions target SET dispatch_id=gen_random_uuid(),dispatched_at=eligible.checked_at
    WHERE target.request_id=rid AND target.dispatch_id IS NULL RETURNING target.* INTO x;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT x.dispatch_id,least(x.deadline,eligible.valid_until),x.public_model,x.upstream_model,
    s.id,x.assignment_id,s.base_url,s.supported_models,s.credential,s.nonce,s.auth_tag,s.key_version
    FROM public.sources s WHERE s.id=x.source_id;
END $$;

CREATE OR REPLACE FUNCTION public.subscription_dispatch_fixture(rid uuid,eid uuid,owner_id uuid,digest text,approved text[])
RETURNS TABLE(dispatch_id uuid,deadline timestamptz,public_model text,upstream_model text,id uuid,assignment_id uuid,base_url text,supported_models text[],credential bytea,nonce bytea,auth_tag bytea,key_version text) LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.subscription_dispatch_scoped(rid,eid,owner_id,digest,approved,'fixture');
$$;

CREATE FUNCTION public.subscription_dispatch_operational(rid uuid,eid uuid,owner_id uuid,digest text,approved text[],internal_only boolean)
RETURNS TABLE(dispatch_id uuid,deadline timestamptz,public_model text,upstream_model text,id uuid,assignment_id uuid,base_url text,supported_models text[],credential bytea,nonce bytea,auth_tag bytea,key_version text) LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.subscription_dispatch_scoped(rid,eid,owner_id,digest,approved,CASE WHEN internal_only THEN 'internal' WHEN NOT internal_only THEN 'commercial' END);
$$;

CREATE FUNCTION public.subscription_models_scoped(who uuid,key_identity uuid,approved text[],scope text) RETURNS SETOF text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE eligible jsonb;
  listed_at timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF NOT public.subscription_execution_lock_identity(who,key_identity) THEN RETURN; END IF;
  SELECT jsonb_object_agg(model,until_at) INTO eligible FROM (
    SELECT m.public_model_id AS model,max(candidate.valid_until) AS until_at FROM public.commerce_fulfillments f
    JOIN public.api_keys k ON k.id=key_identity AND k.client_id=f.customer_id
    JOIN public.plan_version_models rights ON rights.plan_version_id=f.plan_version_id
    JOIN public.product_models m ON m.id=rights.product_model_id
    JOIN public.plan_versions v ON (v.id,v.product_id)=(f.plan_version_id,f.product_id)
    CROSS JOIN LATERAL public.subscription_execution_candidate_scoped(who,key_identity,f.id,m.public_model_id,approved,scope) candidate
    WHERE f.customer_id=who AND rights.commercial_kind='SUBSCRIPTION'
      AND v.commercial_kind='SUBSCRIPTION' AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (SELECT 1 FROM public.entitlements preferred
        WHERE (preferred.id,preferred.client_id)=(k.preferred_entitlement_id,who)))
    GROUP BY m.public_model_id
  ) models;
  listed_at:=clock_timestamp();
  RETURN QUERY SELECT key FROM jsonb_each_text(eligible)
    WHERE value::timestamptz>listed_at ORDER BY key;
END $$;

CREATE OR REPLACE FUNCTION public.subscription_models_fixture(who uuid,key_identity uuid,approved text[])
RETURNS SETOF text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.subscription_models_scoped(who,key_identity,approved,'fixture');
$$;

CREATE FUNCTION public.subscription_models_operational(who uuid,key_identity uuid,approved text[],internal_only boolean)
RETURNS SETOF text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.subscription_models_scoped(who,key_identity,approved,CASE WHEN internal_only THEN 'internal' WHEN NOT internal_only THEN 'commercial' END);
$$;

CREATE FUNCTION public.subscription_record_scoped(rid uuid,eid uuid,owner_id uuid,did uuid,
  result_status text,result_reason text,http integer,duration integer,quality text,
  tokens_in bigint,tokens_out bigint,tokens_total bigint,fixture boolean,cached bigint,reasoning bigint,reported text,flushed boolean,issue text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE x public.subscription_executions%ROWTYPE;
  evidence public.subscription_execution_outcomes%ROWTYPE;
BEGIN
  SELECT * INTO STRICT x FROM public.subscription_executions
    WHERE request_id=rid AND execution_id=eid AND process_id=owner_id AND synthetic=fixture FOR UPDATE;
  IF x.dispatch_id IS DISTINCT FROM did THEN RETURN false; END IF;
  SELECT * INTO evidence FROM public.subscription_execution_outcomes WHERE request_id=rid;
  IF FOUND THEN
    IF (evidence.status,evidence.reason,evidence.http_status,evidence.duration_ms,evidence.usage_state,
        evidence.input_tokens,evidence.output_tokens,evidence.total_tokens,evidence.cached_input_tokens,
        evidence.reasoning_output_tokens,evidence.reported_model,evidence.request_flushed,evidence.protocol_issue)
      IS DISTINCT FROM (result_status,result_reason,http,duration,quality,tokens_in,tokens_out,tokens_total,cached,reasoning,reported,flushed,issue)
    THEN RAISE EXCEPTION 'Conflicting outcome observation' USING ERRCODE='23505'; END IF;
    RETURN true;
  END IF;
  INSERT INTO public.subscription_execution_outcomes(request_id,execution_id,process_id,dispatch_id,late,
    status,reason,http_status,duration_ms,usage_state,input_tokens,output_tokens,total_tokens,
    synthetic,cached_input_tokens,reasoning_output_tokens,reported_model,request_flushed,protocol_issue)
    SELECT rid,eid,owner_id,did,r.status<>'started',result_status,result_reason,http,duration,quality,
      tokens_in,tokens_out,tokens_total,fixture,cached,reasoning,reported,flushed,issue FROM public.api_requests r WHERE r.id=rid;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.subscription_record_fixture(rid uuid,eid uuid,owner_id uuid,did uuid,result_status text,result_reason text,http integer,duration integer,quality text,tokens_in bigint,tokens_out bigint,tokens_total bigint)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_record_scoped(rid,eid,owner_id,did,result_status,result_reason,http,duration,quality,tokens_in,tokens_out,tokens_total,true,NULL,NULL,NULL,NULL,NULL);
$$;

CREATE FUNCTION public.subscription_record_operational(rid uuid,eid uuid,owner_id uuid,did uuid,result_status text,result_reason text,http integer,duration integer,quality text,tokens_in bigint,tokens_out bigint,tokens_total bigint,cached bigint,reasoning bigint,reported text,flushed boolean,issue text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_record_scoped(rid,eid,owner_id,did,result_status,result_reason,http,duration,quality,tokens_in,tokens_out,tokens_total,false,cached,reasoning,reported,flushed,issue);
$$;

CREATE FUNCTION public.subscription_finalize_scoped(rid uuid,eid uuid,owner_id uuid,fixture boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.subscription_executions
    WHERE request_id=rid AND execution_id=eid AND process_id=owner_id AND synthetic=fixture FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.subscription_apply_outcome(rid,false);
  RETURN EXISTS (SELECT 1 FROM public.subscription_execution_finalizations
    WHERE request_id=rid AND outcome_request_id=rid);
END $$;

CREATE OR REPLACE FUNCTION public.subscription_finalize_fixture(rid uuid,eid uuid,owner_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_finalize_scoped(rid,eid,owner_id,true);
$$;

CREATE FUNCTION public.subscription_finalize_operational(rid uuid,eid uuid,owner_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_finalize_scoped(rid,eid,owner_id,false);
$$;

CREATE FUNCTION public.subscription_recovery_candidates_scoped(batch integer,fixture boolean) RETURNS SETOF uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (batch BETWEEN 1 AND 100) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid recovery batch'; END IF;
  RETURN QUERY SELECT x.request_id
    FROM public.subscription_executions x JOIN public.api_requests r ON r.id=x.request_id
    LEFT JOIN public.subscription_execution_retries retry ON retry.request_id=x.request_id
    LEFT JOIN public.subscription_execution_outcomes o ON o.request_id=x.request_id
    WHERE x.synthetic=fixture AND r.status='started' AND (retry.retry_at IS NULL OR retry.retry_at<=statement_timestamp())
      AND (o.request_id IS NOT NULL OR x.deadline<=statement_timestamp())
    ORDER BY coalesce(retry.retry_at,least(x.deadline,o.recorded_at)),x.request_id
    LIMIT batch FOR UPDATE OF x SKIP LOCKED;
END $$;

CREATE OR REPLACE FUNCTION public.subscription_recovery_candidates_fixture(batch integer)
RETURNS SETOF uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.subscription_recovery_candidates_scoped(batch,true);
$$;

CREATE FUNCTION public.subscription_recovery_candidates_operational(batch integer)
RETURNS SETOF uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.subscription_recovery_candidates_scoped(batch,false);
$$;

CREATE FUNCTION public.subscription_recover_scoped(rid uuid,fixture boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.subscription_executions WHERE request_id=rid AND synthetic=fixture FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.subscription_execution_retries
    WHERE request_id=rid AND retry_at>clock_timestamp()) THEN RETURN false; END IF;
  RETURN public.subscription_apply_outcome(rid,true);
END $$;

CREATE OR REPLACE FUNCTION public.subscription_recover_fixture(rid uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_recover_scoped(rid,true);
$$;

CREATE FUNCTION public.subscription_recover_operational(rid uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_recover_scoped(rid,false);
$$;

CREATE FUNCTION public.subscription_retry_scoped(rid uuid,fixture boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE attempts integer;
BEGIN
  PERFORM 1 FROM public.subscription_executions WHERE request_id=rid AND synthetic=fixture FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.api_requests WHERE id=rid AND status='started') THEN RETURN false; END IF;
  SELECT failures INTO attempts FROM public.subscription_execution_retries WHERE request_id=rid;
  IF EXISTS (SELECT 1 FROM public.subscription_execution_retries WHERE request_id=rid AND retry_at>clock_timestamp())
    THEN RETURN false; END IF;
  attempts:=least(coalesce(attempts,0)+1,31);
  INSERT INTO public.subscription_execution_retries VALUES(rid,attempts,
    clock_timestamp()+least(300,30*(1 << least(attempts-1,4)))*interval '1 second')
    ON CONFLICT(request_id) DO UPDATE SET failures=excluded.failures,retry_at=excluded.retry_at;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.subscription_retry_fixture(rid uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_retry_scoped(rid,true);
$$;

CREATE FUNCTION public.subscription_retry_operational(rid uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_retry_scoped(rid,false);
$$;

CREATE OR REPLACE VIEW public.subscription_execution_usage AS
SELECT x.request_id,x.execution_id,x.customer_id,x.key_id,x.allocation_id,f.entitlement_id,
  x.source_id,x.assignment_id,x.plan_version_id,x.public_model,x.admitted_at,x.deadline,
  x.dispatch_id IS NOT NULL AS intent_committed,x.synthetic,r.status,r.http_status,r.duration_ms,
  r.input_tokens,r.output_tokens,r.total_tokens,r.completed_at,z.reason AS outcome_reason,
  CASE WHEN z.request_id IS NOT NULL AND z.outcome_request_id IS NULL THEN 'incomplete'
    WHEN z.outcome_request_id IS NOT NULL THEN o.usage_state END AS usage_state,
  CASE WHEN z.request_id IS NOT NULL THEN 'finalized' WHEN o.request_id IS NOT NULL THEN 'recorded'
    ELSE 'awaiting_outcome' END AS persistence_state,
  coalesce(o.late,false) AS late_evidence,retry.failures AS recovery_failures,retry.retry_at,
  CASE WHEN o.request_id IS NOT NULL THEN jsonb_build_object(
    'status',o.status,'reason',o.reason,'usage_state',o.usage_state,
    'input_tokens',o.input_tokens::text,'output_tokens',o.output_tokens::text,'total_tokens',o.total_tokens::text,
    'http_status',o.http_status,'duration_ms',o.duration_ms,'recorded_at',o.recorded_at,
    'evidence_version',o.evidence_version,'late',o.late,
    'applied_to_request',coalesce(z.outcome_request_id=o.request_id,false)
  ) || CASE WHEN NOT x.synthetic THEN jsonb_build_object(
    'reported_model',o.reported_model,'request_flushed',o.request_flushed,'protocol_issue',o.protocol_issue,
    'cached_input_tokens',o.cached_input_tokens::text,'reasoning_output_tokens',o.reasoning_output_tokens::text
  ) ELSE '{}'::jsonb END END AS observed_outcome,
  x.internal_grant,f.credential_revision_id,x.upstream_model,
  CASE WHEN z.outcome_request_id=o.request_id THEN o.reported_model END AS reported_model,
  CASE WHEN x.stream THEN 'SSE' ELSE 'JSON' END AS protocol,
  x.dispatched_at,
  CASE WHEN z.outcome_request_id=o.request_id THEN o.request_flushed END AS request_flushed,
  CASE WHEN z.outcome_request_id=o.request_id THEN o.protocol_issue END AS protocol_issue,
  CASE WHEN z.outcome_request_id=o.request_id THEN o.http_status END AS upstream_http_status,
  CASE WHEN z.outcome_request_id=o.request_id THEN o.cached_input_tokens::text END AS cached_input_tokens,
  CASE WHEN z.outcome_request_id=o.request_id THEN o.reasoning_output_tokens::text END AS reasoning_output_tokens
FROM public.subscription_executions x
JOIN public.api_requests r ON r.id=x.request_id
JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
LEFT JOIN public.subscription_execution_outcomes o ON o.request_id=x.request_id
LEFT JOIN public.subscription_execution_finalizations z ON z.request_id=x.request_id
LEFT JOIN public.subscription_execution_retries retry ON retry.request_id=x.request_id;

REVOKE ALL ON FUNCTION public.commerce_checkout_operational(uuid,uuid,text,text[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_checkout_scoped(uuid,uuid,text,text[],boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_expose_operational(uuid,uuid,uuid,uuid,text[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_expose_scoped(uuid,uuid,uuid,uuid,text[],boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_verify_payment_scoped(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_verify_payment_operational(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_fulfill_operational(uuid,uuid,text,text[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_fulfill_scoped(uuid,uuid,text,text[],boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_expire_operational(integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_expire_scoped(integer,boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commerce_grant_internal(uuid,uuid,uuid,text,uuid,uuid,text,text[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_execution_candidate_scoped(uuid,uuid,uuid,text,text[],text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_admit_operational(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_admit_scoped(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_dispatch_operational(uuid,uuid,uuid,text,text[],boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_dispatch_scoped(uuid,uuid,uuid,text,text[],text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_models_operational(uuid,uuid,text[],boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_models_scoped(uuid,uuid,text[],text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_record_operational(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint,bigint,bigint,text,boolean,text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_record_scoped(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint,boolean,bigint,bigint,text,boolean,text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_finalize_operational(uuid,uuid,uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_finalize_scoped(uuid,uuid,uuid,boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_recovery_candidates_operational(integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_recovery_candidates_scoped(integer,boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_recover_operational(uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_recover_scoped(uuid,boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_retry_operational(uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.subscription_retry_scoped(uuid,boolean) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_checkout_operational(uuid,uuid,text,text[]),
      public.commerce_expose_operational(uuid,uuid,uuid,uuid,text[]),
      public.commerce_verify_payment_operational(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid),
      public.commerce_fulfill_operational(uuid,uuid,text,text[]),
      public.commerce_grant_internal(uuid,uuid,uuid,text,uuid,uuid,text,text[]) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_expire_operational(integer),
      public.subscription_admit_operational(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean),
      public.subscription_dispatch_operational(uuid,uuid,uuid,text,text[],boolean),
      public.subscription_models_operational(uuid,uuid,text[],boolean),
      public.subscription_record_operational(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint,bigint,bigint,text,boolean,text),
      public.subscription_finalize_operational(uuid,uuid,uuid),
      public.subscription_recovery_candidates_operational(integer),
      public.subscription_recover_operational(uuid),
      public.subscription_retry_operational(uuid) TO gateway_runtime;
  END IF;
END $$;
-- Authorized Admin credential issuance for an already committed operational allocation.
CREATE FUNCTION public.commerce_issue_restricted(customer_key uuid,entitlement_key uuid,new_key uuid,
  key_digest text,key_label text,approved text[],allow_internal boolean) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz;
  scope text;
BEGIN
  PERFORM public.commerce_lock();
  SELECT e.expires_at,CASE WHEN o.internal_grant THEN 'internal' ELSE 'commercial' END INTO expiry,scope
  FROM public.entitlements e JOIN public.commerce_fulfillments f ON f.entitlement_id=e.id
  JOIN public.commerce_orders o ON o.id=f.order_id
  WHERE e.id=entitlement_key AND e.client_id=customer_key AND NOT o.synthetic
    AND (NOT o.internal_grant OR allow_internal);
  IF NOT FOUND THEN RAISE EXCEPTION 'Allocation unavailable' USING ERRCODE='P0002'; END IF;
  INSERT INTO public.api_keys(id,client_id,key_hash,label,expires_at,policy_type,preferred_entitlement_id,auto_switch)
    VALUES(new_key,customer_key,key_digest,key_label,expiry,'RESTRICTED',entitlement_key,false);
  IF NOT EXISTS (SELECT 1 FROM public.subscription_models_scoped(customer_key,new_key,approved,scope)) THEN
    RAISE EXCEPTION 'Allocation unavailable' USING ERRCODE='23514';
  END IF;
  RETURN expiry;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_guard_delivery_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.commerce_delivery_keys WHERE key_id=OLD.id)
    OR (OLD.policy_type='RESTRICTED' AND EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f JOIN public.commerce_orders o ON o.id=f.order_id
      WHERE f.entitlement_id=OLD.preferred_entitlement_id AND NOT o.synthetic
    )) THEN
    IF (NEW.id,NEW.client_id,NEW.key_hash,NEW.expires_at,NEW.policy_type,NEW.preferred_entitlement_id,NEW.auto_switch)
      IS DISTINCT FROM (OLD.id,OLD.client_id,OLD.key_hash,OLD.expires_at,OLD.policy_type,OLD.preferred_entitlement_id,OLD.auto_switch)
      OR (NOT OLD.active AND NEW.active) OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
    THEN RAISE EXCEPTION 'Immutable fulfillment key scope' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.commerce_issue_restricted(uuid,uuid,uuid,text,text,text[],boolean) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_issue_restricted(uuid,uuid,uuid,text,text,text[],boolean) TO source_admin;
  END IF;
END $$;
