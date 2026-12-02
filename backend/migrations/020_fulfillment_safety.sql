-- Only newly inserted receipts are subject to the finalization deadline.
CREATE FUNCTION public.commerce_assert_fulfillment_deadline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz;
BEGIN
  SELECT p.succeeded_at+make_interval(secs=>o.duration_seconds) INTO STRICT expiry
  FROM public.commerce_payment_facts p JOIN public.commerce_orders o
    ON (o.id,o.claim_generation)=(p.order_id,p.claim_generation)
  WHERE p.id=NEW.payment_id;
  IF clock_timestamp()>=expiry THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER commerce_fulfillment_deadline AFTER INSERT ON public.commerce_fulfillments
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.commerce_assert_fulfillment_deadline();

-- Run in a separate transaction after a rejected or unconfirmed attempt.
CREATE FUNCTION public.commerce_classify_elapsed_fixture(payment_key uuid,lease_token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.commerce_lock();
  UPDATE public.commerce_fulfillment_retries r
    SET next_retry_at=NULL,reason='SUBSCRIPTION_INTERVAL_ELAPSED'
  FROM public.commerce_payment_facts p JOIN public.commerce_orders o
    ON (o.id,o.claim_generation)=(p.order_id,p.claim_generation)
  WHERE r.payment_id=p.id AND p.id=payment_key AND r.attempt_token=lease_token
    AND r.next_retry_at IS NOT NULL AND p.exception IS NULL AND o.synthetic
    AND o.status='PAID_PENDING_FULFILLMENT' AND o.claim_state='QUARANTINED'
    AND NOT EXISTS (SELECT 1 FROM public.commerce_fulfillments f WHERE f.payment_id=p.id)
    AND clock_timestamp()>=p.succeeded_at+make_interval(secs=>o.duration_seconds);
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION public.commerce_assert_fulfillment_deadline(),
  public.commerce_classify_elapsed_fixture(uuid,uuid) FROM PUBLIC;
DO $roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    REVOKE ALL ON FUNCTION public.commerce_assert_fulfillment_deadline(),
      public.commerce_classify_elapsed_fixture(uuid,uuid) FROM source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    REVOKE ALL ON FUNCTION public.commerce_assert_fulfillment_deadline(),
      public.commerce_classify_elapsed_fixture(uuid,uuid) FROM gateway_runtime;
  END IF;
END $roles$;

CREATE OR REPLACE FUNCTION public.commerce_fulfill_fixture(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[])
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

  SET CONSTRAINTS public.commerce_fulfillment_deadline DEFERRED;
  INSERT INTO public.source_assignments(id,client_id,source_id,created_at,created_by)
    VALUES(assignment_key,o.customer_id,o.source_id,checked,'SYNTHETIC_FULFILLMENT');
  -- Timestamp the start of activation after compatibility and assignment work.
  checked:=clock_timestamp();
  IF checked>=expires THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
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
  IF clock_timestamp()>=expires THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  RETURN public.commerce_fulfillment_result(f,true);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_candidates_fixture(customer uuid, key_id uuid, requested_model text)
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
  JOIN public.source_capability_profiles profile ON
    (profile.id,profile.source_id,profile.allowance_id,profile.credential_revision_id)=
    (f.profile_id,f.source_id,f.allowance_id,f.credential_revision_id) AND profile.sealed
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
    AND EXISTS (SELECT 1 FROM public.source_profile_reviews r
      WHERE r.profile_id=f.profile_id AND r.verdict='APPROVED')
    AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews r
      WHERE r.profile_id=f.profile_id AND r.verdict='REJECTED')
    AND ((i.policy_type='UNIVERSAL' AND i.auto_switch) OR e.id=i.preferred_entitlement_id)
  ORDER BY coalesce(e.id=i.preferred_entitlement_id,false) DESC,e.expires_at,e.created_at,e.id;
$$;
