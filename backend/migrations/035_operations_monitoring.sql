-- Point-in-time operational reads over existing business and execution history.
CREATE INDEX subscription_executions_source_history
  ON public.subscription_executions(source_id,admitted_at DESC,request_id DESC) WHERE NOT synthetic;

CREATE FUNCTION public.admin_operations_executions(kind text, execution_key uuid,
  since timestamptz, until_at timestamptz, filters jsonb, page_limit integer, page_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (kind IN ('history','analytics','detail') AND page_limit BETWEEN 1 AND 100
    AND page_offset BETWEEN 0 AND 100000 AND
    (CASE WHEN kind='detail' THEN execution_key IS NOT NULL
      ELSE execution_key IS NULL AND isfinite(since) AND isfinite(until_at)
        AND until_at>since AND until_at-since<=interval '366 days' END)) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid operations scope' USING ERRCODE='22023'; END IF;

  WITH matched AS (
    SELECT u.execution_id,u.request_id AS usage_id,u.customer_id,c.name AS customer_name,
      u.entitlement_id AS subscription_id,u.allocation_id,u.assignment_id,u.source_id,s.name AS source_name,
      u.credential_revision_id,u.key_id,u.plan_version_id,p.id AS product_id,p.name AS product_name,
      v.tier_snapshot->>'name' AS tier_name,f.order_id,
      r.requested_model,u.public_model,u.upstream_model,u.reported_model,u.protocol,u.status,
      u.admitted_at,u.dispatched_at,u.completed_at,u.duration_ms,u.intent_committed,u.persistence_state,
      u.usage_state,u.upstream_http_status,u.outcome_reason,u.protocol_issue,u.late_evidence,
      o.recorded_at AS observation_at,o.status AS observed_status,o.usage_state AS observed_usage_state,
      o.http_status AS observed_upstream_http_status,o.reason AS observed_reason,o.protocol_issue AS observed_issue,
      CASE WHEN u.persistence_state='finalized' AND u.usage_state='valid' THEN u.total_tokens END AS total_tokens,
      CASE WHEN u.persistence_state='finalized' AND u.usage_state='valid' THEN u.input_tokens END AS input_tokens,
      CASE WHEN u.persistence_state='finalized' AND u.usage_state='valid' THEN u.output_tokens END AS output_tokens,
      CASE WHEN u.persistence_state='finalized' AND u.usage_state='valid' THEN u.cached_input_tokens::bigint END AS cached_input_tokens,
      CASE WHEN u.persistence_state='finalized' AND u.usage_state='valid' THEN u.reasoning_output_tokens::bigint END AS reasoning_output_tokens,
      CASE WHEN u.synthetic THEN 'SYNTHETIC' WHEN u.internal_grant THEN 'INTERNAL' ELSE 'COMMERCIAL' END AS provenance,
      false AS financial_applicable
    FROM public.subscription_execution_usage u JOIN public.api_requests r ON r.id=u.request_id
    JOIN public.commerce_fulfillments f ON f.id=u.allocation_id
    JOIN public.clients c ON c.id=u.customer_id JOIN public.sources s ON s.id=u.source_id
    JOIN public.plan_versions v ON v.id=u.plan_version_id JOIN public.products p ON p.id=v.product_id
    LEFT JOIN public.subscription_execution_outcomes o ON o.request_id=u.request_id
    WHERE (kind='detail' AND u.execution_id=execution_key OR
      kind<>'detail' AND u.admitted_at>=since AND u.admitted_at<until_at)
      AND (filters->>'customerId' IS NULL OR u.customer_id=(filters->>'customerId')::uuid)
      AND (filters->>'categoryId' IS NULL OR p.category_id=(filters->>'categoryId')::uuid)
      AND (filters->>'productId' IS NULL OR p.id=(filters->>'productId')::uuid)
      AND (filters->>'tierId' IS NULL OR v.service_tier_id=(filters->>'tierId')::uuid)
      AND (filters->>'subscriptionId' IS NULL OR u.entitlement_id=(filters->>'subscriptionId')::uuid)
      AND (filters->>'sourceId' IS NULL OR u.source_id=(filters->>'sourceId')::uuid)
      AND (filters->>'apiKeyId' IS NULL OR u.key_id=(filters->>'apiKeyId')::uuid)
      AND (filters->>'model' IS NULL OR r.requested_model=filters->>'model')
      AND (filters->>'protocol' IS NULL OR u.protocol=filters->>'protocol')
      AND (filters->>'status' IS NULL OR u.status=filters->>'status')
      AND (filters->>'provenance' IS NULL OR
        (CASE WHEN u.synthetic THEN 'SYNTHETIC' WHEN u.internal_grant THEN 'INTERNAL' ELSE 'COMMERCIAL' END)=filters->>'provenance')
      AND (filters->>'search' IS NULL OR strpos(lower(c.name),lower(filters->>'search'))>0
        OR strpos(lower(p.name),lower(filters->>'search'))>0
        OR strpos(lower(s.name),lower(filters->>'search'))>0
        OR strpos(lower(r.requested_model),lower(filters->>'search'))>0)
  ), grouped AS (
    SELECT CASE WHEN GROUPING(day)=0 THEN 'day' WHEN GROUPING(protocol)=0 THEN 'protocol'
      WHEN GROUPING(provenance)=0 THEN 'provenance' ELSE 'total' END AS kind,
      coalesce(day::text,protocol,provenance) AS bucket,
      count(*) AS attempts, count(*) FILTER (WHERE intent_committed) AS dispatched,
      count(*) FILTER (WHERE status='completed') AS completed,
      count(*) FILTER (WHERE status IN ('failed','timeout','incomplete','cancelled')) AS unsuccessful,
      count(*) FILTER (WHERE status IN ('failed','timeout','incomplete')) AS failed,
      count(*) FILTER (WHERE status='cancelled') AS cancelled,
      count(*) FILTER (WHERE status='started') AS pending,
      count(total_tokens) AS measured, sum(total_tokens)::text AS tokens,
      sum(input_tokens)::text AS input, sum(output_tokens)::text AS output,
      count(cached_input_tokens) AS cached_measured, sum(cached_input_tokens)::text AS cached,
      count(reasoning_output_tokens) AS reasoning_measured, sum(reasoning_output_tokens)::text AS reasoning
    FROM (SELECT m.*,(admitted_at AT TIME ZONE 'UTC')::date AS day FROM matched m WHERE kind='analytics') q
    GROUP BY GROUPING SETS ((),(day),(protocol),(provenance))
  )
  SELECT CASE kind
    WHEN 'analytics' THEN jsonb_build_object(
      'summary',(SELECT to_jsonb(g)-'kind'-'bucket' FROM grouped g WHERE g.kind='total'),
      'series',(SELECT coalesce(jsonb_agg(to_jsonb(g)-'kind' ORDER BY bucket),'[]') FROM grouped g WHERE g.kind='day'),
      'protocols',(SELECT coalesce(jsonb_agg(to_jsonb(g)-'kind' ORDER BY bucket),'[]') FROM grouped g WHERE g.kind='protocol'),
      'provenance',(SELECT coalesce(jsonb_agg(to_jsonb(g)-'kind' ORDER BY bucket),'[]') FROM grouped g WHERE g.kind='provenance'))
    WHEN 'detail' THEN (SELECT to_jsonb(m) || jsonb_build_object('total_tokens',total_tokens::text,
      'input_tokens',input_tokens::text,'output_tokens',output_tokens::text,
      'cached_input_tokens',cached_input_tokens::text,'reasoning_output_tokens',reasoning_output_tokens::text) FROM matched m)
    ELSE jsonb_build_object('limit',page_limit,'offset',page_offset,'total',(SELECT count(*) FROM matched),
      'data',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY admitted_at DESC,usage_id DESC),'[]')
        FROM (SELECT execution_id,usage_id,customer_id,customer_name,subscription_id,product_name,source_id,source_name,
          requested_model,protocol,status,total_tokens::text,duration_ms,admitted_at,provenance FROM matched
          ORDER BY admitted_at DESC,usage_id DESC LIMIT page_limit OFFSET page_offset) q))
    END INTO result;
  IF result IS NULL THEN RAISE EXCEPTION 'Execution unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.admin_operations_source_health(source_keys uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(r.source_id,jsonb_build_object(
    'latestAt',latest.observed_at,'latestStatus',latest.status,'latestSignal',latest.signal,
    'state',CASE WHEN latest.observed_at IS NULL THEN 'UNOBSERVED'
      WHEN latest.observed_at<=statement_timestamp()-interval '24 hours' THEN 'STALE'
      WHEN latest.status='completed' THEN 'RECENT_SUCCESS' ELSE 'RECENT_PROBLEM' END,
    'lastSuccess',stats.last_success,'lastFailure',stats.last_failure,
    'recentRequests',stats.recent_requests,'recentSuccesses',stats.recent_successes,'recentFailures',stats.recent_failures,
    'authentication',stats.authentication,'authorization',stats.authorization,'rateLimit',stats.rate_limit,
    'quotaExhaustion',stats.quota,'connectionProblems',stats.connection_problems,'timeouts',stats.timeouts,
    'serviceFailures',stats.service_failures)),'{}')
  FROM public.source_readiness r
  CROSS JOIN LATERAL (
    WITH evidence AS MATERIALIZED (
      SELECT o.recorded_at AS observed_at,x.request_id,o.status,
        CASE WHEN o.protocol_issue='SUPPLIER_QUOTA_EXHAUSTED' THEN 'QUOTA_EXHAUSTION'
          WHEN o.http_status=401 THEN 'AUTHENTICATION'
          WHEN o.http_status=403 THEN 'AUTHORIZATION'
          WHEN o.http_status=429 THEN 'RATE_LIMIT'
          WHEN o.http_status BETWEEN 500 AND 599 THEN 'SERVICE_FAILURE'
          WHEN o.status='timeout' THEN 'TIMEOUT'
          WHEN o.protocol_issue='UPSTREAM_OUTCOME_UNCONFIRMED' THEN 'CONNECTION_UNCONFIRMED'
          WHEN o.status='completed' THEN 'SUCCESS' ELSE 'OTHER_FAILURE' END AS signal
      FROM public.subscription_executions x JOIN public.subscription_execution_outcomes o USING (request_id)
      JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
      WHERE x.source_id=r.source_id AND NOT x.synthetic AND f.credential_revision_id=r.credential_revision_id
        AND x.dispatch_id IS NOT NULL AND o.reason NOT IN ('CLIENT_CANCELLED','DISPATCH_DENIED','CANCELLED_BEFORE_DISPATCH')
    )
    SELECT totals.*,latest_row.observed_at,latest_row.status,latest_row.signal
    FROM (SELECT max(observed_at) FILTER (WHERE status='completed') AS last_success,
      max(observed_at) FILTER (WHERE status<>'completed') AS last_failure,
      count(*) FILTER (WHERE recent) AS recent_requests,
      count(*) FILTER (WHERE recent AND status='completed') AS recent_successes,
      count(*) FILTER (WHERE recent AND status<>'completed') AS recent_failures,
      count(*) FILTER (WHERE recent AND signal='AUTHENTICATION') AS authentication,
      count(*) FILTER (WHERE recent AND signal='AUTHORIZATION') AS authorization,
      count(*) FILTER (WHERE recent AND signal='RATE_LIMIT') AS rate_limit,
      count(*) FILTER (WHERE recent AND signal='QUOTA_EXHAUSTION') AS quota,
      count(*) FILTER (WHERE recent AND signal='CONNECTION_UNCONFIRMED') AS connection_problems,
      count(*) FILTER (WHERE recent AND signal='TIMEOUT') AS timeouts,
      count(*) FILTER (WHERE recent AND signal='SERVICE_FAILURE') AS service_failures
    FROM (SELECT e.*,observed_at>statement_timestamp()-interval '24 hours' AS recent FROM evidence e) q) totals
    LEFT JOIN LATERAL (SELECT observed_at,status,signal FROM evidence ORDER BY observed_at DESC,request_id DESC LIMIT 1) latest_row ON true
  ) stats
  CROSS JOIN LATERAL (SELECT stats.observed_at,stats.status,stats.signal) latest
  WHERE cardinality(source_keys) BETWEEN 1 AND 100 AND r.source_id=ANY(source_keys);
$$;

CREATE FUNCTION public.admin_operations_eligible_sources(approved text[])
RETURNS TABLE(source_id uuid,allowance_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT DISTINCT s.id,b.allowance_id
  FROM public.sources s JOIN public.source_readiness r ON r.source_id=s.id
  JOIN public.source_capability_profiles cp ON cp.id=r.current_profile_id
  JOIN public.source_identity_bindings b ON b.source_id=s.id
  JOIN public.plan_versions v ON v.product_id=cp.product_id AND v.publication_status='PUBLISHED'
  CROSS JOIN LATERAL (SELECT hold_seconds FROM public.checkout_policies ORDER BY revision DESC LIMIT 1) policy
  WHERE s.status='ACTIVE' AND public.commerce_catalog_available(v.id)
    AND NOT EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=b.allowance_id
      AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED'))
    AND (public.commerce_compatibility_at(s.id,v.id,approved,statement_timestamp(),
      policy.hold_seconds)->>'preliminaryPublicInventoryEligible')::boolean;
$$;

CREATE FUNCTION public.admin_operations_attention_orders(page_limit integer,page_offset integer,customer_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid operations scope' USING ERRCODE='22023'; END IF;
  WITH matching AS (
    SELECT o.*
    FROM public.commerce_orders o
    WHERE NOT o.synthetic AND NOT o.internal_grant AND (customer_key IS NULL OR o.customer_id=customer_key)
      AND (o.status='PAYMENT_RECONCILIATION' OR EXISTS (
        SELECT 1 FROM public.commerce_payment_facts p WHERE p.order_id=o.id AND p.exception IS NOT NULL))
  )
  SELECT jsonb_build_object('limit',page_limit,'offset',page_offset,'total',(SELECT count(*) FROM matching),
    'data',(SELECT coalesce(jsonb_agg(public.commerce_order_summary(o)||jsonb_build_object(
      'customerName',c.name,'planName',pl.name,'version',pv.version) ORDER BY o.created_at DESC,o.id DESC),'[]')
    FROM (SELECT * FROM matching ORDER BY created_at DESC,id DESC LIMIT page_limit OFFSET page_offset) o
    JOIN public.clients c ON c.id=o.customer_id JOIN public.plans pl ON pl.id=o.plan_id
    JOIN public.plan_versions pv ON pv.id=o.plan_version_id)) INTO result;
  RETURN result;
END $$;

CREATE FUNCTION public.admin_operations_overview(since timestamptz,until_at timestamptz,approved text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (isfinite(since) AND isfinite(until_at) AND until_at>since AND until_at-since<=interval '366 days') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid overview scope' USING ERRCODE='22023'; END IF;
  WITH active AS (
    SELECT e.id,e.client_id,e.expires_at,c.name AS customer_name
    FROM public.entitlements e JOIN public.clients c ON c.id=e.client_id
    WHERE e.commercial_kind='SUBSCRIPTION' AND e.status='ACTIVE' AND e.revoked_at IS NULL
      AND e.starts_at<=statement_timestamp() AND e.expires_at>statement_timestamp()
  ), attention AS (
    SELECT o.id,o.status,c.name AS customer_name,o.created_at,
      EXISTS (SELECT 1 FROM public.commerce_payment_facts p
        WHERE p.order_id=o.id AND p.exception IS NOT NULL) AS payment_exception,
      EXISTS (SELECT 1 FROM public.commerce_payment_facts p WHERE p.order_id=o.id AND NOT EXISTS
        (SELECT 1 FROM public.commerce_fulfillments f WHERE f.payment_id=p.id)) AS outstanding
    FROM public.commerce_orders o JOIN public.clients c ON c.id=o.customer_id
    WHERE NOT o.synthetic AND NOT o.internal_grant
  ), source_counts AS (
    SELECT status,count(*) AS count FROM public.sources GROUP BY status
  )
  SELECT jsonb_build_object('asOf',statement_timestamp(),
    'customers',(SELECT count(*) FROM public.clients),
    'activeCustomers',(SELECT count(*) FROM public.clients WHERE active),
    'activeSubscriptions',(SELECT count(*) FROM active),
    'expiringSubscriptions',(SELECT count(*) FROM active WHERE expires_at<=statement_timestamp()+interval '7 days'),
    'ordersNeedingAttention',(SELECT count(*) FROM attention WHERE outstanding OR status='PAYMENT_RECONCILIATION'),
    'paymentReconciliation',(SELECT count(*) FROM attention WHERE payment_exception OR status='PAYMENT_RECONCILIATION'),
    'outstandingOrders',(SELECT count(*) FROM attention WHERE outstanding),
    'eligibleAllowances',(SELECT count(DISTINCT allowance_id) FROM public.admin_operations_eligible_sources(approved)),
    'sourceInventory',(SELECT coalesce(jsonb_agg(to_jsonb(sc) ORDER BY status),'[]') FROM source_counts sc),
    'revenue',(SELECT coalesce(jsonb_agg(to_jsonb(paid) ORDER BY currency),'[]') FROM (
      SELECT p.currency,sum(p.amount)::text AS amount,count(*) AS payments
      FROM public.commerce_payment_facts p JOIN public.commerce_orders o ON o.id=p.order_id
      WHERE p.verification_method='OWNER_VERIFIED' AND NOT o.synthetic AND NOT o.internal_grant
        AND p.exception IS NULL AND p.succeeded_at>=since AND p.succeeded_at<until_at GROUP BY p.currency
    ) paid),
    'orders',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY created_at DESC,id DESC),'[]') FROM (
      SELECT * FROM attention WHERE outstanding OR status='PAYMENT_RECONCILIATION'
      ORDER BY created_at DESC,id DESC LIMIT 5) q),
    'expiring',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY expires_at,id),'[]') FROM (
      SELECT * FROM active WHERE expires_at<=statement_timestamp()+interval '7 days' ORDER BY expires_at,id LIMIT 5) q),
    'sourceProblems',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.observed_at DESC NULLS LAST,q.id),'[]') FROM (
      SELECT s.id,s.name,d.observed_at,d.outcome AS discovery_issue
      FROM public.source_model_observations d JOIN public.sources s ON s.id=d.source_id
      JOIN public.source_readiness r ON r.source_id=s.id AND r.credential_revision_id=d.revision
      WHERE d.outcome<>'SUCCESS' AND d.observed_at>statement_timestamp()-interval '24 hours'
      UNION ALL
      SELECT s.id,s.name,max(o.recorded_at),'EXECUTION_PROBLEM'
      FROM public.subscription_execution_outcomes o JOIN public.subscription_executions x USING (request_id)
      JOIN public.sources s ON s.id=x.source_id JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
      JOIN public.source_readiness r ON r.source_id=s.id AND r.credential_revision_id=f.credential_revision_id
      WHERE NOT x.synthetic AND x.dispatch_id IS NOT NULL AND o.status IN ('failed','incomplete','timeout')
        AND o.recorded_at>statement_timestamp()-interval '24 hours'
      GROUP BY s.id,s.name
      ORDER BY observed_at DESC NULLS LAST,id LIMIT 5) q)) INTO result;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.admin_operations_executions(text,uuid,timestamptz,timestamptz,jsonb,integer,integer),
  public.admin_operations_source_health(uuid[]),public.admin_operations_overview(timestamptz,timestamptz,text[]),
  public.admin_operations_eligible_sources(text[]),public.admin_operations_attention_orders(integer,integer,uuid) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.admin_operations_executions(text,uuid,timestamptz,timestamptz,jsonb,integer,integer),
      public.admin_operations_source_health(uuid[]),public.admin_operations_overview(timestamptz,timestamptz,text[]),
      public.admin_operations_eligible_sources(text[]),public.admin_operations_attention_orders(integer,integer,uuid) TO source_admin;
  END IF;
END $$;
