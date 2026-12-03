-- Published access policy is immutable. Existing purchases retain explicit rights.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.plan_versions
  ADD COLUMN model_access_policy text NOT NULL DEFAULT 'EXPLICIT_MODEL_RIGHTS',
  ADD CONSTRAINT plan_versions_model_access_policy_check CHECK (
    model_access_policy='EXPLICIT_MODEL_RIGHTS'
    OR (commercial_kind='SUBSCRIPTION' AND model_access_policy='INHERIT_SOURCE'));

ALTER TABLE public.source_profile_evidence
  DROP CONSTRAINT source_profile_evidence_kind_check,
  ADD CONSTRAINT source_profile_evidence_kind_check CHECK (kind IN (
    'IDENTITY','INDEPENDENCE','PRODUCT_TIER','MODEL_MAPPINGS','RESPONSES_PROTOCOL',
    'AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION'));

ALTER TABLE public.subscription_executions ALTER COLUMN model_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.catalog_guard_plan_version() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.publication_status='DRAFT' THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-'publication_status'-'published_at')=(to_jsonb(OLD)-'publication_status'-'published_at') THEN
      IF OLD.publication_status='PUBLISHED' AND NEW.publication_status='RETIRED'
        AND NEW.published_at=OLD.published_at THEN RETURN NEW; END IF;
      IF OLD.publication_status='DRAFT' AND NEW.publication_status='PUBLISHED'
        AND (NEW.model_access_policy='INHERIT_SOURCE'
          OR EXISTS (SELECT 1 FROM public.plan_version_models WHERE plan_version_id=OLD.id))
        THEN RETURN NEW; END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'Invalid plan version transition' USING ERRCODE='23514';
END;
$$;

CREATE OR REPLACE FUNCTION public.catalog_guard_plan_right() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM 1 FROM public.plan_versions WHERE id=NEW.plan_version_id AND publication_status='DRAFT'
      AND model_access_policy='EXPLICIT_MODEL_RIGHTS' FOR UPDATE;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Immutable plan rights' USING ERRCODE='23514';
END;
$$;

CREATE OR REPLACE FUNCTION public.subscription_publish_plan(plan uuid, tier uuid, duration integer, price bigint, denomination text, models uuid[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.plans%ROWTYPE;
  terms jsonb;
  rights_count integer;
  -- The Admin API supplies NULL for inheritance and a nonempty array for explicit rights.
  access_policy text:=CASE WHEN models IS NULL THEN 'INHERIT_SOURCE' ELSE 'EXPLICIT_MODEL_RIGHTS' END;
  version_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT * INTO package FROM public.plans WHERE id=plan FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan missing' USING ERRCODE='P0002'; END IF;
  IF package.commercial_kind<>'SUBSCRIPTION' OR package.status<>'ACTIVE'
    OR package.service_tier_id IS DISTINCT FROM tier OR package.duration_seconds IS DISTINCT FROM duration
    THEN RAISE EXCEPTION 'Subscription Plan unavailable or terms do not match' USING ERRCODE='23514'; END IF;

  terms := public.subscription_require_tier(package.product_id,tier);
  IF models IS NOT NULL THEN
    IF cardinality(models) NOT BETWEEN 1 AND 200
      THEN RAISE EXCEPTION 'Invalid model rights' USING ERRCODE='22023'; END IF;
    PERFORM m.id FROM public.product_models m
      WHERE m.id=ANY(models) AND m.product_id=package.product_id AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES'
      ORDER BY m.id FOR SHARE;
    GET DIAGNOSTICS rights_count = ROW_COUNT;
    IF rights_count<>cardinality(models) THEN RAISE EXCEPTION 'Invalid model rights' USING ERRCODE='22023'; END IF;
  END IF;

  INSERT INTO public.plan_versions(plan_id,product_id,service_tier_id,version,credit_units,duration_seconds,
    price_amount,currency,publication_status,commercial_kind,tier_snapshot,model_access_policy)
    SELECT plan,package.product_id,tier,coalesce(max(version),0)+1,NULL,duration,price,denomination,'DRAFT','SUBSCRIPTION',terms,access_policy
    FROM public.plan_versions WHERE plan_id=plan RETURNING id INTO version_id;
  INSERT INTO public.plan_version_models(plan_version_id,product_id,product_model_id,commercial_kind)
    SELECT version_id,package.product_id,m,'SUBSCRIPTION' FROM unnest(models) AS rights(m);
  UPDATE public.plan_versions SET publication_status='RETIRED' WHERE plan_id=plan AND publication_status='PUBLISHED';
  UPDATE public.plan_versions SET publication_status='PUBLISHED',published_at=clock_timestamp() WHERE id=version_id;
  RETURN version_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.subscription_models_available(plan_version uuid, product uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.plan_versions v WHERE v.id=plan_version AND v.product_id=product
      AND v.commercial_kind='SUBSCRIPTION' AND (
        v.model_access_policy='INHERIT_SOURCE'
        OR (EXISTS (SELECT 1 FROM public.plan_version_models r WHERE r.plan_version_id=v.id)
          AND NOT EXISTS (
            SELECT 1 FROM public.plan_version_models r
            LEFT JOIN public.product_models m ON m.id=r.product_model_id
            WHERE r.plan_version_id=v.id AND (
              r.commercial_kind IS DISTINCT FROM 'SUBSCRIPTION' OR r.product_id IS DISTINCT FROM product
              OR m.product_id IS DISTINCT FROM product OR m.status IS DISTINCT FROM 'ACTIVE'
              OR m.protocol IS DISTINCT FROM 'OPENAI_RESPONSES'
            )
          )
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.source_review_profile(
  source_key uuid, profile_key uuid, decision text, reason_code text, actor uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  realm_policy public.source_provider_policies%ROWTYPE;
  checked timestamptz;
  current_evidence text[];
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  IF current_setting('transaction_isolation')<>'read committed'
    THEN RAISE EXCEPTION 'Review requires a current database snapshot' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.source_capability_profiles WHERE source_id=source_key AND id=profile_key AND sealed)
    THEN RAISE EXCEPTION 'Profile unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.source_readiness WHERE source_id=source_key AND current_profile_id=profile_key)
    OR EXISTS (SELECT 1 FROM public.source_profile_reviews WHERE profile_id=profile_key AND verdict='REJECTED')
    THEN RAISE EXCEPTION 'Profile review unavailable' USING ERRCODE='23514'; END IF;
  checked := clock_timestamp();
  IF decision IN ('APPROVED','SCOPE_REVIEWED') THEN
    SELECT p.* INTO realm_policy
    FROM public.source_capability_profiles cp
    JOIN public.source_readiness r ON r.source_id=cp.source_id AND r.credential_revision_id=cp.credential_revision_id
    JOIN public.sources s ON s.id=cp.source_id
    JOIN public.source_identity_bindings b ON b.source_id=cp.source_id AND b.base_url=s.base_url
    JOIN public.source_allowance_units u ON u.id=b.allowance_id AND NOT u.review_required
    JOIN public.source_provider_policies p ON p.provider=b.provider AND p.realm=b.realm
    JOIN public.source_adapter_policies a
      ON (a.provider,a.realm,a.adapter,a.adapter_version,a.base_url)=(b.provider,b.realm,b.adapter,b.adapter_version,b.base_url)
    WHERE cp.id=profile_key AND p.enabled AND a.enabled AND (decision='SCOPE_REVIEWED' OR s.status='ACTIVE');
    IF NOT FOUND THEN RAISE EXCEPTION 'Source review unavailable' USING ERRCODE='23514'; END IF;
    SELECT coalesce(array_agg(e.kind),'{}') INTO current_evidence FROM public.source_profile_evidence e
      WHERE e.profile_id=profile_key AND (decision='APPROVED' OR e.kind IN ('IDENTITY','INDEPENDENCE'))
      AND e.method=(CASE WHEN realm_policy.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
      AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,checked,checked,realm_policy.max_evidence_age_seconds);
    IF NOT (current_evidence @> ARRAY['IDENTITY','INDEPENDENCE'])
      OR (decision='APPROVED' AND NOT (
        current_evidence @> ARRAY['PRODUCT_TIER','AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION']
        AND NOT EXISTS (
          SELECT 1 FROM public.source_profile_plans p JOIN public.plan_versions v ON v.id=p.plan_version_id
          WHERE p.profile_id=profile_key AND NOT (CASE v.model_access_policy
            WHEN 'INHERIT_SOURCE' THEN 'RESPONSES_PROTOCOL' ELSE 'MODEL_MAPPINGS' END = ANY(current_evidence))
        )
      ))
      THEN RAISE EXCEPTION 'Mandatory evidence unavailable' USING ERRCODE='23514'; END IF;
  END IF;
  INSERT INTO public.source_profile_reviews(profile_id,verdict,reason,verified_by,verified_at)
    VALUES(profile_key,decision,reason_code,actor,checked);
  IF decision='REJECTED' AND reason_code='CONFLICT' THEN
    UPDATE public.source_allowance_units SET review_required=true
      WHERE id=(SELECT allowance_id FROM public.source_capability_profiles WHERE id=profile_key);
  END IF;
  RETURN profile_key;
END $$;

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
    IF (CASE WHEN version.model_access_policy='INHERIT_SOURCE' THEN
      ((requirements ? 'usageAllowanceRef') AND profile.usage_allowance_ref IS DISTINCT FROM requirements->>'usageAllowanceRef')
      OR ((requirements ? 'resetPolicyRef') AND profile.reset_policy_ref IS DISTINCT FROM requirements->>'resetPolicyRef')
      ELSE (profile.usage_allowance_ref,profile.reset_policy_ref)
        IS DISTINCT FROM (requirements->>'usageAllowanceRef',requirements->>'resetPolicyRef') END)
      THEN capability_reasons := array_append(capability_reasons,'ALLOWANCE_RESET_MISMATCH'); END IF;
    IF version.model_access_policy='EXPLICIT_MODEL_RIGHTS' THEN
      IF NOT EXISTS (SELECT 1 FROM public.plan_version_models WHERE plan_version_id=version_key)
        OR EXISTS (SELECT 1 FROM public.plan_version_models r WHERE r.plan_version_id=version_key
          AND NOT EXISTS (SELECT 1 FROM public.source_profile_models m
            WHERE m.profile_id=profile.id AND m.product_model_id=r.product_model_id))
        THEN capability_reasons := array_append(capability_reasons,'MODEL_MAPPING_MISSING'); END IF;
      IF EXISTS (SELECT 1 FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
        WHERE r.plan_version_id=version_key AND m.protocol IS DISTINCT FROM 'OPENAI_RESPONSES')
        THEN capability_reasons := array_append(capability_reasons,'UNSUPPORTED_PROTOCOL'); END IF;
    END IF;
  END IF;
  IF NOT (fresh_kinds @> ARRAY['PRODUCT_TIER','AGENT_CAPABILITY','ALLOWANCE_RESET',
    CASE version.model_access_policy WHEN 'INHERIT_SOURCE' THEN 'RESPONSES_PROTOCOL' ELSE 'MODEL_MAPPINGS' END])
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

CREATE OR REPLACE FUNCTION public.subscription_execution_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF EXISTS (SELECT 1 FROM public.plan_versions v WHERE v.id=NEW.plan_version_id AND (
      (v.model_access_policy='EXPLICIT_MODEL_RIGHTS' AND NEW.model_id IS NOT NULL)
      OR (v.model_access_policy='INHERIT_SOURCE' AND NEW.model_id IS NULL
        AND NEW.profile_id IS NOT NULL AND NEW.upstream_model=NEW.public_model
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
DROP TRIGGER subscription_execution_guard ON public.subscription_executions;
CREATE TRIGGER subscription_execution_guard BEFORE INSERT OR UPDATE OR DELETE ON public.subscription_executions
FOR EACH ROW EXECUTE FUNCTION public.subscription_execution_guard();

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
    WHEN m.protocol<>'OPENAI_RESPONSES' THEN 'unsupported_protocol'
    WHEN s.expires_at<=clock_timestamp() THEN 'source_expired'
    WHEN s.id IS NULL OR s.status<>'ACTIVE' THEN 'source_unavailable'
    WHEN r.credential_revision_id IS DISTINCT FROM receipt.credential_revision_id THEN 'source_revision_changed'
    ELSE 'source_unavailable' END INTO rejection
  FROM public.api_keys k
  LEFT JOIN public.entitlements e ON (e.id,e.client_id)=(k.preferred_entitlement_id,k.client_id)
  LEFT JOIN public.plan_versions v ON v.id=e.plan_version_id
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

CREATE OR REPLACE FUNCTION public.subscription_models_scoped(who uuid,key_identity uuid,approved text[],scope text) RETURNS SETOF text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE eligible jsonb;
  listed_at timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF NOT public.subscription_execution_lock_identity(who,key_identity) THEN RETURN; END IF;
  -- NULL distinguishes unavailable discovery from an empty authorized list.
  -- Key reissue only needs a row to establish allocation eligibility.
  IF EXISTS (
    SELECT 1 FROM public.commerce_fulfillments f
    JOIN public.api_keys k ON k.id=key_identity AND k.client_id=f.customer_id
    JOIN public.plan_versions v ON v.id=f.plan_version_id
    CROSS JOIN LATERAL public.subscription_execution_candidate_scoped(who,key_identity,f.id,NULL,approved,scope) candidate
    WHERE f.customer_id=who AND v.model_access_policy='INHERIT_SOURCE'
      AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND candidate.valid_until>clock_timestamp()
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (SELECT 1 FROM public.entitlements preferred
        WHERE (preferred.id,preferred.client_id)=(k.preferred_entitlement_id,who)))
  ) THEN
    RETURN NEXT NULL::text;
    RETURN;
  END IF;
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

-- Grant only the new read column in existing restricted Admin deployments.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT SELECT(model_access_policy) ON public.plan_versions TO source_admin;
  END IF;
END $$;
