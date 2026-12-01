-- Overlay for the disposable Cockpit run only. No application role is granted dispatch.
BEGIN;
DO $$ BEGIN
  IF current_database()<>'gateway_smoke_local' OR session_user<>'gateway_test'
    OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1' THEN
    RAISE EXCEPTION 'Cockpit requires the disposable loopback database';
  END IF;
END $$;

GRANT SELECT ON public.commerce_fulfillments,public.commerce_orders,public.commerce_payment_facts,
  public.entitlements,public.source_assignments,public.sources,public.source_readiness,
  public.source_identity_bindings,public.source_upstream_accounts,public.source_allowance_units,
  public.source_provider_policies,public.source_adapter_policies,public.source_capability_profiles,
  public.source_profile_plans,public.source_profile_models,public.source_profile_evidence,
  public.source_profile_reviews,public.plan_versions,public.plan_version_models,public.product_models,
  public.plans,public.products,public.categories,public.service_tiers TO b3_owner;
GRANT SELECT(policy_type,auto_switch,preferred_entitlement_id) ON public.api_keys TO b3_owner;
GRANT SELECT(source_id) ON public.source_onboarding_remediations,public.internal_real_grants TO b3_owner;
GRANT UPDATE(id) ON public.commerce_orders,public.entitlements,public.source_assignments,
  public.sources,public.source_allowance_units,public.product_models,public.products TO b3_owner;
GRANT UPDATE(source_id) ON public.source_readiness TO b3_owner;
GRANT UPDATE(provider) ON public.source_provider_policies,public.source_adapter_policies TO b3_owner;
GRANT EXECUTE ON FUNCTION public.commerce_lock(),
  public.commerce_catalog_available(uuid),public.subscription_models_available(uuid,uuid),
  public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer),
  public.source_internal_real_resource(uuid),
  public.commerce_paid_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
  public.source_evidence_current(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,integer) TO b3_owner;

SET LOCAL ROLE b3_owner;
ALTER TABLE gateway_smoke.runs
  ADD COLUMN allocation_id uuid,
  ADD COLUMN entitlement_id uuid,
  ADD COLUMN allowance_id uuid,
  ADD COLUMN plan_version_id uuid,
  ADD COLUMN allowance_scope text,
  ADD COLUMN allowance_account text,
  ADD COLUMN allowance_resource text,
  DROP CONSTRAINT runs_mode_check,
  DROP CONSTRAINT runs_adapter_id_check,
  DROP CONSTRAINT runs_scope_alias_check,
  DROP CONSTRAINT runs_base_url_check,
  DROP CONSTRAINT runs_cost_upper_bound_check,
  DROP CONSTRAINT runs_cost_control_ref_check,
  ADD CHECK (mode='COCKPIT' AND adapter_id='cockpit-responses' AND scope_alias='cockpit'
    AND base_url ~ '^https://' AND cost_upper_bound>=0 AND cost_control_ref<>'loopback-only'
    AND allocation_id IS NOT NULL AND entitlement_id IS NOT NULL AND allowance_id IS NOT NULL
    AND plan_version_id IS NOT NULL AND allowance_scope IS NOT NULL AND allowance_account IS NOT NULL
    AND allowance_resource IS NOT NULL);

-- Reuse the B.3 slot and dispatch machinery behind a mandatory allocation guard.
ALTER FUNCTION gateway_smoke.admit(uuid,uuid,uuid,uuid,uuid,uuid,smallint,text,text) RENAME TO admit_bound_slot;
ALTER FUNCTION gateway_smoke.claim(uuid,uuid,uuid,uuid,text,text) RENAME TO claim_bound_slot;
ALTER FUNCTION gateway_smoke.models(uuid,uuid,uuid) RENAME TO models_bound_slot;
REVOKE ALL ON FUNCTION gateway_smoke.admit_bound_slot(uuid,uuid,uuid,uuid,uuid,uuid,smallint,text,text),
  gateway_smoke.claim_bound_slot(uuid,uuid,uuid,uuid,text,text),
  gateway_smoke.models_bound_slot(uuid,uuid,uuid) FROM b3_runtime;

CREATE FUNCTION gateway_smoke.cockpit_binding(run uuid, plan text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gateway_smoke.runs; f public.commerce_fulfillments; verdict jsonb; now_at timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO r FROM gateway_smoke.runs WHERE run_id=run AND plan_sha256=plan FOR UPDATE;
  IF NOT FOUND OR r.revoked_at IS NOT NULL OR
    gateway_smoke.identity_expiry(r.client_id,r.api_key_id,true) IS NULL THEN RETURN false; END IF;
  SELECT * INTO f FROM public.commerce_fulfillments WHERE id=r.allocation_id;
  IF NOT FOUND OR (f.customer_id,f.initial_key_id,f.entitlement_id,f.source_id,f.credential_revision_id,
    f.allowance_id,f.plan_version_id) IS DISTINCT FROM (r.client_id,r.api_key_id,r.entitlement_id,r.source_id,
    r.credential_revision_id,r.allowance_id,r.plan_version_id) THEN RETURN false; END IF;

  PERFORM 1 FROM public.sources WHERE id=f.source_id FOR SHARE;
  PERFORM 1 FROM public.source_readiness WHERE source_id=f.source_id FOR SHARE;
  PERFORM 1 FROM public.source_allowance_units WHERE id=f.allowance_id FOR SHARE;
  PERFORM 1 FROM public.source_provider_policies WHERE (provider,realm)=('shop','fixture') FOR SHARE;
  PERFORM 1 FROM public.source_adapter_policies WHERE (provider,realm,adapter,adapter_version,base_url)=
    ('shop','fixture','cockpit-responses',1,r.base_url) FOR SHARE;
  now_at:=clock_timestamp();
  IF NOT EXISTS (
    SELECT 1 FROM public.commerce_orders o JOIN public.commerce_payment_facts p ON p.id=f.payment_id
    JOIN public.entitlements e ON e.id=f.entitlement_id
    JOIN public.source_assignments a ON a.id=f.assignment_id
    JOIN public.api_keys k ON k.id=r.api_key_id
    JOIN public.sources s ON s.id=f.source_id
    JOIN public.source_readiness sr ON sr.source_id=s.id
    JOIN public.source_identity_bindings b ON b.source_id=s.id
    JOIN public.source_upstream_accounts account ON account.id=b.account_id
    JOIN public.source_allowance_units unit ON unit.id=b.allowance_id
    JOIN public.products product ON product.id=f.product_id
    JOIN public.plan_version_models rights ON rights.plan_version_id=f.plan_version_id
    JOIN public.product_models m ON m.id=rights.product_model_id AND m.product_id=f.product_id
    JOIN public.source_profile_models mapping ON (mapping.profile_id,mapping.product_model_id)=(f.profile_id,m.id)
    WHERE o.id=f.order_id AND o.synthetic AND o.status='FULFILLED' AND o.claim_state='ALLOCATED'
      AND p.exception IS NULL AND p.verification_method='SYNTHETIC_FIXTURE'
      AND e.starts_at=p.succeeded_at AND e.activated_at=f.fulfilled_at
      AND public.commerce_paid_interval_eligible(e.commercial_kind,e.status,e.activated_at,
        e.starts_at,e.expires_at,e.revoked_at,now_at)
      AND e.expires_at>=r.valid_until AND a.ended_at IS NULL
      AND k.policy_type='RESTRICTED' AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id
      AND coalesce(k.expires_at,'infinity')>=r.valid_until
      AND (s.base_url,s.credential,s.nonce,s.auth_tag,s.key_version)=
        (r.base_url,r.credential,r.nonce,r.auth_tag,r.key_version)
      AND (sr.current_profile_id,sr.credential_revision_id)=(f.profile_id,r.credential_revision_id)
      AND (b.provider,b.realm,b.allowance_id,b.adapter,b.adapter_version,b.base_url)=
        ('shop','fixture',r.allowance_id,r.adapter_id,1,r.base_url)
      AND (account.external_id,unit.scope_type,unit.resource_id)=(r.allowance_account,r.allowance_scope,r.allowance_resource)
      AND product.status='ACTIVE' AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES' AND m.public_model_id=r.public_model
      AND mapping.upstream_model_id=r.upstream_model
    FOR SHARE OF o,e,a,m,product
  ) OR EXISTS (
    SELECT 1 FROM public.source_identity_bindings b JOIN public.source_assignments a ON a.source_id=b.source_id
    WHERE b.allowance_id=r.allowance_id AND a.client_id<>r.client_id
  ) THEN RETURN false; END IF;
  verdict:=public.commerce_compatibility_at(f.source_id,f.plan_version_id,ARRAY[r.base_url],
    now_at,0,(SELECT succeeded_at FROM public.commerce_payment_facts WHERE id=f.payment_id),NULL);
  RETURN coalesce((verdict->>'capabilityCompatible')::boolean AND (verdict->>'operationallyEligible')::boolean
    AND (verdict->>'syntheticOnly')::boolean AND verdict->'inventoryReasons' <@ '["HISTORICAL_OWNER","SYNTHETIC_ONLY"]'::jsonb
    AND (verdict->>'profileId')::uuid=f.profile_id AND (verdict->>'allowanceId')::uuid=f.allowance_id
    AND (verdict->>'verifiedValidUntil')::timestamptz>=r.valid_until,false);
END $$;

CREATE FUNCTION gateway_smoke.models(run uuid, who uuid, k uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE plan text;
BEGIN
  SELECT plan_sha256 INTO plan FROM gateway_smoke.runs WHERE (run_id,client_id,api_key_id)=(run,who,k);
  IF NOT FOUND OR NOT gateway_smoke.cockpit_binding(run,plan) THEN RETURN NULL; END IF;
  RETURN gateway_smoke.models_bound_slot(run,who,k);
END $$;

CREATE FUNCTION gateway_smoke.admit(run uuid, who uuid, k uuid, rid uuid, eid uuid, pid uuid, step smallint, digest text, plan text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT gateway_smoke.cockpit_binding(run,plan) THEN RETURN false; END IF;
  RETURN gateway_smoke.admit_bound_slot(run,who,k,rid,eid,pid,step,digest,plan);
END $$;

CREATE FUNCTION gateway_smoke.claim(run uuid, rid uuid, eid uuid, pid uuid, digest text, plan text)
RETURNS TABLE(dispatch_id uuid, deadline timestamptz, id uuid, credential_revision_id uuid, base_url text,
  public_model text, upstream_model text, adapter_id text, adapter_version text,
  credential bytea, nonce bytea, auth_tag bytea, key_version text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT gateway_smoke.cockpit_binding(run,plan) THEN RETURN; END IF;
  RETURN QUERY SELECT * FROM gateway_smoke.claim_bound_slot(run,rid,eid,pid,digest,plan);
END $$;

CREATE FUNCTION gateway_smoke.cockpit_snapshot(run uuid) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('slot',e.slot,'request_id',e.request_id,'execution_id',e.execution_id,
    'customer_id',r.client_id,'key_id',r.api_key_id,'allocation_id',r.allocation_id,'entitlement_id',r.entitlement_id,
    'allowance_id',r.allowance_id,'plan_version_id',r.plan_version_id,'source_id',e.source_id,
    'credential_revision_id',e.credential_revision_id,'upstream_model',r.upstream_model,
    'intent_at',e.intent_at,'finalized_at',e.finalized_at,'status',e.status,'reason',e.reason,'usage_state',e.usage_state,
    'input_tokens',e.input_tokens::text,'output_tokens',e.output_tokens::text,'total_tokens',e.total_tokens::text)
  FROM gateway_smoke.executions e JOIN gateway_smoke.runs r USING(run_id)
  WHERE r.run_id=run AND r.revoked_at IS NOT NULL ORDER BY e.slot;
$$;
REVOKE ALL ON FUNCTION gateway_smoke.cockpit_binding(uuid,text),gateway_smoke.cockpit_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gateway_smoke.admit(uuid,uuid,uuid,uuid,uuid,uuid,smallint,text,text),
  gateway_smoke.claim(uuid,uuid,uuid,uuid,text,text),gateway_smoke.models(uuid,uuid,uuid) TO b3_runtime;
GRANT EXECUTE ON FUNCTION gateway_smoke.cockpit_snapshot(uuid) TO b3_operator;
COMMIT;
