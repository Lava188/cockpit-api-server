-- Bounded Admin projections over existing commerce records.
CREATE FUNCTION public.commerce_dashboard_orders(order_key uuid,page_limit integer,page_offset integer,blocking_only boolean,customer_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000 AND blocking_only IS NOT NULL) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  IF order_key IS NOT NULL THEN
    SELECT public.commerce_order_summary(o)||jsonb_build_object(
      'customerName',c.name,'planName',pl.name,'version',pv.version) INTO result
    FROM public.commerce_orders o JOIN public.clients c ON c.id=o.customer_id
    JOIN public.plans pl ON pl.id=o.plan_id JOIN public.plan_versions pv ON pv.id=o.plan_version_id
    WHERE o.id=order_key AND (customer_key IS NULL OR o.customer_id=customer_key);
    IF NOT FOUND THEN RAISE EXCEPTION 'Order unavailable' USING ERRCODE='P0002'; END IF;
    RETURN result;
  END IF;
  SELECT coalesce(jsonb_agg(public.commerce_order_summary(q)||jsonb_build_object(
    'customerName',c.name,'planName',pl.name,'version',pv.version) ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb) INTO result
  FROM (SELECT * FROM public.commerce_orders WHERE (customer_key IS NULL OR customer_id=customer_key)
      AND (NOT blocking_only OR claim_state IN ('RESERVED','QUARANTINED'))
    ORDER BY created_at DESC,id DESC LIMIT page_limit OFFSET page_offset) q
  JOIN public.clients c ON c.id=q.customer_id
  JOIN public.plans pl ON pl.id=q.plan_id JOIN public.plan_versions pv ON pv.id=q.plan_version_id;
  RETURN jsonb_build_object('data',result,'limit',page_limit,'offset',page_offset);
END $$;

CREATE FUNCTION public.commerce_dashboard_fulfillment(kind text,identity_key uuid,page_limit integer,page_offset integer,
  customer_key uuid,order_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE data jsonb;
BEGIN
  IF (kind IN ('payments','obligations','allocations') AND page_limit BETWEEN 1 AND 100
    AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid fulfillment page' USING ERRCODE='22023'; END IF;
  IF kind='allocations' THEN
    SELECT coalesce(jsonb_agg(q.metadata ORDER BY q.fulfilled_at DESC,q.id DESC),'[]'::jsonb) INTO data FROM (
      SELECT f.fulfilled_at,f.id,public.commerce_fulfillment_result(f,false)||jsonb_build_object(
        'sourceId',f.source_id,'allowanceId',f.allowance_id,'claimGeneration',f.claim_generation,
        'customerName',c.name,'sourceName',s.name,'planVersionId',f.plan_version_id,'assignmentId',f.assignment_id,'syntheticOnly',o.synthetic,'internalGrant',o.internal_grant,'credentialRevisionId',f.credential_revision_id) AS metadata
      FROM public.commerce_fulfillments f JOIN public.commerce_orders o ON o.id=f.order_id
      JOIN public.clients c ON c.id=f.customer_id JOIN public.sources s ON s.id=f.source_id
      WHERE (identity_key IS NULL OR f.order_id=identity_key)
        AND (customer_key IS NULL OR f.customer_id=customer_key) AND (order_key IS NULL OR f.order_id=order_key)
      ORDER BY f.fulfilled_at DESC,f.id DESC LIMIT page_limit OFFSET page_offset
    ) q;
  ELSE
    SELECT coalesce(jsonb_agg(q.metadata ORDER BY q.verified_at DESC,q.id DESC),'[]'::jsonb) INTO data FROM (
      SELECT p.verified_at,p.id,public.commerce_payment_result(p)||jsonb_build_object(
        'customerName',c.name,'provider',p.provider,'merchantRealm',p.merchant_realm,'amount',p.amount::text,'currency',p.currency,
        'succeededAt',p.succeeded_at,'receivedAt',p.received_at,'verifiedAt',p.verified_at,'verificationMethod',p.verification_method,'verifyingAdminId',p.verifying_admin_id,
        'fulfillment',CASE WHEN f.id IS NOT NULL THEN 'FULFILLED' WHEN p.exception IS NOT NULL OR
          (r.payment_id IS NOT NULL AND r.next_retry_at IS NULL) THEN 'REVIEW' ELSE 'OUTSTANDING' END,
        'reason',CASE WHEN f.id IS NULL THEN coalesce(p.exception,r.reason) END,'nextRetryAt',CASE WHEN f.id IS NULL THEN r.next_retry_at END) AS metadata
      FROM public.commerce_payment_facts p JOIN public.clients c ON c.id=p.customer_id
      LEFT JOIN public.commerce_fulfillments f ON f.payment_id=p.id
      LEFT JOIN public.commerce_fulfillment_retries r ON r.payment_id=p.id
      WHERE (identity_key IS NULL OR p.id=identity_key) AND (kind<>'obligations' OR f.id IS NULL)
        AND (customer_key IS NULL OR p.customer_id=customer_key) AND (order_key IS NULL OR p.order_id=order_key)
      ORDER BY p.verified_at DESC,p.id DESC LIMIT page_limit OFFSET page_offset
    ) q;
  END IF;
  IF identity_key IS NOT NULL THEN
    IF jsonb_array_length(data)=0 THEN RAISE EXCEPTION 'Fulfillment metadata unavailable' USING ERRCODE='P0002'; END IF;
    RETURN data->0;
  END IF;
  RETURN jsonb_build_object('data',data,'limit',page_limit,'offset',page_offset);
END $$;

-- Preserve the existing read signatures and results for earlier callers.
CREATE OR REPLACE FUNCTION public.commerce_orders_read(order_key uuid,page_limit integer,page_offset integer,blocking_only boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_dashboard_orders(order_key,page_limit,page_offset,blocking_only,NULL);
$$;

CREATE OR REPLACE FUNCTION public.commerce_fulfillment_read(kind text,identity_key uuid,page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_dashboard_fulfillment(kind,identity_key,page_limit,page_offset,NULL,NULL);
$$;

CREATE FUNCTION public.commerce_subscription_allocation(customer_key uuid,subscription_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.commerce_fulfillment_result(f,false)||jsonb_build_object(
    'sourceId',f.source_id,'sourceName',s.name,'sourceStatus',s.status,'sourceExpiresAt',s.expires_at,
    'assignmentId',f.assignment_id,'assignmentEndedAt',a.ended_at,
    'allowanceId',f.allowance_id,'claimState',o.claim_state,'syntheticOnly',o.synthetic,'internalGrant',o.internal_grant)
  FROM public.commerce_fulfillments f
  JOIN public.commerce_orders o ON o.id=f.order_id
  JOIN public.sources s ON s.id=f.source_id
  JOIN public.source_assignments a ON a.id=f.assignment_id
  WHERE f.customer_id=customer_key AND f.entitlement_id=subscription_key;
$$;

CREATE FUNCTION public.commerce_is_package_key(customer_key uuid,key_identity uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.commerce_delivery_keys d
    JOIN public.commerce_orders o ON o.id=d.order_id
    WHERE d.key_id=key_identity AND o.customer_id=customer_key
  );
$$;

REVOKE ALL ON FUNCTION public.commerce_dashboard_orders(uuid,integer,integer,boolean,uuid),
  public.commerce_dashboard_fulfillment(text,uuid,integer,integer,uuid,uuid),
  public.commerce_subscription_allocation(uuid,uuid),public.commerce_is_package_key(uuid,uuid) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_dashboard_orders(uuid,integer,integer,boolean,uuid),
      public.commerce_dashboard_fulfillment(text,uuid,integer,integer,uuid,uuid),
      public.commerce_subscription_allocation(uuid,uuid),public.commerce_is_package_key(uuid,uuid) TO source_admin;
  END IF;
END $$;
