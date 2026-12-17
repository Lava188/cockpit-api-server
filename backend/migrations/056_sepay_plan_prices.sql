CREATE TABLE public.sepay_plan_prices (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions,
  price_vnd integer NOT NULL CHECK (price_vnd BETWEEN 1000 AND 100000000),
  enabled boolean NOT NULL,
  set_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX sepay_plan_prices_latest ON public.sepay_plan_prices(plan_version_id,seq DESC);

CREATE FUNCTION public.sepay_plan_price_set(actor uuid, version_key uuid, price integer, enable boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN' FOR SHARE) THEN
    RAISE EXCEPTION 'SePay operator unavailable' USING ERRCODE='42501';
  END IF;
  IF price IS NULL OR price NOT BETWEEN 1000 AND 100000000 OR enable IS NULL THEN
    RAISE EXCEPTION 'Invalid SePay price or sale state' USING ERRCODE='22023';
  END IF;
  -- Serialize revisions for the same plan until the price and its audit record commit.
  PERFORM 1 FROM public.plan_versions WHERE id=version_key AND publication_status='PUBLISHED' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Published plan version unavailable' USING ERRCODE='P0002';
  END IF;
  INSERT INTO public.sepay_plan_prices(plan_version_id,price_vnd,enabled,set_by)
    VALUES (version_key,price,enable,actor);
END $$;

CREATE FUNCTION public.sepay_plan_price_list()
RETURNS TABLE ("planVersionId" uuid,"priceVnd" integer,enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT DISTINCT ON (r.plan_version_id) r.plan_version_id,r.price_vnd,r.enabled
  FROM public.sepay_plan_prices r ORDER BY r.plan_version_id,r.seq DESC;
$$;

-- Use the original quote when a source request is ready to become an order.
-- A web checkout retry can also recover an existing reference after sales close for its plan.
CREATE FUNCTION public.sepay_source_request_with_quote(action text, request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  waiting public.sepay_source_requests;
  replay_version uuid := (request->>'replayPlanVersionId')::uuid;
BEGIN
  IF action NOT IN ('create','lookup') OR action IS NULL THEN
    RAISE EXCEPTION 'Invalid SePay source request action' USING ERRCODE='22023';
  END IF;
  PERFORM public.commerce_lock();
  SELECT * INTO waiting FROM public.sepay_source_requests WHERE reference=request->>'reference';
  IF replay_version IS NOT NULL AND (
    (waiting.reference IS NOT NULL AND waiting.plan_version_id <> replay_version)
    OR (waiting.reference IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.sepay_orders s JOIN public.commerce_orders o ON o.id=s.order_id
      WHERE s.reference=request->>'reference' AND o.plan_version_id=replay_version))
  ) THEN
    RETURN '{"status":"not_found"}'::jsonb;
  END IF;

  IF action='create' AND waiting.reference IS NOT NULL
    AND waiting.plan_version_id IS DISTINCT FROM (request->>'planVersionId')::uuid THEN
    RETURN '{"status":"conflict"}'::jsonb;
  END IF;
  IF waiting.reference IS NOT NULL THEN
    request := request||jsonb_build_object('planVersionId',waiting.plan_version_id,'amountVnd',waiting.amount_vnd);
  END IF;
  RETURN public.sepay_source_request(action,request);
END $$;

REVOKE ALL ON TABLE public.sepay_plan_prices FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sepay_plan_price_set(uuid,uuid,integer,boolean), public.sepay_plan_price_list(),
  public.sepay_source_request_with_quote(text,jsonb) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.sepay_plan_price_set(uuid,uuid,integer,boolean), public.sepay_plan_price_list(),
      public.sepay_source_request_with_quote(text,jsonb) TO source_admin;
  END IF;
END $$;
