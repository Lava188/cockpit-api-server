-- Preserve migration 025 and introduce a one-time, non-commercial HTTPS authorization.
SELECT pg_advisory_xact_lock(725190133);

CREATE TABLE public.internal_real_grants (
  allocation_id uuid PRIMARY KEY REFERENCES public.commerce_fulfillments(id),
  source_id uuid NOT NULL UNIQUE REFERENCES public.sources(id),
  authorized_by uuid NOT NULL REFERENCES public.admin_users(id),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
  base_url text NOT NULL CHECK (base_url LIKE 'https://%'),
  credential_revision_id uuid NOT NULL REFERENCES public.source_credential_revisions(id),
  model_id uuid NOT NULL REFERENCES public.product_models(id),
  upstream_model text NOT NULL CHECK (upstream_model ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'),
  authorized_until timestamptz NOT NULL CHECK (isfinite(authorized_until)),
  post_limit integer NOT NULL CHECK (post_limit BETWEEN 1 AND 32),
  request_bytes integer NOT NULL CHECK (request_bytes BETWEEN 1024 AND 1048576),
  output_cap integer NOT NULL CHECK (output_cap BETWEEN 1 AND 8192)
);
CREATE INDEX subscription_execution_dispatched_allocation ON public.subscription_executions(allocation_id)
  WHERE dispatch_id IS NOT NULL;

CREATE TRIGGER internal_real_grant_immutable BEFORE UPDATE OR DELETE ON public.internal_real_grants
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- An internal realm registration excludes the Source and known aliases from
-- commercial compatibility even before a grant, and continues after expiry.
CREATE FUNCTION public.source_internal_real_resource(source_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.source_identity_bindings b
    JOIN public.source_allowance_units u ON u.id=b.allowance_id
    JOIN public.source_allowance_units internal ON (internal.provider,internal.scope_type,internal.resource_id)=
      (u.provider,u.scope_type,u.resource_id) AND internal.realm='operational_real'
    WHERE b.source_id=source_key
  );
$$;

CREATE OR REPLACE FUNCTION public.commerce_compatibility_at(source_key uuid, version_key uuid, approved_endpoints text[],
  checked timestamptz, hold_seconds integer, original_deadline timestamptz DEFAULT NULL, minimum_margin integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  source_status text;
  source_origin text;
  endpoint text;
  source_expiry timestamptz;
  state public.source_readiness%ROWTYPE;
  binding public.source_identity_bindings%ROWTYPE;
  unit public.source_allowance_units%ROWTYPE;
  version public.plan_versions%ROWTYPE;
  profile public.source_capability_profiles%ROWTYPE;
  policy public.source_provider_policies%ROWTYPE;
  reviewed timestamptz;
  sufficient_until timestamptz;
  required_until timestamptz;
  requirements jsonb;
  owners integer;
  rejected boolean;
  capability_reasons text[] := '{}';
  operation_reasons text[] := '{}';
  sale_reasons text[] := '{}';
  inventory_reasons text[] := '{}';
  fresh_kinds text[];
  candidate boolean;
BEGIN
  SELECT * INTO STRICT version FROM public.plan_versions WHERE id=version_key;
  SELECT s.status,s.source_type,s.base_url,s.expires_at INTO source_status,source_origin,endpoint,source_expiry
    FROM public.sources s WHERE s.id=source_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO state FROM public.source_readiness WHERE source_id=source_key;
  SELECT * INTO binding FROM public.source_identity_bindings WHERE source_id=source_key;
  SELECT * INTO unit FROM public.source_allowance_units WHERE id=binding.allowance_id;
  SELECT * INTO policy FROM public.source_provider_policies WHERE (provider,realm)=(binding.provider,binding.realm);
  SELECT * INTO profile FROM public.source_capability_profiles WHERE id=state.current_profile_id AND sealed;
  rejected := EXISTS (SELECT 1 FROM public.source_profile_reviews WHERE profile_id=profile.id AND verdict='REJECTED');
  IF NOT rejected THEN
    SELECT verified_at INTO reviewed FROM public.source_profile_reviews WHERE profile_id=profile.id AND verdict='APPROVED';
  END IF;

  SELECT coalesce(array_agg(e.kind),'{}') INTO fresh_kinds FROM public.source_profile_evidence e WHERE e.profile_id=profile.id
    AND e.method=(CASE WHEN policy.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
    AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,reviewed,checked,policy.max_evidence_age_seconds);

  IF version.commercial_kind<>'SUBSCRIPTION' THEN capability_reasons := array_append(capability_reasons,'SUBSCRIPTION_VERSION_REQUIRED'); END IF;
  IF profile.id IS NULL THEN
    capability_reasons := array_append(capability_reasons,'NO_CURRENT_PROFILE');
  ELSE
    IF rejected THEN capability_reasons := array_append(capability_reasons,'PROFILE_REJECTED');
    ELSIF reviewed IS NULL THEN capability_reasons := array_append(capability_reasons,'PROFILE_UNVERIFIED'); END IF;
    IF profile.credential_revision_id IS DISTINCT FROM state.credential_revision_id THEN
      capability_reasons := array_append(capability_reasons,'CREDENTIAL_REVISION_MISMATCH');
      operation_reasons := array_append(operation_reasons,'CREDENTIAL_REVISION_MISMATCH');
    END IF;
    IF profile.product_id IS DISTINCT FROM version.product_id
      THEN capability_reasons := array_append(capability_reasons,'PRODUCT_MISMATCH'); END IF;
    IF NOT EXISTS (SELECT 1 FROM public.source_profile_plans WHERE profile_id=profile.id AND plan_version_id=version_key)
      THEN capability_reasons := array_append(capability_reasons,'PLAN_VERSION_NOT_ATTESTED'); END IF;
    requirements := version.tier_snapshot->'requirements';
    IF jsonb_typeof(requirements) IS DISTINCT FROM 'object' OR NOT (
      to_jsonb(profile.capabilities) @> coalesce(requirements->'requiredCapabilities','[]'::jsonb))
      THEN capability_reasons := array_append(capability_reasons,'REQUIRED_CAPABILITY_MISSING'); END IF;
    IF (profile.usage_allowance_ref,profile.reset_policy_ref)
      IS DISTINCT FROM (requirements->>'usageAllowanceRef',requirements->>'resetPolicyRef')
      THEN capability_reasons := array_append(capability_reasons,'ALLOWANCE_RESET_MISMATCH'); END IF;
    IF NOT EXISTS (SELECT 1 FROM public.plan_version_models WHERE plan_version_id=version_key)
      OR EXISTS (SELECT 1 FROM public.plan_version_models r WHERE r.plan_version_id=version_key
        AND NOT EXISTS (SELECT 1 FROM public.source_profile_models m
          WHERE m.profile_id=profile.id AND m.product_model_id=r.product_model_id))
      THEN capability_reasons := array_append(capability_reasons,'MODEL_MAPPING_MISSING'); END IF;
    IF EXISTS (SELECT 1 FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
      WHERE r.plan_version_id=version_key AND m.protocol IS DISTINCT FROM 'OPENAI_RESPONSES')
      THEN capability_reasons := array_append(capability_reasons,'UNSUPPORTED_PROTOCOL'); END IF;
  END IF;
  IF NOT (fresh_kinds @> ARRAY['PRODUCT_TIER','MODEL_MAPPINGS','AGENT_CAPABILITY','ALLOWANCE_RESET'])
    THEN capability_reasons := array_append(capability_reasons,'CAPABILITY_EVIDENCE_MISSING_OR_STALE'); END IF;
  IF source_status IS DISTINCT FROM 'ACTIVE' THEN operation_reasons := array_append(operation_reasons,'SOURCE_INACTIVE'); END IF;
  IF unit.id IS NULL THEN operation_reasons := array_append(operation_reasons,'IDENTITY_UNRESOLVED'); END IF;
  IF unit.review_required THEN operation_reasons := array_append(operation_reasons,'ALLOWANCE_REVIEW_REQUIRED'); END IF;
  IF NOT (fresh_kinds @> ARRAY['IDENTITY','INDEPENDENCE']) OR reviewed IS NULL
    THEN operation_reasons := array_append(operation_reasons,'IDENTITY_EVIDENCE_MISSING_OR_STALE'); END IF;
  IF NOT ('COMMERCIAL_AUTHORIZATION'=ANY(fresh_kinds))
    THEN operation_reasons := array_append(operation_reasons,'COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE'); END IF;
  IF NOT ('SOURCE_VALIDITY'=ANY(fresh_kinds))
    THEN operation_reasons := array_append(operation_reasons,'VALIDITY_EVIDENCE_MISSING_OR_STALE'); END IF;
  IF (endpoint=ANY(approved_endpoints)) IS DISTINCT FROM true OR endpoint IS DISTINCT FROM binding.base_url
    OR NOT EXISTS (SELECT 1 FROM public.source_adapter_policies a
      WHERE (a.provider,a.realm,a.adapter,a.adapter_version,a.base_url)=(binding.provider,binding.realm,binding.adapter,binding.adapter_version,endpoint)
        AND a.enabled) THEN operation_reasons := array_append(operation_reasons,'ENDPOINT_NOT_APPROVED'); END IF;
  IF policy.enabled IS DISTINCT FROM true OR policy.max_evidence_age_seconds IS NULL OR policy.safety_margin_seconds IS NULL
    THEN operation_reasons := array_append(operation_reasons,'TRUST_POLICY_MISSING'); END IF;
  IF source_expiry IS NULL OR NOT isfinite(source_expiry) OR profile.valid_until IS NULL THEN
    operation_reasons := array_append(operation_reasons,'VALIDITY_UNKNOWN');
  ELSE
    sufficient_until := least(source_expiry,profile.valid_until);
    required_until := coalesce(original_deadline,checked+make_interval(secs=>hold_seconds))
      +make_interval(secs=>version.duration_seconds+greatest(policy.safety_margin_seconds,minimum_margin));
    IF sufficient_until<=required_until THEN operation_reasons := array_append(operation_reasons,'VALIDITY_INSUFFICIENT'); END IF;
  END IF;

  IF NOT public.commerce_catalog_available(version_key)
    THEN sale_reasons := array_append(sale_reasons,'CATALOG_NOT_FOR_NEW_SALE'); END IF;

  SELECT count(DISTINCT h.client_id) INTO owners FROM public.source_identity_bindings b
    JOIN public.source_assignments h ON h.source_id=b.source_id WHERE b.allowance_id=unit.id;
  IF owners>1 THEN
    inventory_reasons := array_append(inventory_reasons,'HISTORICAL_OWNER_CONFLICT');
    operation_reasons := array_append(operation_reasons,'HISTORICAL_OWNER_CONFLICT');
  ELSIF owners=1 THEN inventory_reasons := array_append(inventory_reasons,'HISTORICAL_OWNER'); END IF;

  -- Legacy provider/endpoint labels cannot bound canonical alias risk. Until
  -- independently reviewed, even an unidentified disabled legacy Source
  -- blocks preliminary public inventory. Identity-only review is supported.
  IF EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.legacy AND NOT EXISTS (
    SELECT 1 FROM public.source_identity_bindings b
    JOIN public.sources legacy_source ON legacy_source.id=b.source_id AND legacy_source.base_url=b.base_url
    JOIN public.source_allowance_units u
      ON (u.id,u.provider,u.realm)=(b.allowance_id,b.provider,b.realm) AND NOT u.review_required
    JOIN public.source_provider_policies p
      ON (p.provider,p.realm,p.scope_type)=(u.provider,u.realm,u.scope_type) AND p.enabled
    JOIN public.source_adapter_policies a
      ON (a.provider,a.realm,a.adapter,a.adapter_version,a.base_url)=
        (b.provider,b.realm,b.adapter,b.adapter_version,b.base_url) AND a.enabled
    JOIN public.source_capability_profiles cp
      ON cp.id=r.current_profile_id AND cp.source_id=b.source_id AND cp.sealed
      AND cp.credential_revision_id=r.credential_revision_id
      AND (cp.account_id,cp.allowance_id)=(b.account_id,b.allowance_id)
    JOIN public.source_profile_reviews d ON d.profile_id=cp.id AND d.verdict IN ('APPROVED','SCOPE_REVIEWED')
    WHERE b.source_id=r.source_id
      AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews rejected WHERE rejected.profile_id=cp.id AND rejected.verdict='REJECTED')
      AND 2=(SELECT count(*) FROM public.source_profile_evidence e WHERE e.profile_id=cp.id
        AND e.kind IN ('IDENTITY','INDEPENDENCE')
        AND e.method=(CASE WHEN p.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
        AND (p.synthetic IS FALSE OR policy.synthetic IS TRUE)
        AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,d.verified_at,checked,p.max_evidence_age_seconds))))
    THEN inventory_reasons := array_append(inventory_reasons,'LEGACY_IDENTITY_REVIEW_REQUIRED'); END IF;

  IF public.source_internal_real_resource(source_key)
    THEN inventory_reasons := array_append(inventory_reasons,'INTERNAL_REAL_ONLY'); END IF;
  candidate := cardinality(capability_reasons||operation_reasons||sale_reasons||inventory_reasons)=0;
  RETURN jsonb_build_object('sourceId',source_key,'allowanceId',unit.id,'profileId',profile.id,'planVersionId',version_key,
    'sourceType',source_origin,'inventoryPriority',state.inventory_priority,'verifiedValidUntil',
    CASE WHEN 'VALIDITY_EVIDENCE_MISSING_OR_STALE'<>ALL(operation_reasons) THEN sufficient_until END,
    'validityOrder',CASE WHEN 'VALIDITY_EVIDENCE_MISSING_OR_STALE'<>ALL(operation_reasons)
      THEN (extract(epoch FROM sufficient_until)*1000000)::numeric(30,0)::text END,
    'evaluatedAt',checked,'requiredValidUntil',required_until,
    'checkoutWindowSeconds',hold_seconds,'safetyMarginSeconds',policy.safety_margin_seconds,
    'capabilityCompatible',cardinality(capability_reasons)=0,'operationallyEligible',cardinality(operation_reasons)=0,
    'newSaleCatalogEligible',cardinality(sale_reasons)=0,'preliminaryCandidate',candidate,
    'preliminaryPublicInventoryEligible',candidate AND policy.synthetic IS FALSE,'syntheticOnly',coalesce(policy.synthetic,false),
    'capabilityReasons',capability_reasons,'operationalReasons',operation_reasons,'newSaleReasons',sale_reasons,
    'inventoryReasons',inventory_reasons || CASE WHEN policy.synthetic THEN ARRAY['SYNTHETIC_ONLY'] ELSE '{}'::text[] END);
END $$;

-- Do not put a resource already serving a commercial obligation into internal scope.
CREATE FUNCTION public.source_guard_internal_real_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.realm<>'operational_real' THEN RETURN NEW; END IF;
  PERFORM public.commerce_lock();
  IF EXISTS (
    SELECT 1 FROM public.source_allowance_units u
    JOIN public.source_allowance_units alias ON (alias.provider,alias.scope_type,alias.resource_id)=
      (u.provider,u.scope_type,u.resource_id) AND alias.realm<>'operational_real'
    WHERE u.id=NEW.allowance_id AND (
      EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=alias.id
        AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
      OR EXISTS (SELECT 1 FROM public.source_identity_bindings b JOIN public.source_assignments h ON h.source_id=b.source_id
        WHERE b.allowance_id=alias.id)
    )
  ) THEN RAISE EXCEPTION 'Internal resource conflicts with a commercial obligation' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER source_guard_internal_real_binding BEFORE INSERT ON public.source_identity_bindings
FOR EACH ROW EXECUTE FUNCTION public.source_guard_internal_real_binding();

-- This evaluator requires the explicit upstream mapping and a deployment-owned
-- non-synthetic trust realm. It makes no commercial or independence claim.
CREATE FUNCTION public.internal_real_profile(source_key uuid,version_key uuid,profile_key uuid,
  revision uuid,base text,model_key uuid,mapped text,approved text[],until_at timestamptz,checked timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT checked<until_at AND base LIKE 'https://%' AND base=ANY(approved) AND EXISTS (
    SELECT 1 FROM public.sources s
    JOIN public.source_readiness r ON r.source_id=s.id
    JOIN public.source_identity_bindings b ON b.source_id=s.id AND b.base_url=s.base_url
    JOIN public.source_allowance_units u ON u.id=b.allowance_id
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm)
    JOIN public.source_adapter_policies a ON (a.provider,a.realm,a.adapter,a.adapter_version,a.base_url)=
      (b.provider,b.realm,b.adapter,b.adapter_version,b.base_url)
    JOIN public.source_capability_profiles cp ON (cp.id,cp.source_id,cp.credential_revision_id,cp.allowance_id)=
      (r.current_profile_id,s.id,r.credential_revision_id,b.allowance_id)
    JOIN public.source_profile_plans pp ON (pp.profile_id,pp.plan_version_id)=(cp.id,version_key)
    JOIN public.plan_versions v ON (v.id,v.product_id)=(pp.plan_version_id,cp.product_id)
    JOIN public.plan_version_models rights ON (rights.plan_version_id,rights.product_model_id)=(v.id,model_key)
    JOIN public.product_models m ON (m.id,m.product_id)=(rights.product_model_id,v.product_id)
    JOIN public.source_profile_models mapping ON (mapping.profile_id,mapping.product_model_id)=(cp.id,m.id)
    JOIN public.products prod ON prod.id=v.product_id
    WHERE s.id=source_key AND s.base_url=base AND s.status='ACTIVE' AND s.expires_at>=until_at
      AND cp.id=profile_key AND cp.sealed AND cp.valid_until>=until_at AND r.credential_revision_id=revision
      AND b.realm='operational_real' AND NOT p.synthetic AND p.enabled AND a.enabled AND NOT u.review_required
      AND v.commercial_kind='SUBSCRIPTION' AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND prod.status='ACTIVE' AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES'
      AND to_jsonb(cp.capabilities) @> coalesce(v.tier_snapshot->'requirements'->'requiredCapabilities','[]'::jsonb)
      AND mapping.upstream_model_id=mapped AND mapped=ANY(s.supported_models)
      AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews pr WHERE pr.profile_id=cp.id AND pr.verdict='REJECTED')
      AND NOT EXISTS (
        SELECT 1 FROM public.source_allowance_units alias JOIN public.commerce_orders o ON o.allowance_id=alias.id
        WHERE (alias.provider,alias.scope_type,alias.resource_id)=(u.provider,u.scope_type,u.resource_id)
          AND alias.id<>u.id AND (o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.source_allowance_units alias JOIN public.source_identity_bindings other ON other.allowance_id=alias.id
        JOIN public.source_assignments history ON history.source_id=other.source_id
        WHERE (alias.provider,alias.scope_type,alias.resource_id)=(u.provider,u.scope_type,u.resource_id)
          AND other.source_id<>s.id
      )
  );
$$;

CREATE FUNCTION public.commerce_grant_internal_scoped(customer_key uuid,version_key uuid,source_key uuid,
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
        (real_grant.evidence_digest,real_grant.base_url,real_grant.credential_revision_id,real_grant.model_id,
          real_grant.upstream_model,real_grant.authorized_until,real_grant.post_limit,real_grant.request_bytes,real_grant.output_cap)
        IS DISTINCT FROM (approval_data->>'evidenceDigest',approval_data->>'baseUrl',(approval_data->>'credentialRevisionId')::uuid,
          (approval_data->>'productModelId')::uuid,approval_data->>'upstreamModelId',(approval_data->>'expiresAt')::timestamptz,
          (approval_data->>'maxPosts')::integer,(approval_data->>'requestBytes')::integer,(approval_data->>'maxOutputTokens')::integer))
    THEN RAISE EXCEPTION 'Internal authorization replay conflict' USING ERRCODE='23505'; END IF;
    RETURN public.commerce_fulfillment_result(f,false);
  END IF;
  PERFORM public.commerce_lock_catalog(version_key);
  SELECT * INTO STRICT version FROM public.plan_versions WHERE id=version_key;
  SELECT * INTO STRICT hold FROM public.checkout_policies ORDER BY revision DESC LIMIT 1;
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
      AND (approval_data->>'evidenceDigest') ~ '^[a-f0-9]{64}$'
      AND (approval_data->>'maxPosts')::integer BETWEEN 1 AND 32
      AND (approval_data->>'requestBytes')::integer BETWEEN 1024 AND 1048576
      AND (approval_data->>'maxOutputTokens')::integer BETWEEN 1 AND 8192
      AND public.internal_real_profile(source_key,version_key,profile_key,revision,approved_base,approved_model,
        approved_upstream,approved_endpoints,expires,checked)
      AND NOT EXISTS (SELECT 1 FROM public.source_assignments WHERE source_id=source_key)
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
      credential_revision_id,model_id,upstream_model,authorized_until,post_limit,request_bytes,output_cap)
    VALUES(f.id,source_key,actor,approval_data->>'evidenceDigest',approved_base,revision,approved_model,approved_upstream,
      approved_until,(approval_data->>'maxPosts')::integer,(approval_data->>'requestBytes')::integer,
      (approval_data->>'maxOutputTokens')::integer);
  END IF;
  RETURN public.commerce_fulfillment_result(f,true);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_grant_internal(customer_key uuid,version_key uuid,source_key uuid,
  operation text,actor uuid,new_key uuid,key_digest text,approved_endpoints text[]) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_grant_internal_scoped(customer_key,version_key,source_key,operation,actor,new_key,key_digest,approved_endpoints,NULL);
$$;

CREATE FUNCTION public.commerce_grant_internal_real(customer_key uuid,version_key uuid,source_key uuid,
  operation text,actor uuid,new_key uuid,key_digest text,approved_endpoints text[],approval_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF jsonb_typeof(approval_data) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Internal HTTPS authorization required' USING ERRCODE='22023';
  END IF;
  RETURN public.commerce_grant_internal_scoped(customer_key,version_key,source_key,operation,actor,new_key,key_digest,approved_endpoints,approval_data);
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
  real_grant public.internal_real_grants%ROWTYPE;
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
    SELECT * INTO real_grant FROM public.internal_real_grants WHERE allocation_id=f.id;
    IF p.id IS NOT NULL OR k.policy_type<>'RESTRICTED' OR NOT EXISTS (
      SELECT 1 FROM public.source_identity_bindings b WHERE b.source_id=f.source_id AND b.realm=CASE WHEN real_grant.allocation_id IS NULL THEN 'operational_test' ELSE 'operational_real' END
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
    AND CASE WHEN scope<>'commercial' AND real_grant.allocation_id IS NULL THEN src.base_url ~ '^http://127[.]0[.]0[.]1:[0-9]{1,5}/[A-Za-z0-9/_-]+$'
      ELSE src.base_url LIKE 'https://%' END
    AND EXISTS (SELECT 1 FROM public.products WHERE id=f.product_id AND status='ACTIVE')
    AND EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=f.source_id
      AND (r.current_profile_id,r.credential_revision_id)=(f.profile_id,f.credential_revision_id)),false)
  THEN RETURN; END IF;
  IF real_grant.allocation_id IS NOT NULL THEN
    IF (real_grant.source_id=f.source_id AND real_grant.credential_revision_id=f.credential_revision_id
      AND checked_at<real_grant.authorized_until
      AND public.internal_real_profile(f.source_id,f.plan_version_id,f.profile_id,f.credential_revision_id,
        real_grant.base_url,real_grant.model_id,real_grant.upstream_model,approved,e.expires_at,checked_at)
      AND (SELECT count(*) FROM public.subscription_executions x WHERE x.allocation_id=f.id AND x.dispatch_id IS NOT NULL)<real_grant.post_limit
      AND NOT EXISTS (SELECT 1 FROM public.subscription_executions x JOIN public.api_requests r ON r.id=x.request_id
        WHERE x.allocation_id=f.id AND x.dispatch_id IS NOT NULL AND r.status='started' AND x.deadline>checked_at)
      ) IS DISTINCT FROM true THEN RETURN; END IF;
    SELECT m.id,real_grant.upstream_model INTO model_id,mapped_model FROM public.product_models m
      WHERE m.id=real_grant.model_id AND m.public_model_id=requested;
    IF FOUND THEN
      valid_until:=least(e.expires_at,k.expires_at,real_grant.authorized_until);
      RETURN NEXT;
    END IF;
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
      public.source_evidence_current(ev.observed_at,ev.submitted_at,ev.valid_until,r.verified_at,checked_at,policy.max_evidence_age_seconds);
  valid_until:=least(e.expires_at,k.expires_at,evidence_until,(verdict->>'verifiedValidUntil')::timestamptz);
  SELECT m.id,mapping.upstream_model_id INTO model_id,mapped_model FROM public.plan_version_models rights
    JOIN public.product_models m ON m.id=rights.product_model_id AND m.product_id=f.product_id
    JOIN public.source_profile_models mapping ON mapping.profile_id=f.profile_id AND mapping.product_model_id=m.id
    WHERE rights.plan_version_id=f.plan_version_id AND m.public_model_id=requested AND m.status='ACTIVE'
      AND m.protocol='OPENAI_RESPONSES';
  IF FOUND AND evidence_until IS NOT NULL AND valid_until>checked_at THEN RETURN NEXT; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.subscription_admit_operational(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,requested text,digest text,streaming boolean,timeout_ms integer,approved text[],replay_only boolean,internal_only boolean)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.subscription_admit_scoped(rid,eid,owner_id,who,key_identity,requested,digest,streaming,timeout_ms,CASE WHEN internal_only
    THEN ARRAY(SELECT endpoint FROM unnest(approved) endpoint WHERE endpoint LIKE 'http://%')
    ELSE approved END,replay_only,CASE WHEN internal_only THEN 'internal' WHEN NOT internal_only THEN 'commercial' END);
$$;

CREATE FUNCTION public.subscription_admit_bounded(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,
  requested text,digest text,streaming boolean,timeout_ms integer,approved text[],replay_only boolean,internal_only boolean,
  body_bytes integer,requested_output bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE admission jsonb;
  grant_scope public.internal_real_grants%ROWTYPE;
BEGIN
  BEGIN
    admission:=public.subscription_admit_scoped(rid,eid,owner_id,who,key_identity,requested,digest,streaming,timeout_ms,
      approved,replay_only,CASE WHEN internal_only THEN 'internal' WHEN NOT internal_only THEN 'commercial' END);
    IF admission->>'executionId' IS NULL THEN RETURN admission; END IF;
    SELECT g.* INTO grant_scope FROM public.internal_real_grants g JOIN public.subscription_executions x ON x.allocation_id=g.allocation_id
      WHERE x.request_id=rid AND x.execution_id=eid;
    IF NOT FOUND THEN RETURN admission; END IF;
    IF (body_bytes+greatest(0,octet_length(grant_scope.upstream_model)-octet_length(requested)) BETWEEN 1 AND grant_scope.request_bytes AND
      (requested_output IS NULL OR requested_output BETWEEN 1 AND grant_scope.output_cap)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Internal scope request bounds' USING ERRCODE='P0021';
    END IF;
    RETURN admission || jsonb_build_object('outputCap',grant_scope.output_cap);
  EXCEPTION WHEN SQLSTATE 'P0021' THEN
    RETURN jsonb_build_object('denied','internal_scope_request_limit');
  END;
END $$;

CREATE FUNCTION public.commerce_reissue_key_operational(customer_key uuid,entitlement_key uuid,expected_generation integer,
  operation uuid,new_key uuid,key_digest text,approved text[],allow_internal boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  f public.commerce_fulfillments%ROWTYPE;
  e public.entitlements%ROWTYPE;
  d public.commerce_delivery_keys%ROWTYPE;
  checked timestamptz;
  customer_active boolean;
  execution_scope text;
BEGIN
  PERFORM public.commerce_lock();
  IF (operation IS NOT NULL AND expected_generation BETWEEN 1 AND 2147483646 AND new_key IS NOT NULL
    AND key_digest ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid operational key reissue request' USING ERRCODE='22023'; END IF;
  SELECT active INTO customer_active FROM public.clients WHERE id=customer_key FOR SHARE;
  SELECT * INTO f FROM public.commerce_fulfillments WHERE (customer_id,entitlement_id)=(customer_key,entitlement_key);
  SELECT CASE WHEN internal_grant THEN 'internal' ELSE 'commercial' END INTO execution_scope
    FROM public.commerce_orders WHERE id=f.order_id AND NOT synthetic AND (NOT internal_grant OR allow_internal);
  IF NOT FOUND THEN RAISE EXCEPTION 'Operational fulfillment unavailable' USING ERRCODE='P0002'; END IF;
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
  THEN RAISE EXCEPTION 'Operational reissue unavailable' USING ERRCODE='23514'; END IF;
  UPDATE public.api_keys SET active=false,revoked_at=coalesce(revoked_at,checked) WHERE id=d.key_id;
  INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch,created_at)
    VALUES(new_key,customer_key,key_digest,e.expires_at,'RESTRICTED',e.id,false,checked);
  IF NOT EXISTS (SELECT 1 FROM public.subscription_models_scoped(customer_key,new_key,approved,execution_scope)) THEN
    RAISE EXCEPTION 'Allocation unavailable' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.commerce_delivery_keys(order_id,generation,key_id,reissue_operation,created_at)
    VALUES(f.order_id,expected_generation+1,new_key,operation,checked);
  RETURN jsonb_build_object('outcome','REISSUED','created',true,'orderId',f.order_id,'customerId',customer_key,
    'entitlementId',e.id,'keyId',new_key,'generation',expected_generation+1);
END $$;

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
  CASE WHEN z.outcome_request_id=o.request_id THEN o.reasoning_output_tokens::text END AS reasoning_output_tokens,
  EXISTS (SELECT 1 FROM public.internal_real_grants scoped WHERE scoped.allocation_id=x.allocation_id) AS internal_real
FROM public.subscription_executions x
JOIN public.api_requests r ON r.id=x.request_id
JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
LEFT JOIN public.subscription_execution_outcomes o ON o.request_id=x.request_id
LEFT JOIN public.subscription_execution_finalizations z ON z.request_id=x.request_id
LEFT JOIN public.subscription_execution_retries retry ON retry.request_id=x.request_id;

REVOKE ALL ON public.internal_real_grants FROM PUBLIC;
REVOKE ALL ON FUNCTION
  public.source_internal_real_resource(uuid),
  public.source_guard_internal_real_binding(),
  public.internal_real_profile(uuid,uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz),
  public.commerce_grant_internal_scoped(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb),
  public.commerce_grant_internal_real(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb),
  public.subscription_admit_bounded(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean,integer,bigint),
  public.commerce_reissue_key_operational(uuid,uuid,integer,uuid,uuid,text,text[],boolean)
FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_grant_internal_real(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb),
      public.commerce_reissue_key_operational(uuid,uuid,integer,uuid,uuid,text,text[],boolean) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.subscription_admit_bounded(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean,integer,bigint) TO gateway_runtime;
  END IF;
END $$;
