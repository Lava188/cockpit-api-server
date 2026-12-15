-- R4 (f1dd3ce) evidence-horizon wrapper from 048, verbatim except its name. Test-only: installed in a disposable
-- database by procurement-r6-execution.test.cjs to compare the accepted 036 execution body + R4 wrapper with R6.
CREATE FUNCTION public.r4_commerce_compatibility_at(source_key uuid, version_key uuid, approved_endpoints text[],
  checked timestamptz, hold_seconds integer, original_deadline timestamptz DEFAULT NULL, minimum_margin integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  result jsonb;
  required_until timestamptz;
  profile_key uuid;
  policy public.source_provider_policies%ROWTYPE;
  reviewed timestamptz;
  kinds text[];
BEGIN
  result := public.commerce_compatibility_base(source_key,version_key,approved_endpoints,checked,hold_seconds,
    original_deadline,minimum_margin);
  -- R2-04: besides an explicit request, the rule applies only to the evaluation of one specific horizon
  -- checkout: its pre-checkout (deadline = its payment deadline) or its fulfillment (deadline = its verified
  -- payment time). A Source that once carried a horizon checkout is evaluated normally afterwards.
  IF coalesce(current_setting('shoptns.evidence_horizon',true),'')<>'on' AND (original_deadline IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
      WHERE t.evidence_horizon AND o.source_id=source_key AND o.plan_version_id=version_key
        AND (o.payment_deadline=original_deadline OR EXISTS (SELECT 1 FROM public.commerce_payment_facts f
          WHERE f.order_id=o.id AND f.succeeded_at=original_deadline)))) THEN
    RETURN result;
  END IF;
  required_until := (result->>'requiredValidUntil')::timestamptz;
  profile_key := (result->>'profileId')::uuid;
  SELECT p.* INTO policy FROM public.source_identity_bindings b
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm) WHERE b.source_id=source_key;
  SELECT verified_at INTO reviewed FROM public.source_profile_reviews WHERE profile_id=profile_key AND verdict='APPROVED';
  kinds := ARRAY['IDENTITY','INDEPENDENCE','PRODUCT_TIER','AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY',
    'COMMERCIAL_AUTHORIZATION',(SELECT CASE v.model_access_policy WHEN 'INHERIT_SOURCE' THEN 'RESPONSES_PROTOCOL' ELSE 'MODEL_MAPPINGS' END
      FROM public.plan_versions v WHERE v.id=version_key)];
  IF required_until IS NULL OR profile_key IS NULL OR policy.provider IS NULL OR EXISTS (
    SELECT 1 FROM unnest(kinds) k WHERE NOT EXISTS (
      SELECT 1 FROM public.source_profile_evidence e WHERE e.profile_id=profile_key AND e.kind=k
        AND e.method=(CASE WHEN policy.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
        AND e.valid_until>required_until
        AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,reviewed,checked,policy.max_evidence_age_seconds)))
  THEN
    result := result||jsonb_build_object('preliminaryCandidate',false,'preliminaryPublicInventoryEligible',false,
      'operationallyEligible',false,'evidenceHorizon',required_until,
      'operationalReasons',coalesce(result->'operationalReasons','[]'::jsonb)||'["EVIDENCE_HORIZON_INSUFFICIENT"]'::jsonb);
  END IF;
  RETURN result||jsonb_build_object('evidenceHorizonApplied',true);
END $$;
