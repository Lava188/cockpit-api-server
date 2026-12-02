-- Live billing is additive; foundation reservations remain independent.
ALTER TABLE public.api_requests ADD COLUMN billing_status text NOT NULL DEFAULT 'LEGACY_UNBILLED'
  CHECK (billing_status IN ('LEGACY_UNBILLED','RESERVED','SETTLED','RELEASED','RECONCILIATION_REQUIRED'));
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_identity_owner UNIQUE(id,client_id);
ALTER TABLE public.source_assignments ADD CONSTRAINT assignments_identity_owner UNIQUE(id,client_id,source_id);
ALTER TABLE public.api_requests ADD CONSTRAINT request_key_owner FOREIGN KEY(api_key_id,client_id) REFERENCES public.api_keys(id,client_id) NOT VALID;
-- NOT VALID preserves potentially inconsistent legacy records; new writes are checked.
CREATE TABLE public.request_billing (
  request_id uuid PRIMARY KEY REFERENCES public.api_requests(id),
  client_id uuid NOT NULL,
  api_key_id uuid NOT NULL,
  source_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  entitlement_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  product_model_id uuid NOT NULL,
  tariff_id uuid NOT NULL,
  public_model_id text NOT NULL,
  upstream_model_id text NOT NULL,
  reservation_id uuid NOT NULL UNIQUE REFERENCES public.credit_reservations(id),
  estimated_input_tokens bigint NOT NULL CHECK(estimated_input_tokens>0),
  output_cap bigint NOT NULL CHECK(output_cap>0),
  safety_margin_bps integer NOT NULL CHECK(safety_margin_bps BETWEEN 0 AND 10000),
  reserved_units bigint NOT NULL CHECK(reserved_units>0),
  execution_id uuid NOT NULL UNIQUE,
  execution_deadline timestamptz NOT NULL,
  dispatch_intent_at timestamptz,
  observed_at timestamptz,
  finalized_at timestamptz,
  actual_charge_units numeric(40,0) CHECK(actual_charge_units>=0),
  charged_units bigint CHECK(charged_units>=0),
  reason text CHECK(length(reason)<=100),
  FOREIGN KEY(api_key_id,client_id) REFERENCES public.api_keys(id,client_id),
  FOREIGN KEY(assignment_id,client_id,source_id) REFERENCES public.source_assignments(id,client_id,source_id),
  FOREIGN KEY(entitlement_id,client_id) REFERENCES public.entitlements(id,client_id),
  FOREIGN KEY(entitlement_id,plan_version_id) REFERENCES public.entitlements(id,plan_version_id),
  FOREIGN KEY(plan_version_id,product_model_id,tariff_id) REFERENCES public.plan_version_models(plan_version_id,product_model_id,tariff_id)
);
CREATE INDEX request_billing_recovery ON public.request_billing(execution_deadline,request_id) WHERE finalized_at IS NULL;
CREATE INDEX request_billing_customer ON public.request_billing(client_id,request_id);
CREATE TABLE public.billing_evidence (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES public.request_billing(request_id),
  source text NOT NULL CHECK(source IN ('JSON','SSE','ADMIN')),
  input_tokens bigint NOT NULL CHECK(input_tokens BETWEEN 0 AND 9007199254740991),
  output_tokens bigint NOT NULL CHECK(output_tokens BETWEEN 0 AND 9007199254740991),
  evidence_reference text NOT NULL CHECK(length(evidence_reference) BETWEEN 1 AND 200),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(request_id,source,input_tokens,output_tokens,evidence_reference)
);
CREATE INDEX billing_evidence_request ON public.billing_evidence(request_id,id);
CREATE TABLE public.billing_resolutions (
  request_id uuid PRIMARY KEY REFERENCES public.request_billing(request_id),
  operation_reference text NOT NULL UNIQUE CHECK(length(operation_reference) BETWEEN 1 AND 128),
  resolution_type text NOT NULL CHECK(resolution_type IN ('SETTLE_VERIFIED_USAGE','SETTLE_OVERSHOOT','ABSORB_KNOWN_SHORTFALL','WAIVE_UNRESOLVED_CHARGE','RELEASE_PROVEN_NO_CHARGE')),
  actor_id uuid NOT NULL REFERENCES public.admin_users(id),
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 300),
  evidence_reference text NOT NULL CHECK(length(btrim(evidence_reference)) BETWEEN 1 AND 200),
  charged_units bigint NOT NULL CHECK(charged_units>=0),
  actual_charge_units numeric(40,0) CHECK(actual_charge_units>=0),
  merchant_absorbed_units numeric(40,0) CHECK(merchant_absorbed_units>=0),
  input_tokens bigint,
  output_tokens bigint,
  collection_requested bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER billing_evidence_immutable BEFORE UPDATE OR DELETE ON public.billing_evidence
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER billing_resolutions_immutable BEFORE UPDATE OR DELETE ON public.billing_resolutions
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.billing_guard_attribution() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR (to_jsonb(NEW)-'request_reference'-'dispatch_intent_at'-'observed_at'-'finalized_at'-'actual_charge_units'-'charged_units'-'reason')
    IS DISTINCT FROM (to_jsonb(OLD)-'request_reference'-'dispatch_intent_at'-'observed_at'-'finalized_at'-'actual_charge_units'-'charged_units'-'reason')
    THEN RAISE EXCEPTION 'Immutable billing attribution'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billing_attribution_immutable BEFORE UPDATE OR DELETE ON public.request_billing
FOR EACH ROW EXECUTE FUNCTION public.billing_guard_attribution();

-- Shared coverage lock permits concurrent admissions, excludes existing multi-row coverage mutations.
CREATE FUNCTION public.billing_admit(rid uuid, customer uuid, key_id uuid, package_id uuid,
  model_id uuid, tariff uuid, source uuid, assignment uuid, estimate bigint, cap bigint,
  margin integer, execution uuid, timeout_ms integer, approved_bases text[])
RETURNS public.request_billing LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE; e public.entitlements%ROWTYPE; k public.api_keys%ROWTYPE;
  m public.product_models%ROWTYPE; mapping text; units bigint; reservation public.credit_reservations%ROWTYPE;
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
  SELECT greatest(1,ceil((estimate::numeric*t.input_rate_units+cap::numeric*t.output_rate_units)*(10000+margin)/10000000000))::bigint
    INTO units FROM public.plan_version_models r JOIN public.model_tariffs t ON t.id=r.tariff_id
    WHERE r.plan_version_id=e.plan_version_id AND r.product_model_id=model_id AND r.tariff_id=tariff;
  IF units IS NULL THEN RAISE EXCEPTION 'Billing admission denied'; END IF;
  reservation := public.catalog_reserve(package_id,rid::text,model_id,tariff,units);
  INSERT INTO public.api_requests(id,client_id,api_key_id,endpoint,requested_model,status,source_id,source_assignment_id,billing_status)
    VALUES(rid,customer,key_id,'/v1/responses',m.public_model_id,'started',source,assignment,'RESERVED');
  INSERT INTO public.request_billing(request_id,client_id,api_key_id,source_id,assignment_id,entitlement_id,plan_version_id,product_model_id,tariff_id,public_model_id,upstream_model_id,reservation_id,estimated_input_tokens,output_cap,safety_margin_bps,reserved_units,execution_id,execution_deadline)
    VALUES(rid,customer,key_id,source,assignment,package_id,e.plan_version_id,model_id,tariff,m.public_model_id,mapping,reservation.id,estimate,cap,margin,units,execution,clock_timestamp()+timeout_ms*interval '1 millisecond') RETURNING * INTO b;
  RETURN b;
END $$;

CREATE FUNCTION public.billing_claim(rid uuid, execution uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE deadline timestamptz;
BEGIN
  UPDATE public.request_billing b SET dispatch_intent_at=clock_timestamp()
    WHERE request_id=rid AND execution_id=execution AND dispatch_intent_at IS NULL AND finalized_at IS NULL
      AND execution_deadline>clock_timestamp()
      AND EXISTS(SELECT 1 FROM public.credit_reservations WHERE id=b.reservation_id AND status='HELD')
    RETURNING execution_deadline INTO deadline;
  IF deadline IS NULL THEN RAISE EXCEPTION 'Dispatch denied'; END IF;
  RETURN deadline;
END $$;

-- Evidence commits independently of settlement. Conflicts are retained as immutable observations.
CREATE FUNCTION public.billing_observe(rid uuid, execution uuid, origin text, ins bigint, outs bigint, reference text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.request_billing WHERE request_id=rid AND execution_id=execution AND dispatch_intent_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Observation denied'; END IF;
  IF origin NOT IN ('JSON','SSE') THEN RAISE EXCEPTION 'Invalid runtime evidence source'; END IF;
  IF (SELECT count(*) FROM public.billing_evidence WHERE request_id=rid)>=8 THEN RETURN; END IF;
  INSERT INTO public.billing_evidence(request_id,source,input_tokens,output_tokens,evidence_reference)
    VALUES(rid,origin,ins,outs,reference) ON CONFLICT DO NOTHING;
END $$;

-- Lock hierarchy for every financial terminal operation: Entitlement -> billing -> reservation.
CREATE FUNCTION public.billing_finish(rid uuid, outcome text, http integer, duration integer, reason_code text)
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
  IF ev.id IS NOT NULL THEN
    SELECT ceil((ev.input_tokens::numeric*t.input_rate_units+ev.output_tokens::numeric*t.output_rate_units)/1000000)
      INTO charge FROM public.model_tariffs t WHERE t.id=b.tariff_id;
    UPDATE public.request_billing SET actual_charge_units=charge,observed_at=ev.observed_at WHERE request_id=rid;
    UPDATE public.api_requests SET input_tokens=ev.input_tokens,output_tokens=ev.output_tokens,total_tokens=ev.input_tokens+ev.output_tokens WHERE id=rid;
    IF EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND (input_tokens,output_tokens) IS DISTINCT FROM (ev.input_tokens,ev.output_tokens)) THEN
      terminal := 'RECONCILIATION_REQUIRED'; reason_code := 'CONFLICTING_USAGE';
    ELSIF charge>b.reserved_units THEN
      terminal := 'RECONCILIATION_REQUIRED'; reason_code := 'ACTUAL_CHARGE_EXCEEDS_RESERVATION';
    ELSE
      PERFORM public.catalog_finish_reservation(rid::text,'SETTLED',charge::bigint);
      terminal := 'SETTLED';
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

CREATE FUNCTION public.billing_recover(batch integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; count integer:=0;
BEGIN
  IF batch IS NULL OR batch NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid recovery batch'; END IF;
  -- Transaction-scoped try-lock avoids overlapping scans across instances; no provider operations.
  IF NOT pg_try_advisory_xact_lock(725190134) THEN RETURN 0; END IF;
  FOR r IN SELECT b.request_id,a.status,a.http_status,a.duration_ms FROM public.request_billing b
    JOIN public.api_requests a ON a.id=b.request_id
    WHERE b.finalized_at IS NULL AND b.execution_deadline<=clock_timestamp() AND (a.billing_status='RESERVED' OR (b.observed_at IS NULL AND EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=b.request_id)))
    ORDER BY b.execution_deadline,b.request_id LIMIT batch
  LOOP
    PERFORM public.billing_finish(r.request_id,CASE WHEN r.status='started' THEN 'incomplete' ELSE r.status END,r.http_status,r.duration_ms,'RECOVERY_UNKNOWN');
    count:=count+1;
  END LOOP;
  RETURN count;
END $$;

REVOKE ALL ON public.request_billing,public.billing_evidence,public.billing_resolutions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.billing_guard_attribution(),
 public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[]),
 public.billing_claim(uuid,uuid),public.billing_observe(uuid,uuid,text,bigint,bigint,text),
 public.billing_finish(uuid,text,integer,integer,text),public.billing_recover(integer) FROM PUBLIC;
-- Existing installations must reapply restricted scripts before serving the new version.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime') THEN
   REVOKE EXECUTE ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) FROM gateway_runtime;
   REVOKE INSERT,UPDATE ON public.api_requests FROM gateway_runtime;
   REVOKE INSERT(id,client_id,api_key_id,endpoint,requested_model,status),
     UPDATE(status,http_status,duration_ms,input_tokens,output_tokens,total_tokens,completed_at) ON public.api_requests FROM gateway_runtime;
 END IF;
END $$;

-- Ordinary settlement retains its hold check. Exceptional settlement requires a matching immutable resolution.
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='public.credit_reservations'::regclass
   AND contype='c' AND pg_get_constraintdef(oid) LIKE '%settled_units <= reserved_units%'
 LOOP EXECUTE format('ALTER TABLE public.credit_reservations DROP CONSTRAINT %I',c.conname); END LOOP;
END $$;
ALTER TABLE public.credit_reservations ADD CONSTRAINT credit_reservations_settled_nonnegative CHECK(settled_units>=0);
CREATE FUNCTION public.billing_guard_exception() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.settled_units>NEW.reserved_units AND NOT EXISTS(
   SELECT 1 FROM public.request_billing b JOIN public.billing_resolutions r ON r.request_id=b.request_id
   WHERE b.reservation_id=NEW.id AND r.resolution_type='SETTLE_OVERSHOOT' AND r.charged_units=NEW.settled_units
 ) THEN RAISE EXCEPTION 'Exceptional settlement requires resolution'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_exception_guard BEFORE UPDATE ON public.credit_reservations
FOR EACH ROW EXECUTE FUNCTION public.billing_guard_exception();

CREATE FUNCTION public.billing_resolve(rid uuid, actor uuid, operation text, kind text, reason_text text,
  reference text, ins bigint, outs bigint, collect bigint) RETURNS public.billing_resolutions
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.request_billing%ROWTYPE; e public.entitlements%ROWTYPE; ev public.billing_evidence%ROWTYPE;
  resolution public.billing_resolutions%ROWTYPE; charge numeric; debit bigint; terminal text; posted bigint;
BEGIN
 SELECT * INTO b FROM public.request_billing WHERE request_id=rid;
 IF NOT FOUND THEN RAISE EXCEPTION 'Billing request missing'; END IF;
 SELECT * INTO STRICT e FROM public.entitlements WHERE id=b.entitlement_id FOR UPDATE;
 SELECT * INTO b FROM public.request_billing WHERE request_id=rid FOR UPDATE;
 SELECT * INTO resolution FROM public.billing_resolutions WHERE operation_reference=operation;
 IF FOUND THEN
   IF (resolution.request_id,resolution.actor_id,resolution.resolution_type,resolution.reason,resolution.evidence_reference)
     IS DISTINCT FROM (rid,actor,kind,reason_text,reference)
     OR (resolution.input_tokens,resolution.output_tokens,resolution.collection_requested) IS DISTINCT FROM (ins,outs,collect)
     OR (ins IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND source='ADMIN' AND input_tokens=ins AND output_tokens=outs AND evidence_reference=reference))
     THEN RAISE EXCEPTION 'Resolution replay conflict' USING ERRCODE='23505'; END IF;
   RETURN resolution;
 END IF;
 IF b.finalized_at IS NOT NULL OR b.execution_deadline>clock_timestamp()
   OR NOT EXISTS(SELECT 1 FROM public.admin_users WHERE id=actor AND active)
   OR NOT EXISTS(SELECT 1 FROM public.api_requests WHERE id=rid AND billing_status='RECONCILIATION_REQUIRED')
   THEN RAISE EXCEPTION 'Resolution unavailable' USING ERRCODE='23514'; END IF;
 IF (ins IS NULL) IS DISTINCT FROM (outs IS NULL) THEN RAISE EXCEPTION 'Incomplete usage'; END IF;
 IF ins IS NOT NULL THEN
   IF EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND (input_tokens,output_tokens) IS DISTINCT FROM (ins,outs))
     THEN RAISE EXCEPTION 'Conflicting evidence'; END IF;
   INSERT INTO public.billing_evidence(request_id,source,input_tokens,output_tokens,evidence_reference)
     VALUES(rid,'ADMIN',ins,outs,reference) ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO ev FROM public.billing_evidence WHERE request_id=rid ORDER BY id LIMIT 1;
 IF EXISTS(SELECT 1 FROM public.billing_evidence WHERE request_id=rid AND (input_tokens,output_tokens) IS DISTINCT FROM (ev.input_tokens,ev.output_tokens))
   THEN RAISE EXCEPTION 'Conflicting evidence requires investigation'; END IF;
 IF ev.id IS NOT NULL THEN
   SELECT ceil((ev.input_tokens::numeric*input_rate_units+ev.output_tokens::numeric*output_rate_units)/1000000)
     INTO charge FROM public.model_tariffs WHERE id=b.tariff_id;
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
 INSERT INTO public.billing_resolutions(request_id,operation_reference,resolution_type,actor_id,reason,evidence_reference,charged_units,actual_charge_units,merchant_absorbed_units,input_tokens,output_tokens,collection_requested)
   VALUES(rid,operation,kind,actor,reason_text,reference,debit,charge,charge-debit,ins,outs,collect) RETURNING * INTO resolution;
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
 UPDATE public.api_requests SET billing_status=terminal,input_tokens=coalesce(ev.input_tokens,input_tokens),output_tokens=coalesce(ev.output_tokens,output_tokens),
   total_tokens=coalesce(ev.input_tokens+ev.output_tokens,total_tokens) WHERE id=rid;
 INSERT INTO public.admin_audit_logs(id,admin_id,action,target_type,target_id,metadata)
 VALUES(gen_random_uuid(),actor,'BILLING_RESOLVE','api_request',rid,jsonb_build_object('operationReference',operation,'resolutionType',kind,'reason',reason_text,'evidenceReference',reference,'chargedUnits',debit::text,'actualChargeUnits',charge::text));
 RETURN resolution;
END $$;
REVOKE ALL ON FUNCTION public.billing_guard_exception(),public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint) FROM PUBLIC;

ALTER TABLE public.api_requests ADD CONSTRAINT request_identity_attribution UNIQUE(id,client_id,api_key_id,source_id,source_assignment_id);
ALTER TABLE public.request_billing ADD CONSTRAINT billing_request_attribution FOREIGN KEY(request_id,client_id,api_key_id,source_id,assignment_id)
  REFERENCES public.api_requests(id,client_id,api_key_id,source_id,source_assignment_id);
ALTER TABLE public.credit_reservations ADD CONSTRAINT reservation_live_identity UNIQUE(id,entitlement_id,plan_version_id,product_model_id,tariff_id,reserved_units,request_reference);
ALTER TABLE public.request_billing ADD COLUMN request_reference text GENERATED ALWAYS AS (request_id::text) STORED;
ALTER TABLE public.request_billing ADD CONSTRAINT billing_reservation_attribution
 FOREIGN KEY(reservation_id,entitlement_id,plan_version_id,product_model_id,tariff_id,reserved_units,request_reference)
 REFERENCES public.credit_reservations(id,entitlement_id,plan_version_id,product_model_id,tariff_id,reserved_units,request_reference);
