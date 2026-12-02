-- Existing records keep their identities and commercial values. Legacy defaults also
-- preserve the trusted owner's historical migration and recovery fixtures.
CREATE TABLE public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND length(name)<=200),
  description text CHECK (length(description)<=2000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.products ADD COLUMN category_id uuid REFERENCES public.categories(id);

CREATE FUNCTION public.subscription_valid_requirements(requirements jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(requirements) IS DISTINCT FROM 'object' THEN false ELSE
    NOT EXISTS (SELECT 1 FROM jsonb_object_keys(requirements) AS k(key)
      WHERE key NOT IN ('requiredCapabilities','usageAllowanceRef','resetPolicyRef'))
    AND NOT EXISTS (SELECT 1 FROM jsonb_each(requirements) AS r(key,value)
      WHERE key IN ('usageAllowanceRef','resetPolicyRef') AND (
        jsonb_typeof(value)<>'string' OR length(btrim(value #>> '{}')) NOT BETWEEN 1 AND 160
        OR length(value #>> '{}')>160
      ))
    AND CASE
      WHEN NOT requirements ? 'requiredCapabilities' THEN true
      WHEN jsonb_typeof(requirements->'requiredCapabilities')<>'array' THEN false
      ELSE (SELECT count(*)<=32 AND count(DISTINCT item)=count(*)
        AND coalesce(bool_and(jsonb_typeof(item)='string' AND (item #>> '{}') ~ '^[a-z][a-z0-9_.-]{0,63}$'),true)
        FROM jsonb_array_elements(requirements->'requiredCapabilities') AS c(item))
    END
  END;
$$;

CREATE TABLE public.service_tiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND length(name)<=200),
  description text CHECK (length(description)<=2000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  requirements jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (public.subscription_valid_requirements(requirements)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id,code),
  UNIQUE (id,product_id)
);

ALTER TABLE public.plans
  ADD COLUMN commercial_kind text NOT NULL DEFAULT 'LEGACY_CREDIT',
  ADD COLUMN service_tier_id uuid,
  ADD COLUMN duration_seconds integer,
  ADD CONSTRAINT plans_commercial_shape CHECK (
    (commercial_kind='LEGACY_CREDIT' AND service_tier_id IS NULL AND duration_seconds IS NULL)
    OR (commercial_kind='SUBSCRIPTION' AND service_tier_id IS NOT NULL AND duration_seconds IS NOT NULL
      AND duration_seconds BETWEEN 1 AND 315360000)),
  ADD CONSTRAINT plans_tier_product FOREIGN KEY (service_tier_id,product_id) REFERENCES public.service_tiers(id,product_id),
  ADD CONSTRAINT plans_kind UNIQUE (id,commercial_kind),
  ADD CONSTRAINT plans_subscription_identity UNIQUE (id,service_tier_id,duration_seconds);

ALTER TABLE public.plan_versions
  ALTER COLUMN credit_units DROP NOT NULL,
  ADD COLUMN commercial_kind text NOT NULL DEFAULT 'LEGACY_CREDIT',
  ADD COLUMN service_tier_id uuid,
  ADD COLUMN tier_snapshot jsonb,
  ADD CONSTRAINT plan_versions_commercial_shape CHECK (
    (commercial_kind='LEGACY_CREDIT' AND credit_units IS NOT NULL AND credit_units>0 AND service_tier_id IS NULL AND tier_snapshot IS NULL)
    OR (commercial_kind='SUBSCRIPTION' AND credit_units IS NULL AND service_tier_id IS NOT NULL
      AND tier_snapshot IS NOT NULL AND jsonb_typeof(tier_snapshot)='object')),
  ADD CONSTRAINT plan_versions_plan_kind FOREIGN KEY (plan_id,commercial_kind) REFERENCES public.plans(id,commercial_kind),
  ADD CONSTRAINT plan_versions_subscription_plan FOREIGN KEY (plan_id,service_tier_id,duration_seconds)
    REFERENCES public.plans(id,service_tier_id,duration_seconds),
  ADD CONSTRAINT plan_versions_kind UNIQUE (id,commercial_kind);

ALTER TABLE public.plan_version_models
  ALTER COLUMN tariff_id DROP NOT NULL,
  ADD COLUMN commercial_kind text NOT NULL DEFAULT 'LEGACY_CREDIT',
  ADD CONSTRAINT plan_rights_tariff_kind CHECK (
    (commercial_kind='LEGACY_CREDIT' AND tariff_id IS NOT NULL)
    OR (commercial_kind='SUBSCRIPTION' AND tariff_id IS NULL)),
  ADD CONSTRAINT plan_rights_version_kind FOREIGN KEY (plan_version_id,commercial_kind) REFERENCES public.plan_versions(id,commercial_kind);

ALTER TABLE public.entitlements
  ADD COLUMN commercial_kind text NOT NULL DEFAULT 'LEGACY_CREDIT',
  ADD CONSTRAINT entitlements_version_kind FOREIGN KEY (plan_version_id,commercial_kind) REFERENCES public.plan_versions(id,commercial_kind),
  ADD CONSTRAINT entitlements_subscription_pending_only CHECK (
    commercial_kind='LEGACY_CREDIT' OR (
      commercial_kind='SUBSCRIPTION' AND status IN ('PENDING_ACTIVATION','REVOKED')
      AND starts_at IS NULL AND activated_at IS NULL AND expires_at IS NULL AND NOT grant_immediate
      AND balance_units=0 AND reserved_units=0
    ));

CREATE FUNCTION public.subscription_guard_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='plans' THEN
    IF (NEW.id,NEW.product_id,NEW.code,NEW.commercial_kind,NEW.service_tier_id,NEW.duration_seconds)
      IS DISTINCT FROM (OLD.id,OLD.product_id,OLD.code,OLD.commercial_kind,OLD.service_tier_id,OLD.duration_seconds)
      THEN RAISE EXCEPTION 'Immutable Plan identity' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='entitlements' THEN
    IF NEW.commercial_kind IS DISTINCT FROM OLD.commercial_kind OR (
      OLD.commercial_kind='SUBSCRIPTION' AND (
        (to_jsonb(NEW)-'status'-'revoked_at') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'revoked_at')
        OR (OLD.status='REVOKED' AND (NEW.status,NEW.revoked_at) IS DISTINCT FROM (OLD.status,OLD.revoked_at))
      )) THEN RAISE EXCEPTION 'Immutable Subscription identity or revocation' USING ERRCODE='23514'; END IF;
  ELSIF (NEW.id,NEW.product_id,NEW.code) IS DISTINCT FROM (OLD.id,OLD.product_id,OLD.code) THEN
    RAISE EXCEPTION 'Immutable Service Tier identity' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER subscription_plan_identity BEFORE UPDATE ON public.plans
FOR EACH ROW EXECUTE FUNCTION public.subscription_guard_identity();
CREATE TRIGGER subscription_entitlement_identity BEFORE UPDATE ON public.entitlements
FOR EACH ROW EXECUTE FUNCTION public.subscription_guard_identity();
CREATE TRIGGER subscription_tier_identity BEFORE UPDATE ON public.service_tiers
FOR EACH ROW EXECUTE FUNCTION public.subscription_guard_identity();

CREATE FUNCTION public.subscription_guard_financial_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.entitlements WHERE id=NEW.entitlement_id AND commercial_kind='LEGACY_CREDIT')
    THEN RAISE EXCEPTION 'Credit records require a legacy Entitlement' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER subscription_guard_ledger BEFORE INSERT ON public.credit_ledger
FOR EACH ROW EXECUTE FUNCTION public.subscription_guard_financial_insert();
CREATE TRIGGER subscription_guard_hold BEFORE INSERT ON public.credit_reservations
FOR EACH ROW EXECUTE FUNCTION public.subscription_guard_financial_insert();

-- Metadata changes and commercial operations coordinate through the existing
-- coverage advisory lock. Row locks also fence concurrent direct metadata edits.
CREATE FUNCTION public.subscription_require_category(category uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM id FROM public.categories WHERE id=category AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Category unavailable' USING ERRCODE='23514'; END IF;
END;
$$;

CREATE FUNCTION public.subscription_guard_product_category() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.category_id IS DISTINCT FROM OLD.category_id THEN
    PERFORM public.subscription_require_category(NEW.category_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER subscription_product_category BEFORE UPDATE OF category_id ON public.products
FOR EACH ROW EXECUTE FUNCTION public.subscription_guard_product_category();

CREATE FUNCTION public.subscription_create_product(category uuid, product_code text, display_name text, details text, state text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE product uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  PERFORM public.subscription_require_category(category);
  INSERT INTO public.products(category_id,code,name,description,status)
    VALUES(category,product_code,display_name,details,state) RETURNING id INTO product;
  RETURN product;
END;
$$;

CREATE FUNCTION public.subscription_require_tier(product uuid, tier uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE terms jsonb;
BEGIN
  SELECT jsonb_build_object('code',t.code,'name',t.name,'description',t.description,'requirements',t.requirements)
    INTO terms FROM public.service_tiers t
    JOIN public.products p ON p.id=t.product_id AND p.status='ACTIVE'
    JOIN public.categories c ON c.id=p.category_id AND c.status='ACTIVE'
    WHERE p.id=product AND t.id=tier AND t.status='ACTIVE'
    FOR SHARE OF p,c,t;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product or Service Tier unavailable' USING ERRCODE='23514'; END IF;
  RETURN terms;
END;
$$;

CREATE FUNCTION public.subscription_create_tier(product uuid, tier_code text, display_name text, details text, config jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE tier uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  PERFORM p.id FROM public.products p JOIN public.categories c ON c.id=p.category_id AND c.status='ACTIVE'
    WHERE p.id=product AND p.status='ACTIVE' FOR SHARE OF p,c;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product unavailable' USING ERRCODE='23514'; END IF;
  INSERT INTO public.service_tiers(product_id,code,name,description,requirements)
    VALUES(product,tier_code,display_name,details,config) RETURNING id INTO tier;
  RETURN tier;
END;
$$;

CREATE FUNCTION public.subscription_create_plan(product uuid, tier uuid, plan_code text, display_name text, duration integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE plan uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  PERFORM public.subscription_require_tier(product,tier);
  INSERT INTO public.plans(product_id,service_tier_id,code,name,duration_seconds,commercial_kind)
    VALUES(product,tier,plan_code,display_name,duration,'SUBSCRIPTION') RETURNING id INTO plan;
  RETURN plan;
END;
$$;

CREATE FUNCTION public.subscription_publish_plan(plan uuid, tier uuid, duration integer, price bigint, denomination text, models uuid[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  package public.plans%ROWTYPE;
  terms jsonb;
  rights_count integer;
  version_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT * INTO package FROM public.plans WHERE id=plan FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan missing' USING ERRCODE='P0002'; END IF;
  IF package.commercial_kind<>'SUBSCRIPTION' OR package.status<>'ACTIVE'
    OR package.service_tier_id IS DISTINCT FROM tier OR package.duration_seconds IS DISTINCT FROM duration
    THEN RAISE EXCEPTION 'Subscription Plan unavailable or terms do not match' USING ERRCODE='23514'; END IF;

  terms := public.subscription_require_tier(package.product_id,tier);
  IF cardinality(models) IS NULL OR cardinality(models) NOT BETWEEN 1 AND 200
    THEN RAISE EXCEPTION 'Invalid model rights' USING ERRCODE='22023'; END IF;
  PERFORM m.id FROM public.product_models m
    WHERE m.id=ANY(models) AND m.product_id=package.product_id AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES'
    ORDER BY m.id FOR SHARE;
  GET DIAGNOSTICS rights_count = ROW_COUNT;
  IF rights_count<>cardinality(models) THEN RAISE EXCEPTION 'Invalid model rights' USING ERRCODE='22023'; END IF;

  INSERT INTO public.plan_versions(plan_id,product_id,service_tier_id,version,credit_units,duration_seconds,
    price_amount,currency,publication_status,commercial_kind,tier_snapshot)
    SELECT plan,package.product_id,tier,coalesce(max(version),0)+1,NULL,duration,price,denomination,'DRAFT','SUBSCRIPTION',terms
    FROM public.plan_versions WHERE plan_id=plan RETURNING id INTO version_id;
  INSERT INTO public.plan_version_models(plan_version_id,product_id,product_model_id,commercial_kind)
    SELECT version_id,package.product_id,m,'SUBSCRIPTION' FROM unnest(models) AS rights(m);
  UPDATE public.plan_versions SET publication_status='RETIRED' WHERE plan_id=plan AND publication_status='PUBLISHED';
  UPDATE public.plan_versions SET publication_status='PUBLISHED',published_at=clock_timestamp() WHERE id=version_id;
  RETURN version_id;
END;
$$;

CREATE FUNCTION public.subscription_grant_pending(customer uuid, plan_version uuid, operation text, reason_text text, actor uuid)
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

  INSERT INTO public.entitlements(client_id,plan_version_id,grant_reference,grant_reason,grant_actor,grant_immediate,commercial_kind)
    VALUES(customer,plan_version,operation,reason_text,actor,false,'SUBSCRIPTION') RETURNING * INTO package;
  PERFORM public.catalog_audit(actor,'ENTITLEMENT_GRANT',package.id,jsonb_build_object(
    'customerId',customer,'planVersionId',plan_version,'operationReference',operation,'reason',reason_text,'commercialKind','SUBSCRIPTION'));
  RETURN package.id;
END;
$$;

REVOKE ALL ON TABLE public.categories,public.service_tiers FROM PUBLIC;
REVOKE ALL ON FUNCTION public.subscription_valid_requirements(jsonb),public.subscription_guard_identity(),
  public.subscription_guard_financial_insert(),public.subscription_require_category(uuid),
  public.subscription_guard_product_category(),public.subscription_create_product(uuid,text,text,text,text),
  public.subscription_require_tier(uuid,uuid),public.subscription_create_tier(uuid,text,text,text,jsonb),
  public.subscription_create_plan(uuid,uuid,text,text,integer),public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[]),
  public.subscription_grant_pending(uuid,uuid,text,text,uuid) FROM PUBLIC;
