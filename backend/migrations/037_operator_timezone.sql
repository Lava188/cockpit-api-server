-- Preserve the existing signature and default UTC bucketing.
CREATE OR REPLACE FUNCTION public.admin_operations_executions(kind text, execution_key uuid,
  since timestamptz, until_at timestamptz, filters jsonb, page_limit integer, page_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (kind IN ('history','analytics','detail') AND page_limit BETWEEN 1 AND 100
    AND page_offset BETWEEN 0 AND 100000
    AND coalesce(filters->>'timeZone','UTC') IN ('UTC','Asia/Ho_Chi_Minh') AND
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
    FROM (SELECT m.*,(admitted_at AT TIME ZONE coalesce(filters->>'timeZone','UTC'))::date AS day FROM matched m WHERE kind='analytics') q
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
