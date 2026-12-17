-- Keys delivered by a LIVE supplier stop at LIVE_REVIEW_REQUIRED in procurement_import. The Backend probes each one
-- against its upstream and, when it answers, saves it as an ordinary unreviewed Source linked to the job. No evidence
-- and no review are recorded here, so the Source stays unsellable until the Admin approves it.

CREATE TABLE public.procurement_auto_imports (
  job_id uuid NOT NULL,
  supplier_item_id text COLLATE "C" NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claim_token uuid,
  outcome text CHECK (outcome IN ('IMPORTED','FAILED')),
  reason text CHECK (length(reason) <= 80),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (job_id, supplier_item_id),
  FOREIGN KEY (job_id, supplier_item_id) REFERENCES public.procurement_deliveries(job_id, supplier_item_id)
);

-- Leases one due key for two minutes, or returns NULL. The token fences out a slower, older attempt.
CREATE FUNCTION public.procurement_auto_import_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  d public.procurement_deliveries;
  o public.procurement_offers;
  token uuid := gen_random_uuid();
BEGIN
  PERFORM pg_advisory_xact_lock(725190154);
  SELECT x.* INTO d
  FROM public.procurement_deliveries x
  JOIN public.procurement_job_items it ON (it.job_id,it.supplier_item_id)=(x.job_id,x.supplier_item_id)
    AND it.state='QUARANTINED' AND it.reason='LIVE_REVIEW_REQUIRED' AND it.source_id IS NULL
  JOIN public.procurement_jobs j ON j.id=x.job_id AND j.resolution_outcome IS NULL AND NOT j.overrun
  JOIN public.procurement_offers f ON f.id=j.offer_id
  LEFT JOIN public.procurement_auto_imports a ON (a.job_id,a.supplier_item_id)=(x.job_id,x.supplier_item_id)
  WHERE x.valid_until>clock_timestamp() AND x.sku=f.sku
    AND a.outcome IS NULL AND coalesce(a.next_attempt_at<=clock_timestamp(),true)
    AND NOT EXISTS (SELECT 1 FROM public.procurement_delivery_conflicts c WHERE c.job_id=x.job_id)
    AND NOT EXISTS (SELECT 1 FROM public.procurement_job_sources l WHERE (l.job_id,l.ordinal)=(it.job_id,it.ordinal))
    AND EXISTS (SELECT 1 FROM public.source_adapter_policies ap
      WHERE (ap.provider,ap.realm,ap.adapter,ap.adapter_version,ap.base_url)
        =(f.provider,f.realm,f.adapter,f.adapter_version,f.base_url) AND ap.enabled)
  ORDER BY coalesce(a.next_attempt_at,x.recorded_at),x.recorded_at
  LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT f.* INTO STRICT o FROM public.procurement_offers f JOIN public.procurement_jobs j ON j.offer_id=f.id WHERE j.id=d.job_id;
  INSERT INTO public.procurement_auto_imports AS a(job_id,supplier_item_id,attempts,next_attempt_at,claim_token)
    VALUES (d.job_id,d.supplier_item_id,1,clock_timestamp()+interval '2 minutes',token)
    ON CONFLICT (job_id,supplier_item_id) DO UPDATE SET attempts=a.attempts+1,
      next_attempt_at=excluded.next_attempt_at,claim_token=token,updated_at=clock_timestamp();
  RETURN jsonb_build_object('jobId',d.job_id,'itemId',d.supplier_item_id,'token',token,'sourceId',d.source_id,
    'baseUrl',o.base_url,'models',to_jsonb(o.models),'keyVersion',d.key_version,
    'credential',encode(d.credential,'hex'),'nonce',encode(d.nonce,'hex'),'authTag',encode(d.auth_tag,'hex'));
END $$;

-- Records one attempt. With failure NULL the key is saved; otherwise it is retried with backoff, eight attempts in all.
-- Returns IMPORTED, RETRY, FAILED or STALE.
CREATE FUNCTION public.procurement_auto_import_finish(job_key uuid, item_key text, token uuid,
  identifiers text[], tested text, failure text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  a public.procurement_auto_imports;
  d public.procurement_deliveries;
  j public.procurement_jobs;
  o public.procurement_offers;
  it public.procurement_job_items;
  supplier public.procurement_suppliers;
  provider_policy public.source_provider_policies;
  actor uuid;
  why text := failure;
  permanent boolean := false;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO a FROM public.procurement_auto_imports
    WHERE (job_id,supplier_item_id)=(job_key,item_key) AND claim_token=token AND outcome IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'STALE'; END IF;
  SELECT * INTO STRICT j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  SELECT * INTO it FROM public.procurement_job_items
    WHERE (job_id,supplier_item_id)=(job_key,item_key) AND state='QUARANTINED' AND reason='LIVE_REVIEW_REQUIRED' AND source_id IS NULL
    FOR UPDATE;
  IF NOT FOUND OR j.resolution_outcome IS NOT NULL THEN RETURN 'STALE'; END IF;
  SELECT * INTO STRICT d FROM public.procurement_deliveries WHERE (job_id,supplier_item_id)=(job_key,item_key);
  SELECT * INTO STRICT o FROM public.procurement_offers WHERE id=j.offer_id;
  SELECT * INTO STRICT supplier FROM public.procurement_suppliers WHERE id=o.supplier_id;
  IF why IS NULL THEN
    SELECT approved_by INTO STRICT actor FROM public.procurement_policies WHERE id=coalesce(j.dispatch_policy_id,j.policy_id);
    SELECT * INTO provider_policy FROM public.source_provider_policies WHERE (provider,realm)=(o.provider,o.realm);
    IF provider_policy.provider IS NULL OR NOT provider_policy.enabled THEN
      why := 'PROVIDER_POLICY_DISABLED';
    ELSIF EXISTS (SELECT 1 FROM public.sources s WHERE s.fingerprint=d.fingerprint) THEN
      why := 'CREDENTIAL_ALREADY_IMPORTED'; permanent := true;
    ELSIF EXISTS (SELECT 1 FROM public.source_allowance_units u WHERE (u.provider,u.realm,u.scope_type,u.resource_id)=
      (o.provider,o.realm,provider_policy.scope_type,d.quota_resource)) THEN
      why := 'SHARED_QUOTA'; permanent := true;
    ELSE
      BEGIN
        -- The delivered ciphertext is bound to d.source_id, so the Source takes that id and the key is not re-encrypted.
        PERFORM public.source_import_validated(d.source_id,left(o.title||' · '||j.reference||' #'||it.ordinal,200),
          o.provider,o.base_url,'EXTERNAL_PURCHASED',d.valid_until,100,d.credential,d.nonce,d.auth_tag,d.key_version,
          d.fingerprint,o.product_id,NULL,left(supplier.code||':'||coalesce(j.supplier_order_id,j.reference)||':'||d.supplier_item_id,160),
          identifiers,tested);
        PERFORM public.source_associate_identity(d.source_id,o.provider,o.realm,provider_policy.scope_type,
          CASE WHEN provider_policy.scope_type='ACCOUNT' THEN d.quota_resource ELSE d.upstream_account END,
          d.quota_resource,o.adapter,o.adapter_version,actor);
        PERFORM public.source_submit_profile(d.source_id,o.product_id,o.plan_version_ids,o.capabilities,
          o.usage_allowance_ref,o.reset_policy_ref,d.valid_until,o.mapped_model_ids,o.mapped_upstream_ids,actor);
        INSERT INTO public.procurement_job_sources(job_id,ordinal,source_id,linked_by) VALUES (j.id,it.ordinal,d.source_id,actor);
        UPDATE public.procurement_job_items SET source_id=d.source_id,reason='AWAITING_REVIEW',updated_at=clock_timestamp()
          WHERE id=it.id;
      EXCEPTION WHEN sqlstate '22023' OR sqlstate '23514' OR sqlstate '23505' OR sqlstate 'P0002' THEN
        why := 'IMPORT_REFUSED_'||SQLSTATE;
      END;
    END IF;
  END IF;
  IF why IS NULL THEN
    UPDATE public.procurement_auto_imports SET outcome='IMPORTED',reason=NULL,claim_token=NULL,updated_at=clock_timestamp()
      WHERE (job_id,supplier_item_id)=(job_key,item_key);
    PERFORM public.procurement_alert_enqueue('JOB','AUTO_IMPORT_READY','auto-import:'||job_key||':'||it.ordinal,job_key,
      public.procurement_alert_job_payload(job_key));
    RETURN 'IMPORTED';
  END IF;
  IF permanent OR a.attempts>=8 THEN
    UPDATE public.procurement_auto_imports SET outcome='FAILED',reason=left(why,80),claim_token=NULL,updated_at=clock_timestamp()
      WHERE (job_id,supplier_item_id)=(job_key,item_key);
    PERFORM public.procurement_alert_enqueue('JOB','AUTO_IMPORT_FAILED','auto-import:'||job_key||':'||it.ordinal,job_key,
      public.procurement_alert_job_payload(job_key));
    RETURN 'FAILED';
  END IF;
  -- 10 s, 20 s, 40 s, then doubling up to five minutes: a fresh key may need a moment to activate upstream.
  UPDATE public.procurement_auto_imports SET reason=left(why,80),claim_token=NULL,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,10*(2^(a.attempts-1)))),updated_at=clock_timestamp()
    WHERE (job_id,supplier_item_id)=(job_key,item_key);
  RETURN 'RETRY';
END $$;

REVOKE ALL ON TABLE public.procurement_auto_imports FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_auto_import_claim(),
  public.procurement_auto_import_finish(uuid,text,uuid,text[],text,text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_auto_import_claim(),
      public.procurement_auto_import_finish(uuid,text,uuid,text[],text,text) TO source_admin;
  END IF;
END $$;
