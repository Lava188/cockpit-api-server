-- Task C. A single order row carries the claim, its generation and exposure fence.
CREATE TABLE public.checkout_policies (
  revision integer PRIMARY KEY CHECK (revision>0),
  hold_seconds integer NOT NULL CHECK (hold_seconds BETWEEN 1 AND 3600),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by name NOT NULL DEFAULT session_user,
  UNIQUE (revision,hold_seconds)
);
INSERT INTO public.checkout_policies(revision,hold_seconds) VALUES(1,600);
CREATE TRIGGER checkout_policy_lock BEFORE INSERT OR UPDATE OR DELETE ON public.checkout_policies
FOR EACH STATEMENT EXECUTE FUNCTION public.source_readiness_lock();
CREATE TRIGGER checkout_policy_immutable BEFORE UPDATE OR DELETE ON public.checkout_policies
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE UNIQUE INDEX commerce_version_identity ON public.plan_versions(id,plan_id,product_id,service_tier_id,duration_seconds);
CREATE UNIQUE INDEX commerce_profile_identity ON public.source_capability_profiles(source_id,id,allowance_id,credential_revision_id,product_id);

CREATE TABLE public.commerce_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.clients,
  operation_key text NOT NULL CHECK (operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  plan_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  product_id uuid NOT NULL,
  tier_id uuid NOT NULL,
  duration_seconds integer NOT NULL,
  price_amount bigint NOT NULL CHECK (price_amount>=0),
  currency text NOT NULL,
  policy_revision integer NOT NULL,
  hold_seconds integer NOT NULL,
  safety_margin_seconds integer NOT NULL CHECK (safety_margin_seconds>=0),
  source_id uuid NOT NULL,
  allowance_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  credential_revision_id uuid NOT NULL,
  claim_generation uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL,
  payment_deadline timestamptz NOT NULL,
  synthetic boolean NOT NULL CHECK (synthetic),
  status text NOT NULL DEFAULT 'PENDING_PAYMENT' CHECK (status IN ('PENDING_PAYMENT','PAYMENT_RECONCILIATION','EXPIRED','CANCELLED')),
  claim_state text GENERATED ALWAYS AS (CASE status WHEN 'PENDING_PAYMENT' THEN 'RESERVED'
    WHEN 'PAYMENT_RECONCILIATION' THEN 'QUARANTINED' ELSE 'RELEASED' END) STORED,
  exposure text NOT NULL DEFAULT 'NEVER' CHECK (exposure IN ('NEVER','POSSIBLE','SYNTHETIC_UNPAID')),
  attempt_id uuid UNIQUE,
  payment_closed_at timestamptz,
  reason text CHECK (reason IN ('EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED','EXPIRY_EXPOSED','CANCEL_EXPOSED','SYNTHETIC_NONPAYMENT')),
  UNIQUE(customer_id,operation_key),
  UNIQUE(id,claim_generation),
  FOREIGN KEY (policy_revision,hold_seconds) REFERENCES public.checkout_policies(revision,hold_seconds),
  FOREIGN KEY (plan_version_id,plan_id,product_id,tier_id,duration_seconds)
    REFERENCES public.plan_versions(id,plan_id,product_id,service_tier_id,duration_seconds),
  FOREIGN KEY (source_id,profile_id,allowance_id,credential_revision_id,product_id)
    REFERENCES public.source_capability_profiles(source_id,id,allowance_id,credential_revision_id,product_id),
  CHECK (isfinite(created_at) AND payment_deadline=created_at+make_interval(secs=>hold_seconds)),
  CHECK ((status='PENDING_PAYMENT')=(payment_closed_at IS NULL)),
  CHECK (payment_closed_at IS NULL OR payment_closed_at>=created_at),
  CHECK ((status='PENDING_PAYMENT')=(reason IS NULL)),
  CHECK ((exposure='NEVER')=(attempt_id IS NULL)),
  CHECK (status<>'PAYMENT_RECONCILIATION' OR exposure='POSSIBLE'),
  CHECK (status NOT IN ('EXPIRED','CANCELLED') OR exposure<>'POSSIBLE'),
  CHECK (exposure<>'SYNTHETIC_UNPAID' OR status IN ('EXPIRED','CANCELLED'))
);

CREATE UNIQUE INDEX commerce_blocking_allowance ON public.commerce_orders(allowance_id)
  WHERE claim_state IN ('RESERVED','QUARANTINED');
CREATE INDEX commerce_due_orders ON public.commerce_orders(payment_deadline,id) WHERE status='PENDING_PAYMENT';
CREATE INDEX commerce_order_pages ON public.commerce_orders(created_at DESC,id DESC);

CREATE TABLE public.commerce_order_events (
  order_id uuid NOT NULL,
  claim_generation uuid NOT NULL,
  event text NOT NULL CHECK (event IN ('RESERVED','EXPOSURE_AUTHORIZED','PAYMENT_RECONCILIATION','EXPIRED','CANCELLED')),
  reason text NOT NULL CHECK (reason IN ('SYNTHETIC_CHECKOUT','SYNTHETIC_EXPOSURE','EXPIRED_UNEXPOSED',
    'CANCELLED_UNEXPOSED','EXPIRY_EXPOSED','CANCEL_EXPOSED','SYNTHETIC_NONPAYMENT')),
  actor name NOT NULL DEFAULT session_user,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY(order_id,claim_generation,event),
  FOREIGN KEY(order_id,claim_generation) REFERENCES public.commerce_orders(id,claim_generation)
);

CREATE FUNCTION public.commerce_order_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-ARRAY['status','claim_state','exposure','attempt_id','payment_closed_at','reason']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['status','claim_state','exposure','attempt_id','payment_closed_at','reason'])
    OR OLD.status IN ('EXPIRED','CANCELLED')
    OR (OLD.attempt_id IS NOT NULL AND NEW.attempt_id IS DISTINCT FROM OLD.attempt_id)
    OR (OLD.payment_closed_at IS NOT NULL AND NEW.payment_closed_at IS DISTINCT FROM OLD.payment_closed_at)
    OR NOT (
      (OLD.status='PENDING_PAYMENT' AND OLD.exposure='NEVER' AND NEW.status='PENDING_PAYMENT' AND NEW.exposure='POSSIBLE')
      OR (OLD.status='PENDING_PAYMENT' AND OLD.exposure=NEW.exposure AND NEW.status<>'PENDING_PAYMENT')
      OR (OLD.status='PAYMENT_RECONCILIATION' AND NEW.status IN ('EXPIRED','CANCELLED') AND NEW.exposure='SYNTHETIC_UNPAID')
    )
    THEN RAISE EXCEPTION 'Invalid Order transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commerce_order_guard BEFORE UPDATE OR DELETE ON public.commerce_orders
FOR EACH ROW EXECUTE FUNCTION public.commerce_order_guard();
CREATE TRIGGER commerce_event_immutable BEFORE UPDATE OR DELETE ON public.commerce_order_events
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.commerce_lock() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  IF current_setting('transaction_isolation')<>'read committed'
    THEN RAISE EXCEPTION 'Inventory requires a current database snapshot' USING ERRCODE='22023'; END IF;
END $$;

CREATE FUNCTION public.commerce_check_endpoints(approved_endpoints text[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF approved_endpoints IS NOT NULL AND (cardinality(approved_endpoints)>1000 OR EXISTS
    (SELECT 1 FROM unnest(approved_endpoints) item WHERE item IS NULL OR length(item)>2048)) THEN
    RAISE EXCEPTION 'Endpoint policy exceeds bounds' USING ERRCODE='22023';
  END IF;
END $$;

CREATE FUNCTION public.commerce_lock_catalog(version_key uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE version public.plan_versions%ROWTYPE;
BEGIN
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan Version unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM id FROM public.plans WHERE id=version.plan_id FOR SHARE;
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key FOR SHARE;
  PERFORM id FROM public.products WHERE id=version.product_id FOR SHARE;
  PERFORM c.id FROM public.products p JOIN public.categories c ON c.id=p.category_id WHERE p.id=version.product_id FOR SHARE OF c;
  PERFORM id FROM public.service_tiers WHERE id=version.service_tier_id FOR SHARE;
  PERFORM m.id FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
    WHERE r.plan_version_id=version_key ORDER BY m.id FOR SHARE OF m;
END $$;

CREATE FUNCTION public.commerce_catalog_available(version_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.plan_versions v JOIN public.plans p ON p.id=v.plan_id
    JOIN public.products product ON product.id=p.product_id
    JOIN public.categories category ON category.id=product.category_id
    JOIN public.service_tiers tier ON tier.id=p.service_tier_id
    WHERE v.id=version_key AND p.commercial_kind='SUBSCRIPTION' AND p.status='ACTIVE'
      AND product.status='ACTIVE' AND category.status='ACTIVE' AND tier.status='ACTIVE'
      AND v.publication_status='PUBLISHED' AND public.subscription_models_available(v.id,p.product_id));
$$;

-- Private evaluator: only protected code can provide evaluation time and policy.
CREATE FUNCTION public.commerce_compatibility_at(source_key uuid, version_key uuid, approved_endpoints text[],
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

CREATE OR REPLACE FUNCTION public.source_compatibility(source_key uuid, version_key uuid, approved_endpoints text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE duration integer;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved_endpoints);
  PERFORM public.commerce_lock_catalog(version_key);
  PERFORM id FROM public.sources WHERE id=source_key FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT hold_seconds INTO STRICT duration FROM public.checkout_policies ORDER BY revision DESC LIMIT 1;
  RETURN public.commerce_compatibility_at(source_key,version_key,approved_endpoints,clock_timestamp(),duration);
END $$;

-- The quote and allocator use the same source set, snapshot time and ordering.
CREATE FUNCTION public.commerce_quote(plan_key uuid, requested_version uuid, approved_endpoints text[], fixture_only boolean)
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
        WHERE o.allowance_id=b.allowance_id AND o.claim_state IN ('RESERVED','QUARANTINED'))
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

CREATE FUNCTION public.commerce_public_stock(plan_key uuid, approved_endpoints text[])
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_quote(plan_key,NULL,approved_endpoints,false)-'candidate';
$$;

CREATE FUNCTION public.commerce_fixture_stock(plan_key uuid, approved_endpoints text[])
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_quote(plan_key,NULL,approved_endpoints,true)-'candidate';
$$;

CREATE FUNCTION public.commerce_order_summary(o public.commerce_orders) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('orderId',o.id,'customerId',o.customer_id,'planId',o.plan_id,'planVersionId',o.plan_version_id,
    'productId',o.product_id,'tierId',o.tier_id,'priceAmount',o.price_amount::text,'currency',o.currency,
    'durationSeconds',o.duration_seconds,'checkoutPolicyRevision',o.policy_revision,'holdSeconds',o.hold_seconds,
    'safetyMarginSeconds',o.safety_margin_seconds,'createdAt',o.created_at,'paymentDeadline',o.payment_deadline,
    'sourceId',o.source_id,'allowanceId',o.allowance_id,'profileId',o.profile_id,'claimGeneration',o.claim_generation,
    'status',o.status,'claimState',o.claim_state,'paymentExposure',o.exposure,'paymentClosedAt',o.payment_closed_at,
    'reason',o.reason,'syntheticOnly',o.synthetic,'reviewRequired',o.claim_state='QUARANTINED' OR
      (o.claim_state='RESERVED' AND NOT EXISTS (
        SELECT 1 FROM public.sources s JOIN public.source_readiness r ON r.source_id=s.id
        JOIN public.source_allowance_units u ON u.id=o.allowance_id
        WHERE s.id=o.source_id AND s.status='ACTIVE' AND NOT u.review_required AND r.current_profile_id=o.profile_id
          AND r.credential_revision_id=o.credential_revision_id)));
$$;

CREATE FUNCTION public.commerce_orders_read(order_key uuid, page_limit integer, page_offset integer, blocking_only boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000 AND blocking_only IS NOT NULL) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  IF order_key IS NOT NULL THEN
    SELECT public.commerce_order_summary(o) INTO result FROM public.commerce_orders o WHERE id=order_key;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order unavailable' USING ERRCODE='P0002'; END IF;
    RETURN result;
  END IF;
  SELECT coalesce(jsonb_agg(public.commerce_order_summary(q) ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb) INTO result
  FROM (SELECT * FROM public.commerce_orders WHERE NOT blocking_only OR claim_state IN ('RESERVED','QUARANTINED')
    ORDER BY created_at DESC,id DESC LIMIT page_limit OFFSET page_offset) q;
  RETURN jsonb_build_object('data',result,'limit',page_limit,'offset',page_offset);
END $$;

-- Only a dedicated local fixture principal may receive EXECUTE on fixture
-- operations. Neither deployed application role receives that authority.
CREATE FUNCTION public.commerce_checkout_fixture(customer_key uuid, version_key uuid, operation text, approved_endpoints text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
    IF o.plan_version_id<>version_key THEN RAISE EXCEPTION 'Checkout replay conflict' USING ERRCODE='23505'; END IF;
    RETURN public.commerce_order_summary(o)||jsonb_build_object('outcome','REPLAY');
  END IF;
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan Version unavailable' USING ERRCODE='P0002'; END IF;
  quote := public.commerce_quote(version.plan_id,version_key,approved_endpoints,true);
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
    checked,checked+make_interval(secs=>(quote->>'holdSeconds')::integer),true)
  RETURNING * INTO o;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(o.id,o.claim_generation,'RESERVED','SYNTHETIC_CHECKOUT',checked);
  RETURN public.commerce_order_summary(o)||jsonb_build_object('outcome','RESERVED');
END $$;

CREATE FUNCTION public.commerce_close_reservation(o public.commerce_orders, cancelled boolean, checked timestamptz)
RETURNS public.commerce_orders LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  target text;
  cause text;
BEGIN
  IF o.status<>'PENDING_PAYMENT' THEN RETURN o; END IF;
  IF o.exposure='POSSIBLE' THEN
    target := 'PAYMENT_RECONCILIATION';
    cause := CASE WHEN cancelled THEN 'CANCEL_EXPOSED' ELSE 'EXPIRY_EXPOSED' END;
  ELSE
    target := CASE WHEN cancelled THEN 'CANCELLED' ELSE 'EXPIRED' END;
    cause := CASE WHEN cancelled THEN 'CANCELLED_UNEXPOSED' ELSE 'EXPIRED_UNEXPOSED' END;
  END IF;
  UPDATE public.commerce_orders SET status=target,reason=cause,payment_closed_at=checked
    WHERE id=o.id AND claim_generation=o.claim_generation RETURNING * INTO o;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(o.id,o.claim_generation,target,cause,checked);
  RETURN o;
END $$;

CREATE FUNCTION public.commerce_expire_fixture(batch_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  processed integer := 0;
  checked timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  IF (batch_limit BETWEEN 1 AND 100) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid batch size' USING ERRCODE='22023'; END IF;
  FOR o IN SELECT * FROM public.commerce_orders WHERE synthetic AND status='PENDING_PAYMENT'
    AND payment_deadline<=clock_timestamp() ORDER BY payment_deadline,id LIMIT batch_limit FOR UPDATE
  LOOP
    checked := clock_timestamp();
    IF o.payment_deadline<=checked THEN
      PERFORM public.commerce_close_reservation(o,false,checked);
      processed := processed+1;
    END IF;
  END LOOP;
  RETURN processed;
END $$;

CREATE FUNCTION public.commerce_cancel_fixture(customer_key uuid, order_key uuid, generation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.commerce_orders%ROWTYPE;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO o FROM public.commerce_orders WHERE id=order_key AND claim_generation=generation AND customer_id=customer_key
    AND synthetic FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='P0002'; END IF;
  o := public.commerce_close_reservation(o,true,clock_timestamp());
  RETURN public.commerce_order_summary(o);
END $$;

CREATE FUNCTION public.commerce_expose_fixture(customer_key uuid, order_key uuid, generation uuid, attempt uuid, approved_endpoints text[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
    AND synthetic;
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
  IF ((result->>'preliminaryCandidate')::boolean AND (result->>'syntheticOnly')::boolean
    AND (result->>'profileId')::uuid=o.profile_id) IS DISTINCT FROM true THEN RETURN false; END IF;
  IF o.exposure='POSSIBLE' THEN RETURN o.attempt_id=attempt; END IF;
  UPDATE public.commerce_orders SET exposure='POSSIBLE',attempt_id=attempt WHERE id=o.id AND claim_generation=generation;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(o.id,generation,'EXPOSURE_AUTHORIZED','SYNTHETIC_EXPOSURE',checked);
  RETURN true;
END $$;

CREATE FUNCTION public.commerce_reconcile_fixture(order_key uuid, generation uuid, attempt uuid)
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
  IF o.exposure='SYNTHETIC_UNPAID' THEN RETURN public.commerce_order_summary(o); END IF;
  target := CASE WHEN o.reason='CANCEL_EXPOSED' THEN 'CANCELLED' ELSE 'EXPIRED' END;
  checked := clock_timestamp();
  UPDATE public.commerce_orders SET status=target,reason='SYNTHETIC_NONPAYMENT',exposure='SYNTHETIC_UNPAID'
    WHERE id=order_key AND claim_generation=generation RETURNING * INTO o;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(o.id,generation,target,'SYNTHETIC_NONPAYMENT',checked);
  RETURN public.commerce_order_summary(o);
END $$;

REVOKE ALL ON TABLE public.checkout_policies, public.commerce_orders, public.commerce_order_events FROM PUBLIC;
REVOKE ALL ON FUNCTION
  public.commerce_order_guard(),
  public.commerce_lock(),
  public.commerce_check_endpoints(text[]),
  public.commerce_lock_catalog(uuid),
  public.commerce_catalog_available(uuid),
  public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer),
  public.commerce_quote(uuid,uuid,text[],boolean),
  public.commerce_public_stock(uuid,text[]),
  public.commerce_fixture_stock(uuid,text[]),
  public.commerce_order_summary(public.commerce_orders),
  public.commerce_orders_read(uuid,integer,integer,boolean),
  public.commerce_checkout_fixture(uuid,uuid,text,text[]),
  public.commerce_close_reservation(public.commerce_orders,boolean,timestamptz),
  public.commerce_expire_fixture(integer),
  public.commerce_cancel_fixture(uuid,uuid,uuid),
  public.commerce_expose_fixture(uuid,uuid,uuid,uuid,text[]),
  public.commerce_reconcile_fixture(uuid,uuid,uuid)
FROM PUBLIC;

DO $roles$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['gateway_runtime','source_admin'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target) THEN CONTINUE; END IF;
    EXECUTE format('REVOKE ALL ON TABLE public.checkout_policies, public.commerce_orders, public.commerce_order_events FROM %I',target);
    EXECUTE format('REVOKE ALL ON FUNCTION
  public.commerce_order_guard(),
  public.commerce_lock(),
  public.commerce_check_endpoints(text[]),
  public.commerce_lock_catalog(uuid),
  public.commerce_catalog_available(uuid),
  public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer),
  public.commerce_quote(uuid,uuid,text[],boolean),
  public.commerce_public_stock(uuid,text[]),
  public.commerce_fixture_stock(uuid,text[]),
  public.commerce_order_summary(public.commerce_orders),
  public.commerce_orders_read(uuid,integer,integer,boolean),
  public.commerce_checkout_fixture(uuid,uuid,text,text[]),
  public.commerce_close_reservation(public.commerce_orders,boolean,timestamptz),
  public.commerce_expire_fixture(integer),
  public.commerce_cancel_fixture(uuid,uuid,uuid),
  public.commerce_expose_fixture(uuid,uuid,uuid,uuid,text[]),
  public.commerce_reconcile_fixture(uuid,uuid,uuid) FROM %I',target);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_public_stock(uuid,text[]),
      public.commerce_orders_read(uuid,integer,integer,boolean) TO source_admin;
  END IF;
END $roles$;
