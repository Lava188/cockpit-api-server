SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.sources DROP CONSTRAINT sources_supported_models_check,
  ADD CHECK (array_position(supported_models,NULL) IS NULL);

ALTER TABLE public.commerce_orders ALTER COLUMN allowance_id DROP NOT NULL, ALTER COLUMN profile_id DROP NOT NULL,
  ADD CHECK ((allowance_id IS NULL AND profile_id IS NULL AND internal_grant) OR (allowance_id IS NOT NULL AND profile_id IS NOT NULL)),
  ADD FOREIGN KEY (source_id,credential_revision_id) REFERENCES public.source_credential_revisions(source_id,id),
  ADD UNIQUE (id,claim_generation,customer_id,plan_version_id,product_id,source_id,credential_revision_id);
ALTER TABLE public.commerce_fulfillments ALTER COLUMN allowance_id DROP NOT NULL, ALTER COLUMN profile_id DROP NOT NULL,
  ADD CHECK ((allowance_id IS NULL AND profile_id IS NULL AND payment_id IS NULL) OR (allowance_id IS NOT NULL AND profile_id IS NOT NULL)),
  ADD FOREIGN KEY (order_id,claim_generation,customer_id,plan_version_id,product_id,source_id,credential_revision_id)
    REFERENCES public.commerce_orders(id,claim_generation,customer_id,plan_version_id,product_id,source_id,credential_revision_id),
  ADD UNIQUE (id,customer_id,source_id,assignment_id,plan_version_id);
ALTER TABLE public.subscription_executions ALTER COLUMN profile_id DROP NOT NULL,
  ADD CHECK (profile_id IS NOT NULL OR internal_grant),
  ADD FOREIGN KEY (allocation_id,customer_id,source_id,assignment_id,plan_version_id)
    REFERENCES public.commerce_fulfillments(id,customer_id,source_id,assignment_id,plan_version_id);

ALTER TABLE public.internal_real_grants ALTER COLUMN evidence_digest DROP NOT NULL,
  ADD COLUMN owner_authorization jsonb,
  ADD COLUMN authorized_at timestamptz,
  ADD CHECK ((evidence_digest IS NOT NULL AND owner_authorization IS NULL AND authorized_at IS NULL)
    OR (evidence_digest IS NULL AND owner_authorization IS NOT NULL AND isfinite(authorized_at) AND authorized_at<authorized_until)
    IS TRUE);

CREATE TABLE public.source_onboarding_remediations (
  source_id uuid PRIMARY KEY,
  credential_revision_id uuid NOT NULL,
  prior_expires_at timestamptz,
  prior_profile_id uuid REFERENCES public.source_capability_profiles(id),
  superseded_identity boolean NOT NULL,
  remediated_by uuid NOT NULL REFERENCES public.admin_users(id),
  remediated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (source_id,credential_revision_id) REFERENCES public.source_credential_revisions(source_id,id)
);
CREATE TRIGGER source_onboarding_remediation_immutable BEFORE UPDATE OR DELETE ON public.source_onboarding_remediations
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.internal_source_discoveries (
  allocation_id uuid PRIMARY KEY REFERENCES public.internal_real_grants(allocation_id),
  requested_by uuid NOT NULL REFERENCES public.admin_users(id),
  requested_at timestamptz NOT NULL,
  deadline timestamptz NOT NULL CHECK (deadline>requested_at AND deadline<=requested_at+interval '5 seconds'),
  finished_at timestamptz,
  outcome text CHECK (outcome IN ('TRANSPORT_UNAVAILABLE','UPSTREAM_REJECTED','INVALID_MODEL_LIST','MODEL_OBSERVED','MODEL_NOT_LISTED')),
  upstream_status integer CHECK (upstream_status BETWEEN 200 AND 599),
  CHECK ((finished_at IS NULL)=(outcome IS NULL))
);

CREATE FUNCTION public.source_remediate_internal_onboarding(source_key uuid,revision uuid,actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  source_record public.sources%ROWTYPE;
  readiness public.source_readiness%ROWTYPE;
  prior public.source_onboarding_remediations%ROWTYPE;
  binding public.source_identity_bindings%ROWTYPE;
  created boolean:=false;
BEGIN
  PERFORM public.commerce_lock();
  IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN')
    THEN RAISE EXCEPTION 'Invalid remediation actor' USING ERRCODE='22023'; END IF;
  SELECT * INTO source_record FROM public.sources WHERE id=source_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO STRICT readiness FROM public.source_readiness WHERE source_id=source_key FOR UPDATE;
  IF readiness.credential_revision_id IS DISTINCT FROM revision
    THEN RAISE EXCEPTION 'Source revision changed' USING ERRCODE='23514'; END IF;
  SELECT * INTO prior FROM public.source_onboarding_remediations WHERE source_id=source_key;
  IF NOT FOUND THEN
    SELECT * INTO binding FROM public.source_identity_bindings WHERE source_id=source_key;
    IF source_record.status<>'ACTIVE' OR source_record.base_url NOT LIKE 'https://%'
      OR (binding.source_id IS NOT NULL AND binding.realm<>'operational_real')
      OR EXISTS (SELECT 1 FROM public.source_assignments WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.commerce_orders WHERE source_id=source_key OR allowance_id=binding.allowance_id)
      OR EXISTS (SELECT 1 FROM public.source_capability_profiles cp JOIN public.source_profile_reviews review ON review.profile_id=cp.id
        WHERE cp.source_id=source_key)
    THEN RAISE EXCEPTION 'Source not eligible for declaration remediation' USING ERRCODE='23514'; END IF;
    INSERT INTO public.source_onboarding_remediations(source_id,credential_revision_id,prior_expires_at,prior_profile_id,
      superseded_identity,remediated_by) VALUES (source_key,revision,source_record.expires_at,readiness.current_profile_id,
      binding.source_id IS NOT NULL,actor) RETURNING * INTO prior;
    UPDATE public.sources SET expires_at=NULL,updated_at=clock_timestamp() WHERE id=source_key;
    UPDATE public.source_readiness SET current_profile_id=NULL WHERE source_id=source_key;
    created:=true;
  ELSIF prior.credential_revision_id IS DISTINCT FROM revision THEN
    RAISE EXCEPTION 'Source revision changed' USING ERRCODE='23514';
  END IF;
  RETURN jsonb_build_object('sourceId',source_key,'credentialRevisionId',revision,'created',created,
    'canonicalIdentityStatus',CASE WHEN prior.superseded_identity THEN 'SUPERSEDED_UNVERIFIED' ELSE 'UNKNOWN' END,
    'expiresAt',NULL,'scope','INTERNAL_ONLY','remediatedAt',prior.remediated_at);
END $$;

CREATE FUNCTION public.internal_owner_authorization_valid(authority jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(authority)='object' AND jsonb_typeof(authority->'capabilities')='array' THEN (
    authority - ARRAY['basis','reference','permitsInternalGateway','capabilities','permitsModelDiscovery']='{}'::jsonb
    AND authority->>'basis' IN ('SUPPLIER_PERMISSION','APPLICABLE_TERMS','OWNER_CONTROLLED_UPSTREAM')
    AND jsonb_typeof(authority->'reference')='string'
    AND authority->>'reference' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    AND authority->'permitsInternalGateway'='true'::jsonb
    AND coalesce(jsonb_typeof(authority->'permitsModelDiscovery'),'boolean')='boolean'
    AND jsonb_array_length(authority->'capabilities') BETWEEN 1 AND 32
    AND authority->'capabilities' @> '["responses"]'::jsonb
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(authority->'capabilities') AS entry(value)
      WHERE jsonb_typeof(entry.value)<>'string' OR entry.value #>> '{}' !~ '^[a-z][a-z0-9_-]{0,63}$')
  ) IS TRUE ELSE false END;
$$;

CREATE FUNCTION public.internal_owner_source(source_key uuid,version_key uuid,revision uuid,base text,model_key uuid,
  mapped text,approved text[],until_at timestamptz,checked timestamptz,authority jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT checked<until_at AND base LIKE 'https://%' AND base=ANY(approved) AND EXISTS (
    SELECT 1 FROM public.sources s
    JOIN public.source_readiness r ON r.source_id=s.id
    JOIN public.plan_versions v ON v.id=version_key
    JOIN public.products prod ON prod.id=v.product_id
    JOIN public.plan_version_models rights ON (rights.plan_version_id,rights.product_model_id)=(v.id,model_key)
    JOIN public.product_models m ON (m.id,m.product_id)=(rights.product_model_id,v.product_id)
    LEFT JOIN public.source_identity_bindings b ON b.source_id=s.id
    LEFT JOIN public.source_onboarding_remediations remediation ON remediation.source_id=s.id
    WHERE s.id=source_key AND s.base_url=base AND s.status='ACTIVE' AND r.credential_revision_id=revision
      AND NOT r.legacy AND (s.expires_at IS NULL OR s.expires_at>=until_at)
      AND (b.source_id IS NULL OR (b.realm='operational_real' AND remediation.credential_revision_id=revision))
      AND v.commercial_kind='SUBSCRIPTION' AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND prod.status='ACTIVE' AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES'
      AND authority->'capabilities' @> coalesce(v.tier_snapshot->'requirements'->'requiredCapabilities','[]'::jsonb)
      AND mapped ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'
      AND (cardinality(s.supported_models)=0 OR mapped=ANY(s.supported_models))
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

REVOKE ALL ON TABLE public.source_onboarding_remediations,public.internal_source_discoveries FROM PUBLIC;
REVOKE ALL ON FUNCTION public.source_remediate_internal_onboarding(uuid,uuid,uuid),
  public.internal_owner_authorization_valid(jsonb),
  public.internal_owner_source(uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.source_import_unverified(
  source_key uuid, display_name text, provider_label text, endpoint text, origin text,
  models text[], expires timestamptz, priority integer, encrypted bytea, iv bytea, tag bytea,
  encryption_version text, credential_digest text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  IF (length(display_name) BETWEEN 1 AND 200 AND display_name !~ '[[:cntrl:]]'
    AND provider_label ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
    AND length(endpoint) BETWEEN 1 AND 2048 AND endpoint ~ '^https?://'
    AND origin IN ('MANUAL','EXTERNAL_PURCHASED')
    AND cardinality(models) BETWEEN 0 AND 200 AND NOT EXISTS (
      SELECT 1 FROM unnest(models) m WHERE m IS NULL OR m !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$')
    AND (expires IS NULL OR (isfinite(expires) AND expires>clock_timestamp()))
    AND octet_length(encrypted) BETWEEN 1 AND 32768 AND octet_length(iv)=12 AND octet_length(tag)=16
    AND encryption_version ~ '^[A-Za-z0-9_-]{1,40}$' AND credential_digest ~ '^[a-f0-9]{64}$'
    AND priority BETWEEN 0 AND 1000000) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid Source import' USING ERRCODE='22023'; END IF;

  INSERT INTO public.sources(id,name,provider,base_url,source_type,supported_models,expires_at,
    credential,nonce,auth_tag,key_version,fingerprint)
    VALUES(source_key,display_name,provider_label,endpoint,origin,models,expires,encrypted,iv,tag,encryption_version,credential_digest);
  UPDATE public.source_readiness SET legacy=false,inventory_priority=priority WHERE source_id=source_key;
  RETURN source_key;
END $$;

CREATE OR REPLACE FUNCTION public.source_internal_real_resource(source_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.source_onboarding_remediations WHERE source_id=source_key)
    OR EXISTS (SELECT 1 FROM public.internal_real_grants WHERE source_id=source_key)
    OR EXISTS (
    SELECT 1 FROM public.source_identity_bindings b
    JOIN public.source_allowance_units u ON u.id=b.allowance_id
    JOIN public.source_allowance_units internal ON (internal.provider,internal.scope_type,internal.resource_id)=
      (u.provider,u.scope_type,u.resource_id) AND internal.realm='operational_real'
    WHERE b.source_id=source_key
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
      public.source_evidence_current(ev.observed_at,ev.submitted_at,ev.valid_until,r.verified_at,checked_at,policy.max_evidence_age_seconds);
  valid_until:=least(e.expires_at,k.expires_at,evidence_until,(verdict->>'verifiedValidUntil')::timestamptz);
  SELECT m.id,mapping.upstream_model_id INTO model_id,mapped_model FROM public.plan_version_models rights
    JOIN public.product_models m ON m.id=rights.product_model_id AND m.product_id=f.product_id
    JOIN public.source_profile_models mapping ON mapping.profile_id=f.profile_id AND mapping.product_model_id=m.id
    WHERE rights.plan_version_id=f.plan_version_id AND m.public_model_id=requested AND m.status='ACTIVE'
      AND m.protocol='OPENAI_RESPONSES';
  IF FOUND AND evidence_until IS NOT NULL AND valid_until>checked_at THEN RETURN NEXT; END IF;
END $$;

CREATE FUNCTION public.source_claim_internal_discovery(source_key uuid,allocation uuid,actor uuid,approved text[])
RETURNS TABLE(id uuid,base_url text,credential bytea,nonce bytea,auth_tag bytea,key_version text,upstream_model text,deadline timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  customer_key uuid;
  current_key uuid;
  public_model text;
  eligible record;
  checked timestamptz;
  cutoff timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE admin_users.id=actor AND active AND role='ADMIN')
    THEN RAISE EXCEPTION 'Invalid discovery actor' USING ERRCODE='22023'; END IF;
  SELECT f.customer_id,d.key_id,m.public_model_id INTO customer_key,current_key,public_model
    FROM public.commerce_fulfillments f JOIN public.internal_real_grants g ON g.allocation_id=f.id
    JOIN public.product_models m ON m.id=g.model_id
    CROSS JOIN LATERAL (SELECT key_id FROM public.commerce_delivery_keys WHERE order_id=f.order_id ORDER BY generation DESC LIMIT 1) d
    WHERE f.id=allocation AND f.source_id=source_key AND g.owner_authorization->'permitsModelDiscovery'='true'::jsonb
      AND NOT EXISTS (SELECT 1 FROM public.internal_source_discoveries claimed WHERE claimed.allocation_id=f.id);
  IF NOT FOUND OR NOT public.subscription_execution_lock_identity(customer_key,current_key) THEN RETURN; END IF;
  SELECT * INTO eligible FROM public.subscription_execution_candidate_scoped(customer_key,current_key,allocation,public_model,approved,'internal');
  IF NOT FOUND THEN RETURN; END IF;
  checked:=eligible.checked_at;
  cutoff:=least(eligible.valid_until,checked+interval '5 seconds');
  INSERT INTO public.internal_source_discoveries(allocation_id,requested_by,requested_at,deadline) VALUES (allocation,actor,checked,cutoff);
  INSERT INTO public.admin_audit_logs(id,admin_id,action,target_type,target_id,metadata)
    VALUES (gen_random_uuid(),actor,'source.onboarding.discovery','source',source_key,jsonb_build_object('allocationId',allocation));
  RETURN QUERY SELECT s.id,s.base_url,s.credential,s.nonce,s.auth_tag,s.key_version,eligible.mapped_model,cutoff
    FROM public.sources s WHERE s.id=source_key;
END $$;

CREATE FUNCTION public.source_finish_internal_discovery(allocation uuid,actor uuid,result_code text,http_status integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE receipt public.internal_source_discoveries%ROWTYPE;
BEGIN
  UPDATE public.internal_source_discoveries SET outcome=result_code,upstream_status=http_status,finished_at=clock_timestamp()
    WHERE allocation_id=allocation AND requested_by=actor AND finished_at IS NULL RETURNING * INTO receipt;
  IF NOT FOUND THEN RAISE EXCEPTION 'Discovery unavailable' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('allocationId',allocation,'checkedAt',receipt.finished_at,'outcome',result_code,
    'upstreamStatus',http_status,'modelObserved',result_code='MODEL_OBSERVED',
    'lastSuccessfulCheckAt',CASE WHEN result_code IN ('MODEL_OBSERVED','MODEL_NOT_LISTED') THEN receipt.finished_at END);
END $$;

REVOKE ALL ON FUNCTION public.source_claim_internal_discovery(uuid,uuid,uuid,text[]),
  public.source_finish_internal_discovery(uuid,uuid,text,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.source_profile_history(source_key uuid, page_limit integer, page_offset integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE summary jsonb; history jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('sourceId',r.source_id,'legacy',r.legacy,'currentProfileId',r.current_profile_id,
    'canonicalIdentityStatus',CASE WHEN remediation.superseded_identity THEN 'SUPERSEDED_UNVERIFIED'
      WHEN b.source_id IS NULL THEN 'UNKNOWN' ELSE 'DECLARED' END,
    'internalOnly',public.source_internal_real_resource(r.source_id),
    'credentialRevisionId',r.credential_revision_id,'inventoryPriority',r.inventory_priority,'accountId',b.account_id,
    'allowanceId',b.allowance_id,'provider',b.provider,'realm',b.realm,'adapter',b.adapter,'adapterVersion',b.adapter_version,
    'identityDeclaredBy',b.declared_by,'identityDeclaredAt',b.declared_at,
    'reviewRequired',b.source_id IS NULL OR u.review_required OR 1<(SELECT count(DISTINCT h.client_id)
      FROM public.source_identity_bindings alias JOIN public.source_assignments h ON h.source_id=alias.source_id
      WHERE alias.allowance_id=b.allowance_id))
    INTO summary FROM public.source_readiness r LEFT JOIN public.source_identity_bindings b USING(source_id)
    LEFT JOIN public.source_allowance_units u ON u.id=b.allowance_id
    LEFT JOIN public.source_onboarding_remediations remediation ON remediation.source_id=r.source_id WHERE r.source_id=source_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'productId',p.product_id,'credentialRevisionId',p.credential_revision_id,
    'capabilities',p.capabilities,'usageAllowanceRef',p.usage_allowance_ref,'resetPolicyRef',p.reset_policy_ref,
    'validUntil',p.valid_until,'declaredBy',p.declared_by,'declaredAt',p.declared_at,
    'planVersionIds',ARRAY(SELECT plan_version_id FROM public.source_profile_plans WHERE profile_id=p.id ORDER BY plan_version_id),
    'mappings',coalesce((SELECT jsonb_agg(jsonb_build_object('product_model_id',m.product_model_id,
      'upstream_model_id',m.upstream_model_id,'protocol',m.protocol) ORDER BY m.product_model_id)
      FROM public.source_profile_models m WHERE m.profile_id=p.id),'[]'::jsonb),
    'evidence',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'method',e.method,
      'observed_at',e.observed_at,'valid_until',e.valid_until,'submitted_by',e.submitted_by,'submitted_at',e.submitted_at) ORDER BY e.kind)
      FROM public.source_profile_evidence e WHERE e.profile_id=p.id),'[]'::jsonb),
    'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('verdict',d.verdict,'reason',d.reason,
      'verified_at',d.verified_at,'verified_by',d.verified_by) ORDER BY d.verified_at,d.verdict)
      FROM public.source_profile_reviews d WHERE d.profile_id=p.id),'[]'::jsonb)
    ) ORDER BY p.declared_at DESC,p.id DESC),'[]'::jsonb) INTO history
    FROM (SELECT * FROM public.source_capability_profiles WHERE source_id=source_key
      ORDER BY declared_at DESC,id DESC LIMIT page_limit OFFSET page_offset) p;
  RETURN jsonb_build_object('identity',summary,'data',history,'limit',page_limit,'offset',page_offset);
END $$;

CREATE OR REPLACE FUNCTION public.source_guard_internal_real_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.commerce_lock();
  IF EXISTS (SELECT 1 FROM public.internal_real_grants WHERE source_id=NEW.source_id)
    OR EXISTS (SELECT 1 FROM public.source_onboarding_remediations WHERE source_id=NEW.source_id)
  THEN RAISE EXCEPTION 'Internal-only Source cannot bind a new identity' USING ERRCODE='23514'; END IF;
  IF NEW.realm<>'operational_real' THEN RETURN NEW; END IF;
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
