-- Task 3.8: supplier catalog managed by Admin, ordered offers built from the catalog, manual purchases.
-- 001–049 are deployed and immutable; everything here is additive or CREATE OR REPLACE with the same signature.
SELECT pg_advisory_xact_lock(725190133);

-- ---------------------------------------------------------------------------
-- Suppliers: website and purchase mode. MANUAL suppliers have no connector ('manual' never resolves to one).
-- ---------------------------------------------------------------------------
ALTER TABLE public.procurement_suppliers
  ADD COLUMN website_url text CHECK (website_url IS NULL OR (length(website_url)<=300
    AND website_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:][:cntrl:]]*)?$')),
  ADD COLUMN purchase_mode text NOT NULL DEFAULT 'API' CHECK (purchase_mode IN ('API','MANUAL')),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD CONSTRAINT procurement_supplier_mode_connector CHECK ((purchase_mode='MANUAL')=(connector='manual'));

-- ---------------------------------------------------------------------------
-- Supplier catalog. MANUAL suppliers: entered by Admin. API suppliers: owned by connector sync.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_catalog_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES public.procurement_suppliers,
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 80 AND category !~ '[[:cntrl:]]'),
  code text COLLATE "C" NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160 AND title !~ '[[:cntrl:]]'),
  unit_minor bigint NOT NULL CHECK (unit_minor>=0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  minor_scale smallint NOT NULL CHECK (minor_scale BETWEEN 0 AND 8),
  min_quantity integer NOT NULL DEFAULT 1 CHECK (min_quantity BETWEEN 1 AND 1000),
  max_quantity integer NOT NULL DEFAULT 1000 CHECK (max_quantity BETWEEN 1 AND 1000),
  available boolean NOT NULL DEFAULT true,
  origin text NOT NULL CHECK (origin IN ('MANUAL_ENTRY','CONNECTOR_SYNC')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES public.admin_users,
  CHECK (max_quantity>=min_quantity),
  UNIQUE (supplier_id,code),
  UNIQUE (id,supplier_id)
);
CREATE INDEX procurement_catalog_browse ON public.procurement_catalog_items(supplier_id,category,code);

-- ---------------------------------------------------------------------------
-- Offers: optional catalog origin, the unit price an Admin approved, and the fallback priority (lower first).
-- ---------------------------------------------------------------------------
ALTER TABLE public.procurement_offers
  ADD COLUMN catalog_item_id uuid,
  ADD COLUMN approved_unit_minor bigint CHECK (approved_unit_minor>=0),
  ADD COLUMN priority integer NOT NULL DEFAULT 100 CHECK (priority BETWEEN 1 AND 1000),
  ADD COLUMN created_by uuid REFERENCES public.admin_users,
  ADD COLUMN price_approved_at timestamptz,
  ADD COLUMN price_approved_by uuid REFERENCES public.admin_users,
  ADD CONSTRAINT procurement_offer_catalog FOREIGN KEY (catalog_item_id,supplier_id)
    REFERENCES public.procurement_catalog_items(id,supplier_id),
  ADD CONSTRAINT procurement_offer_catalog_price CHECK ((catalog_item_id IS NULL)=(approved_unit_minor IS NULL));
CREATE UNIQUE INDEX procurement_offer_one_per_item ON public.procurement_offers(catalog_item_id) WHERE catalog_item_id IS NOT NULL;

-- NULL when the offer still matches its catalog item; otherwise why it must not feed automatic Buyer demand.
CREATE FUNCTION public.procurement_offer_drift(offer_key uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN o.catalog_item_id IS NULL THEN NULL
    WHEN NOT c.available THEN 'CATALOG_UNAVAILABLE'
    WHEN c.currency<>o.currency OR c.minor_scale<>o.minor_scale OR c.code<>o.sku THEN 'CATALOG_TERMS_CHANGED'
    WHEN c.unit_minor<>o.approved_unit_minor THEN 'CATALOG_PRICE_CHANGED'
  END
  FROM public.procurement_offers o LEFT JOIN public.procurement_catalog_items c ON c.id=o.catalog_item_id
  WHERE o.id=offer_key;
$$;

-- Buyer demand: API suppliers only, offers without catalog drift, ordered by priority (then the 3.7 order).
CREATE OR REPLACE FUNCTION public.procurement_buyer_offer(version_key uuid, sale_realm text) RETURNS public.procurement_offers
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.* FROM public.procurement_offers o
  JOIN public.procurement_suppliers s ON s.id=o.supplier_id
  JOIN public.procurement_accounts a ON a.supplier_id=s.id
  CROSS JOIN LATERAL public.procurement_current_policy(a.id) p
  WHERE version_key=ANY(o.plan_version_ids) AND p.buyer_demand_enabled
    AND s.purchase_mode='API'
    AND public.procurement_offer_drift(o.id) IS NULL
    AND public.procurement_policy_block(p,o.id) IS NULL
    -- R1-02 (3.7): fixture/sandbox suppliers only feed the test realm; the prod realm offers no Buyer preparation.
    AND CASE sale_realm WHEN 'test' THEN s.environment IN ('FIXTURE','SANDBOX') ELSE false END
  ORDER BY o.priority,o.sku,o.id LIMIT 1;
$$;

-- ---------------------------------------------------------------------------
-- Spend settings (Owner: 500,000 VND per day to start) and manual purchases.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_spend_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  daily_cap_minor bigint NOT NULL CHECK (daily_cap_minor>0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  minor_scale smallint NOT NULL CHECK (minor_scale BETWEEN 0 AND 8),
  period_timezone text NOT NULL,
  updated_by uuid REFERENCES public.admin_users,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.procurement_spend_settings(daily_cap_minor,currency,minor_scale,period_timezone)
VALUES (500000,'VND',0,'Asia/Ho_Chi_Minh');

CREATE TABLE public.procurement_manual_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE CHECK (reference ~ '^man-[a-z0-9]{12}$'),
  supplier_id uuid NOT NULL REFERENCES public.procurement_suppliers,
  offer_id uuid NOT NULL REFERENCES public.procurement_offers,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  paid_minor bigint NOT NULL CHECK (paid_minor>=0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  minor_scale smallint NOT NULL CHECK (minor_scale BETWEEN 0 AND 8),
  payment_ref text NOT NULL CHECK (length(btrim(payment_ref)) BETWEEN 1 AND 120 AND payment_ref !~ '[[:cntrl:]]'),
  purchased_at timestamptz NOT NULL CHECK (isfinite(purchased_at)),
  note text CHECK (note IS NULL OR (length(note) BETWEEN 1 AND 500 AND note !~ '[[:cntrl:]]')),
  over_cap_reason text CHECK (over_cap_reason IS NULL OR (length(btrim(over_cap_reason)) BETWEEN 1 AND 200 AND over_cap_reason !~ '[[:cntrl:]]')),
  recorded_by uuid NOT NULL REFERENCES public.admin_users,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- A bank transfer is recorded once per supplier: a double submit replays instead of double counting spend.
  UNIQUE (supplier_id,payment_ref)
);
CREATE INDEX procurement_manual_purchase_day ON public.procurement_manual_purchases(purchased_at);

CREATE TABLE public.procurement_manual_purchase_sources (
  purchase_id uuid NOT NULL REFERENCES public.procurement_manual_purchases,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 1000),
  source_id uuid NOT NULL UNIQUE REFERENCES public.sources(id),
  linked_by uuid NOT NULL REFERENCES public.admin_users,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (purchase_id,ordinal)
);

-- Audit for catalog, offer and setting changes made through the functions below (no secrets).
CREATE TABLE public.procurement_catalog_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind ~ '^[A-Z_]{3,40}$'),
  supplier_id uuid REFERENCES public.procurement_suppliers,
  subject_id uuid,
  detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail)='object'),
  actor_id uuid REFERENCES public.admin_users,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_clean_text(value text, max_length integer, optional boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF value IS NULL AND optional THEN RETURN NULL; END IF;
  IF value IS NULL OR length(btrim(value)) NOT BETWEEN 1 AND max_length OR value ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid procurement text' USING ERRCODE='22023';
  END IF;
  RETURN btrim(value);
END $$;

-- Today's spend in the cap currency: automatic holds/settlements counted as in 3.7 plus manual purchases.
CREATE FUNCTION public.procurement_spend_day(day date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH st AS (SELECT * FROM public.procurement_spend_settings WHERE singleton),
  automatic AS (
    SELECT coalesce(sum(CASE WHEN h.state='HELD' THEN greatest(h.amount_minor,coalesce(h.actual_minor,0))
      ELSE coalesce(h.actual_minor,0) END),0) AS total
    FROM public.procurement_jobs j JOIN public.procurement_holds h ON h.job_id=j.id
    JOIN public.procurement_wallets w ON w.id=h.wallet_id, st
    WHERE h.state<>'RELEASED' AND w.currency=st.currency AND w.minor_scale=st.minor_scale
      AND (coalesce(j.dispatch_prepared_at,clock_timestamp()) AT TIME ZONE st.period_timezone)::date=day
  ),
  manual AS (
    SELECT coalesce(sum(m.paid_minor),0) AS total FROM public.procurement_manual_purchases m, st
    WHERE m.currency=st.currency AND m.minor_scale=st.minor_scale
      AND (m.purchased_at AT TIME ZONE st.period_timezone)::date=day
  )
  SELECT jsonb_build_object('day',day,'currency',st.currency,'minorScale',st.minor_scale,'timezone',st.period_timezone,
    'capMinor',st.daily_cap_minor::text,'automaticMinor',automatic.total::text,'manualMinor',manual.total::text,
    'totalMinor',(automatic.total+manual.total)::text)
  FROM st,automatic,manual;
$$;

-- ---------------------------------------------------------------------------
-- Admin entry points (SECURITY DEFINER, actor checked, audited in procurement_catalog_events)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_admin_save_supplier(actor uuid, supplier_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s public.procurement_suppliers;
  mode text := fields->>'purchaseMode';
  website text := nullif(btrim(fields->>'websiteUrl'),'');
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF jsonb_typeof(fields)<>'object' THEN RAISE EXCEPTION 'Invalid supplier' USING ERRCODE='22023'; END IF;
  IF supplier_key IS NULL THEN
    IF mode NOT IN ('API','MANUAL') OR fields->>'environment' NOT IN ('FIXTURE','SANDBOX','LIVE') THEN
      RAISE EXCEPTION 'Invalid supplier' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.procurement_suppliers(code,name,connector,environment,website_url,purchase_mode)
    VALUES (fields->>'code',public.procurement_clean_text(fields->>'name',120),
      CASE mode WHEN 'MANUAL' THEN 'manual' ELSE fields->>'connector' END,fields->>'environment',website,mode)
    ON CONFLICT (code) DO NOTHING RETURNING * INTO s;
    IF s.id IS NULL THEN RAISE EXCEPTION 'Supplier code already exists' USING ERRCODE='23505'; END IF;
    INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
    VALUES ('SUPPLIER_CREATED',s.id,s.id,jsonb_build_object('code',s.code,'mode',s.purchase_mode,'environment',s.environment),actor);
  ELSE
    -- Identity (code, connector, environment, mode) is immutable: jobs, wallets and evidence depend on it.
    IF fields ?| ARRAY['code','connector','environment','purchaseMode'] THEN
      RAISE EXCEPTION 'Supplier identity is immutable' USING ERRCODE='23514';
    END IF;
    UPDATE public.procurement_suppliers SET name=coalesce(public.procurement_clean_text(fields->>'name',120,true),name),
      website_url=CASE WHEN fields ? 'websiteUrl' THEN website ELSE website_url END,updated_at=clock_timestamp()
    WHERE id=supplier_key RETURNING * INTO s;
    IF s.id IS NULL THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
    INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
    VALUES ('SUPPLIER_UPDATED',s.id,s.id,jsonb_build_object('name',s.name,'websiteUrl',s.website_url),actor);
  END IF;
  RETURN jsonb_build_object('id',s.id,'code',s.code,'purchaseMode',s.purchase_mode);
END $$;

-- Wallet + account for an API supplier (replaces the registry JSON for new suppliers). Wallet is reused by ref.
CREATE FUNCTION public.procurement_admin_add_account(actor uuid, supplier_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s public.procurement_suppliers;
  w public.procurement_wallets;
  a public.procurement_accounts;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO s FROM public.procurement_suppliers WHERE id=supplier_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
  IF s.purchase_mode<>'API' THEN RAISE EXCEPTION 'Manual suppliers have no accounts' USING ERRCODE='23514'; END IF;
  INSERT INTO public.procurement_wallets(supplier_id,external_ref,currency,minor_scale)
  VALUES (s.id,fields->>'walletRef',fields->>'currency',(fields->>'minorScale')::smallint)
  ON CONFLICT (supplier_id,external_ref) DO NOTHING;
  SELECT * INTO STRICT w FROM public.procurement_wallets WHERE supplier_id=s.id AND external_ref=fields->>'walletRef';
  IF (w.currency,w.minor_scale)<>(fields->>'currency',(fields->>'minorScale')::smallint) THEN
    RAISE EXCEPTION 'Wallet currency is immutable' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.procurement_accounts(supplier_id,wallet_id,external_ref,label)
  VALUES (s.id,w.id,fields->>'accountRef',public.procurement_clean_text(fields->>'label',120))
  ON CONFLICT (supplier_id,external_ref) DO NOTHING RETURNING * INTO a;
  IF a.id IS NULL THEN RAISE EXCEPTION 'Account already exists' USING ERRCODE='23505'; END IF;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('ACCOUNT_CREATED',s.id,a.id,jsonb_build_object('account',a.external_ref,'wallet',w.external_ref,'currency',w.currency),actor);
  RETURN jsonb_build_object('id',a.id,'walletId',w.id);
END $$;

-- Manual catalog entry (MANUAL suppliers only; API catalogs are owned by sync). Upsert by code.
CREATE FUNCTION public.procurement_admin_save_catalog_item(actor uuid, supplier_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s public.procurement_suppliers;
  item public.procurement_catalog_items;
  before public.procurement_catalog_items;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO s FROM public.procurement_suppliers WHERE id=supplier_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
  IF s.purchase_mode<>'MANUAL' THEN RAISE EXCEPTION 'Catalog is synchronized from the supplier' USING ERRCODE='23514'; END IF;
  SELECT * INTO before FROM public.procurement_catalog_items WHERE supplier_id=s.id AND code=fields->>'code' FOR UPDATE;
  INSERT INTO public.procurement_catalog_items AS c(supplier_id,category,code,title,unit_minor,currency,minor_scale,
    min_quantity,max_quantity,available,origin,updated_by)
  VALUES (s.id,public.procurement_clean_text(fields->>'category',80),fields->>'code',public.procurement_clean_text(fields->>'title',160),
    (fields->>'unitMinor')::bigint,fields->>'currency',(fields->>'minorScale')::smallint,
    coalesce((fields->>'minQuantity')::integer,1),coalesce((fields->>'maxQuantity')::integer,1000),
    coalesce((fields->>'available')::boolean,true),'MANUAL_ENTRY',actor)
  ON CONFLICT (supplier_id,code) DO UPDATE SET category=excluded.category,title=excluded.title,unit_minor=excluded.unit_minor,
    currency=excluded.currency,minor_scale=excluded.minor_scale,min_quantity=excluded.min_quantity,
    max_quantity=excluded.max_quantity,available=excluded.available,revision=c.revision+1,
    last_seen_at=clock_timestamp(),updated_at=clock_timestamp(),updated_by=actor
  RETURNING * INTO item;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES (CASE WHEN before.id IS NULL THEN 'CATALOG_ITEM_CREATED' ELSE 'CATALOG_ITEM_UPDATED' END,s.id,item.id,
    jsonb_build_object('code',item.code,'unitMinor',item.unit_minor::text,'previousUnitMinor',before.unit_minor::text,
      'currency',item.currency,'available',item.available,'revision',item.revision),actor);
  RETURN jsonb_build_object('id',item.id,'revision',item.revision);
END $$;

-- Connector catalog sync for an API supplier: upsert seen items; items missing from a complete listing become unavailable.
CREATE FUNCTION public.procurement_sync_catalog(actor uuid, supplier_key uuid, items jsonb, observed timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s public.procurement_suppliers;
  x jsonb;
  seen text[] := '{}';
  changed integer := 0;
  added integer := 0;
  removed integer := 0;
  before public.procurement_catalog_items;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO s FROM public.procurement_suppliers WHERE id=supplier_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
  IF s.purchase_mode<>'API' THEN RAISE EXCEPTION 'Manual suppliers are not synchronized' USING ERRCODE='23514'; END IF;
  IF jsonb_typeof(items)<>'array' OR jsonb_array_length(items)>2000 OR observed IS NULL OR NOT isfinite(observed) THEN
    RAISE EXCEPTION 'Invalid catalog' USING ERRCODE='22023';
  END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(items) LOOP
    IF x->>'code'=ANY(seen) THEN RAISE EXCEPTION 'Duplicate catalog code' USING ERRCODE='22023'; END IF;
    seen := seen||(x->>'code');
    SELECT * INTO before FROM public.procurement_catalog_items WHERE supplier_id=s.id AND code=x->>'code' FOR UPDATE;
    IF before.id IS NULL THEN
      INSERT INTO public.procurement_catalog_items(supplier_id,category,code,title,unit_minor,currency,minor_scale,
        min_quantity,max_quantity,available,origin,last_seen_at)
      VALUES (s.id,public.procurement_clean_text(x->>'category',80),x->>'code',public.procurement_clean_text(x->>'title',160),
        (x->>'unitMinor')::bigint,x->>'currency',(x->>'minorScale')::smallint,coalesce((x->>'minQuantity')::integer,1),
        coalesce((x->>'maxQuantity')::integer,1000),coalesce((x->>'available')::boolean,true),'CONNECTOR_SYNC',observed);
      added := added+1;
    ELSE
      UPDATE public.procurement_catalog_items c SET category=public.procurement_clean_text(x->>'category',80),
        title=public.procurement_clean_text(x->>'title',160),unit_minor=(x->>'unitMinor')::bigint,currency=x->>'currency',
        minor_scale=(x->>'minorScale')::smallint,min_quantity=coalesce((x->>'minQuantity')::integer,1),
        max_quantity=coalesce((x->>'maxQuantity')::integer,1000),available=coalesce((x->>'available')::boolean,true),
        origin='CONNECTOR_SYNC',last_seen_at=greatest(c.last_seen_at,observed),updated_at=clock_timestamp(),updated_by=NULL,
        revision=c.revision+CASE WHEN (c.category,c.title,c.unit_minor,c.currency,c.minor_scale,c.min_quantity,c.max_quantity,c.available)
          IS DISTINCT FROM (public.procurement_clean_text(x->>'category',80),public.procurement_clean_text(x->>'title',160),
            (x->>'unitMinor')::bigint,x->>'currency',(x->>'minorScale')::smallint,coalesce((x->>'minQuantity')::integer,1),
            coalesce((x->>'maxQuantity')::integer,1000),coalesce((x->>'available')::boolean,true)) THEN 1 ELSE 0 END
      WHERE c.id=before.id AND observed>=before.last_seen_at;
      IF FOUND AND before.unit_minor IS DISTINCT FROM (x->>'unitMinor')::bigint THEN changed := changed+1; END IF;
    END IF;
  END LOOP;
  UPDATE public.procurement_catalog_items SET available=false,revision=revision+1,updated_at=clock_timestamp(),updated_by=NULL
  WHERE supplier_id=s.id AND available AND NOT (code=ANY(seen)) AND last_seen_at<=observed;
  GET DIAGNOSTICS removed = ROW_COUNT;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('CATALOG_SYNCED',s.id,s.id,jsonb_build_object('items',cardinality(seen),'added',added,'priceChanged',changed,
    'unavailable',removed,'observedAt',observed),actor);
  RETURN jsonb_build_object('items',cardinality(seen),'added',added,'priceChanged',changed,'unavailable',removed);
END $$;

-- Offer from a catalog item: SKU, currency and approved price come from the item; the technical template must be
-- an enabled adapter policy; plan versions must belong to the product.
CREATE FUNCTION public.procurement_admin_create_offer(actor uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  item public.procurement_catalog_items;
  versions uuid[];
  created public.procurement_offers;
  models text[];
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO item FROM public.procurement_catalog_items WHERE id=(fields->>'catalogItemId')::uuid FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Catalog item unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT item.available THEN RAISE EXCEPTION 'Catalog item is not available' USING ERRCODE='23514'; END IF;
  IF jsonb_typeof(fields->'planVersionIds')<>'array' THEN RAISE EXCEPTION 'Invalid plan versions' USING ERRCODE='22023'; END IF;
  versions := ARRAY(SELECT DISTINCT jsonb_array_elements_text(fields->'planVersionIds')::uuid);
  IF cardinality(versions) NOT BETWEEN 1 AND 32 OR EXISTS (SELECT 1 FROM unnest(versions) v
    WHERE NOT EXISTS (SELECT 1 FROM public.plan_versions pv WHERE pv.id=v AND pv.product_id=(fields->>'productId')::uuid)) THEN
    RAISE EXCEPTION 'Plan versions must belong to the product' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.source_adapter_policies ap WHERE (ap.provider,ap.realm,ap.adapter,ap.adapter_version,ap.base_url)
    =(fields->>'provider',fields->>'realm',fields->>'adapter',(fields->>'adapterVersion')::integer,fields->>'baseUrl') AND ap.enabled) THEN
    RAISE EXCEPTION 'Adapter policy unavailable' USING ERRCODE='23514';
  END IF;
  IF fields ? 'models' THEN
    IF jsonb_typeof(fields->'models')<>'array' THEN RAISE EXCEPTION 'Invalid models' USING ERRCODE='22023'; END IF;
    models := ARRAY(SELECT jsonb_array_elements_text(fields->'models'));
  ELSE models := '{}'; END IF;
  INSERT INTO public.procurement_offers(supplier_id,sku,title,currency,minor_scale,product_id,plan_version_ids,provider,realm,
    adapter,adapter_version,base_url,models,catalog_item_id,approved_unit_minor,priority,created_by,price_approved_at,price_approved_by)
  VALUES (item.supplier_id,item.code,coalesce(public.procurement_clean_text(fields->>'title',160,true),item.title),item.currency,
    item.minor_scale,(fields->>'productId')::uuid,versions,fields->>'provider',fields->>'realm',fields->>'adapter',
    (fields->>'adapterVersion')::integer,fields->>'baseUrl',models,item.id,item.unit_minor,
    coalesce((fields->>'priority')::integer,100),actor,clock_timestamp(),actor)
  ON CONFLICT DO NOTHING RETURNING * INTO created;
  IF created.id IS NULL THEN RAISE EXCEPTION 'An offer already exists for this catalog item' USING ERRCODE='23505'; END IF;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('OFFER_CREATED',created.supplier_id,created.id,jsonb_build_object('sku',created.sku,'catalogItemId',item.id,
    'approvedUnitMinor',created.approved_unit_minor::text,'priority',created.priority,'planVersionIds',to_jsonb(versions)),actor);
  RETURN jsonb_build_object('id',created.id);
END $$;

-- Priority change and price re-approval. Technical template and SKU stay immutable (jobs reference them).
CREATE FUNCTION public.procurement_admin_update_offer(actor uuid, offer_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.procurement_offers;
  item public.procurement_catalog_items;
  reapprove boolean := coalesce((fields->>'approveCurrentPrice')::boolean,false);
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF fields - ARRAY['priority','approveCurrentPrice','expectedUnitMinor'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Offer template is immutable' USING ERRCODE='23514';
  END IF;
  SELECT * INTO o FROM public.procurement_offers WHERE id=offer_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Offer unavailable' USING ERRCODE='P0002'; END IF;
  IF reapprove THEN
    SELECT * INTO item FROM public.procurement_catalog_items WHERE id=o.catalog_item_id FOR SHARE;
    IF item.id IS NULL OR NOT item.available OR item.currency<>o.currency OR item.minor_scale<>o.minor_scale THEN
      RAISE EXCEPTION 'Catalog item cannot be approved' USING ERRCODE='23514';
    END IF;
    -- The Admin approves the price they saw; a price that moved again since then is refused.
    IF (fields->>'expectedUnitMinor')::bigint IS DISTINCT FROM item.unit_minor THEN
      RAISE EXCEPTION 'Catalog price changed again' USING ERRCODE='40001';
    END IF;
  END IF;
  UPDATE public.procurement_offers SET priority=coalesce((fields->>'priority')::integer,priority),
    approved_unit_minor=CASE WHEN reapprove THEN item.unit_minor ELSE approved_unit_minor END,
    price_approved_at=CASE WHEN reapprove THEN clock_timestamp() ELSE price_approved_at END,
    price_approved_by=CASE WHEN reapprove THEN actor ELSE price_approved_by END
  WHERE id=o.id RETURNING * INTO o;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('OFFER_UPDATED',o.supplier_id,o.id,jsonb_build_object('priority',o.priority,'priceApproved',reapprove,
    'approvedUnitMinor',o.approved_unit_minor::text),actor);
  RETURN jsonb_build_object('id',o.id,'priority',o.priority,'approvedUnitMinor',o.approved_unit_minor::text);
END $$;

CREATE FUNCTION public.procurement_admin_set_spend(actor uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=fields->>'periodTimezone') THEN
    RAISE EXCEPTION 'Invalid procurement timezone' USING ERRCODE='22023';
  END IF;
  UPDATE public.procurement_spend_settings SET daily_cap_minor=(fields->>'dailyCapMinor')::bigint,currency=fields->>'currency',
    minor_scale=(fields->>'minorScale')::smallint,period_timezone=fields->>'periodTimezone',updated_by=actor,updated_at=clock_timestamp()
  WHERE singleton;
  INSERT INTO public.procurement_catalog_events(kind,detail,actor_id) VALUES ('SPEND_SETTINGS_UPDATED',fields,actor);
  RETURN public.procurement_spend_day((clock_timestamp() AT TIME ZONE (fields->>'periodTimezone'))::date);
END $$;

-- Manual purchase record. The money is already spent: over the daily cap the Admin must give a reason.
-- Replay by (supplier, payment reference) returns the first record when the fields match.
CREATE FUNCTION public.procurement_record_manual_purchase(actor uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.procurement_offers;
  st public.procurement_spend_settings;
  existing public.procurement_manual_purchases;
  created public.procurement_manual_purchases;
  qty integer := (fields->>'quantity')::integer;
  paid bigint := (fields->>'paidMinor')::bigint;
  bought_at timestamptz := (fields->>'purchasedAt')::timestamptz;
  pay_ref text := public.procurement_clean_text(fields->>'paymentRef',120);
  reason text := public.procurement_clean_text(nullif(btrim(fields->>'overCapReason'),''),200,true);
  spend jsonb;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO o FROM public.procurement_offers WHERE id=(fields->>'offerId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Offer unavailable' USING ERRCODE='P0002'; END IF;
  IF fields->>'currency' IS DISTINCT FROM o.currency THEN RAISE EXCEPTION 'Currency must match the offer' USING ERRCODE='23514'; END IF;
  IF bought_at IS NULL OR bought_at>clock_timestamp()+interval '5 minutes' OR bought_at<clock_timestamp()-interval '30 days' THEN
    RAISE EXCEPTION 'Purchase time out of range' USING ERRCODE='22023';
  END IF;
  -- One spend lock: two Admins recording at once cannot both pass the cap check.
  SELECT * INTO STRICT st FROM public.procurement_spend_settings WHERE singleton FOR UPDATE;
  SELECT * INTO existing FROM public.procurement_manual_purchases WHERE supplier_id=o.supplier_id AND payment_ref=pay_ref;
  IF FOUND THEN
    IF (existing.offer_id,existing.quantity,existing.paid_minor,existing.currency)<>(o.id,qty,paid,o.currency) THEN
      RAISE EXCEPTION 'Payment reference already recorded with different details' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object('ok',true,'id',existing.id,'reference',existing.reference,'replayed',true);
  END IF;
  spend := public.procurement_spend_day((bought_at AT TIME ZONE st.period_timezone)::date);
  IF o.currency=st.currency AND o.minor_scale=st.minor_scale AND (spend->>'totalMinor')::bigint+paid>st.daily_cap_minor
    AND reason IS NULL THEN
    RETURN jsonb_build_object('ok',false,'reason','DAILY_CAP_EXCEEDED','spend',spend,'paidMinor',paid::text);
  END IF;
  INSERT INTO public.procurement_manual_purchases(reference,supplier_id,offer_id,quantity,paid_minor,currency,minor_scale,
    payment_ref,purchased_at,note,over_cap_reason,recorded_by)
  VALUES ('man-'||substr(md5(gen_random_uuid()::text),1,12),o.supplier_id,o.id,qty,paid,o.currency,o.minor_scale,pay_ref,bought_at,
    public.procurement_clean_text(nullif(fields->>'note',''),500,true),
    CASE WHEN o.currency=st.currency AND (spend->>'totalMinor')::bigint+paid>st.daily_cap_minor THEN reason END,actor)
  RETURNING * INTO created;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('MANUAL_PURCHASE_RECORDED',o.supplier_id,created.id,jsonb_build_object('reference',created.reference,'offerId',o.id,
    'quantity',qty,'paidMinor',paid::text,'currency',o.currency,'overCap',created.over_cap_reason IS NOT NULL),actor);
  RETURN jsonb_build_object('ok',true,'id',created.id,'reference',created.reference,'replayed',false,
    'supplierReferencePrefix',(SELECT code FROM public.procurement_suppliers WHERE id=o.supplier_id)||':'||created.reference||':');
END $$;

-- Link a Source imported through the validated Source path to its manual purchase. The Source must be
-- EXTERNAL_PURCHASED, carry this purchase's supplier reference and belong to the offer's product.
CREATE FUNCTION public.procurement_link_manual_source(actor uuid, purchase_key uuid, source_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  m public.procurement_manual_purchases;
  o public.procurement_offers;
  supplier_code text;
  intake public.source_intake;
  linked public.procurement_manual_purchase_sources;
  next_ordinal integer;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO m FROM public.procurement_manual_purchases WHERE id=purchase_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Manual purchase unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO linked FROM public.procurement_manual_purchase_sources WHERE source_id=source_key;
  IF FOUND THEN
    IF linked.purchase_id<>m.id THEN RAISE EXCEPTION 'Source already linked to another purchase' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('ordinal',linked.ordinal,'replayed',true);
  END IF;
  SELECT * INTO STRICT o FROM public.procurement_offers WHERE id=m.offer_id;
  SELECT s.code INTO STRICT supplier_code FROM public.procurement_suppliers s WHERE s.id=m.supplier_id;
  SELECT i.* INTO intake FROM public.source_intake i JOIN public.sources src ON src.id=i.source_id
  WHERE i.source_id=source_key AND src.source_type='EXTERNAL_PURCHASED';
  IF intake.source_id IS NULL OR intake.product_id IS DISTINCT FROM o.product_id
    OR left(coalesce(intake.supplier_reference,''),length(supplier_code||':'||m.reference||':'))<>supplier_code||':'||m.reference||':' THEN
    RAISE EXCEPTION 'Source does not match the purchase' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(max(ordinal),0)+1 INTO next_ordinal FROM public.procurement_manual_purchase_sources WHERE purchase_id=m.id;
  IF next_ordinal>m.quantity THEN RAISE EXCEPTION 'All purchased items are already linked' USING ERRCODE='23514'; END IF;
  INSERT INTO public.procurement_manual_purchase_sources(purchase_id,ordinal,source_id,linked_by) VALUES (m.id,next_ordinal,source_key,actor);
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('MANUAL_SOURCE_LINKED',m.supplier_id,m.id,jsonb_build_object('sourceId',source_key,'ordinal',next_ordinal),actor);
  RETURN jsonb_build_object('ordinal',next_ordinal,'replayed',false);
END $$;

-- Admin read model for the catalog screen: suppliers, catalog, offers with drift, pickers, spend, manual purchases.
CREATE FUNCTION public.procurement_catalog_view(page_limit integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE st public.procurement_spend_settings;
BEGIN
  IF (page_limit BETWEEN 1 AND 200) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT st FROM public.procurement_spend_settings WHERE singleton;
  RETURN jsonb_build_object(
    'suppliers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'websiteUrl',s.website_url,
      'purchaseMode',s.purchase_mode,'connector',s.connector,'environment',s.environment,
      'accounts',(SELECT count(*) FROM public.procurement_accounts a WHERE a.supplier_id=s.id),
      'lastSyncAt',(SELECT max(e.recorded_at) FROM public.procurement_catalog_events e WHERE e.supplier_id=s.id AND e.kind='CATALOG_SYNCED'),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'category',c.category,'code',c.code,'title',c.title,
          'unitMinor',c.unit_minor::text,'currency',c.currency,'minorScale',c.minor_scale,'minQuantity',c.min_quantity,
          'maxQuantity',c.max_quantity,'available',c.available,'origin',c.origin,'revision',c.revision,'lastSeenAt',c.last_seen_at)
        ORDER BY c.category,c.code) FROM public.procurement_catalog_items c WHERE c.supplier_id=s.id),'[]'))
      ORDER BY s.code) FROM public.procurement_suppliers s),'[]'),
    'offers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'supplierId',o.supplier_id,'sku',o.sku,'title',o.title,
      'currency',o.currency,'minorScale',o.minor_scale,'productId',o.product_id,'planVersionIds',to_jsonb(o.plan_version_ids),
      'catalogItemId',o.catalog_item_id,'approvedUnitMinor',o.approved_unit_minor::text,'priority',o.priority,
      'provider',o.provider,'realm',o.realm,'adapter',o.adapter,'adapterVersion',o.adapter_version,'baseUrl',o.base_url,
      'drift',public.procurement_offer_drift(o.id),
      'currentUnitMinor',(SELECT c.unit_minor::text FROM public.procurement_catalog_items c WHERE c.id=o.catalog_item_id))
      ORDER BY o.priority,o.sku,o.id) FROM public.procurement_offers o),'[]'),
    'adapterPolicies',coalesce((SELECT jsonb_agg(jsonb_build_object('provider',ap.provider,'realm',ap.realm,'adapter',ap.adapter,
      'adapterVersion',ap.adapter_version,'baseUrl',ap.base_url) ORDER BY ap.provider,ap.realm,ap.adapter,ap.adapter_version)
      FROM public.source_adapter_policies ap WHERE ap.enabled),'[]'),
    'products',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'versions',
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',pv.id,'planName',pl.name,'version',pv.version,'status',pv.publication_status)
        ORDER BY pl.name,pv.version) FROM public.plan_versions pv JOIN public.plans pl ON pl.id=pv.plan_id
        WHERE pv.product_id=p.id AND pv.publication_status<>'RETIRED'),'[]')) ORDER BY p.name)
      FROM public.products p WHERE p.status='ACTIVE'),'[]'),
    'spend',public.procurement_spend_day((clock_timestamp() AT TIME ZONE st.period_timezone)::date),
    'manualPurchases',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.id,'reference',m.reference,'supplierId',m.supplier_id,
      'offerId',m.offer_id,'quantity',m.quantity,'paidMinor',m.paid_minor::text,'currency',m.currency,'minorScale',m.minor_scale,
      'unitCostMinor',(m.paid_minor/m.quantity)::text,'paymentRef',m.payment_ref,'purchasedAt',m.purchased_at,'note',m.note,
      'overCapReason',m.over_cap_reason,'recordedAt',m.recorded_at,
      'supplierReferencePrefix',(SELECT s.code FROM public.procurement_suppliers s WHERE s.id=m.supplier_id)||':'||m.reference||':',
      'sources',coalesce((SELECT jsonb_agg(jsonb_build_object('ordinal',l.ordinal,'sourceId',l.source_id,'status',src.status,
          'name',src.name) ORDER BY l.ordinal) FROM public.procurement_manual_purchase_sources l
        JOIN public.sources src ON src.id=l.source_id WHERE l.purchase_id=m.id),'[]'))
      ORDER BY m.purchased_at DESC,m.id) FROM (SELECT * FROM public.procurement_manual_purchases
        ORDER BY purchased_at DESC,id LIMIT page_limit) m),'[]'));
END $$;

-- Connector target for a catalog sync (no account needed; the connector authenticates with its own config).
CREATE FUNCTION public.procurement_catalog_target(supplier_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('supplier',s.code,'connector',s.connector,'environment',s.environment,'purchaseMode',s.purchase_mode,
    'emergencyStop',(SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton))
  FROM public.procurement_suppliers s WHERE s.id=supplier_key;
$$;

REVOKE ALL ON TABLE public.procurement_catalog_items, public.procurement_spend_settings, public.procurement_manual_purchases,
  public.procurement_manual_purchase_sources, public.procurement_catalog_events FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_offer_drift(uuid), public.procurement_clean_text(text,integer,boolean),
  public.procurement_spend_day(date), public.procurement_admin_save_supplier(uuid,uuid,jsonb),
  public.procurement_admin_add_account(uuid,uuid,jsonb), public.procurement_admin_save_catalog_item(uuid,uuid,jsonb),
  public.procurement_sync_catalog(uuid,uuid,jsonb,timestamptz), public.procurement_admin_create_offer(uuid,jsonb),
  public.procurement_admin_update_offer(uuid,uuid,jsonb), public.procurement_admin_set_spend(uuid,jsonb),
  public.procurement_record_manual_purchase(uuid,jsonb), public.procurement_link_manual_source(uuid,uuid,uuid),
  public.procurement_catalog_view(integer), public.procurement_catalog_target(uuid) FROM PUBLIC;
