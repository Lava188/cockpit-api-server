-- Preserve the protected admission signature, owner and existing EXECUTE ACL.
CREATE OR REPLACE FUNCTION public.subscription_admit_fixture(rid uuid,eid uuid,owner_id uuid,who uuid,key_identity uuid,
  requested text,digest text,streaming boolean,timeout_ms integer,approved text[],replay_only boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
      AND EXISTS (
        SELECT 1 FROM public.plan_version_models rights
        JOIN public.product_models model ON (model.id,model.product_id)=(rights.product_model_id,rights.product_id)
        WHERE (rights.plan_version_id,rights.product_id)=(v.id,v.product_id)
          AND rights.commercial_kind='SUBSCRIPTION' AND model.public_model_id=requested)
    ORDER BY coalesce(e.id=k.preferred_entitlement_id,false) DESC,e.expires_at,e.created_at,e.id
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
