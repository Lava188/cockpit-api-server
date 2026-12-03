-- Bind a native model to the existing Owner-only internal HTTPS exercise.
-- The nullable Product Model applies only to an Owner-authorized native scope.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.internal_real_grants ALTER COLUMN model_id DROP NOT NULL,
  ADD CHECK (model_id IS NOT NULL OR
    (owner_authorization IS NOT NULL AND owner_authorization->'permitsModelDiscovery'='true'::jsonb) IS TRUE);

CREATE OR REPLACE FUNCTION public.internal_owner_source(source_key uuid,version_key uuid,revision uuid,base text,model_key uuid,
  mapped text,approved text[],until_at timestamptz,checked timestamptz,authority jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT checked<until_at AND base LIKE 'https://%' AND base=ANY(approved) AND EXISTS (
    SELECT 1 FROM public.sources s
    JOIN public.source_readiness r ON r.source_id=s.id
    JOIN public.plan_versions v ON v.id=version_key
    JOIN public.products prod ON prod.id=v.product_id
    LEFT JOIN public.source_identity_bindings b ON b.source_id=s.id
    LEFT JOIN public.source_onboarding_remediations remediation ON remediation.source_id=s.id
    LEFT JOIN public.source_intake i ON i.source_id=s.id
    WHERE s.id=source_key AND s.base_url=base AND s.status='ACTIVE' AND r.credential_revision_id=revision
      AND NOT r.legacy AND (s.expires_at IS NULL OR s.expires_at>=until_at)
      AND (b.source_id IS NULL OR (b.realm='operational_real' AND remediation.credential_revision_id=revision))
      AND v.commercial_kind='SUBSCRIPTION' AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND prod.status='ACTIVE'
      AND authority->'capabilities' @> coalesce(v.tier_snapshot->'requirements'->'requiredCapabilities','[]'::jsonb)
      AND mapped ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'
      AND CASE v.model_access_policy WHEN 'INHERIT_SOURCE' THEN
        model_key IS NULL AND authority->'permitsModelDiscovery'='true'::jsonb
        AND b.source_id IS NULL AND remediation.source_id IS NULL AND r.current_profile_id IS NULL
        AND (i.product_id IS NULL OR i.product_id=v.product_id)
        AND (i.tier_id IS NULL OR i.tier_id=v.service_tier_id)
        AND EXISTS (
          SELECT 1 FROM public.source_model_observations d WHERE d.source_id=s.id
            AND d.validated_revision=revision AND d.tested_model COLLATE "C"=mapped
        )
      WHEN 'EXPLICIT_MODEL_RIGHTS' THEN
        EXISTS (SELECT 1 FROM public.plan_version_models rights
          JOIN public.product_models m ON (m.id,m.product_id)=(rights.product_model_id,v.product_id)
          WHERE (rights.plan_version_id,rights.product_model_id)=(v.id,model_key)
            AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES')
        AND (cardinality(s.supported_models)=0 OR mapped=ANY(s.supported_models))
      END
      AND NOT EXISTS (
        SELECT 1 FROM public.source_allowance_units u JOIN public.source_allowance_units alias
          ON (alias.provider,alias.scope_type,alias.resource_id)=(u.provider,u.scope_type,u.resource_id)
        WHERE u.id=b.allowance_id AND (
          EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=alias.id
            AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
          OR EXISTS (SELECT 1 FROM public.source_identity_bindings other JOIN public.source_assignments history
            ON history.source_id=other.source_id WHERE other.allowance_id=alias.id AND other.source_id<>s.id)
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.commerce_grant_internal_scoped(customer_key uuid,version_key uuid,source_key uuid,
  operation text,actor uuid,new_key uuid,key_digest text,approved_endpoints text[],approval_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  version public.plan_versions%ROWTYPE;
  hold public.checkout_policies%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  revision uuid;
  verdict jsonb;
  expected_revision uuid;
  approved_model uuid;
  approved_upstream text;
  approved_base text;
  approved_until timestamptz;
  profile_key uuid;
  allowance_key uuid;
  real_grant public.internal_real_grants%ROWTYPE;
  owner_authority jsonb:=approval_data->'ownerAuthorization';
  is_owner_scope boolean:=owner_authority IS NOT NULL;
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
    SELECT * INTO real_grant FROM public.internal_real_grants WHERE allocation_id=f.id;
    IF ((approval_data IS NULL)<>(real_grant.allocation_id IS NULL))
      OR (approval_data IS NOT NULL AND
        (real_grant.owner_authorization,real_grant.evidence_digest,real_grant.base_url,real_grant.credential_revision_id,real_grant.model_id,
          real_grant.upstream_model,real_grant.authorized_until,real_grant.post_limit,real_grant.request_bytes,real_grant.output_cap)
        IS DISTINCT FROM (owner_authority,approval_data->>'evidenceDigest',approval_data->>'baseUrl',(approval_data->>'credentialRevisionId')::uuid,
          (approval_data->>'productModelId')::uuid,approval_data->>'upstreamModelId',(approval_data->>'expiresAt')::timestamptz,
          (approval_data->>'maxPosts')::integer,(approval_data->>'requestBytes')::integer,(approval_data->>'maxOutputTokens')::integer))
    THEN RAISE EXCEPTION 'Internal authorization replay conflict' USING ERRCODE='23505'; END IF;
    RETURN public.commerce_fulfillment_result(f,false);
  END IF;
  PERFORM public.commerce_lock_catalog(version_key);
  SELECT * INTO STRICT version FROM public.plan_versions WHERE id=version_key;
  SELECT * INTO STRICT hold FROM public.checkout_policies ORDER BY revision DESC LIMIT 1;
  IF is_owner_scope THEN
    PERFORM s.id FROM public.sources s WHERE s.id=source_key FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Internal Source scope unavailable' USING ERRCODE='23514'; END IF;
    SELECT r.credential_revision_id INTO revision FROM public.source_readiness r WHERE r.source_id=source_key FOR SHARE;
  ELSE
  PERFORM s.id FROM public.sources s JOIN public.source_identity_bindings b ON b.source_id=s.id
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm)
    WHERE s.id=source_key AND (
      (approval_data IS NULL AND p.synthetic AND b.realm='operational_test'
        AND s.base_url ~ '^http://127[.]0[.]0[.]1:[0-9]{1,5}/[A-Za-z0-9/_-]+$')
      OR (approval_data IS NOT NULL AND NOT p.synthetic AND b.realm='operational_real'))
    FOR SHARE OF s,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Internal Source scope unavailable' USING ERRCODE='23514'; END IF;
  SELECT r.credential_revision_id,r.current_profile_id,b.allowance_id INTO revision,profile_key,allowance_key
    FROM public.source_readiness r JOIN public.source_identity_bindings b USING (source_id)
    WHERE r.source_id=source_key FOR SHARE OF r;
  PERFORM id FROM public.source_allowance_units WHERE id=allowance_key FOR SHARE;
  END IF;
  checked:=clock_timestamp();
  expires:=checked+make_interval(secs=>version.duration_seconds);
  IF approval_data IS NULL THEN
    verdict:=public.commerce_compatibility_at(source_key,version_key,approved_endpoints,checked,0);
    IF ((verdict->>'preliminaryCandidate')::boolean AND (verdict->>'syntheticOnly')::boolean) IS DISTINCT FROM true
      THEN RAISE EXCEPTION 'Internal Source ineligible' USING ERRCODE='23514'; END IF;
  ELSE
    expected_revision:=(approval_data->>'credentialRevisionId')::uuid;
    approved_model:=(approval_data->>'productModelId')::uuid;
    approved_upstream:=approval_data->>'upstreamModelId';
    approved_base:=approval_data->>'baseUrl';
    approved_until:=(approval_data->>'expiresAt')::timestamptz;
    IF (approval_data->>'purpose'='OWNER_INTEGRATION_ACCEPTANCE' AND isfinite(approved_until)
      AND approved_until<=checked+interval '2 hours' AND expires<=approved_until
      AND expected_revision=revision AND version.publication_status='PUBLISHED'
      AND public.commerce_catalog_available(version_key)
      AND CASE WHEN version.model_access_policy='INHERIT_SOURCE' THEN
        is_owner_scope AND NOT (approval_data ? 'productModelId')
        AND NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE source_id=source_key)
        -- Discovery uses its normal revision and 24-hour window. Check the
        -- window covers the package before the allocation protects the Source.
        AND EXISTS (SELECT 1 FROM public.source_model_observations d WHERE d.source_id=source_key
          AND d.revision=expected_revision AND d.outcome='SUCCESS' AND d.success_at>expires-interval '24 hours'
          AND approved_upstream COLLATE "C"=ANY(d.models))
        ELSE approved_model IS NOT NULL END
      AND (CASE WHEN is_owner_scope THEN NOT (approval_data ? 'evidenceDigest')
        AND version.price_amount=0 AND version.duration_seconds<=7200
        AND public.internal_owner_authorization_valid(owner_authority)
        ELSE (approval_data->>'evidenceDigest') ~ '^[a-f0-9]{64}$' END)
      AND (approval_data->>'maxPosts')::integer BETWEEN 1 AND 32
      AND (approval_data->>'requestBytes')::integer BETWEEN 1024 AND 1048576
      AND (approval_data->>'maxOutputTokens')::integer BETWEEN 1 AND 8192
      AND CASE WHEN is_owner_scope THEN public.internal_owner_source(source_key,version_key,revision,approved_base,
        approved_model,approved_upstream,approved_endpoints,expires,checked,owner_authority)
        ELSE public.internal_real_profile(source_key,version_key,profile_key,revision,approved_base,approved_model,
          approved_upstream,approved_endpoints,expires,checked) END
      AND NOT EXISTS (SELECT 1 FROM public.source_assignments WHERE source_id=source_key)
      AND NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE source_id=source_key
        AND claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
      ) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Internal HTTPS authorization unavailable' USING ERRCODE='23514'; END IF;
  END IF;
  INSERT INTO public.commerce_orders(customer_id,operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
    price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
    credential_revision_id,created_at,payment_deadline,synthetic,internal_grant,status,payment_closed_at,reason)
  VALUES(customer_key,operation,version.plan_id,version.id,version.product_id,version.service_tier_id,version.duration_seconds,
    0,version.currency,hold.revision,hold.hold_seconds,coalesce((verdict->>'safetyMarginSeconds')::integer,0),source_key,
    allowance_key,profile_key,revision,checked,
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
  IF approval_data IS NOT NULL THEN
    INSERT INTO public.internal_real_grants(allocation_id,source_id,authorized_by,evidence_digest,base_url,
      credential_revision_id,model_id,upstream_model,authorized_until,post_limit,request_bytes,output_cap,owner_authorization,authorized_at)
    VALUES(f.id,source_key,actor,approval_data->>'evidenceDigest',approved_base,revision,approved_model,approved_upstream,
      approved_until,(approval_data->>'maxPosts')::integer,(approval_data->>'requestBytes')::integer,
      (approval_data->>'maxOutputTokens')::integer,owner_authority,CASE WHEN is_owner_scope THEN checked END);
  END IF;
  RETURN public.commerce_fulfillment_result(f,true);
END $$;

CREATE OR REPLACE FUNCTION public.subscription_execution_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF EXISTS (SELECT 1 FROM public.plan_versions v WHERE v.id=NEW.plan_version_id AND (
      (v.model_access_policy='EXPLICIT_MODEL_RIGHTS' AND NEW.model_id IS NOT NULL)
      OR (v.model_access_policy='INHERIT_SOURCE' AND NEW.model_id IS NULL
        AND (NEW.profile_id IS NOT NULL OR (
          NEW.internal_grant AND NOT NEW.synthetic AND EXISTS (
            SELECT 1 FROM public.internal_real_grants g
            JOIN public.commerce_fulfillments f ON f.id=g.allocation_id
            WHERE g.allocation_id=NEW.allocation_id AND g.source_id=NEW.source_id
              AND f.source_id=g.source_id AND f.credential_revision_id=g.credential_revision_id
              AND f.plan_version_id=NEW.plan_version_id AND f.profile_id IS NULL AND f.allowance_id IS NULL
              AND g.model_id IS NULL AND g.owner_authorization IS NOT NULL
              AND g.upstream_model COLLATE "C"=NEW.public_model)))
        AND NEW.upstream_model=NEW.public_model
        AND NEW.public_model ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$')
    )) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Invalid execution model attribution' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Immutable execution history' USING ERRCODE='23514'; END IF;
  IF OLD.dispatch_id IS NOT NULL OR NEW.dispatch_id IS NULL OR
    (to_jsonb(NEW)-ARRAY['dispatch_id','dispatched_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['dispatch_id','dispatched_at'])
  THEN RAISE EXCEPTION 'Invalid execution transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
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

CREATE OR REPLACE FUNCTION public.subscription_admit_scoped(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,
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
      AND (v.model_access_policy='INHERIT_SOURCE' OR EXISTS (
        SELECT 1 FROM public.plan_version_models rights
        JOIN public.product_models model ON (model.id,model.product_id)=(rights.product_model_id,rights.product_id)
        WHERE (rights.plan_version_id,rights.product_id)=(v.id,v.product_id)
          AND rights.commercial_kind='SUBSCRIPTION' AND model.public_model_id=requested))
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
    WHEN v.model_access_policy='EXPLICIT_MODEL_RIGHTS' AND m.id IS NULL THEN 'model_unauthorized'
    WHEN v.model_access_policy='INHERIT_SOURCE' AND scope='internal' AND g.allocation_id IS NOT NULL
      AND requested COLLATE "C"<>g.upstream_model THEN 'model_unauthorized'
    WHEN m.protocol<>'OPENAI_RESPONSES' THEN 'unsupported_protocol'
    WHEN s.expires_at<=clock_timestamp() THEN 'source_expired'
    WHEN s.id IS NULL OR s.status<>'ACTIVE' THEN 'source_unavailable'
    WHEN r.credential_revision_id IS DISTINCT FROM receipt.credential_revision_id THEN 'source_revision_changed'
    ELSE 'source_unavailable' END INTO rejection
  FROM public.api_keys k
  LEFT JOIN public.entitlements e ON (e.id,e.client_id)=(k.preferred_entitlement_id,k.client_id)
  LEFT JOIN public.plan_versions v ON v.id=e.plan_version_id
  LEFT JOIN public.commerce_fulfillments receipt ON receipt.entitlement_id=e.id AND receipt.customer_id=k.client_id
  LEFT JOIN public.internal_real_grants g ON g.allocation_id=receipt.id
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

CREATE OR REPLACE FUNCTION public.subscription_models_operational(who uuid,key_identity uuid,approved text[],internal_only boolean)
RETURNS SETOF text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE picked record;
  snapshot text[];
  scope text:=CASE WHEN internal_only THEN 'internal' WHEN NOT internal_only THEN 'commercial' END;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF NOT public.subscription_execution_lock_identity(who,key_identity) THEN RETURN; END IF;
  FOR picked IN
    SELECT f.id,f.source_id,f.credential_revision_id,g.upstream_model AS scoped_model
    FROM public.api_keys k
    JOIN public.commerce_fulfillments f ON f.customer_id=k.client_id
    JOIN public.entitlements e ON (e.id,e.client_id)=(f.entitlement_id,f.customer_id)
    LEFT JOIN public.internal_real_grants g ON g.allocation_id=f.id AND g.model_id IS NULL AND internal_only
    JOIN public.plan_versions v ON (v.id,v.product_id)=(f.plan_version_id,f.product_id)
    WHERE k.id=key_identity AND k.client_id=who
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (SELECT 1 FROM public.entitlements preferred
        WHERE (preferred.id,preferred.client_id)=(k.preferred_entitlement_id,who)))
      AND ((k.policy_type='UNIVERSAL' AND k.auto_switch)
        OR (k.policy_type IN ('RESTRICTED','UNIVERSAL') AND NOT k.auto_switch AND e.id=k.preferred_entitlement_id))
      AND v.commercial_kind='SUBSCRIPTION' AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND v.model_access_policy='INHERIT_SOURCE'
    ORDER BY coalesce(e.id=k.preferred_entitlement_id,false) DESC,e.expires_at,e.created_at,e.id
  LOOP
    PERFORM 1 FROM public.subscription_execution_candidate_scoped(who,key_identity,picked.id,NULL,approved,scope) c
      WHERE c.valid_until>clock_timestamp();
    IF FOUND THEN
      SELECT d.models INTO snapshot FROM public.source_model_observations d
        WHERE d.source_id=picked.source_id AND d.revision=picked.credential_revision_id AND d.outcome='SUCCESS'
          AND d.success_at>clock_timestamp()-interval '24 hours';
      IF snapshot IS NULL THEN RETURN NEXT NULL::text;
      ELSE
        RETURN QUERY SELECT model FROM unnest(snapshot) model
          WHERE picked.scoped_model IS NULL OR model COLLATE "C"=picked.scoped_model;
      END IF;
      RETURN;
    END IF;
  END LOOP;
  RETURN QUERY SELECT * FROM public.subscription_models_scoped(who,key_identity,approved,scope);
END $$;
