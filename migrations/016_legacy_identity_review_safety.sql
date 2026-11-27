-- F01: only current review on a non-disputed allowance resolves legacy alias risk.
CREATE OR REPLACE FUNCTION public.source_compatibility(source_key uuid, version_key uuid, approved_endpoints text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
  checked timestamptz;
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
  PERFORM pg_advisory_xact_lock(725190133);
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Compatibility requires a current database snapshot' USING ERRCODE='22023';
  END IF;
  IF approved_endpoints IS NOT NULL AND (cardinality(approved_endpoints)>1000 OR EXISTS
    (SELECT 1 FROM unnest(approved_endpoints) item WHERE item IS NULL OR length(item)>2048)) THEN
    RAISE EXCEPTION 'Endpoint policy exceeds bounds' USING ERRCODE='22023';
  END IF;

  -- Direct Catalog metadata edits can take row locks outside the Admin HTTP
  -- lock protocol. Fence them in the same order, then evaluate after waits.
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan Version unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM id FROM public.plans WHERE id=version.plan_id FOR SHARE;
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key FOR SHARE;
  PERFORM p.id FROM public.products p WHERE p.id=version.product_id FOR SHARE;
  PERFORM c.id FROM public.products p JOIN public.categories c ON c.id=p.category_id WHERE p.id=version.product_id FOR SHARE OF c;
  PERFORM t.id FROM public.service_tiers t WHERE t.id=version.service_tier_id FOR SHARE;
  PERFORM m.id FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
    WHERE r.plan_version_id=version_key ORDER BY m.id FOR SHARE OF m;
  SELECT s.status,s.source_type,s.base_url,s.expires_at INTO source_status,source_origin,endpoint,source_expiry
    FROM public.sources s WHERE s.id=source_key FOR SHARE;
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
  checked := clock_timestamp();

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
    required_until := checked+make_interval(secs=>version.duration_seconds+600+policy.safety_margin_seconds);
    IF sufficient_until<=required_until THEN operation_reasons := array_append(operation_reasons,'VALIDITY_INSUFFICIENT'); END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.plans p JOIN public.products product ON product.id=p.product_id
    JOIN public.categories category ON category.id=product.category_id JOIN public.service_tiers tier ON tier.id=p.service_tier_id
    WHERE p.id=version.plan_id AND p.commercial_kind='SUBSCRIPTION' AND p.status='ACTIVE'
      AND product.status='ACTIVE' AND category.status='ACTIVE' AND tier.status='ACTIVE'
      AND version.publication_status='PUBLISHED' AND public.subscription_models_available(version_key,p.product_id))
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

  candidate := cardinality(capability_reasons||operation_reasons||sale_reasons||inventory_reasons)=0;
  RETURN jsonb_build_object('sourceId',source_key,'allowanceId',unit.id,'profileId',profile.id,'planVersionId',version_key,
    'sourceType',source_origin,'inventoryPriority',state.inventory_priority,'verifiedValidUntil',
    CASE WHEN 'VALIDITY_EVIDENCE_MISSING_OR_STALE'<>ALL(operation_reasons) THEN sufficient_until END,
    'validityOrder',CASE WHEN 'VALIDITY_EVIDENCE_MISSING_OR_STALE'<>ALL(operation_reasons)
      THEN (extract(epoch FROM sufficient_until)*1000000)::numeric(30,0)::text END,
    'evaluatedAt',checked,'requiredValidUntil',required_until,
    'checkoutWindowSeconds',600,'safetyMarginSeconds',policy.safety_margin_seconds,
    'capabilityCompatible',cardinality(capability_reasons)=0,'operationallyEligible',cardinality(operation_reasons)=0,
    'newSaleCatalogEligible',cardinality(sale_reasons)=0,'preliminaryCandidate',candidate,
    'preliminaryPublicInventoryEligible',candidate AND policy.synthetic IS FALSE,'syntheticOnly',coalesce(policy.synthetic,false),
    'capabilityReasons',capability_reasons,'operationalReasons',operation_reasons,'newSaleReasons',sale_reasons,
    'inventoryReasons',inventory_reasons || CASE WHEN policy.synthetic THEN ARRAY['SYNTHETIC_ONLY'] ELSE '{}'::text[] END);
END $$;
