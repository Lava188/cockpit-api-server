-- Complimentary allocation uses the same canonical claim and delivery ledger as paid fulfillment.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.commerce_orders
  DROP CONSTRAINT commerce_orders_fulfillment_scope_check,
  DROP CONSTRAINT commerce_orders_reason_check,
  ADD CONSTRAINT commerce_orders_fulfillment_scope_check CHECK (
    CASE WHEN internal_grant THEN NOT synthetic AND status='FULFILLED' AND exposure='NEVER'
      AND reason='INTERNAL_GRANT' AND price_amount=0
    WHEN reason='COMPLIMENTARY_GRANT' THEN NOT synthetic AND status='FULFILLED' AND exposure='NEVER'
      AND allowance_id IS NOT NULL AND profile_id IS NOT NULL
    ELSE (status NOT IN ('PAID_PENDING_FULFILLMENT','FULFILLED') OR exposure='POSSIBLE')
      AND reason IS DISTINCT FROM 'INTERNAL_GRANT' END),
  ADD CHECK (reason IN ('EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED','EXPIRY_EXPOSED','CANCEL_EXPOSED',
    'SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED','PAYMENT_VERIFIED',
    'FULFILLED','INTERNAL_GRANT','COMPLIMENTARY_GRANT'));

ALTER TABLE public.commerce_order_events DROP CONSTRAINT commerce_order_events_reason_check,
  ADD CHECK (reason IN ('SYNTHETIC_CHECKOUT','SYNTHETIC_EXPOSURE','EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED',
    'EXPIRY_EXPOSED','CANCEL_EXPOSED','SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED',
    'OPERATIONAL_CHECKOUT','OWNER_PAYMENT_ATTEMPT','PAYMENT_VERIFIED','FULFILLED','INTERNAL_GRANT','COMPLIMENTARY_GRANT'));

CREATE FUNCTION public.commerce_complimentary_sources(version_key uuid, approved text[],
    checked timestamptz, hold integer, source_key uuid, search text)
RETURNS TABLE(source_id uuid, name text, revision uuid, verdict jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT s.id,s.name,r.credential_revision_id,v.result
  FROM public.plan_versions pv
  JOIN public.source_capability_profiles cp ON cp.product_id=pv.product_id
  JOIN public.source_readiness r ON r.current_profile_id=cp.id
  JOIN public.sources s ON s.id=r.source_id
  JOIN public.source_identity_bindings b ON b.source_id=s.id
  CROSS JOIN LATERAL (SELECT public.commerce_compatibility_at(s.id,pv.id,approved,checked,hold) AS result) v
  WHERE pv.id=version_key AND s.status='ACTIVE' AND (source_key IS NULL OR s.id=source_key)
    AND (search IS NULL OR strpos(lower(s.name),lower(search))>0)
    AND NOT EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=b.allowance_id
      AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
    AND (v.result->>'preliminaryPublicInventoryEligible')::boolean
  ORDER BY s.name,s.id LIMIT 30;
$$;

CREATE FUNCTION public.commerce_complimentary_preflight(customer_key uuid, version_key uuid,
    approved text[], search text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  version public.plan_versions%ROWTYPE;
  quote jsonb;
  options jsonb;
  block_reason text;
BEGIN
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan Version unavailable' USING ERRCODE='P0002'; END IF;
  quote:=public.commerce_quote(version.plan_id,version_key,approved,false);
  block_reason:=CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.clients WHERE id=customer_key AND active) THEN 'CUSTOMER_DISABLED'
    WHEN (quote->>'planVersionId')::uuid IS DISTINCT FROM version_key OR NOT public.commerce_catalog_available(version_key)
      THEN 'PACKAGE_UNAVAILABLE'
    WHEN quote->>'candidate' IS NULL THEN 'NO_ELIGIBLE_SOURCE' END;
  IF block_reason IS NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',source_id,'name',name) ORDER BY name,source_id),'[]'::jsonb)
      INTO options FROM public.commerce_complimentary_sources(version_key,approved,(quote->>'evaluatedAt')::timestamptz,
        (quote->>'holdSeconds')::integer,NULL,search);
  END IF;
  RETURN jsonb_build_object('blockReason',block_reason,'sources',coalesce(options,'[]'::jsonb),
    'automaticSourceName',(SELECT name FROM public.sources WHERE id=(quote->'candidate'->>'sourceId')::uuid));
END $$;

CREATE FUNCTION public.commerce_grant_complimentary(customer_key uuid, version_key uuid, source_key uuid,
    operation_id uuid, grant_note text, new_key uuid, key_digest text, approved text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  version public.plan_versions%ROWTYPE;
  o public.commerce_orders%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  quote jsonb;
  picked jsonb;
  checked timestamptz;
  expires timestamptz;
  entitlement_key uuid:=gen_random_uuid();
  assignment_key uuid:=gen_random_uuid();
  operation text:='complimentary:'||operation_id;
  issued boolean:=false;
BEGIN
  PERFORM public.commerce_lock();
  IF (operation_id IS NOT NULL AND length(btrim(grant_note)) BETWEEN 1 AND 300
    AND new_key IS NOT NULL AND key_digest ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid grant metadata' USING ERRCODE='22023'; END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE customer_id=customer_key AND operation_key=operation;
  IF FOUND THEN
    IF o.reason IS DISTINCT FROM 'COMPLIMENTARY_GRANT' OR o.plan_version_id IS DISTINCT FROM version_key
      THEN RAISE EXCEPTION 'Grant replay conflict' USING ERRCODE='23505'; END IF;
    SELECT * INTO STRICT f FROM public.commerce_fulfillments WHERE order_id=o.id;
    IF NOT EXISTS (SELECT 1 FROM public.entitlements e WHERE e.id=f.entitlement_id
        AND e.grant_reason=grant_note AND e.grant_reference=operation||':'||coalesce(source_key::text,'auto'))
      THEN RAISE EXCEPTION 'Grant replay conflict' USING ERRCODE='23505'; END IF;
  ELSE
    PERFORM id FROM public.clients WHERE id=customer_key AND active FOR SHARE;
    IF NOT FOUND THEN RETURN '{"outcome":"CUSTOMER_DISABLED"}'::jsonb; END IF;
    SELECT * INTO version FROM public.plan_versions WHERE id=version_key;
    IF NOT FOUND THEN RAISE EXCEPTION 'Plan Version unavailable' USING ERRCODE='P0002'; END IF;
    quote:=public.commerce_quote(version.plan_id,version_key,approved,false);
    IF (quote->>'planVersionId')::uuid IS DISTINCT FROM version_key OR NOT public.commerce_catalog_available(version_key)
      THEN RETURN '{"outcome":"PACKAGE_UNAVAILABLE"}'::jsonb; END IF;
    checked:=(quote->>'evaluatedAt')::timestamptz;
    IF source_key IS NULL THEN
      picked:=quote->'candidate';
    ELSE
      SELECT verdict||jsonb_build_object('credentialRevisionId',revision) INTO picked
        FROM public.commerce_complimentary_sources(version_key,approved,checked,
          (quote->>'holdSeconds')::integer,source_key,NULL);
    END IF;
    IF picked->>'sourceId' IS NULL THEN RETURN '{"outcome":"NO_ELIGIBLE_SOURCE"}'::jsonb; END IF;
    expires:=checked+make_interval(secs=>version.duration_seconds);

    INSERT INTO public.commerce_orders(customer_id,operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
      price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
      credential_revision_id,created_at,payment_deadline,synthetic,status,payment_closed_at,reason)
    VALUES(customer_key,operation,version.plan_id,version.id,version.product_id,version.service_tier_id,version.duration_seconds,
      version.price_amount,version.currency,(quote->>'checkoutPolicyRevision')::integer,(quote->>'holdSeconds')::integer,
      (picked->>'safetyMarginSeconds')::integer,(picked->>'sourceId')::uuid,(picked->>'allowanceId')::uuid,
      (picked->>'profileId')::uuid,(picked->>'credentialRevisionId')::uuid,checked,
      checked+make_interval(secs=>(quote->>'holdSeconds')::integer),false,'FULFILLED',checked,'COMPLIMENTARY_GRANT')
    RETURNING * INTO o;
    INSERT INTO public.source_assignments(id,client_id,source_id,created_at,created_by)
      VALUES(assignment_key,customer_key,o.source_id,checked,'COMPLIMENTARY_GRANT');
    INSERT INTO public.entitlements(id,client_id,plan_version_id,status,starts_at,expires_at,activated_at,
      grant_reference,grant_reason,grant_immediate,commercial_kind,created_at)
    VALUES(entitlement_key,customer_key,version_key,'ACTIVE',checked,expires,checked,
      operation||':'||coalesce(source_key::text,'auto'),grant_note,true,'SUBSCRIPTION',checked);
    INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch,created_at)
      VALUES(new_key,customer_key,key_digest,expires,'RESTRICTED',entitlement_key,false,checked);
    INSERT INTO public.commerce_fulfillments(order_id,claim_generation,customer_id,entitlement_id,
      plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id,assignment_id,initial_key_id,fulfilled_at)
    VALUES(o.id,o.claim_generation,customer_key,entitlement_key,version_key,o.product_id,o.source_id,o.allowance_id,
      o.profile_id,o.credential_revision_id,assignment_key,new_key,checked) RETURNING * INTO f;
    INSERT INTO public.commerce_delivery_keys(order_id,generation,key_id,created_at) VALUES(o.id,1,new_key,checked);
    issued:=true;
    INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
      VALUES(o.id,o.claim_generation,'FULFILLED','COMPLIMENTARY_GRANT',checked);
  END IF;
  RETURN public.commerce_fulfillment_result(f,issued)||jsonb_build_object(
    'sourceId',o.source_id,'sourceName',(SELECT name FROM public.sources WHERE id=o.source_id),
    'startsAt',f.fulfilled_at,'expiresAt',f.fulfilled_at+make_interval(secs=>o.duration_seconds));
END $$;

REVOKE ALL ON FUNCTION public.commerce_complimentary_sources(uuid,text[],timestamptz,integer,uuid,text),
  public.commerce_complimentary_preflight(uuid,uuid,text[],text),
  public.commerce_grant_complimentary(uuid,uuid,uuid,uuid,text,uuid,text,text[]) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_complimentary_preflight(uuid,uuid,text[],text),
      public.commerce_grant_complimentary(uuid,uuid,uuid,uuid,text,uuid,text,text[]) TO source_admin;
  END IF;
END $$;

-- Extend the existing provenance and admission checks for the new grant origin.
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

CREATE OR REPLACE FUNCTION public.subscription_execution_candidate_scoped(who uuid,key_identity uuid,allocation uuid,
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
  inherit_source boolean;
  real_grant public.internal_real_grants%ROWTYPE;
BEGIN
  SELECT * INTO f FROM public.commerce_fulfillments WHERE id=allocation AND customer_id=who;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO STRICT k FROM public.api_keys WHERE id=key_identity AND client_id=who;
  PERFORM public.commerce_lock_catalog(f.plan_version_id);
  SELECT model_access_policy='INHERIT_SOURCE' INTO STRICT inherit_source FROM public.plan_versions WHERE id=f.plan_version_id;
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
    SELECT * INTO real_grant FROM public.internal_real_grants WHERE allocation_id=f.id;
    IF p.id IS NOT NULL OR k.policy_type<>'RESTRICTED' OR (real_grant.owner_authorization IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.source_identity_bindings b WHERE b.source_id=f.source_id AND b.realm=CASE WHEN real_grant.allocation_id IS NULL THEN 'operational_test' ELSE 'operational_real' END
    )) THEN RETURN; END IF;
    start_at:=f.fulfilled_at;
  ELSIF o.reason='COMPLIMENTARY_GRANT' THEN
    IF scope<>'commercial' OR f.payment_id IS NOT NULL THEN RETURN; END IF;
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
    AND CASE WHEN scope<>'commercial' AND real_grant.allocation_id IS NULL THEN src.base_url ~ '^http://127[.]0[.]0[.]1:[0-9]{1,5}/[A-Za-z0-9/_-]+$'
      ELSE src.base_url LIKE 'https://%' END
    AND EXISTS (SELECT 1 FROM public.products WHERE id=f.product_id AND status='ACTIVE')
    AND EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=f.source_id
      AND r.credential_revision_id=f.credential_revision_id AND
      (real_grant.owner_authorization IS NOT NULL OR r.current_profile_id=f.profile_id)),false)
  THEN RETURN; END IF;
  IF real_grant.allocation_id IS NOT NULL THEN
    IF (real_grant.source_id=f.source_id AND real_grant.credential_revision_id=f.credential_revision_id
      AND checked_at<real_grant.authorized_until
      AND CASE WHEN real_grant.owner_authorization IS NOT NULL THEN f.profile_id IS NULL AND f.allowance_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.internal_source_discoveries d WHERE d.allocation_id=f.id
          AND d.finished_at IS NULL AND d.deadline>checked_at)
        AND public.internal_owner_source(f.source_id,f.plan_version_id,f.credential_revision_id,real_grant.base_url,
          real_grant.model_id,real_grant.upstream_model,approved,e.expires_at,checked_at,real_grant.owner_authorization)
        ELSE public.internal_real_profile(f.source_id,f.plan_version_id,f.profile_id,f.credential_revision_id,
          real_grant.base_url,real_grant.model_id,real_grant.upstream_model,approved,e.expires_at,checked_at) END
      AND (SELECT count(*) FROM public.subscription_executions x WHERE x.allocation_id=f.id AND x.dispatch_id IS NOT NULL)<real_grant.post_limit
      AND NOT EXISTS (SELECT 1 FROM public.subscription_executions x JOIN public.api_requests r ON r.id=x.request_id
        WHERE x.allocation_id=f.id AND x.dispatch_id IS NOT NULL AND r.status='started' AND x.deadline>checked_at)
      ) IS DISTINCT FROM true THEN RETURN; END IF;
    IF inherit_source THEN
      IF real_grant.model_id IS NOT NULL OR real_grant.owner_authorization IS NULL
        OR (requested IS NOT NULL AND requested COLLATE "C"<>real_grant.upstream_model) THEN RETURN; END IF;
      mapped_model:=real_grant.upstream_model;
    ELSE
      SELECT m.id,real_grant.upstream_model INTO model_id,mapped_model FROM public.product_models m
        WHERE m.id=real_grant.model_id AND m.public_model_id=requested;
      IF NOT FOUND THEN RETURN; END IF;
    END IF;
    valid_until:=least(e.expires_at,k.expires_at,real_grant.authorized_until);
    RETURN NEXT;
    RETURN;
  END IF;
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
      (NOT inherit_source OR ev.kind<>'MODEL_MAPPINGS')
      AND (inherit_source OR ev.kind<>'RESPONSES_PROTOCOL')
      AND public.source_evidence_current(ev.observed_at,ev.submitted_at,ev.valid_until,r.verified_at,checked_at,policy.max_evidence_age_seconds);
  valid_until:=least(e.expires_at,k.expires_at,evidence_until,(verdict->>'verifiedValidUntil')::timestamptz);
  IF evidence_until IS NULL OR valid_until<=checked_at THEN RETURN; END IF;
  IF inherit_source THEN
    -- NULL checks allocation eligibility for model listing. Admission requires a native model ID.
    IF requested IS NULL OR requested ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' THEN
      mapped_model:=requested;
      RETURN NEXT;
    END IF;
    RETURN;
  END IF;
  SELECT m.id,mapping.upstream_model_id INTO model_id,mapped_model FROM public.plan_version_models rights
    JOIN public.product_models m ON m.id=rights.product_model_id AND m.product_id=f.product_id
    JOIN public.source_profile_models mapping ON mapping.profile_id=f.profile_id AND mapping.product_model_id=m.id
    WHERE rights.plan_version_id=f.plan_version_id AND m.public_model_id=requested AND m.status='ACTIVE'
      AND m.protocol='OPENAI_RESPONSES';
  IF FOUND THEN RETURN NEXT; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_checkout_scoped(customer_key uuid, version_key uuid, operation text, approved_endpoints text[],fixture boolean)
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
    IF o.plan_version_id<>version_key OR o.synthetic<>fixture OR o.internal_grant OR o.reason='COMPLIMENTARY_GRANT' THEN RAISE EXCEPTION 'Checkout replay conflict' USING ERRCODE='23505'; END IF;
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

CREATE OR REPLACE FUNCTION public.commerce_fulfillment_result(f public.commerce_fulfillments,created boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('outcome','FULFILLED','created',created,'orderId',f.order_id,'customerId',f.customer_id,
    'paymentId',f.payment_id,'allocationId',f.id,'entitlementId',f.entitlement_id,'fulfilledAt',f.fulfilled_at,
    'keyId',d.key_id,'generation',d.generation,'delivery',CASE
      WHEN d.acknowledged_at IS NOT NULL THEN 'ACKNOWLEDGED' WHEN d.authorized_at IS NOT NULL THEN 'UNCERTAIN' ELSE 'REQUIRED' END)
    || CASE WHEN EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.id=f.order_id
      AND o.reason='COMPLIMENTARY_GRANT') THEN '{"grantOrigin":"COMPLIMENTARY"}'::jsonb ELSE '{}'::jsonb END
  FROM public.commerce_delivery_keys d WHERE d.order_id=f.order_id ORDER BY d.generation DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.commerce_source_allocations(source_key uuid,page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (source_key IS NOT NULL AND page_limit BETWEEN 1 AND 100
      AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid allocation page' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sources WHERE id=source_key)
    THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;

  WITH matches AS (
    SELECT f.id,f.fulfilled_at,a.ended_at
    FROM public.source_assignments a JOIN public.commerce_fulfillments f ON f.assignment_id=a.id
    WHERE a.source_id=source_key
  ), records AS (
    SELECT q.id,q.fulfilled_at,jsonb_build_object(
      'allocationId',q.id,'allocationState','FULFILLED','fulfilledAt',q.fulfilled_at,
      'assignmentEndedAt',q.ended_at,'orderId',f.order_id,
      'internalGrant',o.internal_grant,'syntheticOnly',o.synthetic,
      'customerId',c.id,'customerName',c.name,'subscriptionId',e.id,
      'subscriptionLifecycle',states.subscription,'startsAt',e.starts_at,'expiresAt',e.expires_at,
      'productId',p.id,'productName',p.name,'serviceTierName',pv.tier_snapshot->>'name',
      'planId',pl.id,'planName',pl.name,'planVersionId',pv.id,'version',pv.version,
      'keyId',k.id,'keyLifecycle',states.package_key,
      'accessBlocker',CASE
        WHEN states.subscription<>'ACTIVE' THEN 'SUBSCRIPTION_INACTIVE'
        WHEN e.starts_at>statement_timestamp() THEN 'SUBSCRIPTION_NOT_STARTED'
        WHEN NOT c.active THEN 'CUSTOMER_DISABLED'
        WHEN q.ended_at IS NOT NULL THEN 'ASSIGNMENT_ENDED'
        WHEN k.id IS NOT NULL AND states.package_key<>'ACTIVE' THEN 'PACKAGE_KEY_INACTIVE'
      END) || CASE WHEN o.reason='COMPLIMENTARY_GRANT'
        THEN '{"grantOrigin":"COMPLIMENTARY"}'::jsonb ELSE '{}'::jsonb END AS metadata
    FROM (SELECT * FROM matches ORDER BY fulfilled_at DESC,id DESC LIMIT page_limit OFFSET page_offset) q
    JOIN public.commerce_fulfillments f ON f.id=q.id
    JOIN public.commerce_orders o ON o.id=f.order_id
    JOIN public.clients c ON c.id=f.customer_id
    JOIN public.entitlements e ON (e.id,e.client_id)=(f.entitlement_id,f.customer_id)
    JOIN public.plan_versions pv ON pv.id=f.plan_version_id
    JOIN public.products p ON p.id=pv.product_id
    JOIN public.plans pl ON pl.id=pv.plan_id
    LEFT JOIN LATERAL (
      SELECT d.key_id FROM public.commerce_delivery_keys d
      WHERE d.order_id=f.order_id ORDER BY d.generation DESC LIMIT 1
    ) delivered ON true
    LEFT JOIN public.api_keys k ON (k.id,k.client_id)=(delivered.key_id,c.id)
    CROSS JOIN LATERAL (
      SELECT CASE WHEN e.status='ACTIVE' AND e.expires_at<=statement_timestamp()
                  THEN 'EXPIRED' ELSE e.status END AS subscription,
        CASE WHEN k.id IS NULL THEN NULL WHEN k.revoked_at IS NOT NULL THEN 'REVOKED'
             WHEN NOT k.active THEN 'DISABLED' WHEN k.expires_at<=statement_timestamp() THEN 'EXPIRED'
             ELSE 'ACTIVE' END AS package_key
    ) states
  )
  SELECT jsonb_build_object('data',coalesce(jsonb_agg(metadata ORDER BY fulfilled_at DESC,id DESC),'[]'::jsonb),
    'limit',page_limit,'offset',page_offset,'total',(SELECT count(*) FROM matches))
    INTO result FROM records;
  RETURN result;
END $$;
