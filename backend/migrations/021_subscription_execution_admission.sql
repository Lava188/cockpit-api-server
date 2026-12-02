-- Internal loopback-only execution. This authority is granted solely by test fixtures.
ALTER TABLE public.api_requests DROP CONSTRAINT api_requests_billing_status_check,
  ADD CHECK (billing_status IN ('LEGACY_UNBILLED','RESERVED','SETTLED','RELEASED',
    'RECONCILIATION_REQUIRED','SUBSCRIPTION_NOT_APPLICABLE')),
  ADD UNIQUE (id,client_id,api_key_id,source_id,source_assignment_id,requested_model);
ALTER TABLE public.commerce_fulfillments
  ADD UNIQUE (id,customer_id,source_id,assignment_id,plan_version_id,profile_id);
ALTER TABLE public.source_profile_models ADD UNIQUE(profile_id,product_model_id,upstream_model_id);

CREATE TABLE public.subscription_executions (
  request_id uuid PRIMARY KEY,
  execution_id uuid NOT NULL UNIQUE,
  process_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  key_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  source_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  model_id uuid NOT NULL,
  public_model text NOT NULL,
  upstream_model text NOT NULL,
  body_digest text NOT NULL CHECK (body_digest ~ '^[a-f0-9]{64}$'),
  stream boolean NOT NULL,
  admitted_at timestamptz NOT NULL CHECK (isfinite(admitted_at)),
  deadline timestamptz NOT NULL CHECK (isfinite(deadline) AND deadline>admitted_at),
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic),
  admitted_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  dispatch_id uuid UNIQUE,
  dispatched_at timestamptz,
  CHECK ((dispatch_id IS NULL)=(dispatched_at IS NULL)),
  CHECK (dispatched_at IS NULL OR (dispatched_at>=admitted_at AND dispatched_at<deadline)),
  FOREIGN KEY (request_id,customer_id,key_id,source_id,assignment_id,public_model)
    REFERENCES public.api_requests(id,client_id,api_key_id,source_id,source_assignment_id,requested_model),
  FOREIGN KEY (allocation_id,customer_id,source_id,assignment_id,plan_version_id,profile_id)
    REFERENCES public.commerce_fulfillments(id,customer_id,source_id,assignment_id,plan_version_id,profile_id),
  FOREIGN KEY (plan_version_id,model_id) REFERENCES public.plan_version_models(plan_version_id,product_model_id),
  FOREIGN KEY (profile_id,model_id,upstream_model) REFERENCES public.source_profile_models(profile_id,product_model_id,upstream_model_id)
);
CREATE INDEX subscription_executions_recent ON public.subscription_executions(admitted_at DESC,request_id DESC);

CREATE FUNCTION public.subscription_execution_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Immutable execution history' USING ERRCODE='23514'; END IF;
  IF OLD.dispatch_id IS NOT NULL OR NEW.dispatch_id IS NULL OR
    (to_jsonb(NEW)-ARRAY['dispatch_id','dispatched_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['dispatch_id','dispatched_at'])
  THEN RAISE EXCEPTION 'Invalid execution transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER subscription_execution_guard BEFORE UPDATE OR DELETE ON public.subscription_executions
FOR EACH ROW EXECUTE FUNCTION public.subscription_execution_guard();

-- Caller holds the commerce advisory lock and the Customer/API key row locks.
-- Immutable fulfillment provenance is re-read by exact identity on both paths.
CREATE FUNCTION public.subscription_execution_candidate(who uuid,key_identity uuid,allocation uuid,
  requested text,approved text[])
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
  SELECT * INTO STRICT p FROM public.commerce_payment_facts WHERE id=f.payment_id;
  SELECT * INTO STRICT e FROM public.entitlements WHERE id=f.entitlement_id FOR SHARE;
  PERFORM id FROM public.source_assignments WHERE id=f.assignment_id AND client_id=who
    AND source_id=f.source_id AND ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  checked_at:=clock_timestamp();
  IF NOT coalesce(k.active AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>checked_at)
    AND ((k.policy_type='UNIVERSAL' AND k.auto_switch)
      OR (k.policy_type IN ('UNIVERSAL','RESTRICTED') AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id))
    AND o.synthetic AND o.status='FULFILLED' AND o.claim_state='ALLOCATED' AND p.exception IS NULL
    AND public.commerce_paid_interval_eligible(e.commercial_kind,e.status,e.activated_at,e.starts_at,e.expires_at,e.revoked_at,checked_at)
    AND f.fulfilled_at=e.activated_at AND e.starts_at=p.succeeded_at
    AND src.base_url ~ '^http://127[.]0[.]0[.]1:[0-9]{1,5}/[A-Za-z0-9/_-]+$'
    AND EXISTS (SELECT 1 FROM public.products WHERE id=f.product_id AND status='ACTIVE')
    AND EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=f.source_id
      AND (r.current_profile_id,r.credential_revision_id)=(f.profile_id,f.credential_revision_id)),false)
  THEN RETURN; END IF;
  verdict:=public.commerce_compatibility_at(f.source_id,f.plan_version_id,approved,checked_at,
    0,p.succeeded_at,o.safety_margin_seconds);
  IF NOT coalesce((verdict->>'capabilityCompatible')::boolean AND (verdict->>'operationallyEligible')::boolean
      AND (verdict->>'syntheticOnly')::boolean AND verdict->'inventoryReasons' <@ '["HISTORICAL_OWNER","SYNTHETIC_ONLY"]'::jsonb
      AND (verdict->>'profileId')::uuid=f.profile_id AND (verdict->>'allowanceId')::uuid=f.allowance_id,false)
    OR EXISTS (SELECT 1 FROM public.source_identity_bindings b JOIN public.source_assignments a ON a.source_id=b.source_id
      WHERE b.allowance_id=f.allowance_id AND a.client_id<>who)
  THEN RETURN; END IF;
  SELECT min(ev.valid_until) INTO evidence_until
    FROM public.source_profile_evidence ev JOIN public.source_profile_reviews r ON r.profile_id=ev.profile_id AND r.verdict='APPROVED'
    JOIN public.source_identity_bindings b ON b.source_id=f.source_id
    JOIN public.source_provider_policies policy ON (policy.provider,policy.realm)=(b.provider,b.realm)
    WHERE ev.profile_id=f.profile_id AND ev.method='SYNTHETIC_FIXTURE' AND
      public.source_evidence_current(ev.observed_at,ev.submitted_at,ev.valid_until,r.verified_at,checked_at,policy.max_evidence_age_seconds);
  valid_until:=least(e.expires_at,k.expires_at,evidence_until,(verdict->>'verifiedValidUntil')::timestamptz);
  SELECT m.id,mapping.upstream_model_id INTO model_id,mapped_model FROM public.plan_version_models rights
    JOIN public.product_models m ON m.id=rights.product_model_id AND m.product_id=f.product_id
    JOIN public.source_profile_models mapping ON mapping.profile_id=f.profile_id AND mapping.product_model_id=m.id
    WHERE rights.plan_version_id=f.plan_version_id AND m.public_model_id=requested AND m.status='ACTIVE'
      AND m.protocol='OPENAI_RESPONSES';
  IF FOUND AND evidence_until IS NOT NULL AND valid_until>checked_at THEN RETURN NEXT; END IF;
END $$;

CREATE FUNCTION public.subscription_execution_lock_identity(who uuid,key_identity uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM id FROM public.clients WHERE id=who AND active FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM id FROM public.api_keys WHERE id=key_identity AND client_id=who FOR SHARE;
  RETURN FOUND;
END $$;

CREATE FUNCTION public.subscription_admit_fixture(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,
  requested text,digest text,streaming boolean,timeout_ms integer,approved text[],replay_only boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  x public.subscription_executions%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  eligible record;
  picked uuid;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF (rid IS NOT NULL AND eid IS NOT NULL AND owner_id IS NOT NULL AND who IS NOT NULL AND key_identity IS NOT NULL
    AND requested ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' AND digest ~ '^[a-f0-9]{64}$'
    AND streaming IS NOT NULL AND timeout_ms BETWEEN 10 AND 3600000 AND replay_only IS NOT NULL) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid admission metadata' USING ERRCODE='22023'; END IF;
  SELECT * INTO x FROM public.subscription_executions WHERE request_id=rid;
  IF FOUND THEN
    IF (x.execution_id,x.process_id,x.customer_id,x.key_id,x.public_model,x.body_digest,x.stream)
      IS DISTINCT FROM (eid,owner_id,who,key_identity,requested,digest,streaming)
    THEN RAISE EXCEPTION 'Conflicting execution replay' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('requestId',x.request_id,'executionId',x.execution_id,'deadline',x.deadline);
  END IF;
  IF replay_only OR NOT public.subscription_execution_lock_identity(who,key_identity) THEN RETURN NULL; END IF;
  FOR picked IN SELECT f2.id FROM public.commerce_candidates_fixture(who,key_identity,requested) c
    JOIN public.commerce_fulfillments f2 ON f2.entitlement_id=c.entitlement_id
    ORDER BY c.preferred DESC,c.expires_at,c.created_at,c.entitlement_id
  LOOP
    SELECT * INTO eligible FROM public.subscription_execution_candidate(who,key_identity,picked,requested,approved);
    IF FOUND THEN
      SELECT * INTO STRICT f FROM public.commerce_fulfillments WHERE id=picked;
      INSERT INTO public.api_requests(id,client_id,api_key_id,endpoint,requested_model,status,
        source_id,source_assignment_id,billing_status,created_at)
      VALUES(rid,who,key_identity,'/v1/responses',requested,'started',f.source_id,f.assignment_id,
        'SUBSCRIPTION_NOT_APPLICABLE',eligible.checked_at);
      INSERT INTO public.subscription_executions(request_id,execution_id,process_id,customer_id,key_id,
        allocation_id,source_id,assignment_id,plan_version_id,profile_id,model_id,public_model,upstream_model,
        body_digest,stream,admitted_at,deadline)
      VALUES(rid,eid,owner_id,who,key_identity,f.id,f.source_id,f.assignment_id,f.plan_version_id,f.profile_id,
        eligible.model_id,requested,eligible.mapped_model,digest,streaming,eligible.checked_at,
        least(eligible.valid_until,eligible.checked_at+timeout_ms*interval '1 millisecond'))
      RETURNING * INTO x;
      RETURN jsonb_build_object('requestId',rid,'executionId',eid,'deadline',x.deadline);
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- Returns the exact encrypted Source envelope only in the transaction consuming intent.
CREATE FUNCTION public.subscription_dispatch_fixture(rid uuid,eid uuid,owner_id uuid,digest text,approved text[])
RETURNS TABLE(dispatch_id uuid,deadline timestamptz,public_model text,upstream_model text,
  id uuid,assignment_id uuid,base_url text,supported_models text[],credential bytea,nonce bytea,auth_tag bytea,key_version text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE x public.subscription_executions%ROWTYPE;
  eligible record;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  SELECT * INTO x FROM public.subscription_executions WHERE request_id=rid AND execution_id=eid
    AND process_id=owner_id AND body_digest=digest FOR UPDATE;
  IF NOT FOUND OR x.dispatch_id IS NOT NULL OR x.admitted_xid=pg_current_xact_id() THEN RETURN; END IF;
  IF NOT public.subscription_execution_lock_identity(x.customer_id,x.key_id) THEN RETURN; END IF;
  SELECT * INTO eligible FROM public.subscription_execution_candidate(x.customer_id,x.key_id,x.allocation_id,x.public_model,approved);
  IF NOT FOUND OR (eligible.model_id,eligible.mapped_model) IS DISTINCT FROM (x.model_id,x.upstream_model)
    OR eligible.checked_at>=x.deadline THEN RETURN; END IF;
  UPDATE public.subscription_executions target SET dispatch_id=gen_random_uuid(),dispatched_at=eligible.checked_at
    WHERE target.request_id=rid AND target.dispatch_id IS NULL RETURNING target.* INTO x;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT x.dispatch_id,least(x.deadline,eligible.valid_until),x.public_model,x.upstream_model,
    s.id,x.assignment_id,s.base_url,s.supported_models,s.credential,s.nonce,s.auth_tag,s.key_version
    FROM public.sources s WHERE s.id=x.source_id;
END $$;

CREATE FUNCTION public.subscription_executions_read(page_limit integer,page_offset integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid execution page' USING ERRCODE='22023'; END IF;
  RETURN (SELECT jsonb_build_object('data',coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.admitted_at DESC,r.request_id DESC),'[]'),
    'limit',page_limit,'offset',page_offset) FROM (
    SELECT x.request_id,x.execution_id,x.customer_id,x.key_id,x.allocation_id,f.entitlement_id,x.source_id,x.public_model,
      x.admitted_at,x.deadline,x.dispatch_id IS NOT NULL AS intent_committed,true AS synthetic
    FROM public.subscription_executions x JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
    ORDER BY x.admitted_at DESC,x.request_id DESC LIMIT page_limit OFFSET page_offset
  ) r);
END $$;

REVOKE ALL ON TABLE public.subscription_executions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.subscription_execution_guard(),
  public.subscription_execution_candidate(uuid,uuid,uuid,text,text[]),
  public.subscription_execution_lock_identity(uuid,uuid),
  public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean),
  public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[]),
  public.subscription_executions_read(integer,integer) FROM PUBLIC;

DO $roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    REVOKE ALL ON TABLE public.subscription_executions FROM source_admin;
    REVOKE ALL ON FUNCTION public.subscription_execution_guard(),
  public.subscription_execution_candidate(uuid,uuid,uuid,text,text[]),
  public.subscription_execution_lock_identity(uuid,uuid),
  public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean),
  public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[]),
  public.subscription_executions_read(integer,integer) FROM source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    REVOKE ALL ON TABLE public.subscription_executions FROM gateway_runtime;
    REVOKE ALL ON FUNCTION public.subscription_execution_guard(),
  public.subscription_execution_candidate(uuid,uuid,uuid,text,text[]),
  public.subscription_execution_lock_identity(uuid,uuid),
  public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean),
  public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[]),
  public.subscription_executions_read(integer,integer) FROM gateway_runtime;
  END IF;
END $roles$;
