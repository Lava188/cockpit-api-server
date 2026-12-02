-- Acceptance correction: recovery needs durable authority beyond a persisted candidate.
-- Existing 009 rows remain unready, including JSON: old observations do not prove a closed lifecycle.
-- Terminal financial rows are neither reopened nor rewritten.
ALTER TABLE public.request_billing ADD COLUMN recovery_evidence_ready boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.billing_guard_attribution() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR (to_jsonb(NEW)-'request_reference'-'dispatch_intent_at'-'observed_at'-'finalized_at'-'actual_charge_units'-'charged_units'-'reason'-'usage_conflict'-'evidence_overflow'-'evidence_incomplete'-'recovery_attempts'-'recovery_retry_at'-'recovery_error_code'-'recovery_evidence_ready')
    IS DISTINCT FROM (to_jsonb(OLD)-'request_reference'-'dispatch_intent_at'-'observed_at'-'finalized_at'-'actual_charge_units'-'charged_units'-'reason'-'usage_conflict'-'evidence_overflow'-'evidence_incomplete'-'recovery_attempts'-'recovery_retry_at'-'recovery_error_code'-'recovery_evidence_ready')
    THEN RAISE EXCEPTION 'Immutable billing attribution'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.billing_observe_batch(rid uuid, execution uuid, origin text,
 ins bigint[], outs bigint[], reference text, incomplete boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE; first_in bigint; first_out bigint; i integer; conflict boolean:=false; overflowed boolean:=false;
BEGIN
 SELECT * INTO b FROM public.request_billing WHERE request_id=rid AND execution_id=execution AND dispatch_intent_at IS NOT NULL FOR UPDATE;
 IF NOT FOUND OR origin NOT IN ('JSON','SSE') OR ins IS NULL OR outs IS NULL OR incomplete IS NULL
   OR cardinality(ins)<>cardinality(outs) OR cardinality(ins)>9
   THEN RAISE EXCEPTION 'Observation denied'; END IF;
 SELECT input_tokens,output_tokens INTO first_in,first_out FROM public.billing_evidence WHERE request_id=rid ORDER BY id LIMIT 1;
 IF first_in IS NULL AND cardinality(ins)>0 THEN first_in:=ins[1];first_out:=outs[1]; END IF;
 FOR i IN 1..cardinality(ins) LOOP
  IF ins[i] IS NULL OR outs[i] IS NULL OR ins[i]<0 OR outs[i]<0 OR ins[i]>9007199254740991 OR outs[i]>9007199254740991 THEN RAISE EXCEPTION 'Invalid usage'; END IF;
  conflict:=conflict OR (ins[i],outs[i]) IS DISTINCT FROM (first_in,first_out);
 END LOOP;
 -- This flag survives an injected insert failure in the nested subtransaction.
 UPDATE public.request_billing SET usage_conflict=usage_conflict OR conflict,
   evidence_incomplete=evidence_incomplete OR incomplete,
   recovery_evidence_ready=CASE WHEN finalized_at IS NOT NULL THEN recovery_evidence_ready ELSE false END,
   actual_charge_units=CASE WHEN finalized_at IS NULL AND (conflict OR incomplete) THEN NULL ELSE actual_charge_units END
   WHERE request_id=rid;
 IF b.finalized_at IS NULL AND (conflict OR incomplete) THEN
  UPDATE public.api_requests SET input_tokens=NULL,output_tokens=NULL,total_tokens=NULL WHERE id=rid;
 END IF;
 BEGIN
  FOR i IN 1..cardinality(ins) LOOP
   IF NOT EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND source=origin
     AND input_tokens=ins[i] AND output_tokens=outs[i] AND evidence_reference=reference) THEN
    IF (SELECT count(*) FROM public.billing_evidence WHERE request_id=rid)>=8 THEN overflowed:=true;
    ELSE INSERT INTO public.billing_evidence(request_id,source,input_tokens,output_tokens,evidence_reference)
      VALUES(rid,origin,ins[i],outs[i],reference); END IF;
   END IF;
  END LOOP;
 EXCEPTION WHEN OTHERS THEN
  UPDATE public.request_billing SET evidence_incomplete=true,actual_charge_units=CASE WHEN finalized_at IS NULL THEN NULL ELSE actual_charge_units END,
   reason=CASE WHEN finalized_at IS NULL THEN CASE WHEN usage_conflict THEN 'CONFLICTING_USAGE' ELSE 'EVIDENCE_INCOMPLETE' END ELSE reason END WHERE request_id=rid;
  UPDATE public.api_requests SET billing_status='RECONCILIATION_REQUIRED',input_tokens=NULL,output_tokens=NULL,total_tokens=NULL WHERE id=rid AND b.finalized_at IS NULL;
  RETURN false;
 END;
 UPDATE public.request_billing SET evidence_overflow=evidence_overflow OR overflowed,
  actual_charge_units=CASE WHEN overflowed AND finalized_at IS NULL THEN NULL ELSE actual_charge_units END,
  recovery_evidence_ready=CASE WHEN finalized_at IS NOT NULL THEN recovery_evidence_ready
    ELSE origin='JSON' AND NOT usage_conflict AND NOT evidence_incomplete AND NOT evidence_overflow AND NOT overflowed
      AND cardinality(ins)>0 END WHERE request_id=rid;
 RETURN true;
END $$;

CREATE FUNCTION public.billing_complete_evidence(rid uuid, execution uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE;
BEGIN
 SELECT * INTO b FROM public.request_billing WHERE request_id=rid FOR UPDATE;
 IF NOT FOUND OR b.execution_id IS DISTINCT FROM execution OR b.dispatch_intent_at IS NULL THEN
  RAISE EXCEPTION 'Evidence completion denied';
 END IF;
 IF b.finalized_at IS NOT NULL THEN RETURN true; END IF;
 IF b.usage_conflict OR b.evidence_incomplete OR b.evidence_overflow
   OR NOT EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid)
   OR EXISTS(SELECT 1 FROM public.billing_evidence x JOIN public.billing_evidence y ON y.request_id=x.request_id
     WHERE x.request_id=rid AND (x.input_tokens,x.output_tokens) IS DISTINCT FROM (y.input_tokens,y.output_tokens))
   THEN RETURN false; END IF;
 UPDATE public.request_billing SET recovery_evidence_ready=true,observed_at=NULL WHERE request_id=rid;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.billing_complete_evidence(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.billing_recover(batch integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1s' AS $$
DECLARE candidate record; b public.request_billing%ROWTYPE; current_request public.api_requests%ROWTYPE; count integer:=0; error_code text; started_at timestamptz:=clock_timestamp();
BEGIN
 IF batch IS NULL OR batch NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid recovery batch'; END IF;
 IF NOT pg_try_advisory_xact_lock(725190134) THEN RETURN 0; END IF;
 FOR candidate IN SELECT rb.request_id,rb.entitlement_id FROM public.request_billing rb JOIN public.api_requests a ON a.id=rb.request_id
  WHERE rb.finalized_at IS NULL AND rb.execution_deadline<=clock_timestamp()
   AND (rb.recovery_retry_at IS NULL OR rb.recovery_retry_at<=clock_timestamp())
   AND (a.billing_status='RESERVED' OR (rb.observed_at IS NULL AND EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rb.request_id)))
  ORDER BY rb.execution_deadline,rb.request_id LIMIT batch
 LOOP
  EXIT WHEN clock_timestamp()-started_at>=interval '5 seconds';
  BEGIN
   PERFORM 1 FROM public.entitlements WHERE id=candidate.entitlement_id FOR UPDATE;
   SELECT * INTO b FROM public.request_billing WHERE request_id=candidate.request_id FOR UPDATE;
   SELECT * INTO current_request FROM public.api_requests WHERE id=candidate.request_id;
   IF b.finalized_at IS NULL AND b.execution_deadline<=clock_timestamp() THEN
    IF NOT b.recovery_evidence_ready AND EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=b.request_id)
      AND NOT (b.usage_conflict OR b.evidence_incomplete OR b.evidence_overflow) THEN
     -- A persisted candidate is not authority to collect while its lifecycle was unfinished.
     -- No best-effort write after a failed observation is required for this fence.
     UPDATE public.request_billing SET evidence_incomplete=true,actual_charge_units=NULL,
       reason='EVIDENCE_NOT_SEALED',observed_at=clock_timestamp() WHERE request_id=b.request_id;
     UPDATE public.api_requests SET billing_status='RECONCILIATION_REQUIRED',
       input_tokens=NULL,output_tokens=NULL,total_tokens=NULL,
       status=CASE WHEN current_request.status='started' THEN 'incomplete' ELSE current_request.status END,
       completed_at=coalesce(completed_at,clock_timestamp()) WHERE id=b.request_id;
    ELSE
     PERFORM public.billing_finish(b.request_id,CASE WHEN current_request.status='started' THEN 'incomplete' ELSE current_request.status END,
       current_request.http_status,current_request.duration_ms,'RECOVERY_UNKNOWN');
    END IF;
    UPDATE public.request_billing SET recovery_retry_at=NULL,recovery_error_code=NULL WHERE request_id=b.request_id;
    count:=count+1;
   END IF;
  EXCEPTION WHEN OTHERS THEN
   GET STACKED DIAGNOSTICS error_code=RETURNED_SQLSTATE;
   BEGIN
    UPDATE public.request_billing SET recovery_attempts=least(recovery_attempts,1000000)+1,
      recovery_retry_at=clock_timestamp()+interval '30 seconds',recovery_error_code=error_code WHERE request_id=candidate.request_id;
   EXCEPTION WHEN OTHERS THEN
    RAISE LOG 'Billing recovery metadata unavailable for request %',candidate.request_id;
   END;
  END;
 END LOOP;
 RETURN count;
END $$;
