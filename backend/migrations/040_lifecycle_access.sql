-- Shared lifecycle projections and read-only assessment of the existing Gateway rules.
CREATE FUNCTION public.admin_key_lifecycle(enabled boolean, revoked timestamptz, expires timestamptz, checked timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN revoked IS NOT NULL THEN 'REVOKED' WHEN expires<=checked THEN 'EXPIRED'
    WHEN enabled IS DISTINCT FROM true THEN 'DISABLED' ELSE 'ACTIVE' END;
$$;

CREATE FUNCTION public.admin_subscription_lifecycle(state text, revoked timestamptz, expires timestamptz,
    historical_exhausted boolean, checked timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN state='REVOKED' OR revoked IS NOT NULL THEN 'REVOKED' WHEN expires<=checked THEN 'EXPIRED'
    WHEN state='ACTIVE' AND historical_exhausted THEN 'EXHAUSTED' ELSE state END;
$$;

-- Existing rows retain their recorded history. Only new writes are normalized.
CREATE FUNCTION public.api_key_revocation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'Key revocation is permanent' USING ERRCODE='23514';
  END IF;
  IF NEW.revoked_at IS NOT NULL THEN NEW.active:=false; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER api_key_revocation_guard BEFORE INSERT OR UPDATE ON public.api_keys
FOR EACH ROW EXECUTE FUNCTION public.api_key_revocation_guard();

CREATE FUNCTION public.admin_effective_access(customer_key uuid,key_identity uuid,entitlement_key uuid,
    mode text,approved text[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  customer_active boolean;
  k public.api_keys%ROWTYPE;
  e public.entitlements%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  picked record;
  reason text;
  checked timestamptz;
  scope text;
  automatic boolean;
BEGIN
  IF (mode IN ('off','internal','commercial')) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid Gateway mode' USING ERRCODE='22023';
  END IF;
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  SELECT active INTO STRICT customer_active FROM public.clients WHERE id=customer_key FOR SHARE;
  IF entitlement_key IS NOT NULL THEN
    SELECT * INTO STRICT e FROM public.entitlements WHERE id=entitlement_key AND client_id=customer_key FOR SHARE;
    SELECT * INTO f FROM public.commerce_fulfillments WHERE customer_id=customer_key AND entitlement_id=entitlement_key;
    IF key_identity IS NULL AND f.id IS NOT NULL THEN
      SELECT key_id INTO key_identity FROM public.commerce_delivery_keys WHERE order_id=f.order_id
        ORDER BY generation DESC LIMIT 1;
    END IF;
  END IF;
  IF key_identity IS NOT NULL THEN
    SELECT * INTO STRICT k FROM public.api_keys WHERE id=key_identity AND client_id=customer_key FOR SHARE;
  END IF;
  automatic:=coalesce(k.policy_type='UNIVERSAL' AND k.auto_switch,false);
  IF k.id IS NOT NULL AND NOT automatic AND e.id IS NULL AND k.preferred_entitlement_id IS NOT NULL THEN
    SELECT * INTO e FROM public.entitlements WHERE id=k.preferred_entitlement_id AND client_id=customer_key FOR SHARE;
    SELECT * INTO f FROM public.commerce_fulfillments WHERE customer_id=customer_key AND entitlement_id=e.id;
  END IF;
  checked:=clock_timestamp();
  reason:=CASE
    WHEN NOT customer_active THEN 'CUSTOMER_DISABLED'
    WHEN k.id IS NOT NULL AND public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,checked)<>'ACTIVE'
      THEN 'KEY_'||public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,checked)
    WHEN e.id IS NOT NULL AND public.admin_subscription_lifecycle(e.status,e.revoked_at,e.expires_at,false,checked)<>'ACTIVE'
      THEN 'SUBSCRIPTION_INACTIVE'
    WHEN e.id IS NOT NULL AND greatest(e.starts_at,e.activated_at)>checked THEN 'SUBSCRIPTION_NOT_STARTED'
    WHEN (e.id IS NOT NULL AND f.id IS NULL) OR (k.id IS NOT NULL AND NOT automatic AND e.id IS NULL)
      THEN 'ALLOCATION_UNAVAILABLE'
    WHEN f.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.source_assignments a
      WHERE (a.id,a.source_id,a.client_id)=(f.assignment_id,f.source_id,customer_key) AND a.ended_at IS NULL)
      THEN 'ASSIGNMENT_ENDED'
    WHEN f.id IS NOT NULL AND EXISTS (SELECT 1 FROM public.sources s WHERE s.id=f.source_id AND s.status<>'ACTIVE')
      THEN 'SOURCE_INACTIVE'
    WHEN mode='off' THEN 'GATEWAY_OFF'
    WHEN cardinality(approved)=0 THEN 'NO_APPROVED_ENDPOINT'
    WHEN f.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.id=f.order_id
      AND NOT o.synthetic AND o.internal_grant=(mode='internal')) THEN 'EXECUTION_SCOPE'
    WHEN mode='internal' AND k.policy_type='UNIVERSAL' THEN 'EXECUTION_SCOPE'
    WHEN e.id IS NOT NULL AND k.id IS NULL THEN 'KEY_UNAVAILABLE'
  END;
  IF reason IS NOT NULL THEN RETURN jsonb_build_object('status','BLOCKED','reason',reason); END IF;
  IF k.id IS NULL THEN RETURN '{"status":"CONDITIONAL","reason":"ACCOUNT_CHECK_REQUIRED"}'::jsonb; END IF;
  IF k.preferred_entitlement_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.entitlements p
    WHERE p.id=k.preferred_entitlement_id AND p.client_id=customer_key) THEN
    RETURN '{"status":"BLOCKED","reason":"ADMISSION_REQUIREMENTS"}'::jsonb;
  END IF;

  -- Test candidate eligibility without recording admission or performing model discovery.
  -- Inherited packages can be checked without a model. Explicit versions require one of their purchased model IDs.
  scope:=mode;
  FOR picked IN
    SELECT receipt.id,version.id AS version_key,version.model_access_policy
    FROM public.commerce_fulfillments receipt
    JOIN public.entitlements entitlement ON entitlement.id=receipt.entitlement_id
    JOIN public.plan_versions version ON (version.id,version.product_id)=(receipt.plan_version_id,receipt.product_id)
    WHERE receipt.customer_id=customer_key AND (entitlement_key IS NULL OR entitlement.id=entitlement_key)
      AND (automatic OR entitlement.id=k.preferred_entitlement_id)
      AND version.commercial_kind='SUBSCRIPTION' AND version.publication_status IN ('PUBLISHED','RETIRED')
      AND public.commerce_paid_interval_eligible(entitlement.commercial_kind,entitlement.status,entitlement.activated_at,
        entitlement.starts_at,entitlement.expires_at,entitlement.revoked_at,checked)
    ORDER BY coalesce(entitlement.id=k.preferred_entitlement_id,false) DESC,entitlement.expires_at,entitlement.created_at,entitlement.id
  LOOP
    IF picked.model_access_policy='INHERIT_SOURCE' THEN
      PERFORM 1 FROM public.subscription_execution_candidate_scoped(customer_key,k.id,picked.id,NULL,approved,scope);
    ELSE
      PERFORM 1 FROM public.plan_version_models rights JOIN public.product_models model
        ON (model.id,model.product_id)=(rights.product_model_id,rights.product_id)
      CROSS JOIN LATERAL public.subscription_execution_candidate_scoped(customer_key,k.id,picked.id,model.public_model_id,approved,scope)
      WHERE rights.plan_version_id=picked.version_key AND rights.commercial_kind='SUBSCRIPTION' LIMIT 1;
    END IF;
    IF FOUND THEN RETURN '{"status":"CONDITIONAL","reason":"REQUEST_CHECK_REQUIRED"}'::jsonb; END IF;
  END LOOP;
  RETURN jsonb_build_object('status','BLOCKED','reason',
    CASE WHEN automatic THEN 'NO_ELIGIBLE_SUBSCRIPTION' ELSE 'ADMISSION_REQUIREMENTS' END);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_fulfillment_result(f public.commerce_fulfillments,created boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('outcome','FULFILLED','created',created,'orderId',f.order_id,'customerId',f.customer_id,
    'paymentId',f.payment_id,'allocationId',f.id,'entitlementId',f.entitlement_id,'fulfilledAt',f.fulfilled_at,
    'keyId',d.key_id,'generation',d.generation,
    'keyLifecycle',public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,statement_timestamp()),
    'subscriptionLifecycle',public.admin_subscription_lifecycle(e.status,e.revoked_at,e.expires_at,false,statement_timestamp()),
    'delivery',CASE
      WHEN d.acknowledged_at IS NOT NULL THEN 'ACKNOWLEDGED' WHEN d.authorized_at IS NOT NULL THEN 'UNCERTAIN' ELSE 'REQUIRED' END)
    || CASE WHEN EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.id=f.order_id
      AND o.reason='COMPLIMENTARY_GRANT') THEN '{"grantOrigin":"COMPLIMENTARY"}'::jsonb ELSE '{}'::jsonb END
  FROM public.commerce_delivery_keys d JOIN public.api_keys k ON k.id=d.key_id
  JOIN public.entitlements e ON e.id=f.entitlement_id WHERE d.order_id=f.order_id ORDER BY d.generation DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.commerce_source_allocations(source_key uuid,page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (source_key IS NOT NULL AND page_limit BETWEEN 1 AND 100
      AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid allocation page' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sources WHERE id=source_key)
    THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;

  WITH matches AS (
    SELECT f.id,f.fulfilled_at,a.ended_at
    FROM public.source_assignments a JOIN public.commerce_fulfillments f ON f.assignment_id=a.id
    WHERE a.source_id=source_key
  ), records AS (
    SELECT q.id,q.fulfilled_at,jsonb_build_object(
      'allocationId',q.id,'allocationState','FULFILLED','fulfilledAt',q.fulfilled_at,
      'assignmentEndedAt',q.ended_at,'orderId',f.order_id,
      'internalGrant',o.internal_grant,'syntheticOnly',o.synthetic,
      'customerId',c.id,'customerName',c.name,'subscriptionId',e.id,
      'subscriptionLifecycle',states.subscription,'startsAt',e.starts_at,'expiresAt',e.expires_at,
      'productId',p.id,'productName',p.name,'serviceTierName',pv.tier_snapshot->>'name',
      'planId',pl.id,'planName',pl.name,'planVersionId',pv.id,'version',pv.version,
      'keyId',k.id,'keyLifecycle',states.package_key,
      'accessBlocker',CASE
        WHEN states.subscription<>'ACTIVE' THEN 'SUBSCRIPTION_INACTIVE'
        WHEN e.starts_at>statement_timestamp() THEN 'SUBSCRIPTION_NOT_STARTED'
        WHEN NOT c.active THEN 'CUSTOMER_DISABLED'
        WHEN q.ended_at IS NOT NULL THEN 'ASSIGNMENT_ENDED'
        WHEN EXISTS (SELECT 1 FROM public.sources s WHERE s.id=f.source_id AND s.status<>'ACTIVE') THEN 'SOURCE_INACTIVE'
        WHEN k.id IS NOT NULL AND states.package_key<>'ACTIVE' THEN 'PACKAGE_KEY_INACTIVE'
      END) || CASE WHEN o.reason='COMPLIMENTARY_GRANT'
        THEN '{"grantOrigin":"COMPLIMENTARY"}'::jsonb ELSE '{}'::jsonb END AS metadata
    FROM (SELECT * FROM matches ORDER BY fulfilled_at DESC,id DESC LIMIT page_limit OFFSET page_offset) q
    JOIN public.commerce_fulfillments f ON f.id=q.id
    JOIN public.commerce_orders o ON o.id=f.order_id
    JOIN public.clients c ON c.id=f.customer_id
    JOIN public.entitlements e ON (e.id,e.client_id)=(f.entitlement_id,f.customer_id)
    JOIN public.plan_versions pv ON pv.id=f.plan_version_id
    JOIN public.products p ON p.id=pv.product_id
    JOIN public.plans pl ON pl.id=pv.plan_id
    LEFT JOIN LATERAL (
      SELECT d.key_id FROM public.commerce_delivery_keys d
      WHERE d.order_id=f.order_id ORDER BY d.generation DESC LIMIT 1
    ) delivered ON true
    LEFT JOIN public.api_keys k ON (k.id,k.client_id)=(delivered.key_id,c.id)
    CROSS JOIN LATERAL (
      SELECT public.admin_subscription_lifecycle(e.status,e.revoked_at,e.expires_at,false,statement_timestamp()) AS subscription,
        CASE WHEN k.id IS NOT NULL THEN public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,statement_timestamp()) END AS package_key
    ) states
  )
  SELECT jsonb_build_object('data',coalesce(jsonb_agg(metadata ORDER BY fulfilled_at DESC,id DESC),'[]'::jsonb),
    'limit',page_limit,'offset',page_offset,'total',(SELECT count(*) FROM matches))
    INTO result FROM records;
  RETURN result;
END $$;

-- Restoration reuses a live, dedicated commercial claim and its reviewed connection.
CREATE FUNCTION public.source_allocated_restore_target(source_key uuid,approved text[],checked timestamptz)
RETURNS TABLE(customer_id uuid,entitlement_id uuid,key_id uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT f.customer_id,f.entitlement_id,d.key_id
  FROM public.sources s
  JOIN public.source_readiness r ON r.source_id=s.id
  JOIN public.commerce_fulfillments f ON f.source_id=s.id
  JOIN public.commerce_orders o ON o.id=f.order_id
  JOIN public.source_assignments a ON (a.id,a.source_id,a.client_id)=(f.assignment_id,s.id,f.customer_id) AND a.ended_at IS NULL
  JOIN public.clients c ON c.id=f.customer_id AND c.active
  JOIN public.entitlements e ON e.id=f.entitlement_id AND e.client_id=c.id
  JOIN LATERAL (SELECT delivery.key_id FROM public.commerce_delivery_keys delivery WHERE delivery.order_id=o.id
    ORDER BY generation DESC LIMIT 1) d ON true
  JOIN public.api_keys k ON k.id=d.key_id AND k.client_id=c.id
  WHERE s.id=source_key AND s.status='DISABLED' AND s.lifecycle_disabled_from='ACTIVE'
    AND s.base_url LIKE 'https://%' AND s.base_url=ANY(approved) AND s.expires_at>checked
    AND public.source_lifecycle_history(s.id)='BUSINESS_HISTORY'
    AND NOT EXISTS (SELECT 1 FROM public.admin_audit_logs log WHERE log.target_type='source'
      AND log.target_id=s.id AND log.action='source.health.confirm')
    AND NOT o.synthetic AND NOT o.internal_grant AND o.status='FULFILLED' AND o.claim_state='ALLOCATED'
    AND f.allowance_id IS NOT NULL AND (r.credential_revision_id,r.current_profile_id)=(f.credential_revision_id,f.profile_id)
    AND k.policy_type='RESTRICTED' AND k.preferred_entitlement_id=e.id AND NOT k.auto_switch
    AND public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,checked)='ACTIVE'
    AND public.commerce_paid_interval_eligible(e.commercial_kind,e.status,e.activated_at,e.starts_at,e.expires_at,e.revoked_at,checked);
$$;

CREATE FUNCTION public.source_can_restore_allocated(source_key uuid,approved text[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.source_allocated_restore_target(source_key,approved,statement_timestamp()));
$$;

CREATE FUNCTION public.source_restore_allocated(source_key uuid,expected text,approved text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  target record;
  assessment jsonb;
BEGIN
  PERFORM public.source_lifecycle_lock(source_key,expected,NULL);
  SELECT * INTO target FROM public.source_allocated_restore_target(source_key,approved,clock_timestamp());
  IF NOT FOUND THEN RAISE EXCEPTION 'Source restoration requires a current authorized allocation' USING ERRCODE='23514'; END IF;

  -- The provisional status is visible only to this transaction. The shared Gateway
  -- evaluator checks the same reviewed endpoint, revision, claim and execution scope.
  UPDATE public.sources SET status='ACTIVE',lifecycle_disabled_from=NULL,updated_at=clock_timestamp() WHERE id=source_key;
  assessment:=public.admin_effective_access(target.customer_id,target.key_id,target.entitlement_id,'commercial',approved);
  IF assessment->>'reason' IS DISTINCT FROM 'REQUEST_CHECK_REQUIRED' THEN
    RAISE EXCEPTION 'Source restoration requires a current authorized allocation' USING ERRCODE='23514';
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.source_allocated_restore_target(uuid,text[],timestamptz),
  public.source_can_restore_allocated(uuid,text[]),public.source_restore_allocated(uuid,text,text[]) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.source_can_restore_allocated(uuid,text[]),
      public.source_restore_allocated(uuid,text,text[]) TO source_admin;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.admin_key_lifecycle(boolean,timestamptz,timestamptz,timestamptz),
  public.admin_subscription_lifecycle(text,timestamptz,timestamptz,boolean,timestamptz),
  public.admin_effective_access(uuid,uuid,uuid,text,text[]),
  public.api_key_revocation_guard() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.admin_key_lifecycle(boolean,timestamptz,timestamptz,timestamptz),
      public.admin_subscription_lifecycle(text,timestamptz,timestamptz,boolean,timestamptz),
      public.admin_effective_access(uuid,uuid,uuid,text,text[]) TO source_admin;
  END IF;
END $$;
