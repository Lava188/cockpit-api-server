-- Share the inventory predicate across checkout, complimentary preflight and exact allocation.
CREATE FUNCTION public.commerce_inventory_candidates(version_key uuid, approved text[], checked timestamptz,
    hold integer, fixture_only boolean, source_key uuid, search text)
RETURNS TABLE(source_id uuid, name text, allowance_id uuid, revision uuid, verdict jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH evaluated AS MATERIALIZED (
    SELECT s.id,s.name,b.allowance_id,r.credential_revision_id,
      public.commerce_compatibility_at(s.id,pv.id,approved,checked,hold) AS result
    FROM public.plan_versions pv
    JOIN public.source_capability_profiles cp ON cp.product_id=pv.product_id
    JOIN public.source_readiness r ON r.current_profile_id=cp.id
    JOIN public.sources s ON s.id=r.source_id
    JOIN public.source_identity_bindings b ON b.source_id=s.id
    WHERE pv.id=version_key AND s.status='ACTIVE' AND (source_key IS NULL OR s.id=source_key)
      AND (search IS NULL OR strpos(lower(s.name),lower(search))>0)
      AND NOT EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=b.allowance_id
        AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
  )
  SELECT id,name,allowance_id,credential_revision_id,result FROM evaluated
  WHERE CASE WHEN fixture_only THEN (result->>'preliminaryCandidate')::boolean AND (result->>'syntheticOnly')::boolean
    ELSE (result->>'preliminaryPublicInventoryEligible')::boolean END;
$$;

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
    WITH ranked AS (
      SELECT verdict AS result,revision AS credential_revision_id,allowance_id,
        CASE WHEN verdict->>'sourceType'='MANUAL' THEN 0 ELSE 1 END AS origin_order,
        (verdict->>'validityOrder')::numeric AS valid_until,
        (verdict->>'inventoryPriority')::integer AS priority,source_id
      FROM public.commerce_inventory_candidates(version_key,approved_endpoints,checked,policy.hold_seconds,fixture_only,NULL,NULL)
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

-- Keep the grant writer's exact lookup on the same candidate predicate and locks as the automatic quote.
CREATE OR REPLACE FUNCTION public.commerce_complimentary_sources(version_key uuid, approved text[],
    checked timestamptz, hold integer, source_key uuid, search text)
RETURNS TABLE(source_id uuid, name text, revision uuid, verdict jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT source_id,name,revision,verdict
  FROM public.commerce_inventory_candidates(version_key,approved,checked,hold,false,source_key,search)
  ORDER BY (verdict->>'sourceType'='MANUAL') DESC,name,source_id LIMIT 30;
$$;

CREATE FUNCTION public.commerce_complimentary_preflight(customer_key uuid, version_key uuid,
    approved text[], search text, page_limit integer, page_offset integer, selected_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  plan_key uuid;
  quote jsonb;
  checked timestamptz;
  hold integer;
  options jsonb:='[]';
  selected jsonb;
  has_more boolean:=false;
  block_reason text;
BEGIN
  IF (page_limit BETWEEN 0 AND 100 AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid inventory page' USING ERRCODE='22023'; END IF;
  SELECT plan_id INTO STRICT plan_key FROM public.plan_versions WHERE id=version_key;
  quote:=public.commerce_quote(plan_key,version_key,approved,false);
  block_reason:=CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.clients WHERE id=customer_key AND active) THEN 'CUSTOMER_DISABLED'
    WHEN (quote->>'planVersionId')::uuid IS DISTINCT FROM version_key OR NOT public.commerce_catalog_available(version_key)
      THEN 'PACKAGE_UNAVAILABLE'
    WHEN quote->>'candidate' IS NULL THEN 'NO_ELIGIBLE_SOURCE' END;
  IF block_reason IS NULL THEN
    checked:=(quote->>'evaluatedAt')::timestamptz;
    hold:=(quote->>'holdSeconds')::integer;

    IF page_limit>0 THEN
    WITH page AS (
      SELECT source_id,name,verdict,(verdict->>'sourceType'='MANUAL') AS manual_origin
      FROM public.commerce_inventory_candidates(version_key,approved,checked,hold,false,NULL,search)
      ORDER BY manual_origin DESC,name,source_id LIMIT page_limit+1 OFFSET page_offset
    ), numbered AS (
      SELECT *,row_number() OVER (ORDER BY manual_origin DESC,name,source_id) AS position FROM page
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',source_id,'name',name,'origin',verdict->>'sourceType',
        'verifiedValidUntil',verdict->>'verifiedValidUntil') ORDER BY position)
        FILTER (WHERE position<=page_limit),'[]'),count(*)>page_limit
      INTO options,has_more FROM numbered;
    END IF;

    IF selected_key IS NOT NULL THEN
      SELECT jsonb_build_object('id',source_id,'name',name,'origin',verdict->>'sourceType',
        'verifiedValidUntil',verdict->>'verifiedValidUntil')
      INTO selected
      FROM public.commerce_inventory_candidates(version_key,approved,checked,hold,false,selected_key,NULL);
    END IF;
  END IF;
  RETURN jsonb_build_object('blockReason',block_reason,'sources',options,'hasMore',has_more,'selectedSource',selected,
    'automaticSourceName',(SELECT name FROM public.sources WHERE id=(quote->'candidate'->>'sourceId')::uuid));
END $$;

REVOKE ALL ON FUNCTION public.commerce_inventory_candidates(uuid,text[],timestamptz,integer,boolean,uuid,text),
  public.commerce_complimentary_preflight(uuid,uuid,text[],text,integer,integer,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_complimentary_preflight(uuid,uuid,text[],text,integer,integer,uuid) TO source_admin;
  END IF;
END $$;
