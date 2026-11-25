-- Task 1.3. Catalog and commercial history have no dependency on live admission.
CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND length(name)<=200),
  description text CHECK (length(description)<=2000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.product_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id),
  public_model_id text NOT NULL UNIQUE CHECK (public_model_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'),
  protocol text NOT NULL CHECK (protocol='OPENAI_RESPONSES'),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,product_id)
);
CREATE INDEX product_models_product ON public.product_models(product_id,created_at,id);

CREATE TABLE public.source_model_mappings (
  source_id uuid NOT NULL REFERENCES public.sources(id),
  product_model_id uuid NOT NULL REFERENCES public.product_models(id),
  upstream_model_id text NOT NULL CHECK (upstream_model_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id,product_model_id)
);
CREATE INDEX source_model_mappings_model ON public.source_model_mappings(product_model_id,source_id) WHERE active;

CREATE TABLE public.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND length(name)<=200),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETIRED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id,code),
  UNIQUE (id,product_id)
);
CREATE INDEX plans_product ON public.plans(product_id,created_at,id);

CREATE TABLE public.plan_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL,
  product_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>0),
  credit_units bigint NOT NULL CHECK (credit_units>0),
  duration_seconds integer NOT NULL CHECK (duration_seconds BETWEEN 1 AND 315360000),
  price_amount bigint NOT NULL CHECK (price_amount>=0),
  currency text NOT NULL CHECK (currency='XTR'),
  publication_status text NOT NULL CHECK (publication_status IN ('DRAFT','PUBLISHED','RETIRED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  CHECK ((publication_status='DRAFT')=(published_at IS NULL)),
  FOREIGN KEY (plan_id,product_id) REFERENCES public.plans(id,product_id),
  UNIQUE (plan_id,version),
  UNIQUE (id,product_id)
);
CREATE UNIQUE INDEX plan_versions_current ON public.plan_versions(plan_id) WHERE publication_status='PUBLISHED';

CREATE TABLE public.model_tariffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_model_id uuid NOT NULL REFERENCES public.product_models(id),
  version integer NOT NULL CHECK (version>0),
  input_rate_units bigint NOT NULL CHECK (input_rate_units>=0),
  output_rate_units bigint NOT NULL CHECK (output_rate_units>=0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_model_id,version),
  UNIQUE (id,product_model_id)
);

CREATE TABLE public.plan_version_models (
  plan_version_id uuid NOT NULL,
  product_id uuid NOT NULL,
  product_model_id uuid NOT NULL,
  tariff_id uuid NOT NULL,
  PRIMARY KEY (plan_version_id,product_model_id),
  FOREIGN KEY (plan_version_id,product_id) REFERENCES public.plan_versions(id,product_id),
  FOREIGN KEY (product_model_id,product_id) REFERENCES public.product_models(id,product_id),
  FOREIGN KEY (tariff_id,product_model_id) REFERENCES public.model_tariffs(id,product_model_id),
  UNIQUE (plan_version_id,product_model_id,tariff_id)
);

CREATE TABLE public.entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id),
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions(id),
  status text NOT NULL DEFAULT 'PENDING_ACTIVATION' CHECK (status IN ('PENDING_ACTIVATION','ACTIVE','REVOKED')),
  starts_at timestamptz,
  expires_at timestamptz,
  activated_at timestamptz,
  revoked_at timestamptz,
  balance_units bigint NOT NULL DEFAULT 0 CHECK (balance_units>=0),
  reserved_units bigint NOT NULL DEFAULT 0 CHECK (reserved_units BETWEEN 0 AND balance_units),
  grant_reference text NOT NULL CHECK (length(grant_reference) BETWEEN 1 AND 128),
  grant_reason text NOT NULL CHECK (length(grant_reason) BETWEEN 1 AND 300),
  grant_actor uuid NOT NULL REFERENCES public.admin_users(id),
  grant_immediate boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status='REVOKED')=(revoked_at IS NOT NULL)),
  CHECK ((starts_at IS NULL)=(expires_at IS NULL) AND (starts_at IS NULL)=(activated_at IS NULL)),
  CHECK (starts_at IS NULL OR (expires_at>starts_at AND activated_at=starts_at)),
  CHECK (status<>'ACTIVE' OR starts_at IS NOT NULL),
  CHECK (status<>'PENDING_ACTIVATION' OR starts_at IS NULL),
  CHECK (starts_at IS NOT NULL OR balance_units=0),
  UNIQUE (id,client_id),
  UNIQUE (id,plan_version_id),
  UNIQUE (client_id,grant_reference)
);
CREATE INDEX entitlements_eligibility ON public.entitlements(client_id,expires_at,created_at,id) WHERE status='ACTIVE';

ALTER TABLE public.api_keys
  ADD COLUMN policy_type text NOT NULL DEFAULT 'UNIVERSAL',
  ADD COLUMN preferred_entitlement_id uuid,
  ADD COLUMN auto_switch boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT api_keys_entitlement_owner FOREIGN KEY (preferred_entitlement_id,client_id) REFERENCES public.entitlements(id,client_id),
  ADD CONSTRAINT api_keys_policy CHECK (
    (policy_type='UNIVERSAL' AND (auto_switch OR preferred_entitlement_id IS NOT NULL))
    OR (policy_type='RESTRICTED' AND NOT auto_switch AND preferred_entitlement_id IS NOT NULL)
  );

CREATE TABLE public.credit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entitlement_id uuid NOT NULL REFERENCES public.entitlements(id),
  event_type text NOT NULL,
  delta_units bigint NOT NULL,
  balance_after_units bigint NOT NULL CHECK (balance_after_units>=0),
  operation_reference text NOT NULL CHECK (length(operation_reference) BETWEEN 1 AND 128),
  actor_type text NOT NULL,
  actor_id uuid REFERENCES public.admin_users(id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (event_type='GRANT' AND delta_units>0 AND actor_type='ADMIN' AND actor_id IS NOT NULL)
    OR (event_type='ADJUSTMENT' AND delta_units<>0 AND actor_type='ADMIN' AND actor_id IS NOT NULL)
    OR (event_type='USAGE_DEBIT' AND delta_units<0 AND actor_type='SYSTEM' AND actor_id IS NULL)
  ),
  UNIQUE (entitlement_id,event_type,operation_reference)
);
CREATE UNIQUE INDEX credit_ledger_one_grant ON public.credit_ledger(entitlement_id) WHERE event_type='GRANT';
CREATE INDEX credit_ledger_history ON public.credit_ledger(entitlement_id,created_at DESC,id DESC);

CREATE TABLE public.credit_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entitlement_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  product_model_id uuid NOT NULL,
  tariff_id uuid NOT NULL,
  request_reference text NOT NULL UNIQUE CHECK (length(request_reference) BETWEEN 1 AND 128),
  reserved_units bigint NOT NULL CHECK (reserved_units>0),
  settled_units bigint CHECK (settled_units BETWEEN 0 AND reserved_units),
  status text NOT NULL DEFAULT 'HELD',
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  released_at timestamptz,
  FOREIGN KEY (entitlement_id,plan_version_id) REFERENCES public.entitlements(id,plan_version_id),
  FOREIGN KEY (plan_version_id,product_model_id,tariff_id) REFERENCES public.plan_version_models(plan_version_id,product_model_id,tariff_id),
  CHECK (
    (status='HELD' AND settled_units IS NULL AND settled_at IS NULL AND released_at IS NULL)
    OR (status='SETTLED' AND settled_units IS NOT NULL AND settled_at IS NOT NULL AND released_at IS NULL)
    OR (status='RELEASED' AND settled_units IS NULL AND settled_at IS NULL AND released_at IS NOT NULL)
  )
);
CREATE INDEX credit_reservations_held ON public.credit_reservations(entitlement_id) WHERE status='HELD';

-- Sources belong to the existing Responses inventory. Both declarations must agree.
CREATE VIEW public.catalog_source_coverage WITH (security_invoker=true) AS
SELECT a.client_id,m.product_model_id,s.id AS source_id,a.id AS assignment_id,
       m.upstream_model_id,s.expires_at,s.source_type,a.priority,a.created_at AS assignment_created_at
FROM public.source_model_mappings m
JOIN public.product_models pm ON pm.id=m.product_model_id AND pm.protocol='OPENAI_RESPONSES' AND pm.status='ACTIVE'
JOIN public.products p ON p.id=pm.product_id AND p.status='ACTIVE'
JOIN public.sources s ON s.id=m.source_id AND s.status='ACTIVE' AND m.upstream_model_id=ANY(s.supported_models)
JOIN public.source_assignments a ON a.source_id=s.id AND a.ended_at IS NULL
WHERE m.active AND NOT EXISTS (
  SELECT 1 FROM public.source_assignments h WHERE h.source_id=s.id AND h.client_id<>a.client_id
);

CREATE FUNCTION public.catalog_forbid_history_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Immutable history' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER model_tariffs_immutable BEFORE UPDATE OR DELETE ON public.model_tariffs
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER credit_ledger_immutable BEFORE UPDATE OR DELETE ON public.credit_ledger
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER credit_reservations_no_delete BEFORE DELETE ON public.credit_reservations
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.catalog_guard_plan_version() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.publication_status='DRAFT' THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-'publication_status'-'published_at')=(to_jsonb(OLD)-'publication_status'-'published_at') THEN
      IF OLD.publication_status='PUBLISHED' AND NEW.publication_status='RETIRED'
        AND NEW.published_at=OLD.published_at THEN RETURN NEW; END IF;
      IF OLD.publication_status='DRAFT' AND NEW.publication_status='PUBLISHED'
        AND EXISTS (SELECT 1 FROM public.plan_version_models WHERE plan_version_id=OLD.id)
        THEN RETURN NEW; END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'Invalid plan version transition' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER plan_versions_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.plan_versions
FOR EACH ROW EXECUTE FUNCTION public.catalog_guard_plan_version();

CREATE FUNCTION public.catalog_guard_plan_right() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM 1 FROM public.plan_versions WHERE id=NEW.plan_version_id AND publication_status='DRAFT' FOR UPDATE;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Immutable plan rights' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER plan_rights_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.plan_version_models
FOR EACH ROW EXECUTE FUNCTION public.catalog_guard_plan_right();

CREATE FUNCTION public.catalog_guard_reservation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF OLD.status='HELD' AND NEW.status IN ('SETTLED','RELEASED')
    AND (to_jsonb(NEW)-'status'-'settled_units'-'settled_at'-'released_at')
      =(to_jsonb(OLD)-'status'-'settled_units'-'settled_at'-'released_at')
    THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Invalid reservation transition' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER credit_reservations_terminal BEFORE UPDATE ON public.credit_reservations
FOR EACH ROW EXECUTE FUNCTION public.catalog_guard_reservation();

-- Shared by activation and replacement; only models that have coverage count.
CREATE FUNCTION public.catalog_covered_models(customer uuid, checked_at timestamptz) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT ARRAY(
    SELECT DISTINCT r.product_model_id
    FROM public.entitlements e
    JOIN public.plan_version_models r ON r.plan_version_id=e.plan_version_id
    JOIN public.catalog_source_coverage c ON c.client_id=e.client_id AND c.product_model_id=r.product_model_id
    WHERE e.client_id=customer AND e.status='ACTIVE' AND checked_at>=e.starts_at AND checked_at<e.expires_at
      AND (c.expires_at IS NULL OR c.expires_at>checked_at)
  );
$$;

CREATE FUNCTION public.catalog_set_mapping(
  source uuid, model uuid, upstream text, enabled boolean, is_create boolean
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  customer uuid;
  checked_at timestamptz;
  before_models uuid[];
  declared text[];
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT supported_models INTO declared FROM public.sources WHERE id=source FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source missing' USING ERRCODE='P0002'; END IF;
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
  before_models := public.catalog_covered_models(customer,checked_at);
  UPDATE public.source_model_mappings
    SET upstream_model_id=coalesce(upstream,upstream_model_id), active=coalesce(enabled,active),updated_at=checked_at
    WHERE source_id=source AND product_model_id=model
      AND (NOT coalesce(enabled,active) OR coalesce(upstream,upstream_model_id)=ANY(declared));
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.source_model_mappings WHERE source_id=source AND product_model_id=model)
      THEN RAISE EXCEPTION 'Unsupported model' USING ERRCODE='22023'; END IF;
    RAISE EXCEPTION 'Mapping missing' USING ERRCODE='P0002';
  END IF;

  IF NOT public.catalog_covered_models(customer,checked_at) @> before_models
    THEN RAISE EXCEPTION 'Coverage loss' USING ERRCODE='23514'; END IF;
END;
$$;

CREATE FUNCTION public.catalog_publish_plan(
  plan uuid, units bigint, duration integer, price bigint, denomination text, models uuid[], tariffs uuid[]
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.plans%ROWTYPE;
  version_id uuid;
  published timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT * INTO package FROM public.plans WHERE id=plan FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan missing' USING ERRCODE='P0002'; END IF;
  IF package.status<>'ACTIVE' OR NOT EXISTS (SELECT 1 FROM public.products WHERE id=package.product_id AND status='ACTIVE')
    THEN RAISE EXCEPTION 'Plan unavailable' USING ERRCODE='23514'; END IF;
  IF cardinality(models) IS NULL OR cardinality(models) NOT BETWEEN 1 AND 200
    OR cardinality(models) IS DISTINCT FROM cardinality(tariffs)
    OR EXISTS (SELECT 1 FROM unnest(models,tariffs) r(model,tariff) WHERE NOT EXISTS (
      SELECT 1 FROM public.product_models m JOIN public.model_tariffs t ON t.product_model_id=m.id
      WHERE m.id=r.model AND t.id=r.tariff AND m.product_id=package.product_id AND m.status='ACTIVE'
    )) THEN RAISE EXCEPTION 'Invalid plan rights' USING ERRCODE='22023'; END IF;

  INSERT INTO public.plan_versions(plan_id,product_id,version,credit_units,duration_seconds,price_amount,currency,publication_status)
    SELECT plan,package.product_id,coalesce(max(version),0)+1,units,duration,price,denomination,'DRAFT'
      FROM public.plan_versions WHERE plan_id=plan
    RETURNING id INTO version_id;
  INSERT INTO public.plan_version_models(plan_version_id,product_id,product_model_id,tariff_id)
    SELECT version_id,package.product_id,r.model,r.tariff FROM unnest(models,tariffs) r(model,tariff);
  published := clock_timestamp();
  UPDATE public.plan_versions SET publication_status='RETIRED' WHERE plan_id=plan AND publication_status='PUBLISHED';
  UPDATE public.plan_versions SET publication_status='PUBLISHED',published_at=published WHERE id=version_id;
  RETURN version_id;
END;
$$;

CREATE FUNCTION public.catalog_retire_version(plan uuid, version_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.plans WHERE id=plan FOR UPDATE;
  UPDATE public.plan_versions SET publication_status='RETIRED'
    WHERE id=version_id AND plan_id=plan AND publication_status='PUBLISHED';
  IF FOUND THEN RETURN true; END IF;
  IF EXISTS (SELECT 1 FROM public.plan_versions WHERE id=version_id AND plan_id=plan AND publication_status='RETIRED')
    THEN RETURN false; END IF;
  RAISE EXCEPTION 'Plan version missing' USING ERRCODE='P0002';
END;
$$;

CREATE FUNCTION public.catalog_audit(actor uuid, action text, target uuid, details jsonb) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  INSERT INTO public.admin_audit_logs(id,admin_id,action,target_type,target_id,metadata)
    VALUES (gen_random_uuid(),actor,action,'entitlement',target,details);
$$;

CREATE FUNCTION public.catalog_activate(customer uuid, entitlement uuid, actor uuid) RETURNS uuid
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
        SELECT 1 FROM public.catalog_source_coverage c
        WHERE c.client_id=customer AND c.product_model_id=r.product_model_id
          AND (c.expires_at IS NULL OR c.expires_at>checked_at)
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
  customer uuid, plan_version uuid, operation text, reason_text text, immediate boolean, actor uuid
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
  IF immediate THEN PERFORM public.catalog_activate(customer,package.id,actor); END IF;
  RETURN package.id;
END;
$$;

CREATE FUNCTION public.catalog_revoke(customer uuid, entitlement uuid, reason_text text, actor uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.entitlements%ROWTYPE;
BEGIN
  SELECT * INTO package FROM public.entitlements WHERE id=entitlement AND client_id=customer FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Entitlement missing' USING ERRCODE='P0002'; END IF;
  IF package.status<>'REVOKED' THEN
    UPDATE public.entitlements SET status='REVOKED',revoked_at=clock_timestamp() WHERE id=package.id;
    PERFORM public.catalog_audit(actor,'ENTITLEMENT_REVOKE',package.id,jsonb_build_object('customerId',customer,'reason',reason_text));
  END IF;
  RETURN package.id;
END;
$$;

CREATE FUNCTION public.catalog_adjust(
  customer uuid, entitlement uuid, operation text, units bigint, reason_text text, actor uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.entitlements%ROWTYPE;
  entry public.credit_ledger%ROWTYPE;
  posted numeric;
  checked_at timestamptz;
BEGIN
  SELECT * INTO package FROM public.entitlements WHERE id=entitlement AND client_id=customer FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Entitlement missing' USING ERRCODE='P0002'; END IF;
  SELECT * INTO entry FROM public.credit_ledger
    WHERE entitlement_id=entitlement AND event_type='ADJUSTMENT' AND operation_reference=operation;
  IF FOUND THEN
    IF (entry.delta_units,entry.reason) IS DISTINCT FROM (units,reason_text)
      THEN RAISE EXCEPTION 'Adjustment replay conflict' USING ERRCODE='23505'; END IF;
    RETURN entry.id;
  END IF;

  checked_at := clock_timestamp();
  posted := package.balance_units::numeric+units;
  IF units IS NULL OR units=0 THEN RAISE EXCEPTION 'Invalid adjustment' USING ERRCODE='22023'; END IF;
  IF package.status<>'ACTIVE' OR checked_at<package.starts_at OR checked_at>=package.expires_at
    OR posted<package.reserved_units OR posted>9223372036854775807
    THEN RAISE EXCEPTION 'Adjustment unavailable' USING ERRCODE='23514'; END IF;
  UPDATE public.entitlements SET balance_units=posted::bigint WHERE id=package.id;
  INSERT INTO public.credit_ledger(entitlement_id,event_type,delta_units,balance_after_units,operation_reference,actor_type,actor_id,reason)
    VALUES (package.id,'ADJUSTMENT',units,posted::bigint,operation,'ADMIN',actor,reason_text) RETURNING * INTO entry;
  PERFORM public.catalog_audit(actor,'CREDIT_ADJUSTMENT',package.id,jsonb_build_object(
    'customerId',customer,'operationReference',operation,'deltaUnits',units::text,'reason',reason_text,'ledgerId',entry.id));
  RETURN entry.id;
END;
$$;

CREATE FUNCTION public.catalog_reserve(
  entitlement uuid, operation text, model uuid, tariff uuid, units bigint
) RETURNS public.credit_reservations LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.entitlements%ROWTYPE;
  reservation public.credit_reservations%ROWTYPE;
  checked_at timestamptz;
BEGIN
  SELECT * INTO package FROM public.entitlements WHERE id=entitlement FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Entitlement missing' USING ERRCODE='P0002'; END IF;
  SELECT * INTO reservation FROM public.credit_reservations WHERE request_reference=operation;
  IF FOUND THEN
    IF (reservation.entitlement_id,reservation.product_model_id,reservation.tariff_id,reservation.reserved_units)
      IS DISTINCT FROM (entitlement,model,tariff,units)
      THEN RAISE EXCEPTION 'Reservation replay conflict' USING ERRCODE='23505'; END IF;
    RETURN reservation;
  END IF;
  IF units IS NULL OR units<=0 THEN RAISE EXCEPTION 'Invalid reservation' USING ERRCODE='22023'; END IF;

  checked_at := clock_timestamp();
  IF package.status<>'ACTIVE' OR checked_at<package.starts_at OR checked_at>=package.expires_at
    OR units>package.balance_units-package.reserved_units
    OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id=package.client_id AND active)
    OR NOT EXISTS (
      SELECT 1 FROM public.plan_version_models r
      JOIN public.product_models m ON m.id=r.product_model_id AND m.status='ACTIVE'
      JOIN public.products p ON p.id=m.product_id AND p.status='ACTIVE'
      WHERE r.plan_version_id=package.plan_version_id AND r.product_model_id=model AND r.tariff_id=tariff
    ) THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='23514'; END IF;

  INSERT INTO public.credit_reservations(entitlement_id,plan_version_id,product_model_id,tariff_id,request_reference,reserved_units)
    VALUES (package.id,package.plan_version_id,model,tariff,operation,units) RETURNING * INTO reservation;
  UPDATE public.entitlements SET reserved_units=reserved_units+units WHERE id=package.id;
  RETURN reservation;
END;
$$;

CREATE FUNCTION public.catalog_finish_reservation(operation text, terminal text, units bigint) RETURNS public.credit_reservations
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.entitlements%ROWTYPE;
  reservation public.credit_reservations%ROWTYPE;
  posted bigint;
BEGIN
  IF NOT coalesce(
    (terminal='SETTLED' AND units IS NOT NULL AND units>=0)
    OR (terminal='RELEASED' AND units IS NULL),false
  ) THEN RAISE EXCEPTION 'Invalid reservation resolution' USING ERRCODE='22023'; END IF;

  SELECT * INTO reservation FROM public.credit_reservations WHERE request_reference=operation;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation missing' USING ERRCODE='P0002'; END IF;
  SELECT * INTO STRICT package FROM public.entitlements WHERE id=reservation.entitlement_id FOR UPDATE;
  SELECT * INTO STRICT reservation FROM public.credit_reservations WHERE request_reference=operation FOR UPDATE;
  IF reservation.status<>'HELD' THEN
    IF reservation.status=terminal AND reservation.settled_units IS NOT DISTINCT FROM units THEN RETURN reservation; END IF;
    RAISE EXCEPTION 'Reservation resolution conflict' USING ERRCODE='23505';
  END IF;
  IF units>reservation.reserved_units THEN RAISE EXCEPTION 'Charge exceeds reservation' USING ERRCODE='23514'; END IF;

  posted := package.balance_units-coalesce(units,0);
  UPDATE public.entitlements SET balance_units=posted,reserved_units=reserved_units-reservation.reserved_units
    WHERE id=package.id;
  IF units>0 THEN
    INSERT INTO public.credit_ledger(entitlement_id,event_type,delta_units,balance_after_units,operation_reference,actor_type,reason)
      VALUES (package.id,'USAGE_DEBIT',-units,posted,operation,'SYSTEM','Reservation settlement');
  END IF;
  UPDATE public.credit_reservations SET status=terminal,settled_units=units,
    settled_at=CASE WHEN terminal='SETTLED' THEN clock_timestamp() END,
    released_at=CASE WHEN terminal='RELEASED' THEN clock_timestamp() END
    WHERE id=reservation.id RETURNING * INTO reservation;
  RETURN reservation;
END;
$$;

REVOKE ALL ON FUNCTION public.catalog_forbid_history_change(), public.catalog_guard_plan_version(),
  public.catalog_guard_plan_right(), public.catalog_guard_reservation(), public.catalog_covered_models(uuid,timestamptz),
  public.catalog_set_mapping(uuid,uuid,text,boolean,boolean), public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[]),
  public.catalog_retire_version(uuid,uuid), public.catalog_audit(uuid,text,uuid,jsonb), public.catalog_activate(uuid,uuid,uuid),
  public.catalog_grant(uuid,uuid,text,text,boolean,uuid), public.catalog_revoke(uuid,uuid,text,uuid),
  public.catalog_adjust(uuid,uuid,text,bigint,text,uuid), public.catalog_reserve(uuid,text,uuid,uuid,bigint),
  public.catalog_finish_reservation(text,text,bigint) FROM PUBLIC;

REVOKE ALL ON TABLE public.products, public.product_models, public.source_model_mappings, public.plans,
  public.plan_versions, public.model_tariffs, public.plan_version_models, public.entitlements, public.credit_ledger,
  public.credit_reservations, public.catalog_source_coverage FROM PUBLIC;
