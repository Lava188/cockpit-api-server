-- Final Patch. Keep the deployed 006 checksum and all existing financial facts.
ALTER TABLE public.credit_ledger ADD COLUMN entry_no bigint CHECK (entry_no>0);

-- Recover a sequence only when the recorded balances determine the next entry.
-- Transaction-start timestamps and random IDs cannot supply the missing evidence.
ALTER TABLE public.credit_ledger DISABLE TRIGGER credit_ledger_immutable;
DO $$
DECLARE
  package record;
  entry record;
  previous_balance bigint;
  next_no bigint;
BEGIN
  FOR package IN
    SELECT e.id,e.balance_units FROM public.entitlements e
    WHERE e.balance_units<>0 OR EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.entitlement_id=e.id)
  LOOP
    previous_balance := 0;
    next_no := 1;
    WHILE EXISTS (SELECT 1 FROM public.credit_ledger WHERE entitlement_id=package.id AND entry_no IS NULL)
    LOOP
      BEGIN
        SELECT id,balance_after_units INTO STRICT entry FROM public.credit_ledger
        WHERE entitlement_id=package.id AND entry_no IS NULL
          AND (event_type='GRANT')=(next_no=1)
          AND balance_after_units::numeric-delta_units=previous_balance;
      EXCEPTION WHEN no_data_found OR too_many_rows THEN
        RAISE EXCEPTION 'Cannot verify historical Credit Ledger order for entitlement %',package.id;
      END;
      UPDATE public.credit_ledger SET entry_no=next_no WHERE id=entry.id;
      previous_balance := entry.balance_after_units;
      next_no := next_no+1;
    END LOOP;
    IF previous_balance<>package.balance_units THEN
      RAISE EXCEPTION 'Historical Credit Ledger does not match posted balance for entitlement %',package.id;
    END IF;
  END LOOP;
END;
$$;
ALTER TABLE public.credit_ledger ENABLE TRIGGER credit_ledger_immutable;

ALTER TABLE public.credit_ledger ALTER COLUMN entry_no SET NOT NULL,
  ALTER COLUMN created_at SET DEFAULT clock_timestamp(),
  ADD CONSTRAINT credit_ledger_entitlement_entry UNIQUE(entitlement_id,entry_no);
DROP INDEX public.credit_ledger_history;

CREATE FUNCTION public.catalog_number_ledger_entry() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- Existing mutations already hold this row. It also serializes any trusted insertion.
  PERFORM 1 FROM public.entitlements WHERE id=NEW.entitlement_id FOR UPDATE;
  SELECT coalesce(max(entry_no),0)+1 INTO NEW.entry_no FROM public.credit_ledger
    WHERE entitlement_id=NEW.entitlement_id;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER credit_ledger_entry_order BEFORE INSERT ON public.credit_ledger
FOR EACH ROW EXECUTE FUNCTION public.catalog_number_ledger_entry();

-- Revoke the old entry points by replacing their signatures. Only the backend's
-- trusted configuration supplies normalized approved_bases.
DROP FUNCTION public.catalog_grant(uuid,uuid,text,text,boolean,uuid);
DROP FUNCTION public.catalog_activate(uuid,uuid,uuid);
DROP FUNCTION public.catalog_set_mapping(uuid,uuid,text,boolean,boolean);
DROP FUNCTION public.catalog_covered_models(uuid,timestamptz);

CREATE OR REPLACE VIEW public.catalog_source_coverage WITH (security_invoker=true) AS
SELECT a.client_id,m.product_model_id,s.id AS source_id,a.id AS assignment_id,
       m.upstream_model_id,s.expires_at,s.source_type,a.priority,a.created_at AS assignment_created_at,s.base_url
FROM public.source_model_mappings m
JOIN public.product_models pm ON pm.id=m.product_model_id AND pm.protocol='OPENAI_RESPONSES' AND pm.status='ACTIVE'
JOIN public.products p ON p.id=pm.product_id AND p.status='ACTIVE'
JOIN public.sources s ON s.id=m.source_id AND s.status='ACTIVE' AND m.upstream_model_id=ANY(s.supported_models)
JOIN public.source_assignments a ON a.source_id=s.id AND a.ended_at IS NULL
JOIN public.clients customer ON customer.id=a.client_id AND customer.active
WHERE m.active AND NOT EXISTS (
  SELECT 1 FROM public.source_assignments h WHERE h.source_id=s.id AND h.client_id<>a.client_id
);

CREATE FUNCTION public.catalog_eligible_sources(customer uuid, checked_at timestamptz, approved_bases text[])
RETURNS SETOF public.catalog_source_coverage LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT s.* FROM public.catalog_source_coverage s
  WHERE s.client_id=customer AND s.base_url=ANY(approved_bases)
    AND (s.expires_at IS NULL OR s.expires_at>checked_at);
$$;

CREATE FUNCTION public.catalog_covered_models(customer uuid, checked_at timestamptz, approved_bases text[])
RETURNS uuid[] LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT ARRAY(
    SELECT DISTINCT r.product_model_id
    FROM public.entitlements e
    JOIN public.plan_version_models r ON r.plan_version_id=e.plan_version_id
    JOIN public.catalog_eligible_sources(customer,checked_at,approved_bases) c ON c.product_model_id=r.product_model_id
    WHERE e.client_id=customer AND e.status='ACTIVE' AND checked_at>=e.starts_at AND checked_at<e.expires_at
  );
$$;

CREATE FUNCTION public.catalog_set_mapping(
  source uuid, model uuid, upstream text, enabled boolean, is_create boolean, approved_bases text[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  customer uuid;
  checked_at timestamptz;
  before_models uuid[];
  declared text[];
  source_base text;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT supported_models,base_url INTO declared,source_base FROM public.sources WHERE id=source FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source missing' USING ERRCODE='P0002'; END IF;
  IF (is_create OR upstream IS NOT NULL OR enabled IS DISTINCT FROM false)
    AND (source_base=ANY(approved_bases)) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Source policy denied' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.product_models WHERE id=model AND protocol='OPENAI_RESPONSES')
    THEN RAISE EXCEPTION 'Model missing' USING ERRCODE='P0002'; END IF;
  IF upstream IS NOT NULL AND NOT (upstream=ANY(declared))
    THEN RAISE EXCEPTION 'Unsupported model' USING ERRCODE='22023'; END IF;

  IF is_create THEN
    INSERT INTO public.source_model_mappings(source_id,product_model_id,upstream_model_id,active)
    VALUES (source,model,upstream,true);
    RETURN;
  END IF;

  SELECT client_id INTO customer FROM public.source_assignments WHERE source_id=source AND ended_at IS NULL;
  checked_at := clock_timestamp();
  before_models := public.catalog_covered_models(customer,checked_at,approved_bases);
  UPDATE public.source_model_mappings
    SET upstream_model_id=coalesce(upstream,upstream_model_id), active=coalesce(enabled,active),updated_at=checked_at
    WHERE source_id=source AND product_model_id=model
      AND (NOT coalesce(enabled,active) OR coalesce(upstream,upstream_model_id)=ANY(declared));
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.source_model_mappings WHERE source_id=source AND product_model_id=model)
      THEN RAISE EXCEPTION 'Unsupported model' USING ERRCODE='22023'; END IF;
    RAISE EXCEPTION 'Mapping missing' USING ERRCODE='P0002';
  END IF;

  IF NOT public.catalog_covered_models(customer,checked_at,approved_bases) @> before_models
    THEN RAISE EXCEPTION 'Coverage loss' USING ERRCODE='23514'; END IF;
END;
$$;

CREATE FUNCTION public.catalog_activate(customer uuid, entitlement uuid, actor uuid, approved_bases text[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.entitlements%ROWTYPE;
  terms public.plan_versions%ROWTYPE;
  checked_at timestamptz;
  customer_active boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT active INTO customer_active FROM public.clients WHERE id=customer FOR SHARE;
  SELECT * INTO package FROM public.entitlements WHERE id=entitlement AND client_id=customer FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Entitlement missing' USING ERRCODE='P0002'; END IF;
  -- Replays preserve the original dates and credit even after subsequent revocation.
  IF package.activated_at IS NOT NULL THEN RETURN package.id; END IF;
  IF package.status<>'PENDING_ACTIVATION' OR customer_active IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Activation unavailable' USING ERRCODE='23514'; END IF;

  SELECT * INTO STRICT terms FROM public.plan_versions WHERE id=package.plan_version_id;
  -- Shared row locks also coordinate with direct security-driven Source/assignment edits.
  PERFORM a.id FROM public.source_assignments a
    WHERE a.client_id=customer AND a.ended_at IS NULL ORDER BY a.id FOR SHARE;
  PERFORM s.id FROM public.sources s JOIN public.source_assignments a ON a.source_id=s.id
    WHERE a.client_id=customer AND a.ended_at IS NULL ORDER BY s.id FOR SHARE OF s;
  checked_at := clock_timestamp();
  IF terms.publication_status='DRAFT'
    OR NOT EXISTS (SELECT 1 FROM public.plan_version_models WHERE plan_version_id=terms.id)
    OR EXISTS (
      SELECT 1 FROM public.plan_version_models r WHERE r.plan_version_id=terms.id AND NOT EXISTS (
        SELECT 1 FROM public.catalog_eligible_sources(customer,checked_at,approved_bases) c
        WHERE c.product_model_id=r.product_model_id
      )
    ) THEN RAISE EXCEPTION 'Coverage incomplete' USING ERRCODE='23514'; END IF;
  UPDATE public.entitlements SET status='ACTIVE',starts_at=checked_at,activated_at=checked_at,
    expires_at=checked_at+make_interval(secs=>terms.duration_seconds),balance_units=terms.credit_units
    WHERE id=package.id;
  INSERT INTO public.credit_ledger(entitlement_id,event_type,delta_units,balance_after_units,operation_reference,actor_type,actor_id,reason)
    VALUES (package.id,'GRANT',terms.credit_units,terms.credit_units,package.grant_reference,'ADMIN',actor,package.grant_reason);
  PERFORM public.catalog_audit(actor,'ENTITLEMENT_ACTIVATE',package.id,jsonb_build_object(
    'customerId',customer,'operationReference',package.grant_reference,'reason',package.grant_reason));
  RETURN package.id;
END;
$$;

CREATE FUNCTION public.catalog_grant(
  customer uuid, plan_version uuid, operation text, reason_text text, immediate boolean, actor uuid, approved_bases text[]
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.entitlements%ROWTYPE;
  customer_active boolean;
BEGIN
  IF immediate THEN PERFORM pg_advisory_xact_lock(725190133); END IF;
  SELECT active INTO customer_active FROM public.clients WHERE id=customer FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer missing' USING ERRCODE='P0002'; END IF;
  SELECT * INTO package FROM public.entitlements WHERE client_id=customer AND grant_reference=operation;
  IF FOUND THEN
    IF (package.plan_version_id,package.grant_reason,package.grant_immediate)
      IS DISTINCT FROM (plan_version,reason_text,immediate)
      THEN RAISE EXCEPTION 'Grant replay conflict' USING ERRCODE='23505'; END IF;
    RETURN package.id;
  END IF;
  IF NOT customer_active THEN RAISE EXCEPTION 'Customer inactive' USING ERRCODE='23514'; END IF;

  PERFORM p.id FROM public.plans p JOIN public.plan_versions pv ON pv.plan_id=p.id
    WHERE pv.id=plan_version FOR SHARE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan version missing' USING ERRCODE='P0002'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.plan_versions pv JOIN public.plans p ON p.id=pv.plan_id JOIN public.products pr ON pr.id=p.product_id
    WHERE pv.id=plan_version AND pv.publication_status='PUBLISHED' AND p.status='ACTIVE' AND pr.status='ACTIVE'
    FOR SHARE OF pr
  ) THEN RAISE EXCEPTION 'Plan version unavailable' USING ERRCODE='23514'; END IF;

  INSERT INTO public.entitlements(client_id,plan_version_id,grant_reference,grant_reason,grant_actor,grant_immediate)
    VALUES (customer,plan_version,operation,reason_text,actor,immediate) RETURNING * INTO package;
  PERFORM public.catalog_audit(actor,'ENTITLEMENT_GRANT',package.id,jsonb_build_object(
    'customerId',customer,'planVersionId',plan_version,'operationReference',operation,'reason',reason_text));
  IF immediate THEN PERFORM public.catalog_activate(customer,package.id,actor,approved_bases); END IF;
  RETURN package.id;
END;
$$;

REVOKE ALL ON FUNCTION public.catalog_number_ledger_entry(),
  public.catalog_eligible_sources(uuid,timestamptz,text[]), public.catalog_covered_models(uuid,timestamptz,text[]),
  public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]), public.catalog_activate(uuid,uuid,uuid,text[]),
  public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[]) FROM PUBLIC;
