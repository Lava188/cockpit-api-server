-- Final static review corrections. 001-008 remain immutable.
ALTER TABLE public.request_billing
 ADD COLUMN usage_conflict boolean NOT NULL DEFAULT false,
 ADD COLUMN evidence_overflow boolean NOT NULL DEFAULT false,
 ADD COLUMN evidence_incomplete boolean NOT NULL DEFAULT false,
 ADD COLUMN recovery_attempts integer NOT NULL DEFAULT 0 CHECK(recovery_attempts>=0),
 ADD COLUMN recovery_retry_at timestamptz,
 ADD COLUMN recovery_error_code text CHECK(recovery_error_code ~ '^[A-Z0-9]{5}$');
ALTER TABLE public.billing_evidence ADD CONSTRAINT billing_evidence_identity_request UNIQUE(id,request_id);
ALTER TABLE public.billing_resolutions
 ADD COLUMN selected_evidence_id bigint,
 ADD COLUMN requested_evidence_id bigint,
 ADD COLUMN conflict_acknowledged boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT resolution_selected_evidence FOREIGN KEY(selected_evidence_id,request_id) REFERENCES public.billing_evidence(id,request_id);
CREATE INDEX billing_recovery_retry ON public.request_billing(recovery_retry_at,execution_deadline,request_id) WHERE finalized_at IS NULL;


CREATE OR REPLACE FUNCTION public.billing_guard_attribution() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR (to_jsonb(NEW)-'request_reference'-'dispatch_intent_at'-'observed_at'-'finalized_at'-'actual_charge_units'-'charged_units'-'reason'-'usage_conflict'-'evidence_overflow'-'evidence_incomplete'-'recovery_attempts'-'recovery_retry_at'-'recovery_error_code')
    IS DISTINCT FROM (to_jsonb(OLD)-'request_reference'-'dispatch_intent_at'-'observed_at'-'finalized_at'-'actual_charge_units'-'charged_units'-'reason'-'usage_conflict'-'evidence_overflow'-'evidence_incomplete'-'recovery_attempts'-'recovery_retry_at'-'recovery_error_code')
    THEN RAISE EXCEPTION 'Immutable billing attribution'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.billing_admit(rid uuid, customer uuid, key_id uuid, package_id uuid,
  model_id uuid, tariff uuid, source uuid, assignment uuid, estimate bigint, cap bigint,
  margin integer, execution uuid, timeout_ms integer, approved_bases text[])
RETURNS public.request_billing LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE; e public.entitlements%ROWTYPE; k public.api_keys%ROWTYPE;
  m public.product_models%ROWTYPE; mapping text; units bigint; calculated numeric; reservation public.credit_reservations%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(725190133);
  PERFORM 1 FROM public.clients WHERE id=customer AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  SELECT * INTO k FROM public.api_keys WHERE id=key_id AND client_id=customer FOR SHARE;
  SELECT * INTO e FROM public.entitlements WHERE id=package_id AND client_id=customer FOR UPDATE;
  SELECT * INTO b FROM public.request_billing WHERE request_id=rid;
  IF FOUND THEN
    IF (b.client_id,b.api_key_id,b.entitlement_id,b.product_model_id,b.tariff_id,b.source_id,b.assignment_id,b.estimated_input_tokens,b.output_cap,b.safety_margin_bps,b.execution_id)
      IS DISTINCT FROM (customer,key_id,package_id,model_id,tariff,source,assignment,estimate,cap,margin,execution)
      THEN RAISE EXCEPTION 'Admission replay conflict' USING ERRCODE='23505'; END IF;
    RETURN b;
  END IF;
  IF e.id IS NULL OR k.id IS NULL OR NOT k.active OR k.revoked_at IS NOT NULL
    OR (NOT k.auto_switch AND k.preferred_entitlement_id IS DISTINCT FROM package_id)
    OR estimate IS NULL OR estimate NOT BETWEEN 1 AND 1000000 OR cap IS NULL OR cap NOT BETWEEN 1 AND 1000000
    OR margin IS NULL OR margin NOT BETWEEN 0 AND 10000 OR timeout_ms IS NULL OR timeout_ms NOT BETWEEN 10 AND 3600000
    THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  SELECT * INTO m FROM public.product_models WHERE id=model_id AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  PERFORM 1 FROM public.products WHERE id=m.product_id AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  PERFORM 1 FROM public.source_assignments WHERE id=assignment AND client_id=customer AND source_id=source AND ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  PERFORM 1 FROM public.sources WHERE id=source AND status='ACTIVE' AND base_url=ANY(approved_bases) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  SELECT upstream_model_id INTO mapping FROM public.source_model_mappings WHERE source_id=source AND product_model_id=model_id AND active FOR SHARE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.sources WHERE id=source AND mapping=ANY(supported_models))
    OR EXISTS(SELECT 1 FROM public.source_assignments WHERE source_id=source AND client_id<>customer)
    OR EXISTS(SELECT 1 FROM public.sources WHERE id=source AND expires_at<=clock_timestamp())
    OR k.expires_at<=clock_timestamp() OR e.status<>'ACTIVE' OR e.starts_at>clock_timestamp() OR e.expires_at<=clock_timestamp()
    THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  SELECT greatest(1,div((estimate::numeric*t.input_rate_units+cap::numeric*t.output_rate_units)*(10000+margin)+9999999999,10000000000))
    INTO calculated FROM public.plan_version_models r JOIN public.model_tariffs t ON t.id=r.tariff_id
    WHERE r.plan_version_id=e.plan_version_id AND r.product_model_id=model_id AND r.tariff_id=tariff;
  IF calculated IS NULL OR calculated>9223372036854775807 THEN RAISE EXCEPTION 'Reservation overflow or missing tariff' USING ERRCODE='22003'; END IF;
  units:=calculated::bigint;
  reservation := public.catalog_reserve(package_id,rid::text,model_id,tariff,units);
  INSERT INTO public.api_requests(id,client_id,api_key_id,endpoint,requested_model,status,source_id,source_assignment_id,billing_status)
    VALUES(rid,customer,key_id,'/v1/responses',m.public_model_id,'started',source,assignment,'RESERVED');
  INSERT INTO public.request_billing(request_id,client_id,api_key_id,source_id,assignment_id,entitlement_id,plan_version_id,product_model_id,tariff_id,public_model_id,upstream_model_id,reservation_id,estimated_input_tokens,output_cap,safety_margin_bps,reserved_units,execution_id,execution_deadline)
    VALUES(rid,customer,key_id,source,assignment,package_id,e.plan_version_id,model_id,tariff,m.public_model_id,mapping,reservation.id,estimate,cap,margin,units,execution,clock_timestamp()+timeout_ms*interval '1 millisecond') RETURNING * INTO b;
  RETURN b;
END $$;

CREATE OR REPLACE FUNCTION public.billing_claim(rid uuid, execution uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE;
BEGIN
 SELECT * INTO b FROM public.request_billing WHERE request_id=rid FOR UPDATE;
 IF NOT FOUND OR b.execution_id IS DISTINCT FROM execution OR b.dispatch_intent_at IS NOT NULL
   OR b.finalized_at IS NOT NULL OR b.execution_deadline<=clock_timestamp()
   OR NOT EXISTS(SELECT 1 FROM public.credit_reservations WHERE id=b.reservation_id AND status='HELD')
   THEN RAISE EXCEPTION 'Dispatch denied'; END IF;
 UPDATE public.request_billing SET dispatch_intent_at=clock_timestamp() WHERE request_id=rid;
 RETURN b.execution_deadline;
END $$;

-- A bounded batch commits its entire evidence set, or a durable incomplete flag.
CREATE FUNCTION public.billing_observe_batch(rid uuid, execution uuid, origin text,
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
  actual_charge_units=CASE WHEN overflowed AND finalized_at IS NULL THEN NULL ELSE actual_charge_units END WHERE request_id=rid;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION public.billing_observe(rid uuid, execution uuid, origin text, ins bigint, outs bigint, reference text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM public.billing_observe_batch(rid,execution,origin,ARRAY[ins],ARRAY[outs],reference,false);
END $$;

CREATE OR REPLACE FUNCTION public.billing_finish(rid uuid, outcome text, http integer, duration integer, reason_code text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE; ev public.billing_evidence%ROWTYPE; charge numeric; terminal text;
BEGIN
  SELECT * INTO b FROM public.request_billing WHERE request_id=rid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Billing request missing'; END IF;
  PERFORM 1 FROM public.entitlements WHERE id=b.entitlement_id FOR UPDATE;
  SELECT * INTO b FROM public.request_billing WHERE request_id=rid FOR UPDATE;
  SELECT billing_status INTO terminal FROM public.api_requests WHERE id=rid;
  IF b.finalized_at IS NOT NULL THEN RETURN terminal; END IF;
  SELECT * INTO ev FROM public.billing_evidence WHERE request_id=rid ORDER BY id LIMIT 1;
  IF b.usage_conflict OR b.evidence_overflow OR b.evidence_incomplete OR EXISTS(
    SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND (input_tokens,output_tokens) IS DISTINCT FROM (ev.input_tokens,ev.output_tokens)) THEN
    terminal:='RECONCILIATION_REQUIRED';
    reason_code:=CASE WHEN b.usage_conflict OR EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND (input_tokens,output_tokens) IS DISTINCT FROM (ev.input_tokens,ev.output_tokens)) THEN 'CONFLICTING_USAGE'
      WHEN b.evidence_overflow THEN 'USAGE_OBSERVATION_OVERFLOW' ELSE 'EVIDENCE_INCOMPLETE' END;
    UPDATE public.request_billing SET actual_charge_units=NULL,observed_at=coalesce(observed_at,clock_timestamp()) WHERE request_id=rid;
    UPDATE public.api_requests SET input_tokens=NULL,output_tokens=NULL,total_tokens=NULL WHERE id=rid;
  ELSIF ev.id IS NOT NULL THEN
    SELECT div(ev.input_tokens::numeric*t.input_rate_units+ev.output_tokens::numeric*t.output_rate_units+999999,1000000)
      INTO charge FROM public.model_tariffs t WHERE t.id=b.tariff_id;
    UPDATE public.request_billing SET actual_charge_units=charge,observed_at=ev.observed_at WHERE request_id=rid;
    UPDATE public.api_requests SET input_tokens=ev.input_tokens,output_tokens=ev.output_tokens,total_tokens=ev.input_tokens+ev.output_tokens WHERE id=rid;
    IF charge>b.reserved_units THEN
      terminal:='RECONCILIATION_REQUIRED';reason_code:='ACTUAL_CHARGE_EXCEEDS_RESERVATION';
    ELSE
      PERFORM public.catalog_finish_reservation(rid::text,'SETTLED',charge::bigint);
      terminal:='SETTLED';reason_code:=NULL;
      UPDATE public.request_billing SET charged_units=charge,finalized_at=clock_timestamp() WHERE request_id=rid;
    END IF;
  ELSIF b.dispatch_intent_at IS NULL THEN
    -- The billing row lock fences all future claims before releasing.
    PERFORM public.catalog_finish_reservation(rid::text,'RELEASED',NULL);
    terminal := 'RELEASED'; reason_code := CASE WHEN b.execution_deadline<=clock_timestamp() THEN 'EXPIRED_BEFORE_DISPATCH' ELSE 'LOCAL_PRE_DISPATCH_FAILURE' END;
    UPDATE public.request_billing SET charged_units=0,finalized_at=clock_timestamp() WHERE request_id=rid;
  ELSE
    terminal := 'RECONCILIATION_REQUIRED';
  END IF;
  UPDATE public.request_billing SET reason=left(reason_code,100) WHERE request_id=rid;
  UPDATE public.api_requests SET billing_status=terminal,status=outcome,http_status=http,duration_ms=duration,completed_at=clock_timestamp() WHERE id=rid;
  RETURN terminal;
END $$;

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
    PERFORM public.billing_finish(b.request_id,CASE WHEN current_request.status='started' THEN 'incomplete' ELSE current_request.status END,
      current_request.http_status,current_request.duration_ms,'RECOVERY_UNKNOWN');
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

CREATE FUNCTION public.billing_resolve(rid uuid, actor uuid, operation text, kind text, reason_text text,
  reference text, ins bigint, outs bigint, collect bigint, selected bigint, acknowledge boolean) RETURNS public.billing_resolutions
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE; e public.entitlements%ROWTYPE; ev public.billing_evidence%ROWTYPE;
  resolution public.billing_resolutions%ROWTYPE; charge numeric; debit bigint; terminal text; posted bigint; conflicted boolean; chosen bigint;
BEGIN
 SELECT * INTO b FROM public.request_billing WHERE request_id=rid;
 IF NOT FOUND THEN RAISE EXCEPTION 'Billing request missing'; END IF;
 SELECT * INTO STRICT e FROM public.entitlements WHERE id=b.entitlement_id FOR UPDATE;
 SELECT * INTO b FROM public.request_billing WHERE request_id=rid FOR UPDATE;
 SELECT * INTO resolution FROM public.billing_resolutions WHERE operation_reference=operation;
 IF FOUND THEN
   IF (resolution.request_id,resolution.actor_id,resolution.resolution_type,resolution.reason,resolution.evidence_reference)
     IS DISTINCT FROM (rid,actor,kind,reason_text,reference)
     OR (resolution.input_tokens,resolution.output_tokens,resolution.collection_requested,resolution.requested_evidence_id,resolution.conflict_acknowledged) IS DISTINCT FROM (ins,outs,collect,selected,acknowledge)
     OR (ins IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND source='ADMIN' AND input_tokens=ins AND output_tokens=outs AND evidence_reference=reference))
     THEN RAISE EXCEPTION 'Resolution replay conflict' USING ERRCODE='23505'; END IF;
   RETURN resolution;
 END IF;
 IF b.finalized_at IS NOT NULL OR b.execution_deadline>clock_timestamp()
   OR NOT EXISTS(SELECT 1 FROM public.admin_users WHERE id=actor AND active)
   OR NOT EXISTS(SELECT 1 FROM public.api_requests WHERE id=rid AND billing_status='RECONCILIATION_REQUIRED')
   THEN RAISE EXCEPTION 'Resolution unavailable' USING ERRCODE='23514'; END IF;
 IF acknowledge IS NULL THEN RAISE EXCEPTION 'Conflict acknowledgement required'; END IF;
 IF (ins IS NULL) IS DISTINCT FROM (outs IS NULL) THEN RAISE EXCEPTION 'Incomplete usage'; END IF;
 conflicted:=b.usage_conflict OR b.evidence_overflow OR b.evidence_incomplete OR EXISTS(
  SELECT 1 FROM public.billing_evidence x JOIN public.billing_evidence y ON y.request_id=x.request_id
  WHERE x.request_id=rid AND (x.input_tokens,x.output_tokens) IS DISTINCT FROM (y.input_tokens,y.output_tokens));
 IF conflicted AND NOT acknowledge THEN RAISE EXCEPTION 'Explicit conflict acknowledgement required'; END IF;
 IF selected IS NOT NULL AND ins IS NOT NULL THEN RAISE EXCEPTION 'Select evidence or attest Usage'; END IF;
 IF kind='WAIVE_UNRESOLVED_CHARGE' AND conflicted THEN
  IF selected IS NOT NULL OR ins IS NOT NULL THEN RAISE EXCEPTION 'Risk waiver cannot assert actual Usage'; END IF;
  charge:=NULL;
 ELSE
  IF selected IS NOT NULL THEN
   SELECT * INTO ev FROM public.billing_evidence WHERE id=selected AND request_id=rid;
   IF NOT FOUND THEN RAISE EXCEPTION 'Evidence outside request'; END IF;
  ELSIF ins IS NOT NULL THEN
   IF NOT conflicted AND EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND (input_tokens,output_tokens) IS DISTINCT FROM (ins,outs))
    THEN RAISE EXCEPTION 'Conflicting evidence'; END IF;
   INSERT INTO public.billing_evidence(request_id,source,input_tokens,output_tokens,evidence_reference)
    VALUES(rid,'ADMIN',ins,outs,reference) ON CONFLICT DO NOTHING;
   SELECT * INTO ev FROM public.billing_evidence WHERE request_id=rid AND source='ADMIN' AND input_tokens=ins AND output_tokens=outs AND evidence_reference=reference;
  ELSE
   IF conflicted THEN RAISE EXCEPTION 'Verified evidence selection required'; END IF;
   SELECT * INTO ev FROM public.billing_evidence WHERE request_id=rid ORDER BY id LIMIT 1;
  END IF;
  IF ev.id IS NOT NULL THEN
   chosen:=ev.id;
   SELECT div(ev.input_tokens::numeric*input_rate_units+ev.output_tokens::numeric*output_rate_units+999999,1000000)
    INTO charge FROM public.model_tariffs WHERE id=b.tariff_id;
  END IF;
 END IF;
 IF kind='SETTLE_VERIFIED_USAGE' THEN
   IF charge IS NULL OR charge>b.reserved_units OR collect IS NOT NULL THEN RAISE EXCEPTION 'Invalid verified settlement'; END IF;
   debit:=charge; terminal:='SETTLED';
 ELSIF kind='SETTLE_OVERSHOOT' THEN
   IF charge IS NULL OR charge<=b.reserved_units OR collect IS NOT NULL OR charge-b.reserved_units>e.balance_units-e.reserved_units
     THEN RAISE EXCEPTION 'Overshoot cannot be funded'; END IF;
   debit:=charge; terminal:='SETTLED';
 ELSIF kind='ABSORB_KNOWN_SHORTFALL' THEN
   IF charge IS NULL OR collect IS NULL OR collect<0 OR collect>least(charge,b.reserved_units) THEN RAISE EXCEPTION 'Invalid shortfall collection'; END IF;
   debit:=collect; terminal:='SETTLED';
 ELSIF kind='WAIVE_UNRESOLVED_CHARGE' THEN
   IF charge IS NOT NULL OR collect IS NOT NULL THEN RAISE EXCEPTION 'Waiver requires unknown charge'; END IF;
   debit:=0; terminal:='RELEASED';
 ELSIF kind='RELEASE_PROVEN_NO_CHARGE' THEN
   IF charge IS DISTINCT FROM 0 OR collect IS NOT NULL THEN RAISE EXCEPTION 'Zero authoritative usage required'; END IF;
   debit:=0; terminal:='RELEASED';
 ELSE RAISE EXCEPTION 'Invalid resolution'; END IF;
 INSERT INTO public.billing_resolutions(request_id,operation_reference,resolution_type,actor_id,reason,evidence_reference,charged_units,actual_charge_units,merchant_absorbed_units,input_tokens,output_tokens,collection_requested,selected_evidence_id,requested_evidence_id,conflict_acknowledged)
   VALUES(rid,operation,kind,actor,reason_text,reference,debit,charge,charge-debit,ins,outs,collect,chosen,selected,acknowledge) RETURNING * INTO resolution;
 IF kind='SETTLE_OVERSHOOT' THEN
   PERFORM 1 FROM public.credit_reservations WHERE id=b.reservation_id AND status='HELD' FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Held reservation required'; END IF;
   posted:=e.balance_units-debit;
   UPDATE public.entitlements SET balance_units=posted,reserved_units=reserved_units-b.reserved_units WHERE id=e.id;
   INSERT INTO public.credit_ledger(entitlement_id,event_type,delta_units,balance_after_units,operation_reference,actor_type,reason)
     VALUES(e.id,'USAGE_DEBIT',-debit,posted,rid::text,'SYSTEM','Authorized overshoot settlement');
   UPDATE public.credit_reservations SET status='SETTLED',settled_units=debit,settled_at=clock_timestamp() WHERE id=b.reservation_id;
 ELSE
   PERFORM public.catalog_finish_reservation(rid::text,terminal,CASE WHEN terminal='SETTLED' THEN debit ELSE NULL END);
 END IF;
 UPDATE public.request_billing SET actual_charge_units=charge,charged_units=debit,finalized_at=clock_timestamp(),reason=kind WHERE request_id=rid;
 UPDATE public.api_requests SET billing_status=terminal,input_tokens=ev.input_tokens,output_tokens=ev.output_tokens,total_tokens=ev.input_tokens+ev.output_tokens WHERE id=rid;
 INSERT INTO public.admin_audit_logs(id,admin_id,action,target_type,target_id,metadata)
 VALUES(gen_random_uuid(),actor,'BILLING_RESOLVE','api_request',rid,jsonb_build_object('operationReference',operation,'resolutionType',kind,'reason',reason_text,'evidenceReference',reference,'chargedUnits',debit::text,'actualChargeUnits',charge::text,'selectedEvidenceId',chosen::text,'conflictAcknowledged',acknowledge));
 RETURN resolution;
END $$;

-- Preserve the old API safely: it cannot acknowledge or resolve conflicts implicitly.
CREATE OR REPLACE FUNCTION public.billing_resolve(rid uuid, actor uuid, operation text, kind text, reason_text text,
 reference text, ins bigint, outs bigint, collect bigint) RETURNS public.billing_resolutions
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT public.billing_resolve(rid,actor,operation,kind,reason_text,reference,ins,outs,collect,NULL,false);
$$;
REVOKE ALL ON FUNCTION public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean),
 public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean) FROM PUBLIC;


-- Remove stale effective access during upgrade as well as in the repeatable role script.
DO $$ DECLARE col record; BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime') THEN
  REVOKE SELECT ON public.billing_evidence,public.billing_resolutions,public.request_billing FROM gateway_runtime;
  FOR col IN SELECT attname,attrelid::regclass AS relation FROM pg_attribute
   WHERE attrelid IN ('public.billing_evidence'::regclass,'public.billing_resolutions'::regclass,'public.request_billing'::regclass) AND attnum>0 AND NOT attisdropped
  LOOP EXECUTE format('REVOKE SELECT(%I) ON %s FROM gateway_runtime',col.attname,col.relation); END LOOP;
 END IF;
END $$;
