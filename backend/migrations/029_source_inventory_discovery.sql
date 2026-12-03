CREATE TABLE public.source_intake (
  source_id uuid PRIMARY KEY REFERENCES public.sources(id),
  product_id uuid REFERENCES public.products(id),
  tier_id uuid REFERENCES public.service_tiers(id),
  supplier_reference text CHECK (length(supplier_reference) BETWEEN 1 AND 160),
  CHECK (tier_id IS NULL OR product_id IS NOT NULL)
);

CREATE TABLE public.source_model_observations (
  source_id uuid PRIMARY KEY,
  revision uuid NOT NULL,
  attempt uuid NOT NULL,
  started_at timestamptz NOT NULL,
  observed_at timestamptz,
  outcome text CHECK (outcome IN ('SUCCESS','UPSTREAM_REJECTED','INVALID_MODEL_LIST','TRANSPORT_UNAVAILABLE')),
  success_at timestamptz,
  models text[] CHECK (cardinality(models)<=500),
  FOREIGN KEY (source_id,revision) REFERENCES public.source_credential_revisions(source_id,id),
  CHECK ((success_at IS NULL)=(models IS NULL)),
  CHECK ((observed_at IS NULL)=(outcome IS NULL))
);

CREATE FUNCTION public.source_record_intake(source_key uuid, product_key uuid, tier_key uuid, supplier text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (product_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.products p
      JOIN public.categories c ON c.id=p.category_id WHERE p.id=product_key AND p.status='ACTIVE' AND c.status='ACTIVE'))
    OR (tier_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.service_tiers t
      WHERE t.id=tier_key AND t.product_id=product_key AND t.status='ACTIVE'))
    OR (supplier IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.sources s
      WHERE s.id=source_key AND s.source_type='EXTERNAL_PURCHASED'))
  THEN RAISE EXCEPTION 'Invalid Source intake metadata' USING ERRCODE='22023'; END IF;
  INSERT INTO public.source_intake VALUES (source_key,product_key,tier_key,supplier);
END $$;

CREATE FUNCTION public.source_inventory_facts(source_key uuid, include_models boolean,
  approved text[] DEFAULT NULL, evaluated_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('productId',product.id,'productName',product.name,'tierId',tier.id,'tierName',tier.name,
    'supplierReference',i.supplier_reference,'profileId',r.current_profile_id,'allowanceId',b.allowance_id,
    'reviewRequired',coalesce(u.review_required,false),'claim',claim.data,
    'internalOnly',public.source_internal_real_resource(s.id),
    'publicEligible',CASE WHEN evaluated_at IS NOT NULL THEN s.status='ACTIVE' AND claim.data IS NULL AND EXISTS (
      SELECT 1 FROM public.source_profile_plans attestation
      JOIN public.plan_versions v ON v.id=attestation.plan_version_id AND v.publication_status='PUBLISHED'
      CROSS JOIN LATERAL (SELECT hold_seconds FROM public.checkout_policies ORDER BY revision DESC LIMIT 1) policy
      WHERE attestation.profile_id=r.current_profile_id AND (public.commerce_compatibility_at(s.id,v.id,approved,
        evaluated_at,policy.hold_seconds)->>'preliminaryPublicInventoryEligible')::boolean
    ) END,
    'discovery',jsonb_build_object('status',CASE
      WHEN d.source_id IS NULL THEN 'NEVER_DISCOVERED'
      WHEN d.revision<>r.credential_revision_id THEN 'INVALIDATED'
      WHEN d.outcome IS NULL AND d.started_at>statement_timestamp()-interval '15 seconds' THEN 'FETCHING'
      WHEN d.outcome IS NULL THEN 'INTERRUPTED'
      WHEN d.outcome<>'SUCCESS' THEN d.outcome
      WHEN d.success_at<=statement_timestamp()-interval '24 hours' THEN 'STALE'
      ELSE 'SUCCESS' END,
      'observedAt',d.observed_at,'successAt',d.success_at,'modelCount',cardinality(d.models),
      'models',CASE WHEN include_models THEN to_jsonb(d.models) END,
      'provenance',CASE WHEN d.source_id IS NOT NULL THEN 'UPSTREAM_MODELS_ENDPOINT' END))
  FROM public.sources s
  LEFT JOIN public.source_intake i ON i.source_id=s.id
  LEFT JOIN public.source_readiness r ON r.source_id=s.id
  LEFT JOIN public.source_capability_profiles p ON p.id=r.current_profile_id
  LEFT JOIN public.products product ON product.id=coalesce(p.product_id,i.product_id)
  LEFT JOIN public.service_tiers tier ON tier.id=i.tier_id AND tier.product_id=product.id
  LEFT JOIN public.source_identity_bindings b ON b.source_id=s.id
  LEFT JOIN public.source_allowance_units u ON u.id=b.allowance_id
  LEFT JOIN public.source_model_observations d ON d.source_id=s.id
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('state',o.claim_state,'sourceId',o.source_id,'entitlementId',f.entitlement_id,
      'expiresAt',e.expires_at,'revokedAt',e.revoked_at) AS data
    FROM public.commerce_orders o
    LEFT JOIN public.commerce_fulfillments f ON f.order_id=o.id
    LEFT JOIN public.entitlements e ON e.id=f.entitlement_id
    WHERE o.allowance_id=b.allowance_id AND o.claim_state IN ('ALLOCATED','RESERVED','QUARANTINED')
    ORDER BY o.created_at DESC,o.id DESC LIMIT 1
  ) claim ON true
  WHERE s.id=source_key;
$$;

CREATE FUNCTION public.source_begin_model_observation(source_key uuid, attempt_key uuid, session_key uuid, approved text[])
RETURNS TABLE(id uuid,base_url text,credential bytea,nonce bytea,auth_tag bytea,key_version text,revision uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE src public.sources%ROWTYPE;
  current_revision uuid;
  claimed_at timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF NOT EXISTS (SELECT 1 FROM public.admin_sessions a JOIN public.admin_users u ON u.id=a.admin_id
    WHERE a.id=session_key AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp() AND u.active AND u.role='ADMIN')
  THEN RAISE EXCEPTION 'Admin session unavailable' USING ERRCODE='22023'; END IF;
  SELECT * INTO src FROM public.sources s WHERE s.id=source_key FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  IF src.status<>'ACTIVE' OR public.source_internal_real_resource(source_key)
    OR (src.base_url=ANY(approved)) IS DISTINCT FROM true OR EXISTS (
    SELECT 1 FROM public.source_identity_bindings b
    WHERE b.source_id=source_key AND NOT EXISTS (
      SELECT 1 FROM public.source_adapter_policies a JOIN public.source_provider_policies p USING (provider,realm)
      WHERE (a.provider,a.realm,a.adapter,a.adapter_version,a.base_url)=(b.provider,b.realm,b.adapter,b.adapter_version,src.base_url)
        AND a.enabled AND p.enabled))
  THEN RAISE EXCEPTION 'Source unavailable for discovery' USING ERRCODE='23514'; END IF;
  SELECT r.credential_revision_id INTO STRICT current_revision FROM public.source_readiness r WHERE r.source_id=source_key FOR SHARE;
  claimed_at:=clock_timestamp();
  INSERT INTO public.source_model_observations AS d (source_id,revision,attempt,started_at)
  VALUES (source_key,current_revision,attempt_key,claimed_at)
  ON CONFLICT (source_id) DO UPDATE SET revision=excluded.revision,attempt=excluded.attempt,started_at=excluded.started_at,
    observed_at=NULL,outcome=NULL,success_at=CASE WHEN d.revision=excluded.revision THEN d.success_at END,
    models=CASE WHEN d.revision=excluded.revision THEN d.models END
  WHERE d.revision<>excluded.revision OR d.started_at<=excluded.started_at-interval '15 seconds';
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT src.id,src.base_url,src.credential,src.nonce,src.auth_tag,src.key_version,current_revision;
END $$;

CREATE FUNCTION public.source_finish_model_observation(source_key uuid, revision_key uuid, attempt_key uuid, result text, identifiers text[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE checked timestamptz;
BEGIN
  IF (result IN ('SUCCESS','UPSTREAM_REJECTED','INVALID_MODEL_LIST','TRANSPORT_UNAVAILABLE')
      AND (result='SUCCESS')=(identifiers IS NOT NULL)
      AND (identifiers IS NULL OR (cardinality(identifiers)<=500 AND
        cardinality(identifiers)=(SELECT count(DISTINCT m COLLATE "C") FROM unnest(identifiers) m)
        AND NOT EXISTS (SELECT 1 FROM unnest(identifiers) m WHERE m COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$')))) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid discovery result' USING ERRCODE='22023'; END IF;
  PERFORM public.commerce_lock();
  IF public.source_internal_real_resource(source_key) THEN RETURN false; END IF;
  PERFORM 1 FROM public.sources WHERE id=source_key AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.source_readiness WHERE source_id=source_key AND credential_revision_id=revision_key FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  checked:=clock_timestamp();
  UPDATE public.source_model_observations SET observed_at=checked,outcome=result,
    success_at=CASE WHEN result='SUCCESS' THEN checked ELSE success_at END,
    models=coalesce(identifiers,models)
  WHERE source_id=source_key AND revision=revision_key AND attempt=attempt_key AND observed_at IS NULL
    AND started_at>checked-interval '15 seconds';
  RETURN FOUND;
END $$;

-- Keep the scoped eligibility function used by fixture and key issuance intact.
-- The operational endpoint selects the same first eligible inherited entitlement as native admission.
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
    SELECT f.id,f.source_id,f.credential_revision_id
    FROM public.api_keys k
    JOIN public.commerce_fulfillments f ON f.customer_id=k.client_id
    JOIN public.entitlements e ON (e.id,e.client_id)=(f.entitlement_id,f.customer_id)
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
      ELSE RETURN QUERY SELECT unnest(snapshot); END IF;
      RETURN;
    END IF;
  END LOOP;
  RETURN QUERY SELECT * FROM public.subscription_models_scoped(who,key_identity,approved,scope);
END $$;

REVOKE ALL ON public.source_intake,public.source_model_observations FROM PUBLIC;
REVOKE ALL ON FUNCTION public.source_record_intake(uuid,uuid,uuid,text),public.source_inventory_facts(uuid,boolean,text[],timestamptz),
  public.source_begin_model_observation(uuid,uuid,uuid,text[]),public.source_finish_model_observation(uuid,uuid,uuid,text,text[]) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.source_record_intake(uuid,uuid,uuid,text),public.source_inventory_facts(uuid,boolean,text[],timestamptz),
      public.source_finish_model_observation(uuid,uuid,uuid,text,text[]) TO source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.source_begin_model_observation(uuid,uuid,uuid,text[]) TO gateway_runtime;
  END IF;
END $$;
