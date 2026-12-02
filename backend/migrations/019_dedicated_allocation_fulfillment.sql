-- Task D. These operations are granted only in the isolated fixture harness.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.commerce_orders
  DROP CONSTRAINT commerce_orders_status_check,
  DROP CONSTRAINT commerce_orders_reason_check,
  ADD CHECK (status IN ('PENDING_PAYMENT','PAYMENT_RECONCILIATION','PAID_PENDING_FULFILLMENT','FULFILLED','EXPIRED','CANCELLED')),
  ADD CHECK (reason IN ('EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED','EXPIRY_EXPOSED','CANCEL_EXPOSED',
    'SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED')),
  ADD CHECK (status NOT IN ('PAID_PENDING_FULFILLMENT','FULFILLED') OR exposure='POSSIBLE'),
  ADD UNIQUE (id,claim_generation,customer_id,attempt_id),
  ADD UNIQUE (id,claim_generation,customer_id,plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id);

-- The relation lock protects the index replacement throughout the migration.
DROP INDEX public.commerce_blocking_allowance;
ALTER TABLE public.commerce_orders DROP COLUMN claim_state;
ALTER TABLE public.commerce_orders ADD COLUMN claim_state text GENERATED ALWAYS AS (
  CASE status WHEN 'PENDING_PAYMENT' THEN 'RESERVED'
    WHEN 'PAYMENT_RECONCILIATION' THEN 'QUARANTINED'
    WHEN 'PAID_PENDING_FULFILLMENT' THEN 'QUARANTINED'
    WHEN 'FULFILLED' THEN 'ALLOCATED' ELSE 'RELEASED' END) STORED;
CREATE UNIQUE INDEX commerce_blocking_allowance ON public.commerce_orders(allowance_id)
  WHERE claim_state IN ('RESERVED','QUARANTINED','ALLOCATED');

ALTER TABLE public.commerce_order_events
  DROP CONSTRAINT commerce_order_events_event_check,
  DROP CONSTRAINT commerce_order_events_reason_check,
  ADD CHECK (event IN ('RESERVED','EXPOSURE_AUTHORIZED','PAYMENT_RECONCILIATION','EXPIRED','CANCELLED','PAYMENT_VERIFIED','FULFILLED')),
  ADD CHECK (reason IN ('SYNTHETIC_CHECKOUT','SYNTHETIC_EXPOSURE','EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED','EXPIRY_EXPOSED',
    'CANCEL_EXPOSED','SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED'));

CREATE TABLE public.commerce_payment_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  claim_generation uuid NOT NULL,
  customer_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  merchant_realm text NOT NULL CHECK (merchant_realm ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  external_transaction_id text NOT NULL CHECK (external_transaction_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  amount bigint NOT NULL CHECK (amount>=0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  succeeded_at timestamptz NOT NULL CHECK (isfinite(succeeded_at)),
  received_at timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  verification_method text NOT NULL DEFAULT 'SYNTHETIC_FIXTURE' CHECK (verification_method='SYNTHETIC_FIXTURE'),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
  verified_by name NOT NULL DEFAULT session_user,
  recorded_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  exception text CHECK (exception IN ('PRICE_MISMATCH','CURRENCY_MISMATCH','FREE_PURCHASE_UNAVAILABLE',
    'CLAIM_RELEASED','PAYMENT_BEFORE_AUTHORIZATION','PAYMENT_AFTER_DEADLINE','ADDITIONAL_PAYMENT')),
  CHECK (succeeded_at<=received_at AND received_at<=verified_at AND isfinite(verified_at)),
  UNIQUE (provider,merchant_realm,external_transaction_id),
  UNIQUE (id,order_id,claim_generation,customer_id),
  UNIQUE (id,provider,merchant_realm),
  FOREIGN KEY (order_id,claim_generation,customer_id,attempt_id)
    REFERENCES public.commerce_orders(id,claim_generation,customer_id,attempt_id)
);
CREATE UNIQUE INDEX commerce_canonical_payment ON public.commerce_payment_facts(order_id) WHERE exception IS NULL;
CREATE INDEX commerce_payments_by_order ON public.commerce_payment_facts(order_id,verified_at,id);

CREATE TABLE public.commerce_payment_events (
  provider text NOT NULL,
  merchant_realm text NOT NULL,
  event_id text NOT NULL CHECK (event_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  payment_id uuid NOT NULL,
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[a-f0-9]{64}$'),
  received_at timestamptz NOT NULL CHECK (isfinite(received_at)),
  PRIMARY KEY (provider,merchant_realm,event_id),
  FOREIGN KEY (payment_id,provider,merchant_realm) REFERENCES public.commerce_payment_facts(id,provider,merchant_realm)
);
CREATE TRIGGER commerce_payment_facts_immutable BEFORE UPDATE OR DELETE ON public.commerce_payment_facts
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER commerce_payment_events_immutable BEFORE UPDATE OR DELETE ON public.commerce_payment_events
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

ALTER TABLE public.entitlements
  ALTER COLUMN grant_actor DROP NOT NULL,
  DROP CONSTRAINT entitlements_check3,
  DROP CONSTRAINT entitlements_subscription_pending_only,
  ADD CONSTRAINT entitlement_validity CHECK (starts_at IS NULL OR (
    expires_at>starts_at AND CASE WHEN grant_actor IS NULL
      THEN starts_at<=activated_at AND activated_at<expires_at ELSE activated_at=starts_at END)),
  ADD CONSTRAINT entitlement_commercial_origin CHECK (
    (commercial_kind='LEGACY_CREDIT' AND grant_actor IS NOT NULL)
    OR (commercial_kind='SUBSCRIPTION' AND balance_units=0 AND reserved_units=0 AND (
      (grant_actor IS NOT NULL AND status IN ('PENDING_ACTIVATION','REVOKED') AND starts_at IS NULL AND NOT grant_immediate)
      OR (grant_actor IS NULL AND status IN ('ACTIVE','REVOKED') AND starts_at IS NOT NULL AND grant_immediate))));

-- One immutable record is both allocation provenance and the fulfillment receipt.
-- The unique blocking allowance remains on the Order alone.
CREATE TABLE public.commerce_fulfillments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE,
  claim_generation uuid NOT NULL,
  payment_id uuid NOT NULL UNIQUE,
  customer_id uuid NOT NULL,
  entitlement_id uuid NOT NULL UNIQUE,
  plan_version_id uuid NOT NULL,
  product_id uuid NOT NULL,
  source_id uuid NOT NULL,
  allowance_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  credential_revision_id uuid NOT NULL,
  assignment_id uuid NOT NULL UNIQUE,
  initial_key_id uuid NOT NULL UNIQUE REFERENCES public.api_keys(id),
  fulfilled_at timestamptz NOT NULL CHECK (isfinite(fulfilled_at)),
  fulfilled_by name NOT NULL DEFAULT session_user,
  FOREIGN KEY (order_id,claim_generation,customer_id,plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id)
    REFERENCES public.commerce_orders(id,claim_generation,customer_id,plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id),
  FOREIGN KEY (payment_id,order_id,claim_generation,customer_id)
    REFERENCES public.commerce_payment_facts(id,order_id,claim_generation,customer_id),
  FOREIGN KEY (entitlement_id,customer_id) REFERENCES public.entitlements(id,client_id),
  FOREIGN KEY (entitlement_id,plan_version_id) REFERENCES public.entitlements(id,plan_version_id),
  FOREIGN KEY (assignment_id,source_id,customer_id) REFERENCES public.source_assignments(id,source_id,client_id)
);
CREATE TRIGGER commerce_fulfillments_immutable BEFORE UPDATE OR DELETE ON public.commerce_fulfillments
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.commerce_delivery_keys (
  order_id uuid NOT NULL REFERENCES public.commerce_fulfillments(order_id),
  generation integer NOT NULL CHECK (generation>0),
  key_id uuid NOT NULL UNIQUE REFERENCES public.api_keys(id),
  reissue_operation uuid,
  created_at timestamptz NOT NULL CHECK (isfinite(created_at)),
  authorized_at timestamptz CHECK (isfinite(authorized_at) AND authorized_at>=created_at),
  acknowledged_at timestamptz CHECK (isfinite(acknowledged_at) AND acknowledged_at>=authorized_at),
  PRIMARY KEY (order_id,generation),
  UNIQUE (order_id,reissue_operation),
  CHECK ((generation=1)=(reissue_operation IS NULL)),
  CHECK (acknowledged_at IS NULL OR authorized_at IS NOT NULL)
);
CREATE TABLE public.commerce_fulfillment_retries (
  payment_id uuid PRIMARY KEY REFERENCES public.commerce_payment_facts(id),
  attempt_count integer NOT NULL CHECK (attempt_count BETWEEN 1 AND 1000000),
  attempt_token uuid NOT NULL DEFAULT gen_random_uuid(),
  next_retry_at timestamptz,
  reason text NOT NULL CHECK (reason IN ('FULFILLMENT_OUTCOME_UNCONFIRMED','LOCAL_FULFILLMENT_FAILED','CUSTOMER_DISABLED','SOURCE_DISABLED',
    'ALLOWANCE_DISPUTED','COMPATIBILITY_LOST','SUBSCRIPTION_INTERVAL_ELAPSED')),
  CHECK ((next_retry_at IS NOT NULL)=(reason IN ('FULFILLMENT_OUTCOME_UNCONFIRMED','LOCAL_FULFILLMENT_FAILED')))
);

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
        AND NEW.exposure='POSSIBLE' AND NEW.status='PAID_PENDING_FULFILLMENT' AND NEW.reason='SYNTHETIC_PAYMENT_VERIFIED')
      OR (OLD.status='PAID_PENDING_FULFILLMENT' AND NEW.exposure='POSSIBLE' AND NEW.status='FULFILLED' AND NEW.reason='SYNTHETIC_FULFILLED')
    ) THEN RAISE EXCEPTION 'Invalid Order transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.commerce_assert_fulfillment() RETURNS trigger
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
  IF o.status IN ('PAID_PENDING_FULFILLMENT','FULFILLED') AND NOT EXISTS (
    SELECT 1 FROM public.commerce_payment_facts p JOIN public.commerce_order_events a
      ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
    JOIN public.commerce_order_events v
      ON (v.order_id,v.claim_generation,v.event)=(o.id,o.claim_generation,'PAYMENT_VERIFIED')
    WHERE p.order_id=o.id AND p.exception IS NULL AND p.amount=o.price_amount AND p.amount>0 AND p.currency=o.currency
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
CREATE CONSTRAINT TRIGGER commerce_order_fulfillment AFTER INSERT OR UPDATE ON public.commerce_orders
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.commerce_assert_fulfillment();
CREATE CONSTRAINT TRIGGER commerce_receipt_fulfillment AFTER INSERT ON public.commerce_fulfillments
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.commerce_assert_fulfillment();
CREATE CONSTRAINT TRIGGER commerce_entitlement_fulfillment AFTER INSERT ON public.entitlements
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.commerce_assert_fulfillment();
CREATE CONSTRAINT TRIGGER commerce_generation_fulfillment AFTER INSERT ON public.commerce_delivery_keys
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.commerce_assert_fulfillment();

-- Existing key revocation remains available. Generic policy edits cannot widen a fulfillment key.
CREATE FUNCTION public.commerce_guard_delivery_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.commerce_delivery_keys WHERE key_id=OLD.id) THEN
    IF (NEW.id,NEW.client_id,NEW.key_hash,NEW.expires_at,NEW.policy_type,NEW.preferred_entitlement_id,NEW.auto_switch)
      IS DISTINCT FROM (OLD.id,OLD.client_id,OLD.key_hash,OLD.expires_at,OLD.policy_type,OLD.preferred_entitlement_id,OLD.auto_switch)
      OR (NOT OLD.active AND NEW.active) OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
    THEN RAISE EXCEPTION 'Immutable fulfillment key scope' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commerce_delivery_key_scope BEFORE UPDATE ON public.api_keys
FOR EACH ROW EXECUTE FUNCTION public.commerce_guard_delivery_key();

CREATE FUNCTION public.commerce_payment_result(p public.commerce_payment_facts) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('paymentId',p.id,'orderId',p.order_id,'customerId',p.customer_id,
    'automaticFulfillment',p.exception IS NULL,'exception',p.exception,'syntheticOnly',true);
$$;

CREATE FUNCTION public.commerce_verify_payment_fixture(customer_key uuid,order_key uuid,generation uuid,attempt uuid,
  provider_key text,realm_key text,transaction_key text,event_key text,paid_amount bigint,paid_currency text,
  succeeded timestamptz,digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
  SELECT * INTO o FROM public.commerce_orders WHERE id=order_key AND synthetic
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
  IF existing_event.payment_id IS NOT NULL THEN RETURN public.commerce_payment_result(p); END IF;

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
      external_transaction_id,amount,currency,succeeded_at,received_at,verified_at,evidence_digest,exception)
    VALUES(o.id,generation,customer_key,attempt,provider_key,realm_key,transaction_key,paid_amount,paid_currency,
      succeeded,receipt,checked,digest,cause) RETURNING * INTO p;
    IF cause IS NULL THEN
      UPDATE public.commerce_orders SET status='PAID_PENDING_FULFILLMENT',reason='SYNTHETIC_PAYMENT_VERIFIED',
        payment_closed_at=coalesce(payment_closed_at,checked) WHERE id=o.id;
      INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
        VALUES(o.id,generation,'PAYMENT_VERIFIED','SYNTHETIC_PAYMENT_VERIFIED',checked);
    END IF;
  END IF;
  INSERT INTO public.commerce_payment_events(provider,merchant_realm,event_id,payment_id,payload_digest,received_at)
    VALUES(provider_key,realm_key,event_key,p.id,digest,receipt);
  RETURN public.commerce_payment_result(p);
END $$;

CREATE FUNCTION public.commerce_fulfillment_result(f public.commerce_fulfillments,created boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('outcome','FULFILLED','created',created,'orderId',f.order_id,'customerId',f.customer_id,
    'paymentId',f.payment_id,'allocationId',f.id,'entitlementId',f.entitlement_id,'fulfilledAt',f.fulfilled_at,
    'keyId',d.key_id,'generation',d.generation,'delivery',CASE
      WHEN d.acknowledged_at IS NOT NULL THEN 'ACKNOWLEDGED' WHEN d.authorized_at IS NOT NULL THEN 'UNCERTAIN' ELSE 'REQUIRED' END)
  FROM public.commerce_delivery_keys d WHERE d.order_id=f.order_id ORDER BY d.generation DESC LIMIT 1;
$$;

CREATE FUNCTION public.commerce_fulfill_fixture(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
  SELECT * INTO p FROM public.commerce_payment_facts WHERE id=payment_key AND exception IS NULL;
  IF NOT FOUND OR p.recorded_xid=pg_current_xact_id()
  THEN RAISE EXCEPTION 'Committed canonical synthetic payment required' USING ERRCODE='23514'; END IF;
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
  IF (o.synthetic AND o.status='PAID_PENDING_FULFILLMENT' AND o.claim_state='QUARANTINED' AND o.exposure='POSSIBLE'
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
      AND (result->>'syntheticOnly')::boolean AND result->'inventoryReasons'='["SYNTHETIC_ONLY"]'::jsonb
      AND (result->>'profileId')::uuid=o.profile_id AND (result->>'allowanceId')::uuid=o.allowance_id
      AND EXISTS (SELECT 1 FROM public.products WHERE id=o.product_id AND status='ACTIVE')
      AND public.subscription_models_available(o.plan_version_id,o.product_id)) IS DISTINCT FROM true THEN 'COMPATIBILITY_LOST'
  END;
  IF cause IS NOT NULL THEN
    INSERT INTO public.commerce_fulfillment_retries(payment_id,attempt_count,reason) VALUES(p.id,1,cause)
    ON CONFLICT (payment_id) DO UPDATE SET next_retry_at=NULL,reason=excluded.reason;
    RETURN jsonb_build_object('outcome','REVIEW','orderId',o.id,'reason',cause);
  END IF;

  INSERT INTO public.source_assignments(id,client_id,source_id,created_at,created_by)
    VALUES(assignment_key,o.customer_id,o.source_id,checked,'SYNTHETIC_FULFILLMENT');
  INSERT INTO public.entitlements(id,client_id,plan_version_id,status,starts_at,expires_at,activated_at,
    grant_reference,grant_reason,grant_immediate,commercial_kind,created_at)
    VALUES(entitlement_key,o.customer_id,o.plan_version_id,'ACTIVE',p.succeeded_at,expires,checked,
      'paid:'||o.id,'Verified synthetic payment',true,'SUBSCRIPTION',checked);
  INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch,created_at)
    VALUES(new_key,o.customer_id,key_digest,expires,'RESTRICTED',entitlement_key,false,checked);
  INSERT INTO public.commerce_fulfillments(order_id,claim_generation,payment_id,customer_id,entitlement_id,
    plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id,assignment_id,initial_key_id,fulfilled_at)
    VALUES(o.id,o.claim_generation,p.id,o.customer_id,entitlement_key,o.plan_version_id,o.product_id,
      o.source_id,o.allowance_id,o.profile_id,o.credential_revision_id,assignment_key,new_key,checked) RETURNING * INTO f;
  INSERT INTO public.commerce_delivery_keys(order_id,generation,key_id,created_at) VALUES(o.id,1,new_key,checked);
  UPDATE public.commerce_orders SET status='FULFILLED',reason='SYNTHETIC_FULFILLED' WHERE id=o.id;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'FULFILLED','SYNTHETIC_FULFILLED',checked);
  RETURN public.commerce_fulfillment_result(f,true);
END $$;

CREATE FUNCTION public.commerce_fulfillment_status_fixture(payment_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN f.id IS NOT NULL THEN public.commerce_fulfillment_result(f,false)
    WHEN r.payment_id IS NOT NULL AND r.next_retry_at IS NULL
      THEN jsonb_build_object('outcome','REVIEW','orderId',p.order_id,'reason',r.reason)
    ELSE jsonb_build_object('outcome','OUTSTANDING','orderId',p.order_id,'reason',r.reason) END
  FROM public.commerce_payment_facts p
  LEFT JOIN public.commerce_fulfillments f ON f.payment_id=p.id
  LEFT JOIN public.commerce_fulfillment_retries r ON r.payment_id=p.id
  WHERE p.id=payment_key AND p.exception IS NULL;
$$;

-- Commit the next eligible time before running the leased attempts. If a
-- process dies or outcome is unknown, the durable outstanding query retries it.
CREATE FUNCTION public.commerce_lease_fulfillment_fixture(batch_size integer,payment_key uuid DEFAULT NULL)
RETURNS TABLE(id uuid,lease_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  checked timestamptz;
  candidate record;
  leased integer:=0;
BEGIN
  PERFORM public.commerce_lock();
  IF (batch_size BETWEEN 1 AND 100) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid fulfillment batch' USING ERRCODE='22023'; END IF;
  checked:=clock_timestamp();
  FOR candidate IN
    SELECT p.id,least(coalesce(r.attempt_count,0)+1,1000000) AS counter
    FROM public.commerce_payment_facts p LEFT JOIN public.commerce_fulfillment_retries r ON r.payment_id=p.id
    WHERE p.exception IS NULL AND (payment_key IS NULL OR p.id=payment_key)
      AND (r.payment_id IS NULL OR r.next_retry_at<=checked)
      AND NOT EXISTS (SELECT 1 FROM public.commerce_fulfillments f WHERE f.payment_id=p.id)
    ORDER BY coalesce(r.next_retry_at,p.verified_at),p.id LIMIT least(batch_size*4,100)
  LOOP
    EXIT WHEN leased>=batch_size OR clock_timestamp()>=checked+interval '5 seconds';
    BEGIN
      INSERT INTO public.commerce_fulfillment_retries(payment_id,attempt_count,next_retry_at,reason)
      VALUES(candidate.id,candidate.counter,clock_timestamp()+
        make_interval(secs=>(ARRAY[30,60,120,240,300])[least(candidate.counter,5)]),'FULFILLMENT_OUTCOME_UNCONFIRMED')
      ON CONFLICT (payment_id) DO UPDATE SET attempt_count=excluded.attempt_count,attempt_token=excluded.attempt_token,
        next_retry_at=excluded.next_retry_at,reason=excluded.reason
      RETURNING commerce_fulfillment_retries.payment_id,commerce_fulfillment_retries.attempt_token INTO id,lease_token;
      leased:=leased+1;
      RETURN NEXT;
    EXCEPTION WHEN integrity_constraint_violation OR data_exception OR lock_not_available OR raise_exception THEN
      -- Leave the payment discoverable and try the next candidate in this scan.
      CONTINUE;
    END;
  END LOOP;
END $$;

CREATE FUNCTION public.commerce_note_fulfillment_failure_fixture(payment_key uuid,lease_token uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.commerce_lock();
  UPDATE public.commerce_fulfillment_retries SET reason='LOCAL_FULFILLMENT_FAILED'
  WHERE payment_id=payment_key AND attempt_token=lease_token AND reason='FULFILLMENT_OUTCOME_UNCONFIRMED'
    AND NOT EXISTS (SELECT 1 FROM public.commerce_fulfillments WHERE payment_id=payment_key);
END $$;

CREATE FUNCTION public.commerce_guard_delivery_history() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Credential generation history is immutable' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-ARRAY['authorized_at','acknowledged_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['authorized_at','acknowledged_at'])
    OR (OLD.authorized_at IS NOT NULL AND OLD.authorized_at IS DISTINCT FROM NEW.authorized_at)
    OR (OLD.acknowledged_at IS NOT NULL AND OLD.acknowledged_at IS DISTINCT FROM NEW.acknowledged_at)
  THEN RAISE EXCEPTION 'Invalid credential delivery transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commerce_delivery_history BEFORE UPDATE OR DELETE ON public.commerce_delivery_keys
FOR EACH ROW EXECUTE FUNCTION public.commerce_guard_delivery_history();

CREATE FUNCTION public.commerce_reissue_key_fixture(customer_key uuid,entitlement_key uuid,expected_generation integer,
  operation uuid,new_key uuid,key_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  f public.commerce_fulfillments%ROWTYPE;
  e public.entitlements%ROWTYPE;
  d public.commerce_delivery_keys%ROWTYPE;
  checked timestamptz;
  customer_active boolean;
BEGIN
  PERFORM public.commerce_lock();
  IF (operation IS NOT NULL AND expected_generation BETWEEN 1 AND 2147483646 AND new_key IS NOT NULL
    AND key_digest ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid synthetic key reissue request' USING ERRCODE='22023'; END IF;
  SELECT active INTO customer_active FROM public.clients WHERE id=customer_key FOR SHARE;
  SELECT * INTO f FROM public.commerce_fulfillments WHERE (customer_id,entitlement_id)=(customer_key,entitlement_key);
  IF NOT FOUND THEN RAISE EXCEPTION 'Synthetic fulfillment unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO d FROM public.commerce_delivery_keys WHERE order_id=f.order_id AND reissue_operation=operation;
  IF FOUND THEN
    IF d.generation<>expected_generation+1 THEN RAISE EXCEPTION 'Conflicting reissue replay' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('outcome','REPLAY','created',false,'orderId',f.order_id,'customerId',customer_key,
      'entitlementId',entitlement_key,'keyId',d.key_id,'generation',d.generation);
  END IF;
  SELECT * INTO STRICT e FROM public.entitlements WHERE id=f.entitlement_id FOR SHARE;
  SELECT * INTO STRICT d FROM public.commerce_delivery_keys WHERE order_id=f.order_id ORDER BY generation DESC LIMIT 1 FOR UPDATE;
  PERFORM id FROM public.api_keys WHERE id=d.key_id FOR UPDATE;
  checked:=clock_timestamp();
  IF (customer_active AND e.status='ACTIVE' AND e.revoked_at IS NULL AND e.activated_at<=checked AND checked<e.expires_at
    AND d.generation=expected_generation) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Synthetic reissue unavailable' USING ERRCODE='23514'; END IF;
  UPDATE public.api_keys SET active=false,revoked_at=coalesce(revoked_at,checked) WHERE id=d.key_id;
  INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch,created_at)
    VALUES(new_key,customer_key,key_digest,e.expires_at,'RESTRICTED',e.id,false,checked);
  INSERT INTO public.commerce_delivery_keys(order_id,generation,key_id,reissue_operation,created_at)
    VALUES(f.order_id,expected_generation+1,new_key,operation,checked);
  RETURN jsonb_build_object('outcome','REISSUED','created',true,'orderId',f.order_id,'customerId',customer_key,
    'entitlementId',e.id,'keyId',new_key,'generation',expected_generation+1);
END $$;

CREATE FUNCTION public.commerce_delivery_fixture(customer_key uuid,order_key uuid,key_identity uuid,
  key_generation integer,acknowledge boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  f public.commerce_fulfillments%ROWTYPE;
  e public.entitlements%ROWTYPE;
  d public.commerce_delivery_keys%ROWTYPE;
  k public.api_keys%ROWTYPE;
  checked timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  IF acknowledge IS NULL THEN RETURN false; END IF;
  PERFORM id FROM public.clients WHERE id=customer_key AND active FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO f FROM public.commerce_fulfillments WHERE (order_id,customer_id)=(order_key,customer_key);
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO STRICT e FROM public.entitlements WHERE id=f.entitlement_id FOR SHARE;
  SELECT * INTO STRICT d FROM public.commerce_delivery_keys WHERE order_id=f.order_id ORDER BY generation DESC LIMIT 1 FOR UPDATE;
  SELECT * INTO STRICT k FROM public.api_keys WHERE id=d.key_id FOR SHARE;
  checked:=clock_timestamp();
  IF (d.generation=key_generation AND d.key_id=key_identity AND k.active AND k.revoked_at IS NULL
    AND e.status='ACTIVE' AND e.revoked_at IS NULL AND e.activated_at<=checked AND checked<e.expires_at) IS DISTINCT FROM true
  THEN RETURN false; END IF;
  IF acknowledge AND d.authorized_at IS NOT NULL AND d.acknowledged_at IS NULL THEN
    UPDATE public.commerce_delivery_keys SET acknowledged_at=checked WHERE (order_id,generation)=(order_key,key_generation);
    RETURN true;
  ELSIF NOT acknowledge AND d.authorized_at IS NULL THEN
    UPDATE public.commerce_delivery_keys SET authorized_at=checked WHERE (order_id,generation)=(order_key,key_generation);
    RETURN true;
  END IF;
  RETURN false;
END $$;

CREATE FUNCTION public.commerce_fulfillment_read(kind text,identity_key uuid,page_limit integer,page_offset integer)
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
        'planVersionId',f.plan_version_id,'assignmentId',f.assignment_id,'syntheticOnly',true) AS metadata
      FROM public.commerce_fulfillments f WHERE identity_key IS NULL OR f.order_id=identity_key
      ORDER BY f.fulfilled_at DESC,f.id DESC LIMIT page_limit OFFSET page_offset
    ) q;
  ELSE
    SELECT coalesce(jsonb_agg(q.metadata ORDER BY q.verified_at DESC,q.id DESC),'[]'::jsonb) INTO data FROM (
      SELECT p.verified_at,p.id,public.commerce_payment_result(p)||jsonb_build_object(
        'provider',p.provider,'merchantRealm',p.merchant_realm,'amount',p.amount::text,'currency',p.currency,
        'succeededAt',p.succeeded_at,'receivedAt',p.received_at,'verifiedAt',p.verified_at,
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

CREATE FUNCTION public.commerce_paid_interval_eligible(kind text,state text,activated timestamptz,
  starts timestamptz,expires timestamptz,revoked timestamptz,checked timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(kind='SUBSCRIPTION' AND state='ACTIVE' AND revoked IS NULL
    AND starts<=activated AND activated<=checked AND checked<expires,false);
$$;

REVOKE ALL ON TABLE public.commerce_payment_facts,public.commerce_payment_events,public.commerce_fulfillments,
  public.commerce_delivery_keys,public.commerce_fulfillment_retries FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.commerce_quote(plan_key uuid, requested_version uuid, approved_endpoints text[], fixture_only boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  version_key uuid;
  product_key uuid;
  policy public.checkout_policies%ROWTYPE;
  checked timestamptz;
  eligible bigint := 0;
  candidate jsonb;
  sale_available boolean := false;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved_endpoints);
  SELECT product_id INTO product_key FROM public.plans WHERE id=plan_key FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan unavailable' USING ERRCODE='P0002'; END IF;
  SELECT id INTO version_key FROM public.plan_versions WHERE plan_id=plan_key AND publication_status='PUBLISHED';
  SELECT * INTO STRICT policy FROM public.checkout_policies ORDER BY revision DESC LIMIT 1;
  IF version_key IS NOT NULL AND (requested_version IS NULL OR requested_version=version_key) THEN
    PERFORM public.commerce_lock_catalog(version_key);
    sale_available := public.commerce_catalog_available(version_key);
  END IF;

  IF sale_available THEN
    -- Accepted application writers take the advisory lock. Row-lock the
    -- current candidate Sources too, before choosing one timestamp.
    PERFORM s.id FROM public.sources s JOIN public.source_readiness r ON r.source_id=s.id
    JOIN public.source_capability_profiles cp ON cp.id=r.current_profile_id AND cp.product_id=product_key
    ORDER BY s.id FOR SHARE OF s;
  END IF;
  checked := clock_timestamp();

  IF sale_available THEN
    WITH evaluations AS MATERIALIZED (
      SELECT public.commerce_compatibility_at(s.id,version_key,approved_endpoints,checked,policy.hold_seconds) AS result,
        r.credential_revision_id,b.allowance_id
      FROM public.sources s JOIN public.source_identity_bindings b ON b.source_id=s.id
      JOIN public.source_readiness r ON r.source_id=s.id
      JOIN public.source_capability_profiles cp ON cp.id=r.current_profile_id AND cp.product_id=product_key
      WHERE s.status='ACTIVE' AND NOT EXISTS (SELECT 1 FROM public.commerce_orders o
        WHERE o.allowance_id=b.allowance_id AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
    ), ranked AS (
      SELECT result,credential_revision_id,allowance_id,
        CASE WHEN result->>'sourceType'='MANUAL' THEN 0 ELSE 1 END AS origin_order,
        (result->>'validityOrder')::numeric AS valid_until,
        (result->>'inventoryPriority')::integer AS priority,
        (result->>'sourceId')::uuid AS source_id
      FROM evaluations
      WHERE CASE WHEN fixture_only THEN (result->>'preliminaryCandidate')::boolean AND (result->>'syntheticOnly')::boolean
        ELSE (result->>'preliminaryPublicInventoryEligible')::boolean END
    ), distinct_units AS (
      SELECT DISTINCT ON (allowance_id) * FROM ranked ORDER BY allowance_id,origin_order,valid_until,priority,source_id
    )
    SELECT count(*) OVER (), result||jsonb_build_object('credentialRevisionId',credential_revision_id)
    INTO eligible,candidate FROM distinct_units ORDER BY origin_order,valid_until,priority,source_id,allowance_id LIMIT 1;
  END IF;
  RETURN jsonb_build_object('planId',plan_key,'planVersionId',version_key,'stockQuantity',coalesce(eligible,0),
    'stockScope',CASE WHEN fixture_only THEN 'SYNTHETIC_FIXTURE' ELSE 'PUBLIC' END,
    'evaluatedAt',checked,'checkoutPolicyRevision',policy.revision,'holdSeconds',policy.hold_seconds,
    'purchaseEnabled',false,'unavailableReason',CASE WHEN sale_available THEN 'COMMERCE_MAINTENANCE' ELSE 'CATALOG_NOT_FOR_NEW_SALE' END,
    'candidate',candidate);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_reconcile_fixture(order_key uuid, generation uuid, attempt uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  target text;
  checked timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO o FROM public.commerce_orders WHERE id=order_key AND claim_generation=generation AND attempt_id=attempt
    AND synthetic FOR UPDATE;
  IF NOT FOUND OR o.exposure='NEVER' OR (o.status<>'PAYMENT_RECONCILIATION' AND o.exposure<>'SYNTHETIC_UNPAID')
    THEN RAISE EXCEPTION 'Synthetic reconciliation unavailable' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT 1 FROM public.commerce_payment_facts WHERE order_id=o.id AND claim_generation=generation)
    THEN RAISE EXCEPTION 'Verified payment requires review' USING ERRCODE='23514'; END IF;
  IF o.exposure='SYNTHETIC_UNPAID' THEN RETURN public.commerce_order_summary(o); END IF;
  target := CASE WHEN o.reason='CANCEL_EXPOSED' THEN 'CANCELLED' ELSE 'EXPIRED' END;
  checked := clock_timestamp();
  UPDATE public.commerce_orders SET status=target,reason='SYNTHETIC_NONPAYMENT',exposure='SYNTHETIC_UNPAID'
    WHERE id=order_key AND claim_generation=generation RETURNING * INTO o;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(o.id,generation,target,'SYNTHETIC_NONPAYMENT',checked);
  RETURN public.commerce_order_summary(o);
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
    'reason',o.reason,'syntheticOnly',o.synthetic,'reviewRequired',o.claim_state='QUARANTINED' OR
      (o.claim_state='RESERVED' AND NOT EXISTS (
        SELECT 1 FROM public.sources s JOIN public.source_readiness r ON r.source_id=s.id
        JOIN public.source_allowance_units u ON u.id=o.allowance_id
        WHERE s.id=o.source_id AND s.status='ACTIVE' AND NOT u.review_required AND r.current_profile_id=o.profile_id
          AND r.credential_revision_id=o.credential_revision_id)));
$$;

CREATE OR REPLACE FUNCTION public.subscription_candidates(customer uuid, key_id uuid, requested_model text)
RETURNS TABLE(customer_id uuid, api_key_id uuid, entitlement_id uuid,
  plan_version_id uuid, product_id uuid, service_tier_id uuid, product_model_id uuid,
  public_model_id text, expires_at timestamptz, created_at timestamptz, preferred boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH identity AS (
    SELECT k.* FROM public.api_keys k JOIN public.clients c ON c.id=k.client_id
    WHERE c.id=customer AND k.id=key_id AND c.active AND k.active
      AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>statement_timestamp())
      AND ((k.policy_type='UNIVERSAL' AND (k.auto_switch OR k.preferred_entitlement_id IS NOT NULL))
        OR (k.policy_type='RESTRICTED' AND NOT k.auto_switch AND k.preferred_entitlement_id IS NOT NULL))
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (
        SELECT 1 FROM public.entitlements pref WHERE pref.id=k.preferred_entitlement_id AND pref.client_id=c.id))
  )
  SELECT i.client_id AS customer_id,i.id AS api_key_id,e.id AS entitlement_id,
    v.id AS plan_version_id,v.product_id,v.service_tier_id,m.id AS product_model_id,m.public_model_id,
    e.expires_at,e.created_at,coalesce(e.id=i.preferred_entitlement_id,false) AS preferred
  FROM identity i JOIN public.entitlements e ON e.client_id=i.client_id
  JOIN public.plan_versions v ON v.id=e.plan_version_id AND v.commercial_kind='SUBSCRIPTION'
    AND v.publication_status IN ('PUBLISHED','RETIRED')
  JOIN public.plan_version_models r ON r.plan_version_id=v.id AND r.product_id=v.product_id
    AND r.commercial_kind='SUBSCRIPTION'
  JOIN public.product_models m ON m.id=r.product_model_id AND m.product_id=v.product_id
    AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES' AND m.public_model_id=requested_model
  JOIN public.products p ON p.id=v.product_id AND p.status='ACTIVE'
  WHERE e.grant_actor IS NOT NULL AND public.subscription_interval_eligible(e.commercial_kind,e.status,e.activated_at,e.starts_at,
      e.expires_at,e.revoked_at,statement_timestamp())
    AND ((i.policy_type='UNIVERSAL' AND i.auto_switch) OR e.id=i.preferred_entitlement_id)
  ORDER BY coalesce(e.id=i.preferred_entitlement_id,false) DESC,e.expires_at,e.created_at,e.id;
$$;

CREATE FUNCTION public.commerce_candidates_fixture(customer uuid, key_id uuid, requested_model text)
RETURNS TABLE(customer_id uuid, api_key_id uuid, entitlement_id uuid,
  plan_version_id uuid, product_id uuid, service_tier_id uuid, product_model_id uuid,
  public_model_id text, expires_at timestamptz, created_at timestamptz, preferred boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH identity AS (
    SELECT k.* FROM public.api_keys k JOIN public.clients c ON c.id=k.client_id
    WHERE c.id=customer AND k.id=key_id AND c.active AND k.active
      AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>statement_timestamp())
      AND ((k.policy_type='UNIVERSAL' AND (k.auto_switch OR k.preferred_entitlement_id IS NOT NULL))
        OR (k.policy_type='RESTRICTED' AND NOT k.auto_switch AND k.preferred_entitlement_id IS NOT NULL))
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (
        SELECT 1 FROM public.entitlements pref WHERE pref.id=k.preferred_entitlement_id AND pref.client_id=c.id))
  )
  SELECT i.client_id AS customer_id,i.id AS api_key_id,e.id AS entitlement_id,
    v.id AS plan_version_id,v.product_id,v.service_tier_id,m.id AS product_model_id,m.public_model_id,
    e.expires_at,e.created_at,coalesce(e.id=i.preferred_entitlement_id,false) AS preferred
  FROM identity i JOIN public.entitlements e ON e.client_id=i.client_id
  JOIN public.commerce_fulfillments f ON (f.entitlement_id,f.customer_id)=(e.id,e.client_id)
  JOIN public.commerce_orders o ON o.id=f.order_id AND o.claim_state='ALLOCATED' AND o.synthetic
  JOIN public.commerce_payment_facts pay ON pay.id=f.payment_id AND pay.exception IS NULL
  JOIN public.sources s ON s.id=f.source_id AND s.status='ACTIVE' AND s.expires_at>statement_timestamp()
  JOIN public.source_readiness sr ON sr.source_id=s.id AND sr.current_profile_id=f.profile_id
    AND sr.credential_revision_id=f.credential_revision_id
  JOIN public.source_allowance_units unit ON unit.id=f.allowance_id AND NOT unit.review_required
  JOIN public.source_assignments a ON a.id=f.assignment_id AND a.ended_at IS NULL
  JOIN public.plan_versions v ON v.id=e.plan_version_id AND v.commercial_kind='SUBSCRIPTION'
    AND v.publication_status IN ('PUBLISHED','RETIRED')
  JOIN public.plan_version_models r ON r.plan_version_id=v.id AND r.product_id=v.product_id
    AND r.commercial_kind='SUBSCRIPTION'
  JOIN public.product_models m ON m.id=r.product_model_id AND m.product_id=v.product_id
    AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES' AND m.public_model_id=requested_model
  JOIN public.products p ON p.id=v.product_id AND p.status='ACTIVE'
  WHERE public.commerce_paid_interval_eligible(e.commercial_kind,e.status,e.activated_at,e.starts_at,
      e.expires_at,e.revoked_at,statement_timestamp())
    AND ((i.policy_type='UNIVERSAL' AND i.auto_switch) OR e.id=i.preferred_entitlement_id)
  ORDER BY coalesce(e.id=i.preferred_entitlement_id,false) DESC,e.expires_at,e.created_at,e.id;
$$;

REVOKE ALL ON FUNCTION
  public.commerce_assert_fulfillment(),
  public.commerce_guard_delivery_key(),
  public.commerce_payment_result(public.commerce_payment_facts),
  public.commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text),
  public.commerce_fulfillment_result(public.commerce_fulfillments,boolean),
  public.commerce_fulfill_fixture(uuid,uuid,text,text[]),
  public.commerce_fulfillment_status_fixture(uuid),
  public.commerce_lease_fulfillment_fixture(integer,uuid),
  public.commerce_note_fulfillment_failure_fixture(uuid,uuid),
  public.commerce_guard_delivery_history(),
  public.commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text),
  public.commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean),
  public.commerce_fulfillment_read(text,uuid,integer,integer),
  public.commerce_paid_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
  public.commerce_candidates_fixture(uuid,uuid,text) FROM PUBLIC;
DO $roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    REVOKE ALL ON TABLE public.commerce_payment_facts,public.commerce_payment_events,public.commerce_fulfillments,public.commerce_delivery_keys,public.commerce_fulfillment_retries FROM source_admin;
    REVOKE ALL ON FUNCTION
      public.commerce_assert_fulfillment(),
  public.commerce_guard_delivery_key(),
  public.commerce_payment_result(public.commerce_payment_facts),
  public.commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text),
  public.commerce_fulfillment_result(public.commerce_fulfillments,boolean),
  public.commerce_fulfill_fixture(uuid,uuid,text,text[]),
  public.commerce_fulfillment_status_fixture(uuid),
  public.commerce_lease_fulfillment_fixture(integer,uuid),
  public.commerce_note_fulfillment_failure_fixture(uuid,uuid),
  public.commerce_guard_delivery_history(),
  public.commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text),
  public.commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean),
  public.commerce_fulfillment_read(text,uuid,integer,integer),
  public.commerce_paid_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
  public.commerce_candidates_fixture(uuid,uuid,text) FROM source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    REVOKE ALL ON TABLE public.commerce_payment_facts,public.commerce_payment_events,public.commerce_fulfillments,public.commerce_delivery_keys,public.commerce_fulfillment_retries FROM gateway_runtime;
    REVOKE ALL ON FUNCTION
      public.commerce_assert_fulfillment(),
  public.commerce_guard_delivery_key(),
  public.commerce_payment_result(public.commerce_payment_facts),
  public.commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text),
  public.commerce_fulfillment_result(public.commerce_fulfillments,boolean),
  public.commerce_fulfill_fixture(uuid,uuid,text,text[]),
  public.commerce_fulfillment_status_fixture(uuid),
  public.commerce_lease_fulfillment_fixture(integer,uuid),
  public.commerce_note_fulfillment_failure_fixture(uuid,uuid),
  public.commerce_guard_delivery_history(),
  public.commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text),
  public.commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean),
  public.commerce_fulfillment_read(text,uuid,integer,integer),
  public.commerce_paid_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
  public.commerce_candidates_fixture(uuid,uuid,text) FROM gateway_runtime;
  END IF;
END $roles$;
