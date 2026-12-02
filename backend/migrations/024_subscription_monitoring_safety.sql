-- Extend the Admin projection. Existing Customer column grants are retained.
CREATE OR REPLACE VIEW public.subscription_execution_usage AS
SELECT x.request_id,x.execution_id,x.customer_id,x.key_id,x.allocation_id,f.entitlement_id,
  x.source_id,x.assignment_id,x.plan_version_id,x.public_model,x.admitted_at,x.deadline,
  x.dispatch_id IS NOT NULL AS intent_committed,true AS synthetic,r.status,r.http_status,r.duration_ms,
  r.input_tokens,r.output_tokens,r.total_tokens,r.completed_at,z.reason AS outcome_reason,
  CASE WHEN z.request_id IS NOT NULL AND z.outcome_request_id IS NULL THEN 'incomplete'
    WHEN z.outcome_request_id IS NOT NULL THEN o.usage_state END AS usage_state,
  CASE WHEN z.request_id IS NOT NULL THEN 'finalized' WHEN o.request_id IS NOT NULL THEN 'recorded'
    ELSE 'awaiting_outcome' END AS persistence_state,
  coalesce(o.late,false) AS late_evidence,retry.failures AS recovery_failures,retry.retry_at,
  CASE WHEN o.request_id IS NOT NULL THEN jsonb_build_object(
    'status',o.status,'reason',o.reason,'usage_state',o.usage_state,
    'input_tokens',o.input_tokens::text,'output_tokens',o.output_tokens::text,'total_tokens',o.total_tokens::text,
    'http_status',o.http_status,'duration_ms',o.duration_ms,'recorded_at',o.recorded_at,
    'evidence_version',o.evidence_version,'late',o.late,
    'applied_to_request',coalesce(z.outcome_request_id=o.request_id,false)
  ) END AS observed_outcome
FROM public.subscription_executions x
JOIN public.api_requests r ON r.id=x.request_id
JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
LEFT JOIN public.subscription_execution_outcomes o ON o.request_id=x.request_id
LEFT JOIN public.subscription_execution_finalizations z ON z.request_id=x.request_id
LEFT JOIN public.subscription_execution_retries retry ON retry.request_id=x.request_id;
