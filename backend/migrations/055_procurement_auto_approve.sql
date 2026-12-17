-- Standing approval per supplier. An Admin confirms once that a supplier's keys may be resold and that each key has
-- its own allowance. A key bought from that supplier afterwards, imported by migration 054 and passing the Backend's
-- live probes (text and streamed tool call), is then approved through the ordinary evidence and review functions, in
-- the name of the Admin who switched the rule on. Off for every supplier until switched on.

CREATE TABLE public.procurement_auto_approve_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  supplier_id uuid NOT NULL REFERENCES public.procurement_suppliers,
  enabled boolean NOT NULL,
  set_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX procurement_auto_approve_rules_latest ON public.procurement_auto_approve_rules(supplier_id,seq DESC);

CREATE TABLE public.procurement_auto_approvals (
  job_id uuid NOT NULL,
  supplier_item_id text COLLATE "C" NOT NULL,
  rule_id uuid NOT NULL REFERENCES public.procurement_auto_approve_rules,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claim_token uuid,
  outcome text CHECK (outcome IN ('APPROVED','FAILED')),
  reason text CHECK (length(reason) <= 80),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (job_id, supplier_item_id),
  FOREIGN KEY (job_id, supplier_item_id) REFERENCES public.procurement_deliveries(job_id, supplier_item_id)
);

CREATE FUNCTION public.procurement_auto_approve_set(actor uuid, supplier_key uuid, enable boolean,
  resale_allowed boolean, independent_keys boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  latest public.procurement_auto_approve_rules;
BEGIN
  PERFORM pg_advisory_xact_lock(725190155);
  IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN')
    THEN RAISE EXCEPTION 'Admin unavailable' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.procurement_suppliers WHERE id=supplier_key)
    THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
  IF enable IS NULL OR (enable AND (resale_allowed IS DISTINCT FROM true OR independent_keys IS DISTINCT FROM true))
    THEN RAISE EXCEPTION 'Both confirmations are required' USING ERRCODE='22023'; END IF;
  SELECT * INTO latest FROM public.procurement_auto_approve_rules WHERE supplier_id=supplier_key ORDER BY seq DESC LIMIT 1;
  IF coalesce(latest.enabled,false) IS DISTINCT FROM enable THEN
    INSERT INTO public.procurement_auto_approve_rules(supplier_id,enabled,set_by) VALUES (supplier_key,enable,actor)
      RETURNING * INTO latest;
  END IF;
  RETURN jsonb_build_object('supplierId',supplier_key,'enabled',enable,'since',latest.created_at);
END $$;

CREATE FUNCTION public.procurement_auto_approve_view() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('supplierId',r.supplier_id,'enabled',r.enabled,'since',r.created_at)),'[]')
  FROM (SELECT DISTINCT ON (supplier_id) * FROM public.procurement_auto_approve_rules ORDER BY supplier_id,seq DESC) r;
$$;

-- The enabled rule that covers this delivered key right now, or NULL. A key is covered only while it is exactly as the
-- importer left it: same credential, unexpired, no evidence and no review from anyone on any of the Source's profiles,
-- and ordered as well as delivered after the rule was switched on.
CREATE FUNCTION public.procurement_auto_approve_rule(job_key uuid, item_key text) RETURNS uuid
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT rule.id
  FROM public.procurement_deliveries x
  JOIN public.procurement_job_items it ON (it.job_id,it.supplier_item_id)=(x.job_id,x.supplier_item_id)
    AND it.state='QUARANTINED' AND it.reason='AWAITING_REVIEW' AND it.source_id=x.source_id
  JOIN public.procurement_auto_imports ai ON (ai.job_id,ai.supplier_item_id)=(x.job_id,x.supplier_item_id) AND ai.outcome='IMPORTED'
  JOIN public.procurement_jobs j ON j.id=x.job_id AND j.resolution_outcome IS NULL AND NOT j.overrun
  JOIN public.procurement_offers f ON f.id=j.offer_id
  JOIN LATERAL (SELECT r.* FROM public.procurement_auto_approve_rules r
    WHERE r.supplier_id=f.supplier_id ORDER BY r.seq DESC LIMIT 1) rule
    ON rule.enabled AND j.created_at>=rule.created_at AND x.recorded_at>=rule.created_at
  JOIN public.admin_users u ON u.id=rule.set_by AND u.active AND u.role='ADMIN'
  JOIN public.sources s ON s.id=x.source_id AND s.status='ACTIVE' AND s.fingerprint=x.fingerprint AND s.base_url=f.base_url
  JOIN public.source_readiness rd ON rd.source_id=s.id
  WHERE (x.job_id,x.supplier_item_id)=(job_key,item_key) AND x.valid_until>clock_timestamp()
    AND NOT EXISTS (SELECT 1 FROM public.procurement_delivery_conflicts c WHERE c.job_id=x.job_id)
    AND (SELECT count(*) FROM public.source_capability_profiles cp WHERE cp.source_id=s.id)=1
    AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews v JOIN public.source_capability_profiles cp ON cp.id=v.profile_id
      WHERE cp.source_id=s.id)
    AND NOT EXISTS (SELECT 1 FROM public.source_profile_evidence e JOIN public.source_capability_profiles cp ON cp.id=e.profile_id
      WHERE cp.source_id=s.id);
$$;

-- Leases one covered key for three minutes, or returns NULL. The token fences out a slower, older attempt.
CREATE FUNCTION public.procurement_auto_approve_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  d public.procurement_deliveries;
  o public.procurement_offers;
  rule_key uuid;
  token uuid := gen_random_uuid();
BEGIN
  PERFORM pg_advisory_xact_lock(725190155);
  SELECT x.* INTO d
  FROM public.procurement_deliveries x
  JOIN public.procurement_job_items it ON (it.job_id,it.supplier_item_id)=(x.job_id,x.supplier_item_id)
    AND it.state='QUARANTINED' AND it.reason='AWAITING_REVIEW'
  LEFT JOIN public.procurement_auto_approvals a ON (a.job_id,a.supplier_item_id)=(x.job_id,x.supplier_item_id)
  WHERE a.outcome IS NULL AND coalesce(a.next_attempt_at<=clock_timestamp(),true)
    AND public.procurement_auto_approve_rule(x.job_id,x.supplier_item_id) IS NOT NULL
  ORDER BY coalesce(a.next_attempt_at,x.recorded_at),x.recorded_at
  LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  rule_key := public.procurement_auto_approve_rule(d.job_id,d.supplier_item_id);
  IF rule_key IS NULL THEN RETURN NULL; END IF;
  SELECT f.* INTO STRICT o FROM public.procurement_offers f JOIN public.procurement_jobs j ON j.offer_id=f.id WHERE j.id=d.job_id;
  INSERT INTO public.procurement_auto_approvals AS a(job_id,supplier_item_id,rule_id,attempts,next_attempt_at,claim_token)
    VALUES (d.job_id,d.supplier_item_id,rule_key,1,clock_timestamp()+interval '3 minutes',token)
    ON CONFLICT (job_id,supplier_item_id) DO UPDATE SET attempts=a.attempts+1,rule_id=rule_key,
      next_attempt_at=excluded.next_attempt_at,claim_token=token,updated_at=clock_timestamp();
  RETURN jsonb_build_object('jobId',d.job_id,'itemId',d.supplier_item_id,'token',token,'sourceId',d.source_id,
    'baseUrl',o.base_url,'models',to_jsonb(o.models),'keyVersion',d.key_version,
    'credential',encode(d.credential,'hex'),'nonce',encode(d.nonce,'hex'),'authTag',encode(d.auth_tag,'hex'));
END $$;

-- Records one attempt. With failure NULL the key is approved; otherwise it is retried with backoff, eight attempts in
-- all, and then left for the Admin. Returns APPROVED, RETRY, FAILED or STALE.
CREATE FUNCTION public.procurement_auto_approve_finish(job_key uuid, item_key text, token uuid,
  tested text, failure text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  a public.procurement_auto_approvals;
  d public.procurement_deliveries;
  j public.procurement_jobs;
  rule public.procurement_auto_approve_rules;
  provider_policy public.source_provider_policies;
  profile uuid;
  observed timestamptz;
  kind text;
  why text := failure;
  permanent boolean := false;
BEGIN
  IF failure IS NOT NULL AND failure !~ '^[A-Z][A-Z0-9_]{1,79}$'
    THEN RAISE EXCEPTION 'Invalid failure code' USING ERRCODE='22023'; END IF;
  PERFORM public.commerce_lock();
  PERFORM pg_advisory_xact_lock(725190133);
  -- The switch takes the same lock, so it lands entirely before or entirely after this approval.
  PERFORM pg_advisory_xact_lock(725190155);
  PERFORM 1 FROM public.admin_users u JOIN public.procurement_auto_approve_rules r ON r.set_by=u.id
    JOIN public.procurement_auto_approvals x ON x.rule_id=r.id
    WHERE (x.job_id,x.supplier_item_id)=(job_key,item_key) FOR SHARE OF u;
  SELECT * INTO a FROM public.procurement_auto_approvals
    WHERE (job_id,supplier_item_id)=(job_key,item_key) AND claim_token=token AND outcome IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'STALE'; END IF;
  SELECT * INTO STRICT j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  -- Switched off, expired, or touched by the Admin while the probe ran: leave the key alone.
  IF public.procurement_auto_approve_rule(job_key,item_key) IS DISTINCT FROM a.rule_id THEN
    UPDATE public.procurement_auto_approvals SET claim_token=NULL,updated_at=clock_timestamp()
      WHERE (job_id,supplier_item_id)=(job_key,item_key);
    RETURN 'STALE';
  END IF;
  SELECT * INTO STRICT d FROM public.procurement_deliveries WHERE (job_id,supplier_item_id)=(job_key,item_key);
  SELECT * INTO STRICT rule FROM public.procurement_auto_approve_rules WHERE id=a.rule_id;
  SELECT current_profile_id INTO STRICT profile FROM public.source_readiness WHERE source_id=d.source_id;
  IF why IS NULL THEN
    SELECT p.* INTO provider_policy FROM public.source_identity_bindings b
      JOIN public.source_provider_policies p USING(provider,realm) WHERE b.source_id=d.source_id AND p.enabled;
    IF NOT FOUND OR provider_policy.synthetic OR provider_policy.max_evidence_age_seconds IS NULL THEN
      why := 'PROVIDER_POLICY_DISABLED';
    ELSIF NULLIF(tested,'') IS NULL THEN
      why := 'NO_TESTED_MODEL';
    ELSIF EXISTS (SELECT 1 FROM public.source_profile_plans p JOIN public.plan_versions v ON v.id=p.plan_version_id
      WHERE p.profile_id=profile AND v.model_access_policy<>'INHERIT_SOURCE') THEN
      -- A probe cannot vouch for a hand-written model mapping.
      why := 'PLAN_NEEDS_MODEL_MAPPING'; permanent := true;
    ELSE
      BEGIN
        observed := clock_timestamp();
        FOREACH kind IN ARRAY ARRAY['IDENTITY','INDEPENDENCE','PRODUCT_TIER','RESPONSES_PROTOCOL',
          'AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION']
        LOOP
          PERFORM public.source_submit_evidence(d.source_id,profile,kind,'OWNER_REVIEW',
            encode(sha256(convert_to(jsonb_build_array('AUTO_APPROVE',kind,rule.id,j.reference,d.supplier_item_id,
              d.fingerprint,tested)::text,'UTF8')),'hex'),
            observed,least(d.valid_until,observed+make_interval(secs=>provider_policy.max_evidence_age_seconds)),rule.set_by);
        END LOOP;
        PERFORM public.source_review_profile(d.source_id,profile,'APPROVED','REVIEWED',rule.set_by);
        UPDATE public.procurement_job_items SET reason='AUTO_APPROVED',updated_at=clock_timestamp()
          WHERE (job_id,supplier_item_id)=(job_key,item_key);
      EXCEPTION WHEN sqlstate '22023' OR sqlstate '23514' OR sqlstate '23505' OR sqlstate 'P0002' THEN
        why := 'REVIEW_REFUSED_'||SQLSTATE;
      END;
    END IF;
  END IF;
  IF why IS NULL THEN
    UPDATE public.procurement_auto_approvals SET outcome='APPROVED',reason=NULL,claim_token=NULL,updated_at=clock_timestamp()
      WHERE (job_id,supplier_item_id)=(job_key,item_key);
    PERFORM public.procurement_alert_enqueue('JOB','AUTO_APPROVE_READY','auto-approve:'||job_key||':'||item_key,job_key,
      public.procurement_alert_job_payload(job_key));
    RETURN 'APPROVED';
  END IF;
  IF permanent OR a.attempts>=8 THEN
    UPDATE public.procurement_auto_approvals SET outcome='FAILED',reason=left(why,80),claim_token=NULL,updated_at=clock_timestamp()
      WHERE (job_id,supplier_item_id)=(job_key,item_key);
    PERFORM public.procurement_alert_enqueue('JOB','AUTO_APPROVE_FAILED','auto-approve:'||job_key||':'||item_key,job_key,
      public.procurement_alert_job_payload(job_key));
    RETURN 'FAILED';
  END IF;
  UPDATE public.procurement_auto_approvals SET reason=left(why,80),claim_token=NULL,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,10*(2^(a.attempts-1)))),updated_at=clock_timestamp()
    WHERE (job_id,supplier_item_id)=(job_key,item_key);
  RETURN 'RETRY';
END $$;

REVOKE ALL ON TABLE public.procurement_auto_approve_rules, public.procurement_auto_approvals FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_auto_approve_set(uuid,uuid,boolean,boolean,boolean),
  public.procurement_auto_approve_view(), public.procurement_auto_approve_rule(uuid,text),
  public.procurement_auto_approve_claim(),
  public.procurement_auto_approve_finish(uuid,text,uuid,text,text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_auto_approve_set(uuid,uuid,boolean,boolean,boolean),
      public.procurement_auto_approve_view(), public.procurement_auto_approve_claim(),
      public.procurement_auto_approve_finish(uuid,text,uuid,text,text) TO source_admin;
  END IF;
END $$;
