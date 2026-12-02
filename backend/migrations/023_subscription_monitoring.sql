-- Synthetic execution evidence and metadata-only recovery.
ALTER TABLE public.subscription_executions
  ADD UNIQUE (request_id,execution_id,process_id),
  ADD UNIQUE (request_id,dispatch_id);

CREATE TABLE public.subscription_execution_outcomes (
  request_id uuid PRIMARY KEY,
  execution_id uuid NOT NULL,
  process_id uuid NOT NULL,
  dispatch_id uuid,
  evidence_version smallint NOT NULL DEFAULT 1 CHECK (evidence_version=1),
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  late boolean NOT NULL,
  status text NOT NULL,
  reason text NOT NULL,
  http_status integer CHECK (http_status BETWEEN 100 AND 599),
  duration_ms integer CHECK (duration_ms BETWEEN 0 AND 3600000),
  usage_state text NOT NULL CHECK (usage_state IN ('valid','missing','invalid','conflicting','incomplete')),
  input_tokens bigint,
  output_tokens bigint,
  total_tokens bigint,
  FOREIGN KEY (request_id,execution_id,process_id)
    REFERENCES public.subscription_executions(request_id,execution_id,process_id),
  FOREIGN KEY (request_id,dispatch_id) REFERENCES public.subscription_executions(request_id,dispatch_id),
  CHECK ((CASE WHEN usage_state='valid' THEN input_tokens BETWEEN 0 AND 9007199254740991
    AND output_tokens BETWEEN 0 AND 9007199254740991
    AND total_tokens::numeric=input_tokens::numeric+output_tokens::numeric
    ELSE input_tokens IS NULL AND output_tokens IS NULL AND total_tokens IS NULL END) IS TRUE),
  CHECK (CASE reason
    WHEN 'TERMINAL_COMPLETED' THEN status='completed' AND dispatch_id IS NOT NULL AND http_status BETWEEN 200 AND 299
      AND usage_state<>'incomplete'
    WHEN 'UPSTREAM_FAILED' THEN status='failed' AND dispatch_id IS NOT NULL AND http_status IS NOT NULL
    WHEN 'UPSTREAM_INCOMPLETE' THEN status='incomplete' AND dispatch_id IS NOT NULL
    WHEN 'STREAM_INCOMPLETE' THEN status='incomplete' AND dispatch_id IS NOT NULL AND usage_state<>'valid'
    WHEN 'CLIENT_CANCELLED' THEN status='cancelled' AND dispatch_id IS NOT NULL AND usage_state<>'valid'
    WHEN 'DEADLINE_EXCEEDED' THEN status='timeout' AND dispatch_id IS NOT NULL AND usage_state<>'valid'
    WHEN 'TRANSPORT_FAILED' THEN status IN ('failed','incomplete') AND dispatch_id IS NOT NULL AND usage_state<>'valid'
    WHEN 'CANCELLED_BEFORE_DISPATCH' THEN status='cancelled' AND dispatch_id IS NULL AND usage_state='incomplete' AND http_status IS NULL
    WHEN 'DISPATCH_DENIED' THEN status='failed' AND dispatch_id IS NULL AND usage_state='incomplete' AND http_status IS NULL
    ELSE false END IS TRUE)
);

CREATE TRIGGER subscription_execution_outcome_immutable
BEFORE UPDATE OR DELETE ON public.subscription_execution_outcomes
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.subscription_execution_finalizations (
  request_id uuid PRIMARY KEY REFERENCES public.subscription_executions(request_id),
  outcome_request_id uuid REFERENCES public.subscription_execution_outcomes(request_id),
  reason text NOT NULL,
  finalized_at timestamptz NOT NULL,
  CHECK ((outcome_request_id=request_id) IS TRUE OR
    (outcome_request_id IS NULL AND reason IN ('DEADLINE_EXCEEDED_BEFORE_DISPATCH','EXECUTION_OUTCOME_UNKNOWN')))
);
CREATE TRIGGER subscription_execution_finalization_immutable
BEFORE UPDATE OR DELETE ON public.subscription_execution_finalizations
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.subscription_execution_retries (
  request_id uuid PRIMARY KEY REFERENCES public.subscription_executions(request_id),
  failures integer NOT NULL CHECK (failures BETWEEN 1 AND 31),
  retry_at timestamptz NOT NULL
);

CREATE INDEX subscription_execution_deadline ON public.subscription_executions(deadline,request_id);

CREATE FUNCTION public.subscription_record_fixture(rid uuid,eid uuid,owner_id uuid,did uuid,
  result_status text,result_reason text,http integer,duration integer,quality text,
  tokens_in bigint,tokens_out bigint,tokens_total bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE x public.subscription_executions%ROWTYPE;
  evidence public.subscription_execution_outcomes%ROWTYPE;
BEGIN
  SELECT * INTO STRICT x FROM public.subscription_executions
    WHERE request_id=rid AND execution_id=eid AND process_id=owner_id FOR UPDATE;
  IF x.dispatch_id IS DISTINCT FROM did THEN RETURN false; END IF;
  SELECT * INTO evidence FROM public.subscription_execution_outcomes WHERE request_id=rid;
  IF FOUND THEN
    IF (evidence.status,evidence.reason,evidence.http_status,evidence.duration_ms,evidence.usage_state,
        evidence.input_tokens,evidence.output_tokens,evidence.total_tokens)
      IS DISTINCT FROM (result_status,result_reason,http,duration,quality,tokens_in,tokens_out,tokens_total)
    THEN RAISE EXCEPTION 'Conflicting outcome observation' USING ERRCODE='23505'; END IF;
    RETURN true;
  END IF;
  INSERT INTO public.subscription_execution_outcomes(request_id,execution_id,process_id,dispatch_id,late,
    status,reason,http_status,duration_ms,usage_state,input_tokens,output_tokens,total_tokens)
    SELECT rid,eid,owner_id,did,r.status<>'started',result_status,result_reason,http,duration,quality,
      tokens_in,tokens_out,tokens_total FROM public.api_requests r WHERE r.id=rid;
  RETURN true;
END $$;

-- Lock order for all mutations is execution followed by request. No network I/O here.
CREATE FUNCTION public.subscription_apply_outcome(rid uuid,allow_deadline boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  x public.subscription_executions%ROWTYPE;
  evidence public.subscription_execution_outcomes%ROWTYPE;
  request_status text;
  terminal_status text;
  terminal_reason text;
  evidence_id uuid;
  finalized timestamptz;
BEGIN
  SELECT * INTO STRICT x FROM public.subscription_executions WHERE request_id=rid FOR UPDATE;
  SELECT status INTO STRICT request_status FROM public.api_requests WHERE id=rid FOR UPDATE;
  IF request_status<>'started' THEN RETURN false; END IF;
  SELECT * INTO evidence FROM public.subscription_execution_outcomes WHERE request_id=rid AND NOT late;
  IF FOUND THEN
    terminal_status:=evidence.status;
    terminal_reason:=evidence.reason;
    evidence_id:=rid;
  ELSIF allow_deadline AND clock_timestamp()>=x.deadline THEN
    terminal_status:=CASE WHEN x.dispatch_id IS NULL THEN 'timeout' ELSE 'incomplete' END;
    terminal_reason:=CASE WHEN x.dispatch_id IS NULL THEN 'DEADLINE_EXCEEDED_BEFORE_DISPATCH' ELSE 'EXECUTION_OUTCOME_UNKNOWN' END;
  ELSE RETURN false;
  END IF;
  finalized:=clock_timestamp();
  UPDATE public.api_requests SET status=terminal_status,http_status=evidence.http_status,
    duration_ms=evidence.duration_ms,input_tokens=evidence.input_tokens,output_tokens=evidence.output_tokens,
    total_tokens=evidence.total_tokens,completed_at=finalized WHERE id=rid;
  INSERT INTO public.subscription_execution_finalizations VALUES(rid,evidence_id,terminal_reason,finalized);
  DELETE FROM public.subscription_execution_retries WHERE request_id=rid;
  RETURN true;
END $$;

CREATE FUNCTION public.subscription_finalize_fixture(rid uuid,eid uuid,owner_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.subscription_executions
    WHERE request_id=rid AND execution_id=eid AND process_id=owner_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.subscription_apply_outcome(rid,false);
  RETURN EXISTS (SELECT 1 FROM public.subscription_execution_finalizations
    WHERE request_id=rid AND outcome_request_id=rid);
END $$;

CREATE FUNCTION public.subscription_recovery_candidates_fixture(batch integer) RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (batch BETWEEN 1 AND 100) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid recovery batch'; END IF;
  RETURN QUERY SELECT x.request_id
    FROM public.subscription_executions x JOIN public.api_requests r ON r.id=x.request_id
    LEFT JOIN public.subscription_execution_retries retry ON retry.request_id=x.request_id
    LEFT JOIN public.subscription_execution_outcomes o ON o.request_id=x.request_id
    WHERE r.status='started' AND (retry.retry_at IS NULL OR retry.retry_at<=statement_timestamp())
      AND (o.request_id IS NOT NULL OR x.deadline<=statement_timestamp())
    ORDER BY coalesce(retry.retry_at,least(x.deadline,o.recorded_at)),x.request_id
    LIMIT batch FOR UPDATE OF x SKIP LOCKED;
END $$;

CREATE FUNCTION public.subscription_recover_fixture(rid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.subscription_executions WHERE request_id=rid FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.subscription_execution_retries
    WHERE request_id=rid AND retry_at>clock_timestamp()) THEN RETURN false; END IF;
  RETURN public.subscription_apply_outcome(rid,true);
END $$;

CREATE FUNCTION public.subscription_retry_fixture(rid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE attempts integer;
BEGIN
  PERFORM 1 FROM public.subscription_executions WHERE request_id=rid FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.api_requests WHERE id=rid AND status='started') THEN RETURN false; END IF;
  SELECT failures INTO attempts FROM public.subscription_execution_retries WHERE request_id=rid;
  IF EXISTS (SELECT 1 FROM public.subscription_execution_retries WHERE request_id=rid AND retry_at>clock_timestamp())
    THEN RETURN false; END IF;
  attempts:=least(coalesce(attempts,0)+1,31);
  INSERT INTO public.subscription_execution_retries VALUES(rid,attempts,
    clock_timestamp()+least(300,30*(1 << least(attempts-1,4)))*interval '1 second')
    ON CONFLICT(request_id) DO UPDATE SET failures=excluded.failures,retry_at=excluded.retry_at;
  RETURN true;
END $$;

CREATE FUNCTION public.subscription_models_fixture(who uuid,key_identity uuid,approved text[]) RETURNS SETOF text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE eligible jsonb;
  listed_at timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  IF NOT public.subscription_execution_lock_identity(who,key_identity) THEN RETURN; END IF;
  SELECT jsonb_object_agg(model,until_at) INTO eligible FROM (
    SELECT m.public_model_id AS model,max(candidate.valid_until) AS until_at FROM public.commerce_fulfillments f
    JOIN public.api_keys k ON k.id=key_identity AND k.client_id=f.customer_id
    JOIN public.plan_version_models rights ON rights.plan_version_id=f.plan_version_id
    JOIN public.product_models m ON m.id=rights.product_model_id
    JOIN public.plan_versions v ON (v.id,v.product_id)=(f.plan_version_id,f.product_id)
    CROSS JOIN LATERAL public.subscription_execution_candidate(who,key_identity,f.id,m.public_model_id,approved) candidate
    WHERE f.customer_id=who AND rights.commercial_kind='SUBSCRIPTION'
      AND v.commercial_kind='SUBSCRIPTION' AND v.publication_status IN ('PUBLISHED','RETIRED')
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (SELECT 1 FROM public.entitlements preferred
        WHERE (preferred.id,preferred.client_id)=(k.preferred_entitlement_id,who)))
    GROUP BY m.public_model_id
  ) models;
  listed_at:=clock_timestamp();
  RETURN QUERY SELECT key FROM jsonb_each_text(eligible)
    WHERE value::timestamptz>listed_at ORDER BY key;
END $$;

CREATE VIEW public.subscription_execution_usage AS
SELECT x.request_id,x.execution_id,x.customer_id,x.key_id,x.allocation_id,f.entitlement_id,
  x.source_id,x.assignment_id,x.plan_version_id,x.public_model,x.admitted_at,x.deadline,
  x.dispatch_id IS NOT NULL AS intent_committed,true AS synthetic,r.status,r.http_status,r.duration_ms,
  r.input_tokens,r.output_tokens,r.total_tokens,r.completed_at,z.reason AS outcome_reason,
  CASE WHEN z.request_id IS NOT NULL AND z.outcome_request_id IS NULL THEN 'incomplete'
    WHEN z.outcome_request_id IS NOT NULL THEN o.usage_state END AS usage_state,
  CASE WHEN z.request_id IS NOT NULL THEN 'finalized' WHEN o.request_id IS NOT NULL THEN 'recorded'
    ELSE 'awaiting_outcome' END AS persistence_state,
  coalesce(o.late,false) AS late_evidence,retry.failures AS recovery_failures,retry.retry_at
FROM public.subscription_executions x
JOIN public.api_requests r ON r.id=x.request_id
JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
LEFT JOIN public.subscription_execution_outcomes o ON o.request_id=x.request_id
LEFT JOIN public.subscription_execution_finalizations z ON z.request_id=x.request_id
LEFT JOIN public.subscription_execution_retries retry ON retry.request_id=x.request_id;

CREATE OR REPLACE FUNCTION public.subscription_dispatch_fixture(rid uuid,eid uuid,owner_id uuid,digest text,approved text[])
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
  PERFORM 1 FROM public.api_requests WHERE api_requests.id=rid AND status='started' FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.subscription_execution_outcomes WHERE request_id=rid) THEN RETURN; END IF;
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

CREATE OR REPLACE FUNCTION public.subscription_executions_read(page_limit integer,page_offset integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid execution page' USING ERRCODE='22023'; END IF;
  RETURN (SELECT jsonb_build_object('data',coalesce(jsonb_agg(to_jsonb(r) ||
    jsonb_build_object('input_tokens',r.input_tokens::text,'output_tokens',r.output_tokens::text,'total_tokens',r.total_tokens::text)
    ORDER BY r.admitted_at DESC,r.request_id DESC),'[]'),
    'limit',page_limit,'offset',page_offset) FROM (
    SELECT * FROM public.subscription_execution_usage x
    ORDER BY x.admitted_at DESC,x.request_id DESC LIMIT page_limit OFFSET page_offset
  ) r);
END $$;

REVOKE ALL ON public.subscription_execution_outcomes,public.subscription_execution_finalizations,
  public.subscription_execution_retries,public.subscription_execution_usage FROM PUBLIC;
REVOKE ALL ON FUNCTION public.subscription_record_fixture(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint),
  public.subscription_apply_outcome(uuid,boolean),public.subscription_finalize_fixture(uuid,uuid,uuid),
  public.subscription_recovery_candidates_fixture(integer),public.subscription_recover_fixture(uuid),
  public.subscription_retry_fixture(uuid),public.subscription_models_fixture(uuid,uuid,text[]) FROM PUBLIC;
