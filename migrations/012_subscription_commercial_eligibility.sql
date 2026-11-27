-- Model availability for new Subscription sales. Published rights stay immutable.
CREATE FUNCTION public.subscription_models_available(plan_version uuid, product uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.plan_version_models r WHERE r.plan_version_id=plan_version)
    AND NOT EXISTS (
      SELECT 1 FROM public.plan_version_models r
      LEFT JOIN public.product_models m ON m.id=r.product_model_id
      WHERE r.plan_version_id=plan_version AND (
        r.commercial_kind IS DISTINCT FROM 'SUBSCRIPTION' OR r.product_id IS DISTINCT FROM product
        OR m.product_id IS DISTINCT FROM product OR m.status IS DISTINCT FROM 'ACTIVE'
        OR m.protocol IS DISTINCT FROM 'OPENAI_RESPONSES'
      )
    );
$$;

REVOKE ALL ON FUNCTION public.subscription_models_available(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.subscription_grant_pending(customer uuid, plan_version uuid, operation text, reason_text text, actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.entitlements%ROWTYPE;
  plan_record public.plans%ROWTYPE;
  customer_active boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT active INTO customer_active FROM public.clients WHERE id=customer FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer missing' USING ERRCODE='P0002'; END IF;

  SELECT * INTO package FROM public.entitlements WHERE client_id=customer AND grant_reference=operation;
  IF FOUND THEN
    IF (package.commercial_kind,package.plan_version_id,package.grant_reason)
      IS DISTINCT FROM ('SUBSCRIPTION'::text,plan_version,reason_text)
      THEN RAISE EXCEPTION 'Grant replay conflict' USING ERRCODE='23505'; END IF;
    RETURN package.id;
  END IF;
  IF NOT customer_active THEN RAISE EXCEPTION 'Customer inactive' USING ERRCODE='23514'; END IF;

  SELECT p.* INTO plan_record FROM public.plan_versions v JOIN public.plans p ON p.id=v.plan_id
    WHERE v.id=plan_version FOR SHARE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan version missing' USING ERRCODE='P0002'; END IF;
  IF plan_record.commercial_kind<>'SUBSCRIPTION' OR plan_record.status<>'ACTIVE'
    OR NOT EXISTS (SELECT 1 FROM public.plan_versions WHERE id=plan_version AND publication_status='PUBLISHED')
    THEN RAISE EXCEPTION 'Subscription Plan Version unavailable' USING ERRCODE='23514'; END IF;
  PERFORM public.subscription_require_tier(plan_record.product_id,plan_record.service_tier_id);

  -- Follow publication's model lock order. Read eligibility in a separate
  -- statement after acquiring the locks so a waited-on status change is visible.
  PERFORM m.id FROM public.plan_version_models r
    JOIN public.product_models m ON m.id=r.product_model_id
    WHERE r.plan_version_id=plan_version ORDER BY m.id FOR SHARE OF m;
  IF NOT public.subscription_models_available(plan_version,plan_record.product_id)
    THEN RAISE EXCEPTION 'Subscription model rights unavailable' USING ERRCODE='23514'; END IF;

  INSERT INTO public.entitlements(client_id,plan_version_id,grant_reference,grant_reason,grant_actor,grant_immediate,commercial_kind)
    VALUES(customer,plan_version,operation,reason_text,actor,false,'SUBSCRIPTION') RETURNING * INTO package;
  PERFORM public.catalog_audit(actor,'ENTITLEMENT_GRANT',package.id,jsonb_build_object(
    'customerId',customer,'planVersionId',plan_version,'operationReference',operation,'reason',reason_text,'commercialKind','SUBSCRIPTION'));
  RETURN package.id;
END;
$$;
