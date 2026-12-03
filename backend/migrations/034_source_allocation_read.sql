-- A Source-scoped Admin projection over the existing dedicated allocation ledger.
CREATE FUNCTION public.commerce_source_allocations(source_key uuid,page_limit integer,page_offset integer)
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
        WHEN k.id IS NOT NULL AND states.package_key<>'ACTIVE' THEN 'PACKAGE_KEY_INACTIVE'
      END) AS metadata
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
      SELECT CASE WHEN e.status='ACTIVE' AND e.expires_at<=statement_timestamp()
                  THEN 'EXPIRED' ELSE e.status END AS subscription,
        CASE WHEN k.id IS NULL THEN NULL WHEN k.revoked_at IS NOT NULL THEN 'REVOKED'
             WHEN NOT k.active THEN 'DISABLED' WHEN k.expires_at<=statement_timestamp() THEN 'EXPIRED'
             ELSE 'ACTIVE' END AS package_key
    ) states
  )
  SELECT jsonb_build_object('data',coalesce(jsonb_agg(metadata ORDER BY fulfilled_at DESC,id DESC),'[]'::jsonb),
    'limit',page_limit,'offset',page_offset,'total',(SELECT count(*) FROM matches))
    INTO result FROM records;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.commerce_source_allocations(uuid,integer,integer) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.commerce_source_allocations(uuid,integer,integer) TO source_admin;
  END IF;
END $$;
