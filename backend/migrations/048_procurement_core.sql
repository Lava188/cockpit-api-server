-- Task 3.7 procurement core, controlled multi-Buyer rollout and multi-order settlement.
-- The procurement worker is the only outbound purchaser. Admin approves policy; the worker only reads it.
SELECT pg_advisory_xact_lock(725190133);

-- ---------------------------------------------------------------------------
-- Supplier data. Registered by the database owner; secrets never live here.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_-]{0,39}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND name !~ '[[:cntrl:]]'),
  connector text NOT NULL CHECK (connector ~ '^[a-z][a-z0-9_-]{0,39}$'),
  environment text NOT NULL CHECK (environment IN ('FIXTURE','SANDBOX','LIVE')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Real wallet identity. Accounts sharing a supplier wallet share one budget authority.
CREATE TABLE public.procurement_wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES public.procurement_suppliers,
  external_ref text COLLATE "C" NOT NULL CHECK (external_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  minor_scale smallint NOT NULL CHECK (minor_scale BETWEEN 0 AND 8),
  UNIQUE (supplier_id,external_ref),
  UNIQUE (id,supplier_id)
);

CREATE TABLE public.procurement_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES public.procurement_suppliers,
  wallet_id uuid NOT NULL,
  external_ref text COLLATE "C" NOT NULL CHECK (external_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120 AND label !~ '[[:cntrl:]]'),
  UNIQUE (supplier_id,external_ref),
  FOREIGN KEY (wallet_id,supplier_id) REFERENCES public.procurement_wallets(id,supplier_id)
);

-- An offer binds a supplier SKU to the Source template the Owner approved for import.
CREATE TABLE public.procurement_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES public.procurement_suppliers,
  sku text COLLATE "C" NOT NULL CHECK (sku ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160 AND title !~ '[[:cntrl:]]'),
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  minor_scale smallint NOT NULL CHECK (minor_scale BETWEEN 0 AND 8),
  product_id uuid NOT NULL REFERENCES public.products,
  plan_version_ids uuid[] NOT NULL CHECK (cardinality(plan_version_ids) BETWEEN 1 AND 32
    AND array_position(plan_version_ids,NULL) IS NULL),
  provider text NOT NULL,
  realm text NOT NULL,
  adapter text NOT NULL,
  adapter_version integer NOT NULL,
  base_url text NOT NULL,
  models text[] NOT NULL DEFAULT '{}' CHECK (cardinality(models)<=200),
  mapped_model_ids uuid[] NOT NULL DEFAULT '{}',
  mapped_upstream_ids text[] NOT NULL DEFAULT '{}',
  capabilities text[] NOT NULL DEFAULT '{}' CHECK (cardinality(capabilities)<=32),
  usage_allowance_ref text,
  reset_policy_ref text,
  CHECK (cardinality(mapped_model_ids)=cardinality(mapped_upstream_ids)),
  UNIQUE (supplier_id,sku),
  FOREIGN KEY (provider,realm,adapter,adapter_version,base_url) REFERENCES public.source_adapter_policies
);

-- ---------------------------------------------------------------------------
-- Admin-approved policy revisions. Immutable except for revocation.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.procurement_accounts,
  revision integer NOT NULL CHECK (revision>0),
  environment text NOT NULL CHECK (environment IN ('FIXTURE','SANDBOX','LIVE')),
  offer_ids uuid[] NOT NULL CHECK (cardinality(offer_ids) BETWEEN 1 AND 32 AND array_position(offer_ids,NULL) IS NULL),
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  max_per_purchase_minor bigint NOT NULL CHECK (max_per_purchase_minor>0),
  max_period_total_minor bigint NOT NULL CHECK (max_period_total_minor>0),
  period_timezone text NOT NULL,
  max_exposure_minor bigint NOT NULL CHECK (max_exposure_minor>0),
  max_buyer_exposure_minor bigint NOT NULL CHECK (max_buyer_exposure_minor>=0),
  max_unsold_units integer NOT NULL CHECK (max_unsold_units BETWEEN 1 AND 100000),
  max_concurrency integer NOT NULL CHECK (max_concurrency BETWEEN 1 AND 16),
  max_batch_quantity integer NOT NULL CHECK (max_batch_quantity BETWEEN 1 AND 1000),
  buyer_demand_enabled boolean NOT NULL,
  balance_max_age_seconds integer NOT NULL CHECK (balance_max_age_seconds BETWEEN 5 AND 3600),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  approved_by uuid NOT NULL REFERENCES public.admin_users,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.admin_users,
  CHECK (isfinite(valid_from) AND isfinite(valid_until) AND valid_until>valid_from),
  CHECK ((revoked_at IS NULL)=(revoked_by IS NULL)),
  UNIQUE (account_id,revision)
);

CREATE FUNCTION public.procurement_guard_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.revoked_at IS NOT NULL
    OR (to_jsonb(NEW)-ARRAY['revoked_at','revoked_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revoked_at','revoked_by'])
    THEN RAISE EXCEPTION 'Procurement policy revisions are immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_policy_immutable BEFORE UPDATE OR DELETE ON public.procurement_policies
FOR EACH ROW EXECUTE FUNCTION public.procurement_guard_policy();

-- stop_new_purchases blocks every new spend while reconciliation continues.
-- emergency_connection_stop additionally blocks every connector call.
CREATE TABLE public.procurement_controls (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  stop_new_purchases boolean NOT NULL DEFAULT false,
  emergency_connection_stop boolean NOT NULL DEFAULT false,
  reason text CHECK (length(reason)<=200),
  updated_by uuid REFERENCES public.admin_users,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.procurement_controls DEFAULT VALUES;

CREATE TABLE public.procurement_control_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stop_new_purchases boolean NOT NULL,
  emergency_connection_stop boolean NOT NULL,
  reason text NOT NULL,
  actor_id uuid REFERENCES public.admin_users,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER procurement_control_history_immutable BEFORE UPDATE OR DELETE ON public.procurement_control_events
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Supplier quotes read through the connector for an Admin batch.
CREATE TABLE public.procurement_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id uuid NOT NULL REFERENCES public.procurement_offers,
  account_id uuid NOT NULL REFERENCES public.procurement_accounts,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  unit_minor bigint NOT NULL CHECK (unit_minor>=0),
  fee_minor bigint NOT NULL CHECK (fee_minor>=0),
  discount_minor bigint NOT NULL CHECK (discount_minor>=0),
  total_minor bigint NOT NULL CHECK (total_minor>0),
  currency text NOT NULL,
  supplier_quote_ref text COLLATE "C" NOT NULL CHECK (supplier_quote_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  observed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  requested_by uuid NOT NULL REFERENCES public.admin_users,
  CHECK (total_minor=unit_minor*quantity+fee_minor-discount_minor),
  CHECK (expires_at>observed_at)
);
CREATE TRIGGER procurement_quote_immutable BEFORE UPDATE OR DELETE ON public.procurement_quotes
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- ---------------------------------------------------------------------------
-- Intents, jobs and items. A Buyer intent never references a Customer.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('BUYER_DEMAND','ADMIN_BATCH')),
  bot_id bigint CHECK (bot_id>0),
  buyer_id bigint CHECK (buyer_id>0),
  plan_version_id uuid REFERENCES public.plan_versions,
  action_key text CHECK (action_key ~ '^[A-Za-z0-9_-]{16}$'),
  realm text CHECK (realm IN ('test','prod')),
  gateway_url text,
  rollout boolean NOT NULL DEFAULT false,
  price_amount bigint,
  duration_seconds integer,
  offer_id uuid NOT NULL REFERENCES public.procurement_offers,
  account_id uuid NOT NULL REFERENCES public.procurement_accounts,
  policy_id uuid NOT NULL REFERENCES public.procurement_policies,
  quote_id uuid REFERENCES public.procurement_quotes,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  max_total_minor bigint NOT NULL CHECK (max_total_minor>0),
  currency text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_by uuid REFERENCES public.admin_users,
  state text NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','READY','UNFULFILLED','FAILED','CANCELLED','CLOSED')),
  checkout_id uuid REFERENCES public.commerce_orders,
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind='BUYER_DEMAND')=(bot_id IS NOT NULL AND buyer_id IS NOT NULL AND plan_version_id IS NOT NULL
    AND action_key IS NOT NULL AND realm IS NOT NULL AND price_amount IS NOT NULL AND duration_seconds IS NOT NULL
    AND created_by IS NULL AND quote_id IS NULL AND quantity=1)),
  CHECK ((kind='ADMIN_BATCH')=(bot_id IS NULL AND buyer_id IS NULL AND plan_version_id IS NULL AND checkout_id IS NULL
    AND created_by IS NOT NULL AND quote_id IS NOT NULL)),
  CHECK ((state='READY')<=(checkout_id IS NOT NULL))
);
-- Pressing Buy again returns to the same preparation.
CREATE UNIQUE INDEX procurement_one_buyer_preparation ON public.procurement_intents(bot_id,buyer_id,plan_version_id)
  WHERE kind='BUYER_DEMAND' AND state IN ('OPEN','READY');
CREATE UNIQUE INDEX procurement_buyer_action ON public.procurement_intents(bot_id,buyer_id,action_key)
  WHERE kind='BUYER_DEMAND';
CREATE UNIQUE INDEX procurement_one_batch_per_quote ON public.procurement_intents(quote_id) WHERE quote_id IS NOT NULL;

CREATE TABLE public.procurement_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL UNIQUE REFERENCES public.procurement_intents,
  account_id uuid NOT NULL REFERENCES public.procurement_accounts,
  wallet_id uuid NOT NULL REFERENCES public.procurement_wallets,
  offer_id uuid NOT NULL REFERENCES public.procurement_offers,
  policy_id uuid NOT NULL REFERENCES public.procurement_policies,
  dispatch_policy_id uuid REFERENCES public.procurement_policies,
  reference text COLLATE "C" NOT NULL UNIQUE CHECK (reference ~ '^tns-[a-z0-9]{8,40}$'),
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  max_total_minor bigint NOT NULL CHECK (max_total_minor>0),
  currency text NOT NULL,
  state text NOT NULL CHECK (state IN ('REQUESTED','BUDGET_HELD','DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN',
    'RECEIVED','ELIGIBLE','QUARANTINED','REJECTED_FINAL','CLOSED','CANCELLED','RECONCILE_REVIEW')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt>=0),
  lookup_attempts integer NOT NULL DEFAULT 0 CHECK (lookup_attempts>=0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner text CHECK (length(lease_owner) BETWEEN 1 AND 160),
  lease_expires_at timestamptz,
  fencing bigint NOT NULL DEFAULT 0 CHECK (fencing>=0),
  deadline_at timestamptz NOT NULL,
  dispatch_prepared_at timestamptz,
  dispatched_at timestamptz,
  -- Immutable per dispatch marker (R1-05/R1-08): which connector revision and endpoint received the create,
  -- until when the supplier guarantees idempotent replay of the same reference, and the quote it carried.
  dispatch_connector text,
  dispatch_connector_revision text CHECK (dispatch_connector_revision ~ '^[a-f0-9]{64}$'),
  dispatch_endpoint text CHECK (length(dispatch_endpoint)<=300),
  dispatch_idempotency_until timestamptz,
  dispatch_quote jsonb,
  supplier_order_id text COLLATE "C" CHECK (supplier_order_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  supplier_status text CHECK (length(supplier_status)<=40),
  charged_minor bigint CHECK (charged_minor>=0),
  overrun boolean NOT NULL DEFAULT false,
  review_required boolean NOT NULL DEFAULT false,
  last_reason text CHECK (length(last_reason)<=80),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((lease_owner IS NULL)=(lease_expires_at IS NULL)),
  CHECK (state NOT IN ('DISPATCHED','PENDING','RECEIVED','ELIGIBLE') OR dispatch_prepared_at IS NOT NULL),
  CHECK ((dispatch_prepared_at IS NULL) OR (dispatch_connector_revision IS NOT NULL AND dispatch_quote IS NOT NULL))
);
CREATE INDEX procurement_due_jobs ON public.procurement_jobs(next_attempt_at)
  WHERE state IN ('BUDGET_HELD','DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED');
CREATE INDEX procurement_wallet_jobs ON public.procurement_jobs(wallet_id);

CREATE TABLE public.procurement_job_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 1000),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','READY','QUARANTINED','DUPLICATE','FAILED','MISSING')),
  supplier_item_id text COLLATE "C",
  source_id uuid REFERENCES public.sources,
  allowance_id uuid REFERENCES public.source_allowance_units,
  valid_until timestamptz,
  reason text CHECK (length(reason)<=80),
  actual_minor bigint CHECK (actual_minor>=0),
  fee_minor bigint CHECK (fee_minor>=0),
  discount_minor bigint CHECK (discount_minor>=0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (job_id,ordinal),
  UNIQUE (job_id,supplier_item_id),
  CHECK ((state='PENDING')=(supplier_item_id IS NULL) OR state='MISSING'),
  CHECK ((state='READY')<=(source_id IS NOT NULL AND allowance_id IS NOT NULL))
);
CREATE UNIQUE INDEX procurement_item_source_once ON public.procurement_job_items(source_id) WHERE source_id IS NOT NULL;
CREATE UNIQUE INDEX procurement_item_ready_allowance ON public.procurement_job_items(allowance_id) WHERE state='READY';

-- Delivery inbox. Any worker, including one whose lease was fenced, can append a receipt for the
-- job reference it dispatched. Only the current lease holder imports it.
CREATE TABLE public.procurement_deliveries (
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  supplier_item_id text COLLATE "C" NOT NULL CHECK (supplier_item_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  source_id uuid NOT NULL UNIQUE,
  sku text COLLATE "C" NOT NULL CHECK (length(sku) BETWEEN 1 AND 128),
  upstream_account text COLLATE "C" NOT NULL CHECK (upstream_account ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  quota_resource text COLLATE "C" NOT NULL CHECK (quota_resource ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  credential bytea NOT NULL CHECK (octet_length(credential) BETWEEN 1 AND 32768),
  nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag)=16),
  key_version text NOT NULL CHECK (key_version ~ '^[A-Za-z0-9_-]{1,40}$'),
  fingerprint char(64) NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  recorded_by text NOT NULL,
  recorded_fencing bigint NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (job_id,supplier_item_id)
);
CREATE TRIGGER procurement_delivery_immutable BEFORE UPDATE OR DELETE ON public.procurement_deliveries
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Every lease ever issued (R1-07). A receipt is accepted only from a worker/generation that held the job.
CREATE TABLE public.procurement_attempts (
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  fencing bigint NOT NULL CHECK (fencing>0),
  worker text NOT NULL CHECK (length(worker) BETWEEN 1 AND 160),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (job_id,fencing)
);
CREATE TRIGGER procurement_attempt_immutable BEFORE UPDATE OR DELETE ON public.procurement_attempts
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Same supplier item reported again with different content. Blocks automatic import of the job.
CREATE TABLE public.procurement_delivery_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  supplier_item_id text COLLATE "C" NOT NULL,
  fingerprint char(64) NOT NULL,
  recorded_by text NOT NULL,
  recorded_fencing bigint NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (job_id,supplier_item_id,fingerprint)
);
CREATE TRIGGER procurement_conflict_immutable BEFORE UPDATE OR DELETE ON public.procurement_delivery_conflicts
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Append-only, secret-free observations. Fenced workers may still append them.
CREATE TABLE public.procurement_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  kind text NOT NULL CHECK (kind IN ('QUOTE','BALANCE','CREATE','LOOKUP','DELIVERY','ERROR')),
  worker text NOT NULL,
  fencing bigint NOT NULL,
  lease_current boolean NOT NULL,
  payload jsonb NOT NULL,
  digest text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (job_id,kind,digest)
);
CREATE TRIGGER procurement_observation_immutable BEFORE UPDATE OR DELETE ON public.procurement_observations
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Budget hold on the real wallet. UNKNOWN keeps HELD; actual supplier charge is never clipped.
CREATE TABLE public.procurement_holds (
  job_id uuid PRIMARY KEY REFERENCES public.procurement_jobs,
  wallet_id uuid NOT NULL REFERENCES public.procurement_wallets,
  amount_minor bigint NOT NULL CHECK (amount_minor>0),
  actual_minor bigint CHECK (actual_minor>=0),
  state text NOT NULL CHECK (state IN ('HELD','SETTLED','RELEASED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX procurement_wallet_holds ON public.procurement_holds(wallet_id) WHERE state<>'RELEASED';

-- Supplier balance snapshot with explicit debit semantics.
CREATE TABLE public.procurement_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.procurement_wallets,
  available_minor bigint NOT NULL,
  currency text NOT NULL,
  observed_at timestamptz NOT NULL,
  reflected_references text[] NOT NULL CHECK (cardinality(reflected_references)<=10000),
  semantics text NOT NULL CHECK (semantics IN ('AVAILABLE_AFTER_LISTED_DEBITS')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX procurement_latest_balance ON public.procurement_balances(wallet_id,observed_at DESC);
CREATE TRIGGER procurement_balance_immutable BEFORE UPDATE OR DELETE ON public.procurement_balances
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.procurement_worker_heartbeats (
  worker_id text PRIMARY KEY CHECK (length(worker_id) BETWEEN 1 AND 160),
  pid integer NOT NULL,
  host text NOT NULL CHECK (length(host) BETWEEN 1 AND 255),
  version text NOT NULL CHECK (length(version) BETWEEN 1 AND 40),
  state text NOT NULL CHECK (state IN ('RUNNING','STOPPING','STOPPED')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  beat_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Checkout continuation. The Bot may resend a notice after an uncertain send; it never buys again.
CREATE TABLE public.procurement_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL REFERENCES public.procurement_intents,
  kind text NOT NULL CHECK (kind IN ('SOURCE_READY','PREPARATION_FAILED','TERMS_CHANGED')),
  bot_id bigint NOT NULL,
  buyer_id bigint NOT NULL,
  checkout_id uuid REFERENCES public.commerce_orders,
  attempts integer NOT NULL DEFAULT 0,
  claim_token uuid,
  claimed_until timestamptz,
  outcome text CHECK (outcome IN ('SENT','ALREADY_HANDLED','UNCERTAIN','FAILED','SKIPPED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  UNIQUE (intent_id,kind)
);
CREATE INDEX procurement_pending_events ON public.procurement_outbox(bot_id,created_at) WHERE finished_at IS NULL;

-- ---------------------------------------------------------------------------
-- Internal helpers (owner only)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_current_policy(account_key uuid) RETURNS public.procurement_policies
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.procurement_policies WHERE account_id=account_key ORDER BY revision DESC LIMIT 1;
$$;

-- R1-02: the review level and sale scope follow the registered supplier, not the provider policy.
-- FIXTURE/SANDBOX suppliers may only feed synthetic (test) realms; LIVE suppliers only nonsynthetic realms.
CREATE FUNCTION public.procurement_environment_block(offer_key uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN o.id IS NULL THEN 'OFFER_MISSING'
    WHEN pp.provider IS NULL OR NOT pp.enabled THEN 'PROVIDER_POLICY_DISABLED'
    WHEN (s.environment<>'LIVE') IS DISTINCT FROM pp.synthetic THEN 'ENVIRONMENT_REALM_MISMATCH'
  END
  FROM (SELECT offer_key AS id) k
  LEFT JOIN public.procurement_offers o ON o.id=k.id
  LEFT JOIN public.procurement_suppliers s ON s.id=o.supplier_id
  LEFT JOIN public.source_provider_policies pp ON (pp.provider,pp.realm)=(o.provider,o.realm);
$$;

CREATE FUNCTION public.procurement_guard_offer() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.procurement_suppliers s
      JOIN public.source_provider_policies pp ON (pp.provider,pp.realm)=(NEW.provider,NEW.realm)
      WHERE s.id=NEW.supplier_id AND (s.environment<>'LIVE') IS DISTINCT FROM pp.synthetic) THEN
    RAISE EXCEPTION 'Supplier environment does not match the provider realm' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_offer_environment BEFORE INSERT OR UPDATE ON public.procurement_offers
FOR EACH ROW EXECUTE FUNCTION public.procurement_guard_offer();

-- NULL when the policy authorizes the offer now.
CREATE FUNCTION public.procurement_policy_block(p public.procurement_policies, offer_key uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN p.id IS NULL THEN 'POLICY_MISSING'
    WHEN p.revoked_at IS NOT NULL THEN 'POLICY_REVOKED'
    WHEN clock_timestamp()<p.valid_from OR clock_timestamp()>=p.valid_until THEN 'POLICY_EXPIRED'
    WHEN NOT (offer_key=ANY(p.offer_ids)) THEN 'OFFER_NOT_AUTHORIZED'
    WHEN public.procurement_environment_block(offer_key) IS NOT NULL THEN public.procurement_environment_block(offer_key)
    WHEN NOT EXISTS (SELECT 1 FROM public.procurement_accounts a
      JOIN public.procurement_suppliers s ON s.id=a.supplier_id
      JOIN public.procurement_wallets w ON w.id=a.wallet_id
      JOIN public.procurement_offers o ON o.supplier_id=s.id AND o.id=offer_key
      WHERE a.id=p.account_id AND s.environment=p.environment
        AND w.currency=p.currency AND o.currency=p.currency AND o.minor_scale=w.minor_scale) THEN 'SCOPE_MISMATCH'
    END;
$$;

CREATE FUNCTION public.procurement_sold(allowance_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=allowance_key AND o.claim_state='ALLOCATED');
$$;

-- Wallet usage across every account, Admin batch and Buyer intent sharing the real wallet.
CREATE FUNCTION public.procurement_wallet_usage(wallet_key uuid, tz text, buyer bigint, exclude_job uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH jobs AS (
    SELECT j.id,j.quantity,i.buyer_id,h.state,coalesce(j.dispatch_prepared_at,clock_timestamp()) AS spent_at,
      CASE WHEN h.state='HELD' THEN greatest(h.amount_minor,coalesce(h.actual_minor,0)) ELSE coalesce(h.actual_minor,0) END AS base,
      (SELECT count(*) FROM public.procurement_job_items it WHERE it.job_id=j.id AND it.state='PENDING') AS pending,
      (SELECT count(*) FROM public.procurement_job_items it WHERE it.job_id=j.id AND it.state='READY'
        AND NOT public.procurement_sold(it.allowance_id)) AS unsold_ready,
      (SELECT count(*) FROM public.procurement_job_items it WHERE it.job_id=j.id AND it.state='READY'
        AND public.procurement_sold(it.allowance_id)) AS sold
    FROM public.procurement_jobs j JOIN public.procurement_holds h ON h.job_id=j.id
    JOIN public.procurement_intents i ON i.id=j.intent_id
    WHERE h.wallet_id=wallet_key AND h.state<>'RELEASED' AND j.id IS DISTINCT FROM exclude_job
  ), costed AS (
    SELECT *,greatest(base-(base/quantity)*sold,0) AS exposure FROM jobs
  )
  SELECT jsonb_build_object(
    'exposure',coalesce(sum(exposure),0),
    'buyerExposure',coalesce(sum(exposure) FILTER (WHERE buyer IS NOT NULL AND buyer_id=buyer),0),
    -- R1-04: spend counts in the period of its dispatch; an undispatched hold counts in the current period.
    'periodTotal',coalesce(sum(base) FILTER (WHERE (spent_at AT TIME ZONE tz)::date=(clock_timestamp() AT TIME ZONE tz)::date),0),
    'unsoldUnits',coalesce(sum(unsold_ready+CASE WHEN state='HELD' THEN pending ELSE 0 END),0))
  FROM costed;
$$;

-- Caps for a new hold. NULL when allowed. Caller holds the wallet row lock.
CREATE FUNCTION public.procurement_cap_block(p public.procurement_policies, wallet_key uuid, quantity integer,
  amount bigint, buyer bigint, exclude_job uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE usage jsonb;
BEGIN
  IF amount>p.max_per_purchase_minor THEN RETURN 'PER_PURCHASE_CAP'; END IF;
  IF quantity>p.max_batch_quantity THEN RETURN 'BATCH_QUANTITY_CAP'; END IF;
  usage := public.procurement_wallet_usage(wallet_key,p.period_timezone,buyer,exclude_job);
  IF (usage->>'periodTotal')::bigint+amount>p.max_period_total_minor THEN RETURN 'PERIOD_CAP'; END IF;
  IF (usage->>'exposure')::bigint+amount>p.max_exposure_minor THEN RETURN 'EXPOSURE_CAP'; END IF;
  IF buyer IS NOT NULL AND (usage->>'buyerExposure')::bigint+amount>p.max_buyer_exposure_minor THEN RETURN 'BUYER_EXPOSURE_CAP'; END IF;
  IF (usage->>'unsoldUnits')::bigint+quantity>p.max_unsold_units THEN RETURN 'UNSOLD_UNITS_CAP'; END IF;
  RETURN NULL;
END $$;

-- Spendable balance on the canonical wallet from the latest snapshot (R1-04). Every hold that still commits
-- funds on the wallet (any account, any state, dispatched or not) is subtracted unless the supplier lists its
-- debit as already reflected. Only the job being dispatched is excluded.
CREATE FUNCTION public.procurement_spendable(wallet_key uuid, max_age integer, exclude_job uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.available_minor-coalesce((SELECT sum(CASE WHEN h.state='HELD' THEN greatest(h.amount_minor,coalesce(h.actual_minor,0))
      ELSE coalesce(h.actual_minor,h.amount_minor) END)
    FROM public.procurement_holds h JOIN public.procurement_jobs j ON j.id=h.job_id
    WHERE h.wallet_id=wallet_key AND h.state<>'RELEASED' AND j.id IS DISTINCT FROM exclude_job
      AND NOT (j.reference=ANY(b.reflected_references))),0)
  FROM public.procurement_balances b
  WHERE b.wallet_id=wallet_key AND b.observed_at>clock_timestamp()-make_interval(secs=>max_age)
  ORDER BY b.observed_at DESC,b.recorded_at DESC LIMIT 1;
$$;

CREATE FUNCTION public.procurement_new_reference() RETURNS text
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT 'tns-'||replace(gen_random_uuid()::text,'-','');
$$;

-- Short transaction: intent, job, items and wallet hold together.
CREATE FUNCTION public.procurement_open(i public.procurement_intents, p public.procurement_policies) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  wallet_key uuid;
  block text;
  job public.procurement_jobs;
  controls public.procurement_controls;
  spendable bigint;
BEGIN
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton FOR SHARE;
  IF controls.stop_new_purchases OR controls.emergency_connection_stop THEN
    RETURN jsonb_build_object('state','UNAVAILABLE','reason','PURCHASES_STOPPED');
  END IF;
  block := public.procurement_policy_block(p,i.offer_id);
  IF block IS NOT NULL THEN RETURN jsonb_build_object('state','UNAVAILABLE','reason',block); END IF;
  SELECT w.id INTO STRICT wallet_key FROM public.procurement_accounts a JOIN public.procurement_wallets w ON w.id=a.wallet_id
    WHERE a.id=i.account_id FOR UPDATE OF w;
  block := public.procurement_cap_block(p,wallet_key,i.quantity,i.max_total_minor,i.buyer_id,NULL);
  IF block IS NOT NULL THEN RETURN jsonb_build_object('state','UNAVAILABLE','reason',block); END IF;
  spendable := public.procurement_spendable(wallet_key,p.balance_max_age_seconds,NULL);
  IF spendable IS NOT NULL AND spendable<i.max_total_minor THEN
    RETURN jsonb_build_object('state','UNAVAILABLE','reason','INSUFFICIENT_BALANCE');
  END IF;
  INSERT INTO public.procurement_intents SELECT i.*;
  INSERT INTO public.procurement_jobs(intent_id,account_id,wallet_id,offer_id,policy_id,reference,quantity,
    max_total_minor,currency,state,deadline_at)
  VALUES(i.id,i.account_id,wallet_key,i.offer_id,p.id,public.procurement_new_reference(),i.quantity,
    i.max_total_minor,i.currency,'REQUESTED',i.expires_at) RETURNING * INTO job;
  INSERT INTO public.procurement_job_items(job_id,ordinal) SELECT job.id,n FROM generate_series(1,i.quantity) n;
  INSERT INTO public.procurement_holds(job_id,wallet_id,amount_minor,state) VALUES(job.id,wallet_key,i.max_total_minor,'HELD');
  UPDATE public.procurement_jobs SET state='BUDGET_HELD',updated_at=clock_timestamp() WHERE id=job.id;
  -- QA-05: 'state' is the outcome of the request (PREPARING = accepted, UNAVAILABLE = refused with 'reason');
  -- 'jobState' is always the job's own state. A replay returns the same request outcome and the current jobState.
  RETURN jsonb_build_object('state','PREPARING','jobState','BUDGET_HELD','intentId',i.id,'jobId',job.id,'reference',job.reference);
END $$;

-- ---------------------------------------------------------------------------
-- Controlled multi-Buyer rollout. The immutable single-checkout pilot and its slot stay unchanged.
-- ---------------------------------------------------------------------------
CREATE TABLE public.telegram_live_rollouts (
  bot_id bigint NOT NULL CHECK (bot_id>0),
  revision integer NOT NULL CHECK (revision>0),
  plan_version_ids uuid[] NOT NULL CHECK (cardinality(plan_version_ids) BETWEEN 1 AND 32
    AND array_position(plan_version_ids,NULL) IS NULL),
  max_stars bigint NOT NULL CHECK (max_stars BETWEEN 1 AND 999999999999),
  max_open_checkouts integer NOT NULL CHECK (max_open_checkouts BETWEEN 1 AND 100),
  max_buyer_open_checkouts integer NOT NULL CHECK (max_buyer_open_checkouts BETWEEN 1 AND 5),
  max_total_checkouts integer NOT NULL CHECK (max_total_checkouts BETWEEN 1 AND 100000),
  enabled boolean NOT NULL,
  provisioned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (bot_id,revision)
);
CREATE TRIGGER telegram_rollout_immutable BEFORE UPDATE OR DELETE ON public.telegram_live_rollouts
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

ALTER TABLE public.telegram_checkouts ADD COLUMN rollout boolean NOT NULL DEFAULT false;
ALTER TABLE public.telegram_checkouts ADD COLUMN evidence_horizon boolean NOT NULL DEFAULT false;
-- The pilot slot keeps its exact semantics: one non-rollout live checkout ever.
DROP INDEX public.telegram_one_live_checkout;
CREATE UNIQUE INDEX telegram_one_live_checkout ON public.telegram_checkouts ((true))
  WHERE terms_version='live-v1' AND NOT rollout;

CREATE FUNCTION public.telegram_current_rollout(bot bigint) RETURNS public.telegram_live_rollouts
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT r.* FROM public.telegram_live_rollouts r
  WHERE r.bot_id=bot AND public.telegram_live_database()
    AND EXISTS (SELECT 1 FROM public.telegram_live_pilot p WHERE p.bot_id=bot)
  ORDER BY r.revision DESC LIMIT 1;
$$;

-- Open Buyer preparations hold a rollout slot from the moment they are created (R1-10).
CREATE FUNCTION public.telegram_rollout_block(bot bigint,buyer bigint,version_key uuid,amount bigint,gateway_url text,own_intent uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.telegram_live_rollouts;
BEGIN
  r := public.telegram_current_rollout(bot);
  IF r.bot_id IS NULL OR NOT r.enabled THEN RETURN 'ROLLOUT_DISABLED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.telegram_live_pilot WHERE bot_id=bot AND gateway_base_url=gateway_url)
    THEN RETURN 'GATEWAY_MISMATCH'; END IF;
  IF NOT (version_key=ANY(r.plan_version_ids)) OR amount>r.max_stars THEN RETURN 'OUTSIDE_ROLLOUT'; END IF;
  IF (SELECT count(*) FROM public.telegram_checkouts t WHERE t.bot_id=bot AND t.rollout)
    +(SELECT count(*) FROM public.procurement_intents i WHERE i.bot_id=bot AND i.rollout AND i.state='OPEN'
      AND i.id IS DISTINCT FROM own_intent)>=r.max_total_checkouts
    THEN RETURN 'ROLLOUT_TOTAL_CAP'; END IF;
  IF (SELECT count(*) FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
      WHERE t.bot_id=bot AND t.rollout AND o.status='PENDING_PAYMENT')
    +(SELECT count(*) FROM public.procurement_intents i WHERE i.bot_id=bot AND i.rollout AND i.state='OPEN'
      AND i.id IS DISTINCT FROM own_intent)>=r.max_open_checkouts
    THEN RETURN 'ROLLOUT_OPEN_CAP'; END IF;
  IF (SELECT count(*) FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
      WHERE t.bot_id=bot AND t.buyer_id=buyer AND t.rollout AND o.status='PENDING_PAYMENT')
    +(SELECT count(*) FROM public.procurement_intents i WHERE i.bot_id=bot AND i.buyer_id=buyer AND i.rollout AND i.state='OPEN'
      AND i.id IS DISTINCT FROM own_intent)>=r.max_buyer_open_checkouts
    THEN RETURN 'ROLLOUT_BUYER_CAP'; END IF;
  RETURN NULL;
END $$;

-- 'PILOT', 'ROLLOUT' or NULL. The pilot path keeps its original exact match and single slot.
CREATE FUNCTION public.telegram_live_path(bot bigint,buyer bigint,version_key uuid,amount bigint,gateway_url text,
  rollout_enabled boolean,own_intent uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.telegram_live_pilot WHERE (bot_id,buyer_id,plan_version_id,gateway_base_url)=
      (bot,buyer,version_key,gateway_url) AND amount<=max_stars)
      AND NOT EXISTS (SELECT 1 FROM public.telegram_checkouts WHERE terms_version='live-v1' AND NOT rollout) THEN 'PILOT'
    WHEN rollout_enabled AND public.telegram_rollout_block(bot,buyer,version_key,amount,gateway_url,own_intent) IS NULL THEN 'ROLLOUT'
  END;
$$;

-- ---------------------------------------------------------------------------
-- B03 (R5, Owner choice A): periodic Source re-verification. The procurement worker asks the supplier connector
-- whether a resource is still valid shortly before its evidence ends and, on success, appends renewal evidence for
-- the same approved profile. Renewals never replace, extend or delete the reviewed evidence rows (which stay
-- immutable); they are separate, append-only rows, each capped by the realm's maximum evidence age. LIVE/prod
-- Sources are never renewed (no reviewed real connector exists). Nothing here refunds or revokes a customer.
-- ---------------------------------------------------------------------------
-- Immutable settings revisions; the newest applies. The seeded default is disabled, so without an explicit
-- Owner revision every rule behaves exactly as in R4.
CREATE TABLE public.source_recheck_settings (
  revision integer PRIMARY KEY CHECK (revision>0),
  enabled boolean NOT NULL,
  -- A Source is due (and stops counting as renewal-covered for new sales) when its effective evidence ends within
  -- hold + greatest(lead_seconds, lead_percent% of the realm's maximum evidence age).
  lead_seconds integer NOT NULL CHECK (lead_seconds BETWEEN 60 AND 31536000),
  lead_percent smallint NOT NULL CHECK (lead_percent BETWEEN 1 AND 90),
  -- Pause after a renewal, and after a failed or unknown check, before the Source may be checked again.
  min_interval_seconds integer NOT NULL CHECK (min_interval_seconds BETWEEN 0 AND 604800),
  retry_seconds integer NOT NULL CHECK (retry_seconds BETWEEN 0 AND 604800),
  -- R7 (R6-01): the shortest pause after any recorded outcome or released lease. Always positive, so the same
  -- Source is never due again at the instant it was checked.
  min_pause_seconds integer NOT NULL DEFAULT 60 CHECK (min_pause_seconds BETWEEN 1 AND 86400),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.source_recheck_settings(revision,enabled,lead_seconds,lead_percent,min_interval_seconds,retry_seconds)
  VALUES(1,false,86400,50,3600,900);
CREATE TRIGGER source_recheck_settings_immutable BEFORE UPDATE OR DELETE ON public.source_recheck_settings
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Sources under re-verification. EXTERNAL_PURCHASED Sources are enrolled by the import (reference = supplier item);
-- MANUAL Sources only by the Owner registry CLI. Only the lease columns ever change.
CREATE TABLE public.source_recheck_targets (
  source_id uuid PRIMARY KEY REFERENCES public.sources,
  supplier_id uuid NOT NULL REFERENCES public.procurement_suppliers,
  external_ref text COLLATE "C" NOT NULL CHECK (external_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  origin text NOT NULL CHECK (origin IN ('PROCUREMENT_IMPORT','OWNER_REGISTRY')),
  enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_check_at timestamptz,
  lease_owner text CHECK (length(lease_owner) BETWEEN 1 AND 160),
  lease_expires_at timestamptz,
  fencing bigint NOT NULL DEFAULT 0 CHECK (fencing>=0),
  UNIQUE (supplier_id,external_ref)
);
CREATE FUNCTION public.source_recheck_guard_target() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-ARRAY['next_check_at','lease_owner','lease_expires_at','fencing'])
    =(to_jsonb(OLD)-ARRAY['next_check_at','lease_owner','lease_expires_at','fencing']) AND NEW.fencing>=OLD.fencing THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Immutable recheck enrollment' USING ERRCODE='23514';
END $$;
CREATE TRIGGER source_recheck_target_guard BEFORE UPDATE OR DELETE ON public.source_recheck_targets
FOR EACH ROW EXECUTE FUNCTION public.source_recheck_guard_target();

-- One row per lease (claim). A worker killed mid-check leaves an attempt without a result; the next claim gets a
-- new fencing and a new attempt.
CREATE TABLE public.source_recheck_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES public.source_recheck_targets,
  profile_id uuid NOT NULL REFERENCES public.source_capability_profiles,
  fencing bigint NOT NULL CHECK (fencing>0),
  worker text NOT NULL CHECK (length(worker) BETWEEN 1 AND 160),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_id,fencing)
);
CREATE TRIGGER source_recheck_attempt_immutable BEFORE UPDATE OR DELETE ON public.source_recheck_attempts
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Exactly one result per attempt (idempotent record). Visible to Admin as the recheck observation.
CREATE TABLE public.source_recheck_results (
  attempt_id uuid PRIMARY KEY REFERENCES public.source_recheck_attempts,
  outcome text NOT NULL CHECK (outcome IN ('RENEWED','FAILED','UNKNOWN')),
  reason text CHECK (reason ~ '^[A-Z0-9_]{1,80}$'),
  observed_at timestamptz,
  renewed_until timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((outcome='RENEWED')=(renewed_until IS NOT NULL))
);
CREATE INDEX source_recheck_latest_result ON public.source_recheck_results(recorded_at DESC);
CREATE TRIGGER source_recheck_result_immutable BEFORE UPDATE OR DELETE ON public.source_recheck_results
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Append-only renewal evidence for an approved profile: same kind and method as a reviewed evidence row, written
-- only by procurement_recheck_record. The check itself is the verification time (submitted = reviewed = recorded).
CREATE TABLE public.source_evidence_renewals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.source_recheck_results,
  profile_id uuid NOT NULL REFERENCES public.source_capability_profiles,
  kind text NOT NULL,
  method text NOT NULL CHECK (method='SYNTHETIC_FIXTURE'),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (isfinite(observed_at) AND isfinite(valid_until) AND observed_at<=recorded_at AND recorded_at<valid_until),
  UNIQUE (attempt_id,kind)
);
CREATE INDEX source_evidence_renewal_profile ON public.source_evidence_renewals(profile_id,kind,valid_until DESC);
CREATE TRIGGER source_evidence_renewal_immutable BEFORE UPDATE OR DELETE ON public.source_evidence_renewals
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- R6 (R5-02): each horizon checkout records how it was sold. renewal_covered is written once, at reservation, and
-- only when the sale passed the evidence horizon solely through renewal coverage (healthy re-verification);
-- renewal_attempt_id names the latest successful recheck at that moment (NULL before the first one). Execution
-- exempts only that checkout from the sale horizon; every other allocation keeps the R4 rule. No runtime role
-- has table access; only telegram_reserve_core writes these columns.
ALTER TABLE public.telegram_checkouts ADD COLUMN renewal_covered boolean NOT NULL DEFAULT false,
  ADD COLUMN renewal_attempt_id uuid REFERENCES public.source_recheck_results,
  ADD CONSTRAINT telegram_checkout_renewal_sale CHECK ((evidence_horizon OR NOT renewal_covered)
    AND (renewal_covered OR renewal_attempt_id IS NULL));

CREATE FUNCTION public.source_recheck_current_settings() RETURNS public.source_recheck_settings
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.source_recheck_settings ORDER BY revision DESC LIMIT 1;
$$;

-- R6 (R5-03): the re-verification window must fit inside the realm's maximum evidence age:
--   checkout hold + threshold + retry_seconds < max_evidence_age_seconds
-- (so lead_seconds and lead_percent% of the age are both below it). Otherwise a renewal could never cover a new
-- sale and every Source would be due at once. An enabled revision that breaks it for an enrolled Source is refused
-- by source_recheck_configure; at run time such a Source is neither renewal-covered for sales nor claimed.
CREATE FUNCTION public.source_recheck_window(max_age integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(max_age IS NOT NULL AND s.lead_seconds<max_age
    AND (SELECT c.hold_seconds FROM public.checkout_policies c ORDER BY c.revision DESC LIMIT 1)::bigint
      +greatest(s.lead_seconds,(max_age::bigint*s.lead_percent/100)::integer)+s.retry_seconds<max_age,false)
  FROM public.source_recheck_current_settings() s;
$$;

-- R6 (R5-01): the latest recheck of the Source failed (INVALID) or was inconclusive (UNKNOWN). Such a Source is
-- excluded from every horizon sale path until a later recheck succeeds, whatever the settings say.
CREATE FUNCTION public.source_recheck_blocked(source_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT r.outcome IN ('FAILED','UNKNOWN') FROM public.source_recheck_results r
    JOIN public.source_recheck_attempts a ON a.id=r.attempt_id WHERE a.source_id=source_key
    ORDER BY r.recorded_at DESC,a.fencing DESC LIMIT 1),false);
$$;

-- Seconds before the end of the effective evidence at which a renewal-managed Source is due.
CREATE FUNCTION public.source_recheck_threshold(max_age integer) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT greatest(s.lead_seconds,(max_age::bigint*s.lead_percent/100)::integer) FROM public.source_recheck_current_settings() s;
$$;

-- Per kind, the longest-lasting evidence that is current at `checked`: the reviewed row (as the accepted
-- evaluator checks it) or a renewal of the same kind and method. Without renewals this is the reviewed evidence.
CREATE FUNCTION public.source_effective_evidence(profile_key uuid, checked timestamptz)
RETURNS TABLE(kind text, valid_until timestamptz, observed_at timestamptz, renewed boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH ctx AS (
    SELECT cp.id,p.max_evidence_age_seconds AS max_age,
      CASE WHEN p.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END AS method,
      (SELECT v.verified_at FROM public.source_profile_reviews v WHERE v.profile_id=cp.id AND v.verdict='APPROVED') AS reviewed,
      EXISTS (SELECT 1 FROM public.source_profile_reviews v WHERE v.profile_id=cp.id AND v.verdict='REJECTED') AS rejected
    FROM public.source_capability_profiles cp
    JOIN public.source_identity_bindings b ON b.source_id=cp.source_id
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm)
    WHERE cp.id=profile_key),
  candidates AS (
    SELECT e.kind,e.valid_until,e.observed_at,false AS renewed FROM public.source_profile_evidence e JOIN ctx ON e.profile_id=ctx.id
      WHERE e.method=ctx.method
        AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,ctx.reviewed,checked,ctx.max_age)
    UNION ALL
    SELECT r.kind,r.valid_until,r.observed_at,true FROM public.source_evidence_renewals r JOIN ctx ON r.profile_id=ctx.id
      WHERE r.method=ctx.method AND NOT ctx.rejected AND ctx.reviewed IS NOT NULL
        AND EXISTS (SELECT 1 FROM public.source_profile_evidence o WHERE (o.profile_id,o.kind,o.method)=(r.profile_id,r.kind,r.method))
        AND public.source_evidence_current(r.observed_at,r.recorded_at,r.valid_until,r.recorded_at,checked,ctx.max_age))
  SELECT DISTINCT ON (c.kind) c.kind,c.valid_until,c.observed_at,c.renewed FROM candidates c ORDER BY c.kind,c.valid_until DESC;
$$;

-- A Source may be sold on the renewal-covered horizon only while re-verification is enabled, the Source is enrolled
-- with a non-LIVE supplier in a synthetic realm, the recheck window fits its maximum evidence age, and its latest
-- recheck result (if any) is a renewal. A failed or unknown result additionally excludes the Source from every
-- horizon sale (source_recheck_blocked) until a later recheck succeeds.
CREATE FUNCTION public.source_recheck_healthy(source_key uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT s.enabled FROM public.source_recheck_current_settings() s),false)
    AND EXISTS (SELECT 1 FROM public.source_recheck_targets t
      JOIN public.procurement_suppliers sp ON sp.id=t.supplier_id AND sp.environment IN ('FIXTURE','SANDBOX')
      JOIN public.source_identity_bindings b ON b.source_id=t.source_id
      JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm) AND p.synthetic AND p.enabled
      WHERE t.source_id=source_key AND public.source_recheck_window(p.max_evidence_age_seconds))
    AND NOT public.source_recheck_blocked(source_key);
$$;

-- R1-03 evidence horizon. The accepted evaluator stays byte-for-byte as commerce_compatibility_base; this
-- wrapper adds one fail-closed rule for checkouts sold under the horizon (procurement continuation and
-- rollout) and for any transaction that requests it: every mandatory evidence kind must remain valid
-- beyond paymentDeadline + term + margin. It therefore covers quote, reserve, pre-checkout and fulfillment
-- of those checkouts. The Task 3.6 pilot and test-realm paths keep their accepted rule.
-- B03 (R6):
--   * Sale paths under the horizon: a Source whose latest recheck is FAILED or UNKNOWN is excluded outright
--     (SOURCE_RECHECK_FAILED), whatever its remaining evidence (R5-01). Renewal evidence counts only while the
--     Source is healthy (source_recheck_healthy). When the strict horizon is not met, a healthy Source may still be
--     sold if its evidence covers min(horizon, deadline + threshold); for a pre-checkout or fulfillment this
--     applies only to a checkout that was itself sold that way (telegram_checkouts.renewal_covered).
--   * Execution (shoptns.evidence_renewals = the allocation's order id): renewal evidence counts; the sale horizon
--     is lifted only for that order's own renewal-covered checkout (R5-02). Any other checkout keeps the R4 rule.
--   * With no renewal rows, no recheck result and no renewal-covered checkout, the result is the R4 result.
ALTER FUNCTION public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer)
  RENAME TO commerce_compatibility_base;
CREATE FUNCTION public.commerce_compatibility_at(source_key uuid, version_key uuid, approved_endpoints text[],
  checked timestamptz, hold_seconds integer, original_deadline timestamptz DEFAULT NULL, minimum_margin integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  result jsonb;
  required_until timestamptz;
  covered_until timestamptz;
  profile_key uuid;
  policy public.source_provider_policies%ROWTYPE;
  reviewed timestamptz;
  kinds text[];
  requested boolean;
  matched boolean := false;
  matched_covered boolean := false;
  horizon boolean;
  context text;
  execution boolean;
  execution_order uuid;
  healthy boolean := false;
  renewals boolean;
  stale text[] := ARRAY['CAPABILITY_EVIDENCE_MISSING_OR_STALE','IDENTITY_EVIDENCE_MISSING_OR_STALE',
    'COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE','VALIDITY_EVIDENCE_MISSING_OR_STALE'];
  fresh text[];
  capability text[];
  operation text[];
  inventory text[];
  protocol text;
  candidate boolean;
  sufficient timestamptz;
BEGIN
  result := public.commerce_compatibility_base(source_key,version_key,approved_endpoints,checked,hold_seconds,
    original_deadline,minimum_margin);
  -- R2-04: besides an explicit request, the rule applies only to the evaluation of one specific horizon
  -- checkout: its pre-checkout (deadline = its payment deadline) or its fulfillment (deadline = its verified
  -- payment time). A Source that once carried a horizon checkout is evaluated normally afterwards.
  requested := coalesce(current_setting('shoptns.evidence_horizon',true),'')='on';
  IF original_deadline IS NOT NULL THEN
    SELECT count(*)>0,coalesce(bool_or(t.renewal_covered),false) INTO matched,matched_covered
      FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
      WHERE t.evidence_horizon AND o.source_id=source_key AND o.plan_version_id=version_key
        AND (o.payment_deadline=original_deadline OR EXISTS (SELECT 1 FROM public.commerce_payment_facts f
          WHERE f.order_id=o.id AND f.succeeded_at=original_deadline));
  END IF;
  horizon := requested OR matched;
  context := coalesce(current_setting('shoptns.evidence_renewals',true),'');
  execution := context<>'';
  IF NOT horizon AND NOT execution THEN
    RETURN result;
  END IF;
  IF context ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN execution_order := context::uuid; END IF;
  profile_key := (result->>'profileId')::uuid;
  SELECT p.* INTO policy FROM public.source_identity_bindings b
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm) WHERE b.source_id=source_key;
  SELECT verified_at INTO reviewed FROM public.source_profile_reviews WHERE profile_id=profile_key AND verdict='APPROVED';
  protocol := (SELECT CASE v.model_access_policy WHEN 'INHERIT_SOURCE' THEN 'RESPONSES_PROTOCOL' ELSE 'MODEL_MAPPINGS' END
    FROM public.plan_versions v WHERE v.id=version_key);
  IF NOT execution THEN healthy := public.source_recheck_healthy(source_key); END IF;
  -- Renewal evidence counts in execution and, on sale paths, only for a healthy renewal-managed Source.
  renewals := execution OR healthy;
  -- B03 overlay: only reasons about stale evidence are re-evaluated, and only when renewal rows exist.
  IF renewals AND profile_key IS NOT NULL AND reviewed IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.source_evidence_renewals r WHERE r.profile_id=profile_key)
    AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews v WHERE v.profile_id=profile_key AND v.verdict='REJECTED')
    AND ((result->'capabilityReasons') ?| stale OR (result->'operationalReasons') ?| stale) THEN
    SELECT coalesce(array_agg(x.kind),'{}') INTO fresh FROM public.source_effective_evidence(profile_key,checked) x;
    capability := ARRAY(SELECT r FROM jsonb_array_elements_text(result->'capabilityReasons') WITH ORDINALITY AS a(r,n)
      WHERE r<>ALL(stale) ORDER BY n);
    operation := ARRAY(SELECT r FROM jsonb_array_elements_text(result->'operationalReasons') WITH ORDINALITY AS a(r,n)
      WHERE r<>ALL(stale) ORDER BY n);
    IF NOT (fresh @> ARRAY['PRODUCT_TIER','AGENT_CAPABILITY','ALLOWANCE_RESET',protocol])
      THEN capability := array_append(capability,'CAPABILITY_EVIDENCE_MISSING_OR_STALE'); END IF;
    IF NOT (fresh @> ARRAY['IDENTITY','INDEPENDENCE']) OR reviewed IS NULL
      THEN operation := array_append(operation,'IDENTITY_EVIDENCE_MISSING_OR_STALE'); END IF;
    IF NOT ('COMMERCIAL_AUTHORIZATION'=ANY(fresh))
      THEN operation := array_append(operation,'COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE'); END IF;
    IF NOT ('SOURCE_VALIDITY'=ANY(fresh))
      THEN operation := array_append(operation,'VALIDITY_EVIDENCE_MISSING_OR_STALE'); END IF;
    inventory := ARRAY(SELECT r FROM jsonb_array_elements_text(result->'inventoryReasons') r WHERE r<>'SYNTHETIC_ONLY');
    candidate := cardinality(capability||operation||inventory)=0 AND coalesce((result->>'newSaleCatalogEligible')::boolean,false);
    IF 'VALIDITY_EVIDENCE_MISSING_OR_STALE'<>ALL(operation) AND 'VALIDITY_UNKNOWN'<>ALL(operation) THEN
      SELECT least(s.expires_at,cp.valid_until) INTO sufficient FROM public.sources s
        JOIN public.source_capability_profiles cp ON cp.id=profile_key WHERE s.id=source_key;
    END IF;
    result := result||jsonb_build_object('capabilityReasons',to_jsonb(capability),'operationalReasons',to_jsonb(operation),
      'capabilityCompatible',cardinality(capability)=0,'operationallyEligible',cardinality(operation)=0,
      'preliminaryCandidate',candidate,
      'preliminaryPublicInventoryEligible',candidate AND NOT coalesce((result->>'syntheticOnly')::boolean,false)
        AND policy.synthetic IS FALSE,
      'verifiedValidUntil',sufficient,
      'validityOrder',CASE WHEN sufficient IS NOT NULL THEN (extract(epoch FROM sufficient)*1000000)::numeric(30,0)::text END,
      'evidenceRenewed',true);
  END IF;
  IF NOT horizon THEN
    RETURN result;
  END IF;
  IF execution THEN
    -- R5-02: only the allocation's own checkout, sold under renewal coverage, is served on its effective evidence
    -- (execution evidence_until) instead of the sale horizon. Enrollment alone changes nothing.
    IF execution_order IS NOT NULL AND EXISTS (SELECT 1 FROM public.telegram_checkouts t
        JOIN public.commerce_orders o ON o.id=t.order_id
        WHERE t.order_id=execution_order AND t.evidence_horizon AND t.renewal_covered
          AND o.source_id=source_key AND o.plan_version_id=version_key) THEN
      RETURN result||jsonb_build_object('evidenceHorizonApplied',false,'renewalSale',true);
    END IF;
  ELSIF public.source_recheck_blocked(source_key) THEN
    -- R5-01: the supplier reported the resource invalid, or the check was inconclusive: no horizon sale at all.
    RETURN result||jsonb_build_object('preliminaryCandidate',false,'preliminaryPublicInventoryEligible',false,
      'operationallyEligible',false,
      'operationalReasons',coalesce(result->'operationalReasons','[]'::jsonb)||'["SOURCE_RECHECK_FAILED"]'::jsonb,
      'evidenceHorizonApplied',true);
  END IF;
  kinds := ARRAY['IDENTITY','INDEPENDENCE','PRODUCT_TIER','AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY',
    'COMMERCIAL_AUTHORIZATION',protocol];
  -- Per mandatory kind the longest current evidence; covered_until is the earliest of them (NULL if any is missing).
  IF renewals THEN
    SELECT CASE WHEN count(e.valid_until)=cardinality(kinds) THEN min(e.valid_until) END INTO covered_until
      FROM unnest(kinds) k(kind) LEFT JOIN public.source_effective_evidence(profile_key,checked) e ON e.kind=k.kind;
  ELSE
    SELECT CASE WHEN count(x.best)=cardinality(kinds) THEN min(x.best) END INTO covered_until FROM (
      SELECT (SELECT max(e.valid_until) FROM public.source_profile_evidence e WHERE e.profile_id=profile_key AND e.kind=k.kind
        AND e.method=(CASE WHEN policy.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
        AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,reviewed,checked,policy.max_evidence_age_seconds)) AS best
      FROM unnest(kinds) k(kind)) x;
  END IF;
  required_until := (result->>'requiredValidUntil')::timestamptz;
  -- Renewal coverage: a new sale, or the pre-checkout/fulfillment of a checkout sold under renewal coverage.
  IF healthy AND (matched_covered OR NOT matched) AND required_until IS NOT NULL AND covered_until IS NOT NULL
    AND covered_until<=required_until AND policy.provider IS NOT NULL THEN
    required_until := least(required_until,coalesce(original_deadline,checked+make_interval(secs=>hold_seconds))
      +make_interval(secs=>public.source_recheck_threshold(policy.max_evidence_age_seconds)));
    IF covered_until>required_until THEN result := result||jsonb_build_object('renewalCovered',true); END IF;
  END IF;
  IF required_until IS NULL OR profile_key IS NULL OR policy.provider IS NULL OR covered_until IS NULL
    OR covered_until<=required_until THEN
    result := result||jsonb_build_object('preliminaryCandidate',false,'preliminaryPublicInventoryEligible',false,
      'operationallyEligible',false,'evidenceHorizon',required_until,
      'operationalReasons',coalesce(result->'operationalReasons','[]'::jsonb)||'["EVIDENCE_HORIZON_INSUFFICIENT"]'::jsonb);
  END IF;
  RETURN result||jsonb_build_object('evidenceHorizonApplied',true);
END $$;
REVOKE ALL ON FUNCTION public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer) FROM PUBLIC;

-- B03 (R5/R6): the accepted execution candidate (036) with two changes only: renewal evidence is visible to its
-- compatibility evaluation (shoptns.evidence_renewals = this allocation's order id, restored afterwards, so the
-- wrapper can consult that checkout's own renewal-coverage record) and evidence_until takes, per kind, the later of
-- the reviewed evidence and its current renewals. With no renewal rows and no renewal-covered checkout the result
-- is the R4 result.
CREATE OR REPLACE FUNCTION public.subscription_execution_candidate_scoped(who uuid,key_identity uuid,allocation uuid,
  requested text,approved text[],scope text)
RETURNS TABLE(model_id uuid,mapped_model text,checked_at timestamptz,valid_until timestamptz)
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  f public.commerce_fulfillments%ROWTYPE;
  e public.entitlements%ROWTYPE;
  o public.commerce_orders%ROWTYPE;
  k public.api_keys%ROWTYPE;
  p public.commerce_payment_facts%ROWTYPE;
  src public.sources%ROWTYPE;
  verdict jsonb;
  evidence_until timestamptz;
  start_at timestamptz;
  inherit_source boolean;
  real_grant public.internal_real_grants%ROWTYPE;
  previous_renewals text;
BEGIN
  SELECT * INTO f FROM public.commerce_fulfillments WHERE id=allocation AND customer_id=who;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO STRICT k FROM public.api_keys WHERE id=key_identity AND client_id=who;
  PERFORM public.commerce_lock_catalog(f.plan_version_id);
  SELECT model_access_policy='INHERIT_SOURCE' INTO STRICT inherit_source FROM public.plan_versions WHERE id=f.plan_version_id;
  SELECT * INTO STRICT src FROM public.sources WHERE id=f.source_id FOR SHARE;
  PERFORM source_id FROM public.source_readiness WHERE source_id=f.source_id FOR SHARE;
  PERFORM pp.provider FROM public.source_provider_policies pp JOIN public.source_identity_bindings b
    ON (b.provider,b.realm)=(pp.provider,pp.realm) WHERE b.source_id=f.source_id FOR SHARE OF pp;
  PERFORM id FROM public.source_allowance_units WHERE id=f.allowance_id FOR SHARE;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=f.order_id FOR SHARE;
  SELECT * INTO p FROM public.commerce_payment_facts WHERE id=f.payment_id;
  SELECT * INTO STRICT e FROM public.entitlements WHERE id=f.entitlement_id FOR SHARE;
  PERFORM id FROM public.source_assignments WHERE id=f.assignment_id AND client_id=who
    AND source_id=f.source_id AND ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  checked_at:=clock_timestamp();
  IF (scope IN ('fixture','commercial','internal') AND o.synthetic=(scope='fixture')
    AND o.internal_grant=(scope='internal')) IS DISTINCT FROM true THEN RETURN; END IF;
  IF o.internal_grant THEN
    SELECT * INTO real_grant FROM public.internal_real_grants WHERE allocation_id=f.id;
    IF p.id IS NOT NULL OR k.policy_type<>'RESTRICTED' OR (real_grant.owner_authorization IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.source_identity_bindings b WHERE b.source_id=f.source_id AND b.realm=CASE WHEN real_grant.allocation_id IS NULL THEN 'operational_test' ELSE 'operational_real' END
    )) THEN RETURN; END IF;
    start_at:=f.fulfilled_at;
  ELSIF o.reason='COMPLIMENTARY_GRANT' THEN
    IF scope<>'commercial' OR f.payment_id IS NOT NULL THEN RETURN; END IF;
    start_at:=f.fulfilled_at;
  ELSE
    IF (p.id IS NOT NULL AND p.exception IS NULL AND
      (p.verification_method='SYNTHETIC_FIXTURE')=o.synthetic) IS DISTINCT FROM true THEN RETURN; END IF;
    start_at:=p.succeeded_at;
  END IF;
  IF NOT coalesce(k.active AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>checked_at)
    AND ((k.policy_type='UNIVERSAL' AND k.auto_switch)
      OR (k.policy_type IN ('UNIVERSAL','RESTRICTED') AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id))
    AND o.status='FULFILLED' AND o.claim_state='ALLOCATED'
    AND public.commerce_paid_interval_eligible(e.commercial_kind,e.status,e.activated_at,e.starts_at,e.expires_at,e.revoked_at,checked_at)
    AND f.fulfilled_at=e.activated_at AND e.starts_at=start_at
    AND CASE WHEN scope<>'commercial' AND real_grant.allocation_id IS NULL THEN src.base_url ~ '^http://127[.]0[.]0[.]1:[0-9]{1,5}/[A-Za-z0-9/_-]+$'
      ELSE src.base_url LIKE 'https://%' END
    AND EXISTS (SELECT 1 FROM public.products WHERE id=f.product_id AND status='ACTIVE')
    AND EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=f.source_id
      AND r.credential_revision_id=f.credential_revision_id AND
      (real_grant.owner_authorization IS NOT NULL OR r.current_profile_id=f.profile_id)),false)
  THEN RETURN; END IF;
  IF real_grant.allocation_id IS NOT NULL THEN
    IF (real_grant.source_id=f.source_id AND real_grant.credential_revision_id=f.credential_revision_id
      AND checked_at<real_grant.authorized_until
      AND CASE WHEN real_grant.owner_authorization IS NOT NULL THEN f.profile_id IS NULL AND f.allowance_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.internal_source_discoveries d WHERE d.allocation_id=f.id
          AND d.finished_at IS NULL AND d.deadline>checked_at)
        AND public.internal_owner_source(f.source_id,f.plan_version_id,f.credential_revision_id,real_grant.base_url,
          real_grant.model_id,real_grant.upstream_model,approved,e.expires_at,checked_at,real_grant.owner_authorization)
        ELSE public.internal_real_profile(f.source_id,f.plan_version_id,f.profile_id,f.credential_revision_id,
          real_grant.base_url,real_grant.model_id,real_grant.upstream_model,approved,e.expires_at,checked_at) END
      AND (SELECT count(*) FROM public.subscription_executions x WHERE x.allocation_id=f.id AND x.dispatch_id IS NOT NULL)<real_grant.post_limit
      AND NOT EXISTS (SELECT 1 FROM public.subscription_executions x JOIN public.api_requests r ON r.id=x.request_id
        WHERE x.allocation_id=f.id AND x.dispatch_id IS NOT NULL AND r.status='started' AND x.deadline>checked_at)
      ) IS DISTINCT FROM true THEN RETURN; END IF;
    IF inherit_source THEN
      IF real_grant.model_id IS NOT NULL OR real_grant.owner_authorization IS NULL
        OR (requested IS NOT NULL AND requested COLLATE "C"<>real_grant.upstream_model) THEN RETURN; END IF;
      mapped_model:=real_grant.upstream_model;
    ELSE
      SELECT m.id,real_grant.upstream_model INTO model_id,mapped_model FROM public.product_models m
        WHERE m.id=real_grant.model_id AND m.public_model_id=requested;
      IF NOT FOUND THEN RETURN; END IF;
    END IF;
    valid_until:=least(e.expires_at,k.expires_at,real_grant.authorized_until);
    RETURN NEXT;
    RETURN;
  END IF;
  -- B03 (R5/R6): current renewal evidence counts for service; the value names this allocation's order so that only
  -- its own renewal-covered checkout is exempt from the sale horizon. Restored right after this evaluation.
  previous_renewals:=current_setting('shoptns.evidence_renewals',true);
  PERFORM set_config('shoptns.evidence_renewals',f.order_id::text,true);
  verdict:=public.commerce_compatibility_at(f.source_id,f.plan_version_id,approved,checked_at,
    0,start_at,o.safety_margin_seconds);
  PERFORM set_config('shoptns.evidence_renewals',coalesce(previous_renewals,''),true);
  IF NOT coalesce((verdict->>'capabilityCompatible')::boolean AND (verdict->>'operationallyEligible')::boolean
      AND (verdict->>'syntheticOnly')::boolean=(scope<>'commercial')
      AND verdict->'inventoryReasons' <@ (CASE WHEN scope='commercial' THEN '["HISTORICAL_OWNER"]'
        ELSE '["HISTORICAL_OWNER","SYNTHETIC_ONLY"]' END)::jsonb
      AND (verdict->>'profileId')::uuid=f.profile_id AND (verdict->>'allowanceId')::uuid=f.allowance_id,false)
    OR EXISTS (SELECT 1 FROM public.source_identity_bindings b JOIN public.source_assignments a ON a.source_id=b.source_id
      WHERE b.allowance_id=f.allowance_id AND a.client_id<>who)
  THEN RETURN; END IF;
  -- B03 (R5): per kind, the later of the reviewed evidence and its current renewals; then the earliest kind.
  -- Without renewal rows every kind has one row and this is exactly the R4 minimum.
  SELECT min(per_kind.until) INTO evidence_until FROM (
    SELECT ev.kind,max(least(ev.valid_until,ev.observed_at+make_interval(secs=>policy.max_evidence_age_seconds))) AS until
    FROM (SELECT reviewed_row.profile_id,reviewed_row.kind,reviewed_row.method,reviewed_row.observed_at,
          reviewed_row.submitted_at,reviewed_row.valid_until,false AS renewal
        FROM public.source_profile_evidence reviewed_row
      UNION ALL
      SELECT renewal_row.profile_id,renewal_row.kind,renewal_row.method,renewal_row.observed_at,renewal_row.recorded_at,
          renewal_row.valid_until,true
        FROM public.source_evidence_renewals renewal_row WHERE EXISTS (SELECT 1 FROM public.source_profile_evidence renewed_row
          WHERE (renewed_row.profile_id,renewed_row.kind,renewed_row.method)=(renewal_row.profile_id,renewal_row.kind,renewal_row.method))) ev
    JOIN public.source_profile_reviews r ON r.profile_id=ev.profile_id AND r.verdict='APPROVED'
    JOIN public.source_identity_bindings b ON b.source_id=f.source_id
    JOIN public.source_provider_policies policy ON (policy.provider,policy.realm)=(b.provider,b.realm)
    WHERE ev.profile_id=f.profile_id AND ev.method=CASE WHEN scope='commercial' THEN 'OWNER_REVIEW' ELSE 'SYNTHETIC_FIXTURE' END AND
      (NOT inherit_source OR ev.kind<>'MODEL_MAPPINGS')
      AND (inherit_source OR ev.kind<>'RESPONSES_PROTOCOL')
      AND public.source_evidence_current(ev.observed_at,ev.submitted_at,ev.valid_until,
        CASE WHEN ev.renewal THEN ev.submitted_at ELSE r.verified_at END,checked_at,policy.max_evidence_age_seconds)
    GROUP BY ev.kind) per_kind;
  valid_until:=least(e.expires_at,k.expires_at,evidence_until,(verdict->>'verifiedValidUntil')::timestamptz);
  IF evidence_until IS NULL OR valid_until<=checked_at THEN RETURN; END IF;
  IF inherit_source THEN
    -- NULL checks allocation eligibility for model listing. Admission requires a native model ID.
    IF requested IS NULL OR requested ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' THEN
      mapped_model:=requested;
      RETURN NEXT;
    END IF;
    RETURN;
  END IF;
  SELECT m.id,mapping.upstream_model_id INTO model_id,mapped_model FROM public.plan_version_models rights
    JOIN public.product_models m ON m.id=rights.product_model_id AND m.product_id=f.product_id
    JOIN public.source_profile_models mapping ON mapping.profile_id=f.profile_id AND mapping.product_model_id=m.id
    WHERE rights.plan_version_id=f.plan_version_id AND m.public_model_id=requested AND m.status='ACTIVE'
      AND m.protocol='OPENAI_RESPONSES';
  IF FOUND THEN RETURN NEXT; END IF;
END $$;

-- Internal reservation. horizon=true (procurement continuation) or a ROLLOUT checkout requires every
-- mandatory evidence to cover paymentDeadline + term + margin (R1-03). own_intent excludes the caller's
-- own preparation slot from the rollout caps (R1-10).
CREATE FUNCTION public.telegram_reserve_core(bot bigint,buyer bigint,version_key uuid,operation text,approved text[],realm text,
  gateway_url text,rollout_enabled boolean,horizon boolean,own_intent uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  v public.plan_versions;
  quote jsonb;
  picked jsonb;
  checked timestamptz;
  customer_active boolean;
  live_path text;
  bounded boolean;
  previous text;
  covered boolean;
BEGIN
  PERFORM public.commerce_lock();
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM realm OR realm IS NULL THEN RETURN NULL; END IF;
  IF (bot>0 AND buyer>0 AND operation ~ '^[A-Za-z0-9_-]{16}$') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid Telegram checkout identity' USING ERRCODE='22023';
  END IF;
  SELECT c.active INTO customer_active FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id
    WHERE i.telegram_user_id=buyer FOR SHARE OF c;
  IF customer_active IS FALSE THEN RETURN NULL; END IF;
  SELECT existing.* INTO o FROM public.telegram_checkouts t JOIN public.commerce_orders existing ON existing.id=t.order_id
    WHERE (t.bot_id,t.buyer_id,t.action_key)=(bot,buyer,operation);
  IF FOUND THEN
    IF o.plan_version_id<>version_key THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id',o.id,'amount',o.price_amount,'duration',o.duration_seconds,
      'title',(SELECT p.name FROM public.plans p WHERE p.id=o.plan_id));
  END IF;
  SELECT * INTO v FROM public.plan_versions WHERE id=version_key AND currency='XTR'
    AND price_amount BETWEEN 1 AND 999999999999 AND duration_seconds>0;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF realm='prod' THEN
    live_path := public.telegram_live_path(bot,buyer,version_key,v.price_amount,gateway_url,rollout_enabled,own_intent);
    IF live_path IS NULL THEN RETURN NULL; END IF;
  END IF;
  bounded := coalesce(horizon,false) OR coalesce(live_path='ROLLOUT',false);
  previous := current_setting('shoptns.evidence_horizon',true);
  IF bounded THEN PERFORM set_config('shoptns.evidence_horizon','on',true); END IF;
  quote := public.commerce_quote(v.plan_id,v.id,approved,realm='test');
  PERFORM set_config('shoptns.evidence_horizon',coalesce(previous,''),true);
  picked := quote->'candidate';
  IF (quote->>'planVersionId')::uuid IS DISTINCT FROM v.id OR picked IS NULL OR picked='null'::jsonb THEN RETURN NULL; END IF;
  checked := (quote->>'evaluatedAt')::timestamptz;
  -- R6 (R5-02): the checkout records whether it passed the horizon only through renewal coverage.
  covered := bounded AND coalesce((picked->>'renewalCovered')::boolean,false);
  INSERT INTO public.commerce_orders(operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
    price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
    credential_revision_id,created_at,payment_deadline,synthetic,telegram_test)
  VALUES((CASE realm WHEN 'test' THEN 'telegram:' ELSE 'telegram-live/' END)||bot||':'||buyer||':'||operation,v.plan_id,v.id,v.product_id,v.service_tier_id,v.duration_seconds,
    v.price_amount,v.currency,(quote->>'checkoutPolicyRevision')::integer,(quote->>'holdSeconds')::integer,
    (picked->>'safetyMarginSeconds')::integer,(picked->>'sourceId')::uuid,(picked->>'allowanceId')::uuid,
    (picked->>'profileId')::uuid,(picked->>'credentialRevisionId')::uuid,checked,
    checked+make_interval(secs=>(quote->>'holdSeconds')::integer),realm='test',realm='test') RETURNING * INTO o;
  INSERT INTO public.telegram_checkouts(order_id,bot_id,buyer_id,action_key,terms_version,rollout,evidence_horizon,
    renewal_covered,renewal_attempt_id)
    VALUES(o.id,bot,buyer,operation,CASE realm WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END,coalesce(live_path='ROLLOUT',false),bounded,
      covered,CASE WHEN covered THEN (SELECT r.attempt_id FROM public.source_recheck_results r
        JOIN public.source_recheck_attempts a ON a.id=r.attempt_id
        WHERE a.source_id=o.source_id AND r.outcome='RENEWED' ORDER BY r.recorded_at DESC,a.fencing DESC LIMIT 1) END);
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'RESERVED','OPERATIONAL_CHECKOUT',checked);
  RETURN jsonb_build_object('id',o.id,'amount',o.price_amount,'duration',o.duration_seconds,
    'title',(SELECT p.name FROM public.plans p WHERE p.id=o.plan_id));
END $$;

CREATE FUNCTION public.telegram_reserve(bot bigint,buyer bigint,version_key uuid,operation text,approved text[],realm text,
  gateway_url text,rollout_enabled boolean)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_reserve_core(bot,buyer,version_key,operation,approved,realm,gateway_url,rollout_enabled,false,NULL);
$$;

-- The historical seven-argument entry point keeps pilot-only behavior.
CREATE OR REPLACE FUNCTION public.telegram_reserve(bot bigint,buyer bigint,version_key uuid,operation text,approved text[],realm text,gateway_url text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_reserve(bot,buyer,version_key,operation,approved,realm,gateway_url,false);
$$;

-- R1-10: the application rollout flag is passed explicitly. A rollout checkout is never authorized while
-- TELEGRAM_ROLLOUT_ENABLED is off, even when the database revision is still enabled.
CREATE FUNCTION public.telegram_authorize(bot bigint,buyer bigint,checkout uuid,query_key text,
    amount bigint,currency_code text,approved text[],realm text,gateway_url text,rollout_enabled boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  t public.telegram_checkouts;
  o public.commerce_orders;
  verdict jsonb;
  checked timestamptz;
  customer_active boolean;
  ro public.telegram_live_rollouts;
  previous text;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM realm OR realm IS NULL THEN RETURN false; END IF;
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved);
  SELECT * INTO t FROM public.telegram_checkouts WHERE order_id=checkout AND (bot_id,buyer_id)=(bot,buyer) FOR UPDATE;
  IF NOT FOUND OR t.invoice_state NOT IN ('DISPATCH_UNCERTAIN','SENT') OR query_key IS NULL OR query_key='' THEN RETURN false; END IF;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=checkout FOR UPDATE;
  IF o.status<>'PENDING_PAYMENT' OR (o.price_amount,o.currency) IS DISTINCT FROM (amount,currency_code)
    OR o.payment_deadline<=clock_timestamp() THEN RETURN false; END IF;
  IF t.terms_version IS DISTINCT FROM (CASE realm WHEN 'test' THEN 'test-v1' ELSE 'live-v1' END) THEN RETURN false; END IF;
  IF realm='prod' THEN
    IF t.rollout THEN
      ro := public.telegram_current_rollout(bot);
      IF rollout_enabled IS NOT TRUE OR ro.bot_id IS NULL OR NOT ro.enabled OR NOT (o.plan_version_id=ANY(ro.plan_version_ids)) OR o.price_amount>ro.max_stars
        OR NOT EXISTS (SELECT 1 FROM public.telegram_live_pilot WHERE bot_id=bot AND gateway_base_url=gateway_url)
        THEN RETURN false; END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.telegram_live_pilot
      WHERE (bot_id,buyer_id,plan_version_id,gateway_base_url)=(bot,buyer,o.plan_version_id,gateway_url)
        AND o.price_amount<=max_stars) THEN RETURN false; END IF;
  END IF;
  SELECT c.active INTO customer_active FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id
    WHERE i.telegram_user_id=buyer FOR SHARE OF c;
  IF customer_active IS FALSE THEN RETURN false; END IF;
  PERFORM public.commerce_lock_catalog(o.plan_version_id);
  PERFORM s.id FROM public.sources s WHERE s.id=o.source_id FOR SHARE;
  checked := clock_timestamp();
  IF o.payment_deadline<=checked OR NOT public.commerce_catalog_available(o.plan_version_id)
    OR NOT EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=o.source_id
       AND r.credential_revision_id=o.credential_revision_id)
    THEN RETURN false; END IF;
  -- R1-03: checkouts reserved under the evidence horizon keep it through pre-checkout. R2-04: the context is
  -- set only around this evaluation and restored afterwards.
  previous := current_setting('shoptns.evidence_horizon',true);
  IF t.evidence_horizon THEN PERFORM set_config('shoptns.evidence_horizon','on',true); END IF;
  verdict := public.commerce_compatibility_at(o.source_id,o.plan_version_id,approved,checked,
    o.hold_seconds,o.payment_deadline,o.safety_margin_seconds);
  PERFORM set_config('shoptns.evidence_horizon',coalesce(previous,''),true);
  IF ((verdict->>'preliminaryCandidate')::boolean AND (verdict->>'syntheticOnly')::boolean=(realm='test')
    AND (realm='test' OR (verdict->>'preliminaryPublicInventoryEligible')::boolean) AND (verdict->>'profileId')::uuid=o.profile_id
    AND (verdict->>'allowanceId')::uuid=o.allowance_id) IS DISTINCT FROM true THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_payment_observations WHERE order_id=checkout) THEN RETURN false; END IF;
  IF t.precheckout_id IS NOT NULL THEN RETURN t.precheckout_id=query_key; END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_checkouts WHERE bot_id=bot AND precheckout_id=query_key) THEN RETURN false; END IF;
  UPDATE public.telegram_checkouts SET precheckout_id=query_key WHERE order_id=checkout;
  UPDATE public.commerce_orders SET exposure='POSSIBLE',attempt_id=gen_random_uuid() WHERE id=checkout;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED',CASE realm WHEN 'prod' THEN 'TELEGRAM_PRECHECKOUT' ELSE 'OWNER_PAYMENT_ATTEMPT' END,checked);
  RETURN true;
END $$;

-- The historical nine-argument entry point never authorizes a rollout checkout.
CREATE OR REPLACE FUNCTION public.telegram_authorize(bot bigint,buyer bigint,checkout uuid,query_key text,
    amount bigint,currency_code text,approved text[],realm text,gateway_url text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_authorize(bot,buyer,checkout,query_key,amount,currency_code,approved,realm,gateway_url,false);
$$;

CREATE OR REPLACE FUNCTION public.telegram_live_scope(bot bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('buyer',p.buyer_id::text,'version',p.plan_version_id,'maxStars',p.max_stars::text,
    'gateway',p.gateway_base_url,'terms',p.terms_url,
    'rollout',(SELECT jsonb_build_object('versions',to_jsonb(r.plan_version_ids),'maxStars',r.max_stars::text,'revision',r.revision)
      FROM public.telegram_current_rollout(bot) r WHERE r.bot_id IS NOT NULL AND r.enabled))
  FROM public.telegram_live_pilot p WHERE p.bot_id=bot AND public.telegram_live_database();
$$;

-- ---------------------------------------------------------------------------
-- Multi-order settlement (B06): claim exactly one refund, apply every matching refund.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.telegram_claim_refund(bot bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  picked uuid;
  result jsonb;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM 'prod' THEN RETURN NULL; END IF;
  PERFORM public.commerce_lock();
  UPDATE public.telegram_refunds r SET state='UNCERTAIN',finalized_at=clock_timestamp()
    FROM public.telegram_checkouts t WHERE t.order_id=r.order_id AND t.bot_id=bot
      AND r.state='DISPATCHING' AND r.attempted_at<clock_timestamp()-interval '1 minute';
  SELECT r.order_id INTO picked FROM public.telegram_refunds r
    JOIN public.telegram_checkouts t ON t.order_id=r.order_id
    JOIN public.telegram_payment_observations m
      ON (m.order_id,m.bot_id,m.environment,m.disposition)=(t.order_id,t.bot_id,'prod','MATCHED')
    WHERE t.bot_id=bot AND t.terms_version='live-v1' AND r.state='REQUESTED'
      AND NOT public.telegram_payment_conflicted(t.order_id)
    ORDER BY r.requested_at,r.order_id LIMIT 1 FOR UPDATE OF r;
  IF picked IS NULL THEN RETURN NULL; END IF;
  UPDATE public.telegram_refunds r SET state='DISPATCHING',attempted_at=clock_timestamp()
    FROM public.telegram_checkouts t JOIN public.telegram_payment_observations m
      ON (m.order_id,m.bot_id,m.environment,m.disposition)=(t.order_id,t.bot_id,'prod','MATCHED')
    WHERE r.order_id=picked AND t.order_id=r.order_id
    RETURNING jsonb_build_object('order',r.order_id,'buyer',t.buyer_id::text,'charge',m.charge_id) INTO result;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.telegram_apply_refund_evidence(bot bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE observed record;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM 'prod' THEN RETURN; END IF;
  PERFORM public.commerce_lock();
  FOR observed IN
    SELECT DISTINCT ON (t.order_id) t.order_id,
      CASE WHEN r.event_key LIKE 'update:%' THEN 'REFUND_UPDATE' ELSE 'STARS_HISTORY' END AS method
    FROM public.telegram_checkouts t
    JOIN public.commerce_orders o ON o.id=t.order_id
    JOIN public.telegram_payment_observations m
      ON (m.order_id,m.bot_id,m.environment,m.disposition)=(t.order_id,t.bot_id,'prod','MATCHED')
    JOIN public.telegram_refund_observations r ON (r.bot_id,r.charge_id,r.buyer_id)=(t.bot_id,m.charge_id,t.buyer_id)
    WHERE t.bot_id=bot AND t.terms_version='live-v1' AND (o.price_amount,o.currency)=(r.amount,r.currency)
      AND (r.payload='tns1_'||o.id OR (r.payload IS NULL AND r.event_key LIKE 'history:%'))
      AND r.occurred_at>=to_timestamp((m.evidence->>'time')::bigint)
      AND r.occurred_at<=clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM public.telegram_refunds done WHERE done.order_id=t.order_id AND done.state='CONFIRMED')
    ORDER BY t.order_id,r.occurred_at,r.event_key
  LOOP
    INSERT INTO public.telegram_refunds AS refund(order_id,state,finalized_at,confirmation)
      VALUES(observed.order_id,'CONFIRMED',clock_timestamp(),observed.method)
      ON CONFLICT (order_id) DO UPDATE SET state='CONFIRMED',finalized_at=excluded.finalized_at,confirmation=excluded.confirmation
      WHERE refund.state<>'CONFIRMED';
    PERFORM public.telegram_refund_revoke(observed.order_id);
  END LOOP;
END $$;

-- The pilot status keeps reporting the original single-checkout slot only.
CREATE OR REPLACE FUNCTION public.telegram_pilot_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('provisioned',true,'planVersionId',p.plan_version_id,'maxStars',p.max_stars::text,
    'purchaseLimit',1,'reserved',t.order_id IS NOT NULL,'history',CASE WHEN h.bot_id IS NOT NULL THEN
      jsonb_build_object('state',h.state,'checkedAt',h.checked_at,'nextOffset',h.next_offset,'requestedAt',h.requested_at) END,
    'refund',CASE WHEN r.order_id IS NOT NULL THEN jsonb_build_object('state',r.state,'requestedAt',r.requested_at,
      'attemptedAt',r.attempted_at,'finalizedAt',r.finalized_at,'confirmation',r.confirmation) END,
    'refundEvidenceCount',(SELECT count(*) FROM public.telegram_refund_observations x WHERE x.bot_id=p.bot_id),
    'verifiedRefundXtr',CASE WHEN r.state='CONFIRMED' THEN (SELECT price_amount::text FROM public.commerce_orders WHERE id=t.order_id) END,
    'rollout',(SELECT jsonb_build_object('revision',ro.revision,'enabled',ro.enabled,'maxOpenCheckouts',ro.max_open_checkouts,
        'maxTotalCheckouts',ro.max_total_checkouts,
        'checkouts',(SELECT count(*) FROM public.telegram_checkouts x WHERE x.bot_id=p.bot_id AND x.rollout))
      FROM public.telegram_current_rollout(p.bot_id) ro WHERE ro.bot_id IS NOT NULL))
  FROM public.telegram_live_pilot p LEFT JOIN public.telegram_history_progress h USING(bot_id)
  LEFT JOIN public.telegram_checkouts t ON t.bot_id=p.bot_id AND t.terms_version='live-v1' AND NOT t.rollout
  LEFT JOIN public.telegram_refunds r ON r.order_id=t.order_id
  WHERE public.telegram_live_database();
$$;

-- ---------------------------------------------------------------------------
-- Buyer branch (Bot, source_admin). Called only after telegram_reserve found no MANUAL or
-- EXTERNAL_PURCHASED stock. No Customer is read or created here.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_buyer_offer(version_key uuid, sale_realm text) RETURNS public.procurement_offers
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.* FROM public.procurement_offers o
  JOIN public.procurement_suppliers s ON s.id=o.supplier_id
  JOIN public.procurement_accounts a ON a.supplier_id=s.id
  CROSS JOIN LATERAL public.procurement_current_policy(a.id) p
  WHERE version_key=ANY(o.plan_version_ids) AND p.buyer_demand_enabled
    AND public.procurement_policy_block(p,o.id) IS NULL
    -- R1-02: fixture/sandbox suppliers only feed the test realm. A LIVE purchase can never become stock
    -- automatically in R2 (no reviewed real connector, no auto-review of LIVE resources), so the prod
    -- realm offers no Buyer preparation at all; Buyers there see "out of stock".
    AND CASE sale_realm WHEN 'test' THEN s.environment IN ('FIXTURE','SANDBOX') ELSE false END
  ORDER BY o.sku,o.id LIMIT 1;
$$;

CREATE FUNCTION public.procurement_buyer_preparable(bot bigint, version_key uuid, realm text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.telegram_realm_for_bot(bot) IS NOT DISTINCT FROM realm
    AND NOT (SELECT stop_new_purchases OR emergency_connection_stop FROM public.procurement_controls WHERE singleton)
    AND (public.procurement_buyer_offer(version_key,realm)).id IS NOT NULL;
$$;

CREATE FUNCTION public.procurement_buyer_demand(bot bigint,buyer bigint,version_key uuid,operation text,approved text[],
  realm text,gateway_url text,rollout_enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v public.plan_versions;
  existing public.procurement_intents;
  pending public.commerce_orders;
  quote jsonb;
  customer_active boolean;
  offer public.procurement_offers;
  account_key uuid;
  p public.procurement_policies;
  i public.procurement_intents;
  hold bigint;
BEGIN
  PERFORM public.commerce_lock();
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM realm OR realm IS NULL THEN
    RETURN '{"state":"UNAVAILABLE","reason":"SCOPE"}';
  END IF;
  IF (bot>0 AND buyer>0 AND operation ~ '^[A-Za-z0-9_-]{16}$') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid Telegram checkout identity' USING ERRCODE='22023';
  END IF;
  SELECT c.active INTO customer_active FROM public.telegram_customer_identities ci JOIN public.clients c ON c.id=ci.customer_id
    WHERE ci.telegram_user_id=buyer FOR SHARE OF c;
  IF customer_active IS FALSE THEN RETURN '{"state":"UNAVAILABLE","reason":"SCOPE"}'; END IF;
  SELECT * INTO v FROM public.plan_versions WHERE id=version_key AND currency='XTR'
    AND price_amount BETWEEN 1 AND 999999999999 AND duration_seconds>0;
  IF NOT FOUND THEN RETURN '{"state":"UNAVAILABLE","reason":"TERMS_CHANGED"}'; END IF;
  IF realm='prod' AND public.telegram_live_path(bot,buyer,version_key,v.price_amount,gateway_url,rollout_enabled,NULL) IS NULL THEN
    RETURN '{"state":"UNAVAILABLE","reason":"SCOPE"}';
  END IF;
  -- Return to the existing preparation instead of buying again.
  SELECT * INTO existing FROM public.procurement_intents WHERE kind='BUYER_DEMAND'
    AND (bot_id,buyer_id,plan_version_id)=(bot,buyer,version_key) AND state IN ('OPEN','READY') FOR UPDATE;
  IF FOUND THEN
    IF existing.state='OPEN' THEN
      RETURN jsonb_build_object('state','PREPARING','intentId',existing.id,'replayed',true);
    END IF;
    SELECT * INTO pending FROM public.commerce_orders WHERE id=existing.checkout_id;
    IF pending.status='PENDING_PAYMENT' AND pending.payment_deadline>clock_timestamp() THEN
      RETURN jsonb_build_object('state','READY','intentId',existing.id,'checkout',jsonb_build_object('id',pending.id,
        'amount',pending.price_amount,'duration',pending.duration_seconds,
        'title',(SELECT pl.name FROM public.plans pl WHERE pl.id=pending.plan_id)));
    END IF;
    UPDATE public.procurement_intents SET state='CLOSED',updated_at=clock_timestamp() WHERE id=existing.id;
  END IF;
  -- Re-read stock under the same lock. A lost claim never buys immediately. Only stock whose evidence
  -- covers the sale horizon counts (R1-03), the same rule the continuation reserve applies.
  PERFORM set_config('shoptns.evidence_horizon','on',true);
  quote := public.commerce_quote(v.plan_id,v.id,approved,realm='test');
  PERFORM set_config('shoptns.evidence_horizon','',true);
  IF (quote->>'planVersionId')::uuid IS DISTINCT FROM v.id THEN RETURN '{"state":"UNAVAILABLE","reason":"TERMS_CHANGED"}'; END IF;
  IF quote->'candidate' IS NOT NULL AND quote->'candidate'<>'null'::jsonb THEN RETURN '{"state":"RETRY"}'; END IF;
  IF EXISTS (SELECT 1 FROM public.procurement_intents WHERE kind='BUYER_DEMAND' AND (bot_id,buyer_id,action_key)=(bot,buyer,operation)) THEN
    RETURN '{"state":"UNAVAILABLE","reason":"OPERATION_USED"}';
  END IF;
  offer := public.procurement_buyer_offer(version_key,realm);
  IF offer.id IS NULL THEN RETURN '{"state":"UNAVAILABLE","reason":"NO_PROCUREMENT"}'; END IF;
  SELECT a.id INTO account_key FROM public.procurement_accounts a
    CROSS JOIN LATERAL public.procurement_current_policy(a.id) cp
    WHERE a.supplier_id=offer.supplier_id AND cp.buyer_demand_enabled AND public.procurement_policy_block(cp,offer.id) IS NULL
    ORDER BY a.external_ref,a.id LIMIT 1;
  p := public.procurement_current_policy(account_key);
  -- One sale unit. The hold is the approved per-Buyer ceiling until the supplier confirms the charge.
  hold := least(p.max_per_purchase_minor,p.max_buyer_exposure_minor);
  IF hold<=0 THEN RETURN '{"state":"UNAVAILABLE","reason":"BUYER_EXPOSURE_CAP"}'; END IF;
  i := ROW(gen_random_uuid(),'BUYER_DEMAND',bot,buyer,version_key,operation,realm,
    CASE WHEN realm='prod' THEN gateway_url END,rollout_enabled AND realm='prod',v.price_amount,v.duration_seconds,
    offer.id,account_key,p.id,NULL,1,hold,p.currency,clock_timestamp()+interval '1 hour',NULL,'OPEN',NULL,NULL,
    clock_timestamp(),clock_timestamp())::public.procurement_intents;
  RETURN public.procurement_open(i,p);
END $$;

CREATE FUNCTION public.procurement_claim_event(bot bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  e public.procurement_outbox;
  i public.procurement_intents;
  o public.commerce_orders;
BEGIN
  SELECT * INTO e FROM public.procurement_outbox WHERE bot_id=bot AND finished_at IS NULL
    AND (claimed_until IS NULL OR claimed_until<clock_timestamp())
    ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF e.attempts>=5 THEN
    UPDATE public.procurement_outbox SET outcome='FAILED',finished_at=clock_timestamp() WHERE id=e.id;
    RETURN NULL;
  END IF;
  UPDATE public.procurement_outbox SET claim_token=gen_random_uuid(),claimed_until=clock_timestamp()+interval '1 minute',
    attempts=attempts+1 WHERE id=e.id RETURNING * INTO e;
  SELECT * INTO STRICT i FROM public.procurement_intents WHERE id=e.intent_id;
  SELECT * INTO o FROM public.commerce_orders WHERE id=e.checkout_id;
  RETURN jsonb_build_object('id',e.id,'token',e.claim_token,'kind',e.kind,'buyer',e.buyer_id::text,
    'version',i.plan_version_id,'reason',i.reason,'price',i.price_amount::text,'rollout',i.rollout,
    'checkout',CASE WHEN o.id IS NOT NULL THEN jsonb_build_object('id',o.id,'amount',o.price_amount,
      'duration',o.duration_seconds,'status',o.status,'title',(SELECT pl.name FROM public.plans pl WHERE pl.id=o.plan_id)) END);
END $$;

CREATE FUNCTION public.procurement_finish_event(bot bigint, event_key uuid, token uuid, result text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH done AS (
    UPDATE public.procurement_outbox SET outcome=result,finished_at=clock_timestamp(),claimed_until=NULL
    WHERE id=event_key AND bot_id=bot AND claim_token=token AND finished_at IS NULL
      AND result IN ('SENT','ALREADY_HANDLED','UNCERTAIN','FAILED','SKIPPED')
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM done);
$$;

-- ---------------------------------------------------------------------------
-- Admin path (source_admin with an authenticated actor).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_admin_actor(actor uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN' FOR SHARE) THEN
    RAISE EXCEPTION 'Procurement operator unavailable' USING ERRCODE='P0002';
  END IF;
END $$;

CREATE FUNCTION public.procurement_approve_policy(actor uuid, account_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  next_revision integer;
  created public.procurement_policies;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  PERFORM 1 FROM public.procurement_accounts WHERE id=account_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier account unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=fields->>'periodTimezone') THEN
    RAISE EXCEPTION 'Invalid procurement timezone' USING ERRCODE='22023';
  END IF;
  SELECT coalesce(max(revision),0)+1 INTO next_revision FROM public.procurement_policies WHERE account_id=account_key;
  INSERT INTO public.procurement_policies(account_id,revision,environment,offer_ids,currency,max_per_purchase_minor,
    max_period_total_minor,period_timezone,max_exposure_minor,max_buyer_exposure_minor,max_unsold_units,max_concurrency,
    max_batch_quantity,buyer_demand_enabled,balance_max_age_seconds,valid_from,valid_until,approved_by)
  SELECT account_key,next_revision,fields->>'environment',
    ARRAY(SELECT jsonb_array_elements_text(fields->'offerIds')::uuid),fields->>'currency',
    (fields->>'maxPerPurchaseMinor')::bigint,(fields->>'maxPeriodTotalMinor')::bigint,fields->>'periodTimezone',
    (fields->>'maxExposureMinor')::bigint,(fields->>'maxBuyerExposureMinor')::bigint,(fields->>'maxUnsoldUnits')::integer,
    (fields->>'maxConcurrency')::integer,(fields->>'maxBatchQuantity')::integer,(fields->>'buyerDemandEnabled')::boolean,
    (fields->>'balanceMaxAgeSeconds')::integer,coalesce((fields->>'validFrom')::timestamptz,clock_timestamp()),
    (fields->>'validUntil')::timestamptz,actor
  RETURNING * INTO created;
  IF EXISTS (SELECT 1 FROM unnest(created.offer_ids) o
    WHERE public.procurement_policy_block(created,o) IS DISTINCT FROM NULL
      AND public.procurement_policy_block(created,o) NOT IN ('POLICY_EXPIRED')) THEN
    RAISE EXCEPTION 'Policy scope does not match the supplier account' USING ERRCODE='23514';
  END IF;
  RETURN jsonb_build_object('id',created.id,'revision',created.revision);
END $$;

CREATE FUNCTION public.procurement_revoke_policy(actor uuid, policy_key uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  UPDATE public.procurement_policies SET revoked_at=clock_timestamp(),revoked_by=actor WHERE id=policy_key AND revoked_at IS NULL;
  RETURN FOUND;
END $$;

CREATE FUNCTION public.procurement_set_controls(actor uuid, stop_new boolean, emergency boolean, why text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF stop_new IS NULL OR emergency IS NULL OR why IS NULL OR length(why) NOT BETWEEN 1 AND 200 OR why ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid procurement control' USING ERRCODE='22023';
  END IF;
  UPDATE public.procurement_controls SET stop_new_purchases=stop_new OR emergency,emergency_connection_stop=emergency,
    reason=why,updated_by=actor,updated_at=clock_timestamp() WHERE singleton;
  INSERT INTO public.procurement_control_events(stop_new_purchases,emergency_connection_stop,reason,actor_id)
    VALUES(stop_new OR emergency,emergency,why,actor);
  RETURN (SELECT jsonb_build_object('stopNewPurchases',stop_new_purchases,'emergencyConnectionStop',emergency_connection_stop)
    FROM public.procurement_controls WHERE singleton);
END $$;

CREATE FUNCTION public.procurement_connection_target(account_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('supplier',s.code,'connector',s.connector,'environment',s.environment,
    'account',a.external_ref,'wallet',w.external_ref,'currency',w.currency,
    'emergencyStop',(SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton))
  FROM public.procurement_accounts a JOIN public.procurement_suppliers s ON s.id=a.supplier_id
  JOIN public.procurement_wallets w ON w.id=a.wallet_id WHERE a.id=account_key;
$$;

-- Quote target for one offer on one account of the same supplier (Admin quote read).
CREATE FUNCTION public.procurement_quote_target(account_key uuid, offer_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.procurement_connection_target(a.id)||jsonb_build_object('sku',o.sku,'offerCurrency',o.currency)
  FROM public.procurement_accounts a JOIN public.procurement_offers o ON o.supplier_id=a.supplier_id
  WHERE a.id=account_key AND o.id=offer_key;
$$;

CREATE FUNCTION public.procurement_record_quote(actor uuid, offer_key uuid, account_key uuid, qty integer, unit bigint,
  fee bigint, discount bigint, total bigint, unit_currency text, supplier_ref text, observed timestamptz, expires timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE created uuid;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF NOT EXISTS (SELECT 1 FROM public.procurement_offers o JOIN public.procurement_accounts a ON a.supplier_id=o.supplier_id
    WHERE o.id=offer_key AND a.id=account_key AND o.currency=unit_currency) THEN
    RAISE EXCEPTION 'Quote outside supplier scope' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.procurement_quotes(offer_id,account_id,quantity,unit_minor,fee_minor,discount_minor,total_minor,currency,
    supplier_quote_ref,observed_at,expires_at,requested_by)
  VALUES(offer_key,account_key,qty,unit,fee,discount,total,unit_currency,supplier_ref,observed,expires,actor) RETURNING id INTO created;
  RETURN created;
END $$;

CREATE FUNCTION public.procurement_create_batch(actor uuid, quote_key uuid, qty integer, max_total bigint,
  total_currency text, batch_expires timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  q public.procurement_quotes;
  p public.procurement_policies;
  i public.procurement_intents;
  existing public.procurement_intents;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  -- R1-08: the quote row is the serialization point. A concurrent confirmation waits here, then replays.
  SELECT * INTO q FROM public.procurement_quotes WHERE id=quote_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO existing FROM public.procurement_intents WHERE quote_id=quote_key;
  IF FOUND THEN
    -- A replay must repeat the exact request; any other input for the same quote is refused.
    IF (existing.quantity,existing.max_total_minor,existing.currency) IS DISTINCT FROM (qty,max_total,total_currency) THEN
      RETURN '{"state":"UNAVAILABLE","reason":"REPLAY_MISMATCH"}';
    END IF;
    -- QA-05: 'state' stays the request outcome (PREPARING: accepted, as on the first call); 'jobState' is the
    -- job's real state now (for example ELIGIBLE). Callers read progress from jobState only.
    RETURN (SELECT jsonb_build_object('state','PREPARING','jobState',j.state,'intentId',x.id,'jobId',j.id,'reference',j.reference,
        'replayed',true)
      FROM public.procurement_intents x JOIN public.procurement_jobs j ON j.intent_id=x.id WHERE x.id=existing.id);
  END IF;
  IF q.quantity<>qty OR q.currency IS DISTINCT FROM total_currency OR max_total IS NULL OR q.total_minor>max_total THEN
    RETURN '{"state":"UNAVAILABLE","reason":"QUOTE_MISMATCH"}';
  END IF;
  IF q.expires_at<=clock_timestamp() THEN RETURN '{"state":"UNAVAILABLE","reason":"QUOTE_EXPIRED"}'; END IF;
  IF batch_expires IS NULL OR batch_expires<=clock_timestamp() OR batch_expires>clock_timestamp()+interval '30 days' THEN
    RAISE EXCEPTION 'Invalid batch expiry' USING ERRCODE='22023';
  END IF;
  p := public.procurement_current_policy(q.account_id);
  i := ROW(gen_random_uuid(),'ADMIN_BATCH',NULL,NULL,NULL,NULL,NULL,NULL,false,NULL,NULL,q.offer_id,q.account_id,p.id,q.id,
    qty,max_total,total_currency,batch_expires,actor,'OPEN',NULL,NULL,clock_timestamp(),clock_timestamp())::public.procurement_intents;
  RETURN public.procurement_open(i,p);
END $$;

-- Only a job without any possible supplier side effect can be cancelled.
CREATE FUNCTION public.procurement_cancel_job(actor uuid, job_key uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  IF NOT FOUND OR j.state NOT IN ('REQUESTED','BUDGET_HELD') OR j.dispatch_prepared_at IS NOT NULL
    OR (j.lease_owner IS NOT NULL AND j.lease_expires_at>clock_timestamp()) THEN RETURN false; END IF;
  PERFORM public.procurement_finish_unsent(j,'CANCELLED','ADMIN_CANCELLED');
  RETURN true;
END $$;

-- Close a job that never reached the supplier, releasing its hold.
CREATE FUNCTION public.procurement_finish_unsent(j public.procurement_jobs, final_state text, why text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE i public.procurement_intents;
BEGIN
  UPDATE public.procurement_jobs SET state=final_state,last_reason=why,lease_owner=NULL,lease_expires_at=NULL,
    updated_at=clock_timestamp() WHERE id=j.id;
  UPDATE public.procurement_holds SET state='RELEASED',updated_at=clock_timestamp() WHERE job_id=j.id AND state='HELD';
  UPDATE public.procurement_job_items SET state='MISSING',reason=why,updated_at=clock_timestamp() WHERE job_id=j.id AND state='PENDING';
  UPDATE public.procurement_intents SET state='FAILED',reason=why,updated_at=clock_timestamp()
    WHERE id=j.intent_id AND state='OPEN' RETURNING * INTO i;
  IF i.kind='BUYER_DEMAND' THEN
    INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id) VALUES(i.id,'PREPARATION_FAILED',i.bot_id,i.buyer_id)
      ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- Ready counts come from canonical allowance stock, not Source rows (B05).
CREATE FUNCTION public.procurement_overview(page_limit integer, approved text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object(
    -- R2-08: global import watermark (all jobs, not only this page). It changes whenever any job item leaves
    -- PENDING or changes outcome, so the dashboard can refresh Source inventory exactly then.
    'importWatermark',(SELECT count(*)::text||':'||coalesce(to_char(max(it.updated_at) AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),'0')
      FROM public.procurement_job_items it WHERE it.state<>'PENDING'),
    'controls',(SELECT jsonb_build_object('stopNewPurchases',stop_new_purchases,'emergencyConnectionStop',emergency_connection_stop,
      'reason',reason,'updatedAt',updated_at) FROM public.procurement_controls WHERE singleton),
    'workers',coalesce((SELECT jsonb_agg(jsonb_build_object('workerId',worker_id,'pid',pid,'host',host,'version',version,'state',state,
      'startedAt',started_at,'beatAt',beat_at,'ageSeconds',floor(extract(epoch FROM clock_timestamp()-beat_at)))
      ORDER BY beat_at DESC) FROM (SELECT * FROM public.procurement_worker_heartbeats ORDER BY beat_at DESC LIMIT 10) h),'[]'),
    'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'supplier',s.code,'supplierName',s.name,'environment',s.environment,
      'account',a.external_ref,'label',a.label,'walletId',w.id,'wallet',w.external_ref,'currency',w.currency,'minorScale',w.minor_scale,
      'policy',(SELECT jsonb_build_object('id',p.id,'revision',p.revision,'blocked',public.procurement_policy_block(p,p.offer_ids[1]),
          'maxPerPurchaseMinor',p.max_per_purchase_minor::text,'maxPeriodTotalMinor',p.max_period_total_minor::text,
          'maxExposureMinor',p.max_exposure_minor::text,'maxBuyerExposureMinor',p.max_buyer_exposure_minor::text,
          'maxUnsoldUnits',p.max_unsold_units,'maxConcurrency',p.max_concurrency,'maxBatchQuantity',p.max_batch_quantity,
          'buyerDemandEnabled',p.buyer_demand_enabled,'periodTimezone',p.period_timezone,'validUntil',p.valid_until,
          'offerIds',to_jsonb(p.offer_ids),'usage',public.procurement_wallet_usage(w.id,p.period_timezone,NULL,NULL))
        FROM public.procurement_current_policy(a.id) p WHERE p.id IS NOT NULL),
      'balance',(SELECT jsonb_build_object('availableMinor',b.available_minor::text,'observedAt',b.observed_at,
          'reflectedReferences',cardinality(b.reflected_references))
        FROM public.procurement_balances b WHERE b.wallet_id=w.id ORDER BY b.observed_at DESC,b.recorded_at DESC LIMIT 1))
      ORDER BY s.code,a.external_ref) FROM public.procurement_accounts a JOIN public.procurement_suppliers s ON s.id=a.supplier_id
      JOIN public.procurement_wallets w ON w.id=a.wallet_id),'[]'),
    'offers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'supplier',s.code,'sku',o.sku,'title',o.title,
      'currency',o.currency,'minorScale',o.minor_scale,
      'versions',(SELECT jsonb_agg(jsonb_build_object('planVersionId',pv.id,'planName',pl.name,'version',pv.version,
          'stock',(SELECT (q->>'stockQuantity')::bigint FROM public.commerce_quote(pv.plan_id,pv.id,approved,s.environment<>'LIVE') q
            WHERE (q->>'planVersionId')::uuid=pv.id),
          -- QA-09: the same canonical stock split by Source origin, with the scope it is counted in.
          'scope',CASE WHEN s.environment<>'LIVE' THEN 'SYNTHETIC_FIXTURE' ELSE 'PUBLIC' END,
          'byOrigin',(SELECT jsonb_build_object(
              'manual',count(DISTINCT c.allowance_id) FILTER (WHERE c.verdict->>'sourceType'='MANUAL'),
              'external',count(DISTINCT c.allowance_id) FILTER (WHERE c.verdict->>'sourceType'='EXTERNAL_PURCHASED'))
            FROM public.commerce_inventory_candidates(pv.id,approved,clock_timestamp(),
              (SELECT hold_seconds FROM public.checkout_policies ORDER BY revision DESC LIMIT 1),s.environment<>'LIVE',NULL,NULL) c
            WHERE public.commerce_catalog_available(pv.id))) ORDER BY pl.name,pv.version)
        FROM public.plan_versions pv JOIN public.plans pl ON pl.id=pv.plan_id WHERE pv.id=ANY(o.plan_version_ids)))
      ORDER BY s.code,o.sku) FROM public.procurement_offers o JOIN public.procurement_suppliers s ON s.id=o.supplier_id),'[]'),
    'jobs',coalesce((SELECT jsonb_agg(jsonb_build_object('id',j.id,'intentId',i.id,'kind',i.kind,'intentState',i.state,
      'reference',j.reference,'correlationId',j.correlation_id,'state',j.state,'supplier',s.code,'account',a.external_ref,
      'sku',o.sku,'quantity',j.quantity,'maxTotalMinor',j.max_total_minor::text,'currency',j.currency,
      'chargedMinor',j.charged_minor::text,'overrun',j.overrun,'reviewRequired',j.review_required,'attempt',j.attempt,
      'lookupAttempts',j.lookup_attempts,'nextAttemptAt',j.next_attempt_at,'leaseOwner',j.lease_owner,
      'leaseExpiresAt',j.lease_expires_at,'fencing',j.fencing,'deadlineAt',j.deadline_at,'lastReason',j.last_reason,
      'supplierOrderId',j.supplier_order_id,'createdAt',j.created_at,'updatedAt',j.updated_at,
      'ageSeconds',floor(extract(epoch FROM clock_timestamp()-j.created_at)),
      'buyer',CASE WHEN i.kind='BUYER_DEMAND' THEN jsonb_build_object('botId',i.bot_id::text,'buyerId',i.buyer_id::text,
        'planVersionId',i.plan_version_id,'checkoutId',i.checkout_id) END,
      'hold',(SELECT jsonb_build_object('state',h.state,'amountMinor',h.amount_minor::text,'actualMinor',h.actual_minor::text)
        FROM public.procurement_holds h WHERE h.job_id=j.id),
      'items',(SELECT jsonb_build_object('total',count(*),'pending',count(*) FILTER (WHERE it.state='PENDING'),
        'ready',count(*) FILTER (WHERE it.state='READY'),
        -- Import history only. Live sellable stock is the canonical offer stock above (R1-13).
        'importedNotAllocated',count(*) FILTER (WHERE it.state='READY' AND NOT public.procurement_sold(it.allowance_id)),
        'quarantined',count(*) FILTER (WHERE it.state='QUARANTINED'),'duplicate',count(*) FILTER (WHERE it.state='DUPLICATE'),
        'failed',count(*) FILTER (WHERE it.state='FAILED'),'missing',count(*) FILTER (WHERE it.state='MISSING'))
        FROM public.procurement_job_items it WHERE it.job_id=j.id))
      ORDER BY j.created_at DESC,j.id DESC)
      FROM (SELECT * FROM public.procurement_jobs ORDER BY created_at DESC,id DESC LIMIT page_limit) j
      JOIN public.procurement_intents i ON i.id=j.intent_id JOIN public.procurement_accounts a ON a.id=j.account_id
      JOIN public.procurement_suppliers s ON s.id=a.supplier_id JOIN public.procurement_offers o ON o.id=j.offer_id),'[]'),
    -- B03 (R5): re-verification status per enrolled Source (last check, result, effective evidence end).
    'rechecks',public.procurement_recheck_status(page_limit)
  ) INTO result;
  RETURN result;
END $$;

-- R1-11: Admin sees only allowlisted observation fields. Supplier free text never passes through: reason
-- codes are projected only when they match the internal code shape.
CREATE FUNCTION public.procurement_safe_observation(kind text, body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH allowed(field) AS (
    SELECT unnest(CASE kind
      WHEN 'QUOTE' THEN ARRAY['quoteRef','totalMinor','currency','observedAt','expiresAt']
      WHEN 'BALANCE' THEN ARRAY['availableMinor','observedAt','reflected']
      WHEN 'CREATE' THEN ARRAY['outcome','orderId','status','chargedMinor','quoteRef','expectedTotalMinor']
      WHEN 'LOOKUP' THEN ARRAY['found','orderId','status','chargedMinor']
      WHEN 'DELIVERY' THEN ARRAY['count','complete','stored','conflicts']
      WHEN 'ERROR' THEN ARRAY['phase','reason']
      ELSE ARRAY[]::text[] END))
  SELECT coalesce(jsonb_object_agg(a.field,CASE
      WHEN jsonb_typeof(body->a.field) IN ('number','boolean','null') THEN body->a.field
      WHEN jsonb_typeof(body->a.field)='string' AND a.field IN ('reason','phase','outcome','status')
        THEN CASE WHEN (a.field='phase' AND body->>a.field IN ('pre-dispatch','dispatch','lookup','deliveries'))
            OR (a.field<>'phase' AND body->>a.field ~ '^[A-Z0-9_]{1,60}$')
          THEN body->a.field ELSE '"REDACTED"'::jsonb END
      WHEN jsonb_typeof(body->a.field)='string' AND body->>a.field ~ '^[A-Za-z0-9._:/+-]{0,128}$' THEN body->a.field
      ELSE '"REDACTED"'::jsonb END) FILTER (WHERE body ? a.field),'{}'::jsonb)
  FROM allowed a;
$$;

CREATE FUNCTION public.procurement_job_detail(job_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('id',j.id,'reference',j.reference,'state',j.state,'lastReason',j.last_reason,
    'dispatchQuote',j.dispatch_quote,'conflicts',(SELECT count(*) FROM public.procurement_delivery_conflicts c WHERE c.job_id=j.id),
    'items',coalesce((SELECT jsonb_agg(jsonb_build_object('ordinal',it.ordinal,'state',it.state,'supplierItemId',it.supplier_item_id,
      'sourceId',it.source_id,'allowanceId',it.allowance_id,'validUntil',it.valid_until,'reason',it.reason,
      'sold',CASE WHEN it.allowance_id IS NOT NULL THEN public.procurement_sold(it.allowance_id) END,
      'actualMinor',it.actual_minor::text,'feeMinor',it.fee_minor::text,'discountMinor',it.discount_minor::text,'updatedAt',it.updated_at)
      ORDER BY it.ordinal) FROM public.procurement_job_items it WHERE it.job_id=j.id),'[]'),
    'observations',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',ob.kind,'worker',ob.worker,'fencing',ob.fencing,
      'leaseCurrent',ob.lease_current,'payload',public.procurement_safe_observation(ob.kind,ob.payload),'recordedAt',ob.recorded_at) ORDER BY ob.recorded_at DESC)
      FROM (SELECT * FROM public.procurement_observations WHERE job_id=j.id ORDER BY recorded_at DESC LIMIT 50) ob),'[]'),
    'excessDeliveries',(SELECT count(*) FROM public.procurement_deliveries d WHERE d.job_id=j.id
      AND NOT EXISTS (SELECT 1 FROM public.procurement_job_items it WHERE it.job_id=j.id AND it.supplier_item_id=d.supplier_item_id)))
  FROM public.procurement_jobs j WHERE j.id=job_key;
$$;

-- ---------------------------------------------------------------------------
-- Worker path (procurement_worker role). Every state change checks lease and fencing.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_heartbeat(worker text, process_id integer, host_name text, worker_version text, worker_state text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  INSERT INTO public.procurement_worker_heartbeats(worker_id,pid,host,version,state)
    VALUES(worker,process_id,host_name,worker_version,worker_state)
  ON CONFLICT (worker_id) DO UPDATE SET beat_at=clock_timestamp(),state=excluded.state,pid=excluded.pid;
$$;

-- R1-07: fail closed. A missing job, worker or generation, or any NULL lease field, never authorizes a change.
CREATE FUNCTION public.procurement_leased(job_key uuid, worker text, generation bigint) RETURNS public.procurement_jobs
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  IF job_key IS NULL OR worker IS NULL OR generation IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF j.lease_owner IS DISTINCT FROM worker OR j.fencing IS DISTINCT FROM generation
    OR j.lease_expires_at IS NULL OR j.lease_expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN j;
END $$;

CREATE FUNCTION public.procurement_claim(worker text, lease_seconds integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  controls public.procurement_controls;
  j public.procurement_jobs;
  action text;
BEGIN
  IF (length(worker) BETWEEN 1 AND 160 AND lease_seconds BETWEEN 2 AND 600) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid worker lease' USING ERRCODE='22023';
  END IF;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton;
  IF controls.emergency_connection_stop THEN RETURN NULL; END IF;
  -- Unsent jobs past their deadline close without contacting the supplier.
  FOR j IN SELECT * FROM public.procurement_jobs WHERE state IN ('REQUESTED','BUDGET_HELD') AND deadline_at<=clock_timestamp()
    AND (lease_owner IS NULL OR lease_expires_at<=clock_timestamp()) ORDER BY deadline_at LIMIT 10 FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.procurement_finish_unsent(j,'CANCELLED','DEADLINE_BEFORE_DISPATCH');
  END LOOP;
  -- RECONCILE_REVIEW is never claimed: automatic lookups stopped at their bound (R1-12).
  SELECT * INTO j FROM public.procurement_jobs x
    WHERE x.next_attempt_at<=clock_timestamp() AND (x.lease_owner IS NULL OR x.lease_expires_at<=clock_timestamp())
      AND (x.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED')
        OR (x.state='BUDGET_HELD' AND NOT controls.stop_new_purchases
          AND (SELECT count(*) FROM public.procurement_jobs f WHERE f.account_id=x.account_id
            AND f.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN'))
            <coalesce((public.procurement_current_policy(x.account_id)).max_concurrency,0)))
    ORDER BY (x.state<>'BUDGET_HELD') DESC,x.next_attempt_at,x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.procurement_jobs SET lease_owner=worker,lease_expires_at=clock_timestamp()+make_interval(secs=>lease_seconds),
    fencing=fencing+1,updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
  INSERT INTO public.procurement_attempts(job_id,fencing,worker) VALUES(j.id,j.fencing,worker);
  -- A durable dispatch marker without a recorded outcome means the create may have happened: look up only.
  action := CASE WHEN j.state='BUDGET_HELD' THEN 'DISPATCH' ELSE 'RECONCILE' END;
  RETURN jsonb_build_object('jobId',j.id,'fencing',j.fencing,'action',action,'state',j.state,'reference',j.reference,
    'correlationId',j.correlation_id,'quantity',j.quantity,'maxTotalMinor',j.max_total_minor::text,'currency',j.currency,
    'supplierOrderId',j.supplier_order_id,'lookupAttempts',j.lookup_attempts,'deadlineAt',j.deadline_at,
    'accountId',j.account_id,'target',public.procurement_connection_target(j.account_id),
    'dispatchQuote',j.dispatch_quote,
    'offer',(SELECT jsonb_build_object('id',o.id,'sku',o.sku,'currency',o.currency) FROM public.procurement_offers o WHERE o.id=j.offer_id),
    'maxAge',(public.procurement_current_policy(j.account_id)).balance_max_age_seconds);
END $$;

-- Buyer-side conditions of a preparation: published terms unchanged, Buyer active, realm and live path/slot.
-- NULL when the Buyer may still be served; also NULL for Admin batches.
CREATE FUNCTION public.procurement_buyer_block(i public.procurement_intents) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v public.plan_versions;
  customer_active boolean;
BEGIN
  IF i.kind IS DISTINCT FROM 'BUYER_DEMAND' THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.plan_versions WHERE id=i.plan_version_id;
  SELECT c.active INTO customer_active FROM public.telegram_customer_identities ci JOIN public.clients c ON c.id=ci.customer_id
    WHERE ci.telegram_user_id=i.buyer_id;
  RETURN CASE
    WHEN v.id IS NULL OR v.publication_status IS DISTINCT FROM 'PUBLISHED' OR NOT public.commerce_catalog_available(v.id)
      OR (v.price_amount,v.duration_seconds,v.currency) IS DISTINCT FROM (i.price_amount,i.duration_seconds,'XTR') THEN 'TERMS_CHANGED'
    WHEN customer_active IS FALSE THEN 'BUYER_INACTIVE'
    WHEN public.telegram_realm_for_bot(i.bot_id) IS DISTINCT FROM i.realm THEN 'SCOPE_CHANGED'
    WHEN i.realm='prod' AND public.telegram_live_path(i.bot_id,i.buyer_id,v.id,v.price_amount,i.gateway_url,i.rollout,i.id) IS NULL
      THEN 'SCOPE_CHANGED'
  END;
END $$;

-- R2-06: the conditions a create must still meet at its gate, for the kind of send the worker is about to
-- make. 'create' is the first send after a fresh marker; 'replay' repeats the marker's create after a
-- not-found lookup and additionally needs the recorded idempotency window. Both need: no stop, deadline and
-- marker quote unexpired, intent open, the policy recorded on the marker still current and valid, Buyer
-- conditions and caps. NULL when the send may go out. Used by procurement_gate and by the REPLAY decision.
CREATE FUNCTION public.procurement_send_block(j public.procurement_jobs, send_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  i public.procurement_intents;
  p public.procurement_policies;
  controls public.procurement_controls;
  block text;
BEGIN
  IF send_kind IS NULL OR send_kind NOT IN ('create','replay') THEN RETURN 'STATE'; END IF;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton;
  IF controls.emergency_connection_stop THEN RETURN 'EMERGENCY_STOP'; END IF;
  IF controls.stop_new_purchases THEN RETURN 'PURCHASES_STOPPED'; END IF;
  IF j.state IS DISTINCT FROM 'DISPATCH_PREPARED' OR j.dispatch_quote IS NULL OR j.dispatch_policy_id IS NULL THEN RETURN 'STATE'; END IF;
  IF send_kind='replay' THEN
    IF j.last_reason IS DISTINCT FROM 'REPLAY_SAME_REFERENCE' THEN RETURN 'STATE'; END IF;
    IF j.dispatch_idempotency_until IS NULL OR j.dispatch_idempotency_until<=clock_timestamp() THEN
      RETURN 'IDEMPOTENCY_WINDOW_CLOSED';
    END IF;
  ELSIF j.last_reason IS NOT DISTINCT FROM 'REPLAY_SAME_REFERENCE' OR j.dispatched_at IS NOT NULL OR j.supplier_order_id IS NOT NULL THEN
    RETURN 'STATE';
  END IF;
  IF j.deadline_at<=clock_timestamp() THEN RETURN 'DEADLINE_PASSED'; END IF;
  IF coalesce(j.dispatch_quote->>'expiresAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
    OR (j.dispatch_quote->>'expiresAt')::timestamptz<=clock_timestamp() THEN RETURN 'QUOTE_EXPIRED'; END IF;
  SELECT * INTO STRICT i FROM public.procurement_intents WHERE id=j.intent_id;
  IF i.state<>'OPEN' THEN RETURN 'INTENT_CLOSED'; END IF;
  p := public.procurement_current_policy(j.account_id);
  IF p.id IS DISTINCT FROM j.dispatch_policy_id THEN
    RETURN coalesce(public.procurement_policy_block(p,j.offer_id),'POLICY_CHANGED');
  END IF;
  block := public.procurement_policy_block(p,j.offer_id);
  IF block IS NULL AND i.kind='BUYER_DEMAND' AND NOT p.buyer_demand_enabled THEN block := 'BUYER_DEMAND_DISABLED'; END IF;
  IF block IS NULL THEN block := public.procurement_buyer_block(i); END IF;
  IF block IS NULL THEN block := public.procurement_cap_block(p,j.wallet_id,j.quantity,j.max_total_minor,i.buyer_id,j.id); END IF;
  RETURN block;
END $$;

-- R1-09: checked immediately before every connector call, including read retries. Emergency stops every
-- call; stop-new only stops create, so lookups and receipts continue. R2-06: a create ('create' for the first
-- send, 'replay' for a repeat) rechecks every send condition through procurement_send_block.
CREATE FUNCTION public.procurement_gate(job_key uuid, worker text, generation bigint, call_kind text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  controls public.procurement_controls;
BEGIN
  IF call_kind IS NULL OR call_kind NOT IN ('quote','balance','create','replay','lookup','deliveries') THEN
    RAISE EXCEPTION 'Invalid connector call' USING ERRCODE='22023';
  END IF;
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN 'LEASE_LOST'; END IF;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton;
  IF controls.emergency_connection_stop THEN RETURN 'EMERGENCY_STOP'; END IF;
  IF call_kind IN ('create','replay') THEN RETURN public.procurement_send_block(j,call_kind); END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.procurement_observe(job_key uuid, worker text, generation bigint, observation_kind text, body jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  IF job_key IS NULL OR worker IS NULL OR generation IS NULL OR body IS NULL THEN RETURN false; END IF;
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key;
  IF NOT FOUND OR octet_length(body::text)>16384 THEN RETURN false; END IF;
  INSERT INTO public.procurement_observations(job_id,kind,worker,fencing,lease_current,payload,digest)
    VALUES(job_key,observation_kind,worker,generation,
      coalesce(j.lease_owner IS NOT DISTINCT FROM worker AND j.fencing=generation AND j.lease_expires_at>clock_timestamp(),false),
      body,encode(sha256(convert_to(body::text,'UTF8')),'hex'))
    ON CONFLICT (job_id,kind,digest) DO NOTHING;
  RETURN true;
END $$;

CREATE FUNCTION public.procurement_record_balance(job_key uuid, worker text, generation bigint, available bigint,
  balance_currency text, observed timestamptz, reflected text[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  created uuid;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL OR available IS NULL OR observed IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.procurement_wallets WHERE id=j.wallet_id AND currency=balance_currency)
    OR observed>clock_timestamp()+interval '5 seconds' THEN
    RAISE EXCEPTION 'Balance outside wallet semantics' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.procurement_balances(wallet_id,available_minor,currency,observed_at,reflected_references,semantics)
    VALUES(j.wallet_id,available,balance_currency,least(observed,clock_timestamp()),coalesce(reflected,'{}'),'AVAILABLE_AFTER_LISTED_DEBITS')
    RETURNING id INTO created;
  RETURN created;
END $$;

-- Recheck everything immediately before the side effect, in the canonical lock order
-- Commerce -> job -> intent -> controls -> wallet (R1-01). Buyer demand is re-evaluated against the current
-- Plan Version, Buyer, scope and rollout slot, and against stock: if valid stock exists now, it is reserved
-- for the Buyer and the job closes without any supplier call. The dispatch marker records the exact quote
-- and connector contract the create will carry (R1-05, R1-08).
-- R2-07: called with quote_info NULL before any supplier read, it runs only the Buyer/stock part (same locks)
-- and returns {"ok":true,"precheck":true} without writing a marker; the full call repeats every check.
CREATE FUNCTION public.procurement_prepare_dispatch(job_key uuid, worker text, generation bigint, approved text[],
  quote_info jsonb, connector_info jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  i public.procurement_intents;
  p public.procurement_policies;
  v public.plan_versions;
  controls public.procurement_controls;
  block text;
  spendable bigint;
  in_flight integer;
  quote_total bigint;
  reserved jsonb;
  window_seconds integer;
BEGIN
  PERFORM public.commerce_lock();
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"ok":false,"reason":"LEASE_LOST"}'; END IF;
  IF j.state<>'BUDGET_HELD' THEN RETURN jsonb_build_object('ok',false,'reason','STATE_'||j.state); END IF;
  SELECT * INTO STRICT i FROM public.procurement_intents WHERE id=j.intent_id FOR UPDATE;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton FOR SHARE;
  -- QA3-02: the emergency stop is reported before stop-new (an emergency also sets stop-new), as in R2.
  IF controls.emergency_connection_stop THEN RETURN '{"ok":false,"reason":"PRE_DISPATCH_EMERGENCY_STOP"}'; END IF;
  IF controls.stop_new_purchases THEN RETURN '{"ok":false,"reason":"PURCHASES_STOPPED"}'; END IF;
  IF i.state<>'OPEN' OR j.deadline_at<=clock_timestamp() THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED','INTENT_CLOSED');
    RETURN '{"ok":false,"reason":"INTENT_CLOSED","final":true}';
  END IF;
  IF i.kind='BUYER_DEMAND' THEN
    SELECT * INTO v FROM public.plan_versions WHERE id=i.plan_version_id;
    block := public.procurement_buyer_block(i);
    IF block IS NOT NULL THEN
      UPDATE public.procurement_intents SET state='UNFULFILLED',reason=block,updated_at=clock_timestamp() WHERE id=i.id;
      INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id) VALUES(i.id,'TERMS_CHANGED',i.bot_id,i.buyer_id)
        ON CONFLICT DO NOTHING;
      PERFORM public.procurement_finish_unsent(j,'CANCELLED',block);
      RETURN jsonb_build_object('ok',false,'reason',block,'final',true);
    END IF;
    -- Stock that became valid after the preparation is sold instead of buying more.
    reserved := public.telegram_reserve_core(i.bot_id,i.buyer_id,v.id,i.action_key,approved,i.realm,i.gateway_url,
      i.rollout,true,i.id);
    IF reserved IS NOT NULL THEN
      UPDATE public.procurement_intents SET state='READY',checkout_id=(reserved->>'id')::uuid,updated_at=clock_timestamp()
        WHERE id=i.id;
      INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id,checkout_id)
        VALUES(i.id,'SOURCE_READY',i.bot_id,i.buyer_id,(reserved->>'id')::uuid) ON CONFLICT DO NOTHING;
      PERFORM public.procurement_finish_unsent(j,'CANCELLED','STOCK_AVAILABLE');
      RETURN '{"ok":false,"reason":"STOCK_AVAILABLE","final":true}';
    END IF;
  END IF;
  IF quote_info IS NULL THEN RETURN '{"ok":true,"precheck":true}'; END IF;
  p := public.procurement_current_policy(j.account_id);
  block := public.procurement_policy_block(p,j.offer_id);
  IF block IS NULL AND p.currency<>j.currency THEN block := 'SCOPE_MISMATCH'; END IF;
  IF block IS NULL AND i.kind='BUYER_DEMAND' AND NOT p.buyer_demand_enabled THEN block := 'BUYER_DEMAND_DISABLED'; END IF;
  IF block IS NOT NULL THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED',block);
    RETURN jsonb_build_object('ok',false,'reason',block,'final',true);
  END IF;
  -- The quote carried by the create: validated, unexpired after the balance read, within the approved ceiling.
  IF jsonb_typeof(quote_info) IS DISTINCT FROM 'object'
    OR coalesce(quote_info->>'ref','') !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
    OR coalesce(quote_info->>'totalMinor','') !~ '^[0-9]{1,18}$' OR coalesce(quote_info->>'unitMinor','') !~ '^[0-9]{1,18}$'
    OR coalesce(quote_info->>'feeMinor','') !~ '^[0-9]{1,18}$' OR coalesce(quote_info->>'discountMinor','') !~ '^[0-9]{1,18}$'
    OR quote_info->>'currency' IS DISTINCT FROM j.currency
    OR coalesce(quote_info->>'expiresAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' THEN
    RETURN '{"ok":false,"reason":"QUOTE_UNUSABLE"}';
  END IF;
  IF (quote_info->>'expiresAt')::timestamptz<=clock_timestamp() THEN RETURN '{"ok":false,"reason":"QUOTE_EXPIRED"}'; END IF;
  quote_total := (quote_info->>'totalMinor')::bigint;
  IF quote_total<=0 OR quote_total>j.max_total_minor THEN RETURN '{"ok":false,"reason":"QUOTE_ABOVE_LIMIT"}'; END IF;
  IF jsonb_typeof(connector_info) IS DISTINCT FROM 'object'
    OR coalesce(connector_info->>'revision','') !~ '^[a-f0-9]{64}$'
    OR coalesce(connector_info->>'name','') !~ '^[a-z][a-z0-9_-]{0,39}$'
    OR length(coalesce(connector_info->>'endpoint','')) NOT BETWEEN 1 AND 300
    OR jsonb_typeof(connector_info->'idempotent') IS DISTINCT FROM 'boolean'
    OR coalesce(connector_info->>'windowSeconds','') !~ '^[0-9]{1,6}$' THEN
    RETURN '{"ok":false,"reason":"CONNECTOR_CONTRACT_INVALID"}';
  END IF;
  IF (connector_info->>'name') IS DISTINCT FROM (SELECT s.connector FROM public.procurement_accounts a
      JOIN public.procurement_suppliers s ON s.id=a.supplier_id WHERE a.id=j.account_id) THEN
    RETURN '{"ok":false,"reason":"CONNECTOR_MISMATCH"}';
  END IF;
  window_seconds := (connector_info->>'windowSeconds')::integer;
  PERFORM 1 FROM public.procurement_wallets WHERE id=j.wallet_id FOR UPDATE;
  block := public.procurement_cap_block(p,j.wallet_id,j.quantity,j.max_total_minor,i.buyer_id,j.id);
  IF block IS NOT NULL THEN RETURN jsonb_build_object('ok',false,'reason',block); END IF;
  SELECT count(*) INTO in_flight FROM public.procurement_jobs WHERE account_id=j.account_id AND id<>j.id
    AND state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN');
  IF in_flight>=p.max_concurrency THEN RETURN '{"ok":false,"reason":"CONCURRENCY_CAP"}'; END IF;
  spendable := public.procurement_spendable(j.wallet_id,p.balance_max_age_seconds,j.id);
  IF spendable IS NULL THEN RETURN '{"ok":false,"reason":"BALANCE_STALE"}'; END IF;
  IF spendable<j.max_total_minor THEN RETURN '{"ok":false,"reason":"INSUFFICIENT_BALANCE"}'; END IF;
  UPDATE public.procurement_jobs SET state='DISPATCH_PREPARED',dispatch_prepared_at=clock_timestamp(),attempt=attempt+1,
    dispatch_policy_id=p.id,dispatch_connector=connector_info->>'name',
    dispatch_connector_revision=connector_info->>'revision',dispatch_endpoint=connector_info->>'endpoint',
    dispatch_idempotency_until=CASE WHEN (connector_info->>'idempotent')::boolean AND window_seconds>0
      THEN clock_timestamp()+make_interval(secs=>window_seconds) END,
    dispatch_quote=jsonb_build_object('ref',quote_info->>'ref','totalMinor',quote_info->>'totalMinor',
      'unitMinor',quote_info->>'unitMinor','feeMinor',quote_info->>'feeMinor','discountMinor',quote_info->>'discountMinor',
      'currency',quote_info->>'currency','expiresAt',quote_info->>'expiresAt'),
    updated_at=clock_timestamp() WHERE id=j.id;
  RETURN jsonb_build_object('ok',true,'policyRevision',p.revision);
END $$;

-- Charges above the approved ceiling are recorded as reported and stop new purchases.
CREATE FUNCTION public.procurement_note_charge(j public.procurement_jobs, charged bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF charged IS NULL THEN RETURN; END IF;
  UPDATE public.procurement_jobs SET charged_minor=charged,overrun=overrun OR charged>max_total_minor WHERE id=j.id;
  UPDATE public.procurement_holds SET actual_minor=charged,updated_at=clock_timestamp() WHERE job_id=j.id;
  IF charged>j.max_total_minor AND NOT (SELECT stop_new_purchases FROM public.procurement_controls WHERE singleton) THEN
    UPDATE public.procurement_controls SET stop_new_purchases=true,reason='SUPPLIER_OVERRUN',updated_by=NULL,
      updated_at=clock_timestamp() WHERE singleton;
    INSERT INTO public.procurement_control_events(stop_new_purchases,emergency_connection_stop,reason)
      SELECT true,emergency_connection_stop,'SUPPLIER_OVERRUN '||j.reference FROM public.procurement_controls WHERE singleton;
  END IF;
END $$;

-- Close a definitively failed purchase: no debit is proven to exist (R1-06).
CREATE FUNCTION public.procurement_close_rejected(j public.procurement_jobs) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE public.procurement_jobs SET state='REJECTED_FINAL',dispatched_at=coalesce(dispatched_at,clock_timestamp()),
    last_reason='SUPPLIER_REJECTED',lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=j.id;
  UPDATE public.procurement_holds SET state='RELEASED',updated_at=clock_timestamp() WHERE job_id=j.id;
  UPDATE public.procurement_job_items SET state='MISSING',reason='SUPPLIER_REJECTED',updated_at=clock_timestamp()
    WHERE job_id=j.id AND state='PENDING';
  UPDATE public.procurement_intents SET state='FAILED',reason='SUPPLIER_REJECTED',updated_at=clock_timestamp()
    WHERE id=j.intent_id AND state='OPEN';
  INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id)
    SELECT id,'PREPARATION_FAILED',bot_id,buyer_id FROM public.procurement_intents WHERE id=j.intent_id AND kind='BUYER_DEMAND'
    ON CONFLICT DO NOTHING;
END $$;

-- outcome NOT_SENT: the worker stopped at its gate after the marker and never called create (R1-09).
CREATE FUNCTION public.procurement_record_dispatch(job_key uuid, worker text, generation bigint, outcome text,
  order_ref text, status text, charged bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"ok":false,"reason":"LEASE_LOST"}'; END IF;
  IF j.state<>'DISPATCH_PREPARED' OR outcome IS NULL OR outcome NOT IN ('ACCEPTED','REJECTED_FINAL','UNKNOWN','NOT_SENT') THEN
    RETURN '{"ok":false,"reason":"STATE"}';
  END IF;
  IF outcome='NOT_SENT' THEN
    IF j.dispatched_at IS NOT NULL OR j.supplier_order_id IS NOT NULL OR j.last_reason='REPLAY_SAME_REFERENCE' THEN
      RETURN '{"ok":false,"reason":"STATE"}';
    END IF;
    UPDATE public.procurement_jobs SET state='BUDGET_HELD',dispatch_prepared_at=NULL,dispatch_connector=NULL,
      dispatch_connector_revision=NULL,dispatch_endpoint=NULL,dispatch_idempotency_until=NULL,dispatch_quote=NULL,
      dispatch_policy_id=NULL,last_reason='NOT_SENT',updated_at=clock_timestamp() WHERE id=j.id;
    RETURN '{"ok":true,"state":"BUDGET_HELD"}';
  END IF;
  IF outcome='REJECTED_FINAL' THEN
    -- The connector contract: a definitive rejection is a refusal without any charge.
    PERFORM public.procurement_close_rejected(j);
    RETURN '{"ok":true,"state":"REJECTED_FINAL"}';
  END IF;
  UPDATE public.procurement_jobs SET state=CASE outcome WHEN 'ACCEPTED' THEN 'DISPATCHED' ELSE 'UNKNOWN' END,
    dispatched_at=clock_timestamp(),supplier_order_id=coalesce(order_ref,supplier_order_id),supplier_status=status,
    last_reason=CASE outcome WHEN 'UNKNOWN' THEN 'CREATE_OUTCOME_UNKNOWN' END,updated_at=clock_timestamp() WHERE id=j.id;
  PERFORM public.procurement_note_charge(j,charged);
  RETURN jsonb_build_object('ok',true,'state',CASE outcome WHEN 'ACCEPTED' THEN 'DISPATCHED' ELSE 'UNKNOWN' END);
END $$;

-- Lookup by stable reference.
-- R1-05: create is replayed only when the dispatch marker recorded an idempotency guarantee from the same
-- connector revision and its window is still open, and only through the policy/stop/intent gates.
-- R1-06: REJECTED releases the hold only with an explicit zero charge.
-- R1-12: unproven outcomes (not found, conflicts, rejected without charge proof) are bounded by max_lookups and
-- the deadline; a found order still delivering is bounded by the deadline. At the bound the job moves to
-- RECONCILE_REVIEW with its hold kept and is no longer claimed.
CREATE FUNCTION public.procurement_record_lookup(job_key uuid, worker text, generation bigint, is_found boolean,
  order_ref text, status text, charged bigint, connector_revision text, max_lookups integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  i public.procurement_intents;
  controls public.procurement_controls;
  why text;
BEGIN
  IF is_found IS NULL OR max_lookups IS NULL OR max_lookups<1 THEN RAISE EXCEPTION 'Invalid lookup' USING ERRCODE='22023'; END IF;
  why := NULL;
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"action":"STOP","reason":"LEASE_LOST"}'; END IF;
  IF j.state NOT IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED') THEN
    RETURN '{"action":"STOP","reason":"STATE"}';
  END IF;
  UPDATE public.procurement_jobs SET lookup_attempts=lookup_attempts+1,updated_at=clock_timestamp() WHERE id=j.id
    RETURNING * INTO j;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton;
  IF NOT is_found THEN
    IF j.state IN ('DISPATCHED','PENDING','RECEIVED') THEN
      -- The supplier previously acknowledged this order. Absence now is a conflict, not a failure.
      UPDATE public.procurement_jobs SET state='UNKNOWN',review_required=true,last_reason='LOOKUP_CONFLICT' WHERE id=j.id;
      why := 'LOOKUP_CONFLICT';
    ELSE
      -- R2-02: a replay is itself bounded by max_lookups: at the bound the job goes to review instead.
      -- R2-06: the replay must meet every send condition now (procurement_send_block); the gate rechecks them
      -- right before the create. Otherwise the marker stays and the job only looks up.
      IF j.lookup_attempts<max_lookups AND j.dispatch_connector_revision IS NOT DISTINCT FROM connector_revision
        AND connector_revision IS NOT NULL AND j.supplier_order_id IS NULL THEN
        UPDATE public.procurement_jobs SET state='DISPATCH_PREPARED',last_reason='REPLAY_SAME_REFERENCE' WHERE id=j.id
          RETURNING * INTO j;
        why := public.procurement_send_block(j,'replay');
        IF why IS NULL THEN RETURN '{"action":"REPLAY"}'; END IF;
      END IF;
      UPDATE public.procurement_jobs SET state='UNKNOWN',last_reason='NOT_FOUND_UNPROVEN' WHERE id=j.id;
      why := 'NOT_FOUND_UNPROVEN';
    END IF;
  ELSIF j.supplier_order_id IS NOT NULL AND order_ref IS DISTINCT FROM j.supplier_order_id THEN
    UPDATE public.procurement_jobs SET review_required=true,last_reason='ORDER_ID_CONFLICT' WHERE id=j.id;
    why := 'ORDER_ID_CONFLICT';
  ELSIF status='REJECTED' THEN
    PERFORM public.procurement_note_charge(j,charged);
    UPDATE public.procurement_jobs SET supplier_order_id=order_ref,supplier_status=status,
      dispatched_at=coalesce(dispatched_at,clock_timestamp()) WHERE id=j.id RETURNING * INTO j;
    IF charged=0 THEN
      PERFORM public.procurement_close_rejected(j);
      RETURN '{"action":"STOP","reason":"SUPPLIER_REJECTED"}';
    END IF;
    -- Rejected with an unknown or non-zero charge: the hold stays, settlement waits for evidence.
    UPDATE public.procurement_jobs SET state='UNKNOWN',review_required=true,
      last_reason=CASE WHEN charged IS NULL THEN 'REJECTED_CHARGE_UNPROVEN' ELSE 'REJECTED_AFTER_CHARGE' END WHERE id=j.id;
    why := CASE WHEN charged IS NULL THEN 'REJECTED_CHARGE_UNPROVEN' ELSE 'REJECTED_AFTER_CHARGE' END;
  ELSE
    -- Found and progressing: bounded by the job deadline rather than the unproven-lookup budget.
    IF j.deadline_at<=clock_timestamp() THEN why := 'DELIVERY_OVERDUE'; END IF;
    UPDATE public.procurement_jobs SET supplier_order_id=order_ref,supplier_status=status,
      dispatched_at=coalesce(dispatched_at,clock_timestamp()),
      state=CASE WHEN j.state IN ('DISPATCH_PREPARED','DISPATCHED','UNKNOWN') THEN 'PENDING' ELSE j.state END,
      last_reason=CASE WHEN why IS NULL THEN NULL ELSE last_reason END WHERE id=j.id RETURNING * INTO j;
    PERFORM public.procurement_note_charge(j,charged);
    IF why IS NULL THEN RETURN '{"action":"FETCH"}'; END IF;
  END IF;
  -- Waiting outcome. Bound the automatic reconciliation by attempts and deadline; the hold stays.
  IF j.lookup_attempts>=max_lookups OR j.deadline_at<=clock_timestamp() THEN
    UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,
      last_reason=left(why||'_REVIEW',80),lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=j.id;
    RETURN jsonb_build_object('action','STOP','reason','RECONCILE_REVIEW');
  END IF;
  RETURN jsonb_build_object('action','WAIT','reason',why);
END $$;

-- Receipt append (R1-07). Accepted only from a worker/generation that held this job, for the job's own
-- reference and supplier account, after a dispatch marker. A fenced worker may still append. The same
-- supplier item with different content is recorded as a conflict and blocks automatic import.
CREATE FUNCTION public.procurement_store_delivery(job_key uuid, worker text, generation bigint, job_reference text,
  supplier_account text, item_ref text, source_key uuid, item_sku text, account_ref text, quota_ref text, expires timestamptz,
  encrypted bytea, iv bytea, tag bytea, encryption_version text, credential_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  existing public.procurement_deliveries;
  inserted boolean;
BEGIN
  IF job_key IS NULL OR worker IS NULL OR generation IS NULL OR job_reference IS NULL OR supplier_account IS NULL
    OR item_ref IS NULL OR credential_digest IS NULL THEN RETURN false; END IF;
  -- R2-03: appends for one job serialize on the job row, like import (which holds it while importing), so a
  -- concurrent append always sees the winning receipt and a conflict is recorded before any import uses it.
  PERFORM 1 FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.procurement_jobs j
      JOIN public.procurement_accounts a ON a.id=j.account_id
      JOIN public.procurement_attempts t ON t.job_id=j.id AND t.fencing=generation AND t.worker=procurement_store_delivery.worker
      WHERE j.id=job_key AND j.reference=job_reference AND a.external_ref=supplier_account
        AND j.dispatch_prepared_at IS NOT NULL) THEN RETURN false; END IF;
  SELECT * INTO existing FROM public.procurement_deliveries WHERE job_id=job_key AND supplier_item_id=item_ref;
  IF NOT FOUND THEN
    INSERT INTO public.procurement_deliveries(job_id,supplier_item_id,source_id,sku,upstream_account,quota_resource,valid_until,
      credential,nonce,auth_tag,key_version,fingerprint,recorded_by,recorded_fencing)
    VALUES(job_key,item_ref,source_key,item_sku,account_ref,quota_ref,expires,encrypted,iv,tag,encryption_version,credential_digest,
      worker,generation)
    ON CONFLICT (job_id,supplier_item_id) DO NOTHING
    RETURNING true INTO inserted;
    IF inserted THEN RETURN true; END IF;
    -- Lost a race anyway: compare with the row that won, in a fresh statement.
    SELECT * INTO STRICT existing FROM public.procurement_deliveries WHERE job_id=job_key AND supplier_item_id=item_ref;
  END IF;
  IF (existing.sku,existing.upstream_account,existing.quota_resource,existing.valid_until,existing.fingerprint)
    IS NOT DISTINCT FROM (item_sku,account_ref,quota_ref,expires,credential_digest::char(64)) THEN RETURN true; END IF;
  INSERT INTO public.procurement_delivery_conflicts(job_id,supplier_item_id,fingerprint,recorded_by,recorded_fencing)
    VALUES(job_key,item_ref,credential_digest,worker,generation) ON CONFLICT DO NOTHING;
  -- A conflict that arrives after the item was imported cannot undo the import; it flags the job for review.
  UPDATE public.procurement_jobs SET review_required=true,last_reason='RECEIPT_CONFLICT',updated_at=clock_timestamp()
    WHERE id=job_key;
  RETURN false;
END $$;

-- Import each received resource exactly once through the canonical Source path, then continue checkout.
CREATE FUNCTION public.procurement_import(job_key uuid, worker text, generation bigint, approved text[], delivery_complete boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  i public.procurement_intents;
  offer public.procurement_offers;
  p public.procurement_policies;
  supplier public.procurement_suppliers;
  provider_policy public.source_provider_policies;
  d public.procurement_deliveries;
  item public.procurement_job_items;
  actor uuid;
  profile uuid;
  verdict jsonb;
  eligible boolean;
  outcome text;
  why text;
  allowance uuid;
  kind text;
  checked timestamptz;
  hold_window integer;
  imported integer := 0;
  reserved jsonb;
  remaining integer;
  ready integer;
  method text;
  env_block text;
  quote jsonb;
  previous_horizon text;
BEGIN
  PERFORM public.commerce_lock();
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"ok":false,"reason":"LEASE_LOST"}'; END IF;
  IF j.state NOT IN ('PENDING','RECEIVED','DISPATCHED') THEN RETURN jsonb_build_object('ok',false,'reason','STATE_'||j.state); END IF;
  -- R1-07: conflicting receipts for one supplier item stop automatic import until reviewed.
  IF EXISTS (SELECT 1 FROM public.procurement_delivery_conflicts WHERE job_id=j.id) THEN
    UPDATE public.procurement_jobs SET review_required=true,last_reason='RECEIPT_CONFLICT' WHERE id=j.id;
    RETURN '{"ok":false,"reason":"RECEIPT_CONFLICT"}';
  END IF;
  SELECT * INTO STRICT i FROM public.procurement_intents WHERE id=j.intent_id FOR UPDATE;
  SELECT * INTO STRICT offer FROM public.procurement_offers WHERE id=j.offer_id;
  SELECT * INTO STRICT supplier FROM public.procurement_suppliers WHERE id=offer.supplier_id;
  SELECT * INTO STRICT p FROM public.procurement_policies WHERE id=coalesce(j.dispatch_policy_id,j.policy_id);
  actor := p.approved_by;
  SELECT * INTO provider_policy FROM public.source_provider_policies WHERE (provider,realm)=(offer.provider,offer.realm);
  -- R1-02: the evidence method follows the registered supplier. Fixture/sandbox resources are synthetic and can only
  -- reach synthetic (test) stock. LIVE resources are never auto-reviewed in R2: no reviewed real connector exists,
  -- so they stay in the inbox for Owner review.
  env_block := public.procurement_environment_block(offer.id);
  method := CASE WHEN supplier.environment IN ('FIXTURE','SANDBOX') THEN 'SYNTHETIC_FIXTURE' END;
  -- R1-03: imported resources become stock only if every evidence covers the sale horizon.
  previous_horizon := current_setting('shoptns.evidence_horizon',true);
  PERFORM set_config('shoptns.evidence_horizon','on',true);
  SELECT c.hold_seconds INTO hold_window FROM public.checkout_policies c ORDER BY revision DESC LIMIT 1;
  FOR d IN SELECT x.* FROM public.procurement_deliveries x WHERE x.job_id=j.id
    AND NOT EXISTS (SELECT 1 FROM public.procurement_job_items it WHERE it.job_id=j.id AND it.supplier_item_id=x.supplier_item_id)
    ORDER BY x.recorded_at,x.supplier_item_id
  LOOP
    SELECT * INTO item FROM public.procurement_job_items WHERE job_id=j.id AND state='PENDING' ORDER BY ordinal LIMIT 1 FOR UPDATE;
    EXIT WHEN NOT FOUND;
    outcome := NULL; why := NULL; allowance := NULL;
    IF d.sku IS DISTINCT FROM offer.sku THEN outcome := 'FAILED'; why := 'SKU_MISMATCH';
    ELSIF d.valid_until<=clock_timestamp() THEN outcome := 'FAILED'; why := 'EXPIRED_ON_DELIVERY';
    ELSIF EXISTS (SELECT 1 FROM public.sources s WHERE s.fingerprint=d.fingerprint) THEN outcome := 'DUPLICATE'; why := 'CREDENTIAL_ALREADY_IMPORTED';
    ELSIF provider_policy.provider IS NULL OR NOT provider_policy.enabled THEN outcome := 'QUARANTINED'; why := 'PROVIDER_POLICY_DISABLED';
    ELSIF env_block IS NOT NULL THEN outcome := 'QUARANTINED'; why := env_block;
    ELSIF method IS NULL THEN outcome := 'QUARANTINED'; why := 'LIVE_REVIEW_REQUIRED';
    ELSIF EXISTS (SELECT 1 FROM public.source_allowance_units u WHERE (u.provider,u.realm,u.scope_type,u.resource_id)=
      (offer.provider,offer.realm,provider_policy.scope_type,d.quota_resource)) THEN
      -- Another credential on an existing quota is an alias, never additional capacity.
      outcome := 'DUPLICATE'; why := 'SHARED_QUOTA';
    END IF;
    IF outcome IS NULL THEN
     BEGIN
      PERFORM public.source_import_unverified(d.source_id,left(offer.title||' · '||j.reference||' #'||item.ordinal,200),
        supplier.code,offer.base_url,'EXTERNAL_PURCHASED',offer.models,d.valid_until,100,d.credential,d.nonce,d.auth_tag,
        d.key_version,d.fingerprint);
      -- QA-08: provenance in the canonical supplier reference, not only in the Source name.
      PERFORM public.source_record_intake(d.source_id,offer.product_id,NULL,
        left(supplier.code||':'||coalesce(j.supplier_order_id,j.reference)||':'||d.supplier_item_id,160));
      PERFORM public.source_associate_identity(d.source_id,offer.provider,offer.realm,provider_policy.scope_type,
        CASE WHEN provider_policy.scope_type='ACCOUNT' THEN d.quota_resource ELSE d.upstream_account END,
        d.quota_resource,offer.adapter,offer.adapter_version,actor);
      profile := public.source_submit_profile(d.source_id,offer.product_id,offer.plan_version_ids,offer.capabilities,
        offer.usage_allowance_ref,offer.reset_policy_ref,d.valid_until,offer.mapped_model_ids,offer.mapped_upstream_ids,actor);
      FOREACH kind IN ARRAY ARRAY['IDENTITY','INDEPENDENCE','PRODUCT_TIER',
        CASE WHEN cardinality(offer.mapped_model_ids)=0 THEN 'RESPONSES_PROTOCOL' ELSE 'MODEL_MAPPINGS' END,
        'AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION']
      LOOP
        PERFORM public.source_submit_evidence(d.source_id,profile,kind,method,
          encode(sha256(convert_to(jsonb_build_array(kind,j.reference,d.supplier_item_id,d.fingerprint,p.id)::text,'UTF8')),'hex'),
          d.recorded_at,least(d.valid_until,d.recorded_at+make_interval(secs=>provider_policy.max_evidence_age_seconds)),actor);
      END LOOP;
      PERFORM public.source_review_profile(d.source_id,profile,'APPROVED','REVIEWED',actor);
      -- B03 (R5): while re-verification is enabled, a synthetic purchased resource is enrolled for periodic
      -- rechecks of its supplier item before eligibility is decided.
      IF (public.source_recheck_current_settings()).enabled THEN
        INSERT INTO public.source_recheck_targets(source_id,supplier_id,external_ref,origin)
          VALUES(d.source_id,supplier.id,d.supplier_item_id,'PROCUREMENT_IMPORT') ON CONFLICT DO NOTHING;
      END IF;
      SELECT b.allowance_id INTO allowance FROM public.source_identity_bindings b WHERE b.source_id=d.source_id;
      checked := clock_timestamp();
      eligible := false;
      FOR verdict IN SELECT public.commerce_compatibility_at(d.source_id,v,approved,checked,hold_window)
        FROM unnest(offer.plan_version_ids) v
      LOOP
        eligible := eligible OR coalesce((verdict->>'preliminaryCandidate')::boolean,false);
      END LOOP;
      outcome := CASE WHEN eligible THEN 'READY' ELSE 'QUARANTINED' END;
      why := CASE WHEN eligible THEN NULL ELSE 'NOT_ELIGIBLE_FOR_OFFER_PLANS' END;
      -- R2-01: a quarantined resource keeps its receipt, provenance and Source row, but the Source is disabled
      -- through the canonical lifecycle so no Commerce path (legacy test reserve, pilot, quote, public stock)
      -- can sell it. Only an Owner review can enable it again.
      IF NOT eligible THEN PERFORM public.source_disable(d.source_id); END IF;
      imported := imported+1;
     EXCEPTION WHEN sqlstate '22023' OR sqlstate '23514' OR sqlstate '23505' OR sqlstate 'P0002' THEN
      -- Canonical import refused the resource. Nothing from this item persists; it stays out of stock.
      outcome := 'QUARANTINED'; why := left('IMPORT_REFUSED_'||SQLSTATE,80); allowance := NULL;
     END;
    END IF;
    UPDATE public.procurement_job_items SET state=outcome,supplier_item_id=d.supplier_item_id,
      source_id=CASE WHEN outcome='READY' OR (outcome='QUARANTINED' AND why='NOT_ELIGIBLE_FOR_OFFER_PLANS') THEN d.source_id END,
      allowance_id=allowance,valid_until=d.valid_until,reason=why,updated_at=clock_timestamp() WHERE id=item.id;
  END LOOP;
  SELECT count(*) FILTER (WHERE state='PENDING'),count(*) FILTER (WHERE state='READY') INTO remaining,ready
    FROM public.procurement_job_items WHERE job_id=j.id;
  -- Buyer demand: reserve one unit before any invoice, in this transaction, through the normal checkout path.
  IF i.kind='BUYER_DEMAND' AND i.state='OPEN' AND ready>0 THEN
    reserved := public.telegram_reserve_core(i.bot_id,i.buyer_id,i.plan_version_id,i.action_key,approved,i.realm,i.gateway_url,
      i.rollout,true,i.id);
    IF reserved IS NOT NULL THEN
      UPDATE public.procurement_intents SET state='READY',checkout_id=(reserved->>'id')::uuid,updated_at=clock_timestamp()
        WHERE id=i.id;
      INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id,checkout_id)
        VALUES(i.id,'SOURCE_READY',i.bot_id,i.buyer_id,(reserved->>'id')::uuid) ON CONFLICT DO NOTHING;
    ELSE
      -- The received unit stays in external stock. The Buyer must confirm the current terms again.
      UPDATE public.procurement_intents SET state='UNFULFILLED',reason='TERMS_OR_SCOPE_CHANGED',updated_at=clock_timestamp()
        WHERE id=i.id;
      INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id)
        VALUES(i.id,'TERMS_CHANGED',i.bot_id,i.buyer_id) ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.procurement_deliveries x WHERE x.job_id=j.id
    AND NOT EXISTS (SELECT 1 FROM public.procurement_job_items it WHERE it.job_id=j.id AND it.supplier_item_id=x.supplier_item_id)) THEN
    -- More resources than ordered: kept in the inbox, never imported, flagged for review.
    UPDATE public.procurement_jobs SET review_required=true,last_reason='EXCESS_DELIVERY' WHERE id=j.id;
  END IF;
  IF delivery_complete THEN
    -- The supplier declared the order complete. Undelivered units are missing, not pending.
    UPDATE public.procurement_job_items SET state='MISSING',reason='NOT_DELIVERED',updated_at=clock_timestamp()
      WHERE job_id=j.id AND state='PENDING';
    SELECT * INTO STRICT j FROM public.procurement_jobs WHERE id=j.id;
    IF j.charged_minor IS NULL THEN
      -- R1-06: delivery is closed but no charge evidence exists. The hold stays HELD, nothing is settled at an
      -- assumed amount, and the job keeps reconciling (bounded) until the supplier reports the charge.
      UPDATE public.procurement_jobs SET state='RECEIVED',last_reason='AWAITING_CHARGE',
        review_required=review_required OR ready=0 OR remaining>0,updated_at=clock_timestamp() WHERE id=j.id;
    ELSIF j.overrun THEN
      -- R2-05: the supplier debited more than the confirmed maximum. Nothing is settled: the hold stays HELD
      -- with the reported charge, new purchases are already stopped, and the job waits for Owner review.
      UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,last_reason='CHARGE_ABOVE_APPROVED',
        lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=j.id;
    ELSE
      quote := j.dispatch_quote;
      -- Allocate the actual charge and the quoted fee/discount over the ordered units; totals reconcile exactly.
      UPDATE public.procurement_job_items it SET
        actual_minor=j.charged_minor/j.quantity+CASE WHEN it.ordinal<=j.charged_minor%j.quantity THEN 1 ELSE 0 END,
        fee_minor=coalesce((quote->>'feeMinor')::bigint,0)/j.quantity
          +CASE WHEN it.ordinal<=coalesce((quote->>'feeMinor')::bigint,0)%j.quantity THEN 1 ELSE 0 END,
        discount_minor=coalesce((quote->>'discountMinor')::bigint,0)/j.quantity
          +CASE WHEN it.ordinal<=coalesce((quote->>'discountMinor')::bigint,0)%j.quantity THEN 1 ELSE 0 END
        WHERE it.job_id=j.id;
      UPDATE public.procurement_jobs SET state=CASE WHEN ready>0 THEN 'ELIGIBLE' ELSE 'QUARANTINED' END,
        review_required=review_required OR ready=0 OR overrun OR remaining>0,
        last_reason=CASE WHEN last_reason='AWAITING_CHARGE' THEN NULL ELSE last_reason END,
        lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
        WHERE id=j.id;
      UPDATE public.procurement_holds SET state='SETTLED',actual_minor=j.charged_minor,updated_at=clock_timestamp()
        WHERE job_id=j.id AND state='HELD';
    END IF;
    IF i.kind='ADMIN_BATCH' THEN
      UPDATE public.procurement_intents SET state='CLOSED',updated_at=clock_timestamp() WHERE id=i.id AND state='OPEN';
    ELSIF ready=0 THEN
      UPDATE public.procurement_intents SET state='FAILED',reason='NO_ELIGIBLE_RESOURCE',updated_at=clock_timestamp()
        WHERE id=i.id AND state='OPEN';
      INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id) VALUES(i.id,'PREPARATION_FAILED',i.bot_id,i.buyer_id)
        ON CONFLICT DO NOTHING;
    END IF;
  ELSIF (SELECT count(*) FROM public.procurement_deliveries WHERE job_id=j.id)>0 THEN
    UPDATE public.procurement_jobs SET state='RECEIVED',updated_at=clock_timestamp() WHERE id=j.id AND state<>'RECEIVED';
  END IF;
  PERFORM set_config('shoptns.evidence_horizon',coalesce(previous_horizon,''),true);
  RETURN jsonb_build_object('ok',true,'imported',imported,'remaining',remaining,'ready',ready,
    'awaitingCharge',delivery_complete AND (SELECT charged_minor IS NULL FROM public.procurement_jobs WHERE id=j.id));
END $$;

CREATE FUNCTION public.procurement_release(job_key uuid, worker text, generation bigint, delay_seconds integer, why text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN false; END IF;
  -- QA-02/R1-12: a job that may have reached the supplier and is past its deadline stops automatic
  -- reconciliation here too, so failing lookup reads (timeouts, 5xx) cannot poll forever. The hold stays.
  IF j.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED') AND j.deadline_at<=clock_timestamp() THEN
    UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,lease_owner=NULL,lease_expires_at=NULL,
      last_reason=left(coalesce(why,'DEADLINE')||'_REVIEW',80),updated_at=clock_timestamp() WHERE id=j.id;
    RETURN true;
  END IF;
  UPDATE public.procurement_jobs SET lease_owner=NULL,lease_expires_at=NULL,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(greatest(delay_seconds,0),86400)),
    last_reason=coalesce(left(why,80),last_reason),
    updated_at=clock_timestamp() WHERE id=j.id;
  RETURN true;
END $$;

CREATE FUNCTION public.procurement_extend(job_key uuid, worker text, generation bigint, lease_seconds integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL OR (lease_seconds BETWEEN 2 AND 600) IS DISTINCT FROM true THEN RETURN false; END IF;
  UPDATE public.procurement_jobs SET lease_expires_at=clock_timestamp()+make_interval(secs=>lease_seconds) WHERE id=j.id;
  RETURN true;
END $$;

-- READY intents whose reservation lapsed return to the stock without another purchase.
CREATE FUNCTION public.procurement_maintain_intents() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE closed integer;
BEGIN
  UPDATE public.procurement_intents i SET state='CLOSED',updated_at=clock_timestamp()
    FROM public.commerce_orders o WHERE o.id=i.checkout_id AND i.state='READY' AND o.status<>'PENDING_PAYMENT';
  GET DIAGNOSTICS closed = ROW_COUNT;
  RETURN closed;
END $$;

-- ---------------------------------------------------------------------------
-- B03 (R5) re-verification: Owner configuration and worker path. Owner functions are not granted to any role.
-- ---------------------------------------------------------------------------
-- R6 (R5-03): an enabled revision must keep hold + threshold + retry below the maximum evidence age of every enrolled
-- Source (source_recheck_window); otherwise it is refused and the previous revision stays in force.
-- R7 (R6-01): floor (min_pause_seconds, default 60) must be a positive number of seconds; zero, negative or NULL is
-- refused and the previous revision stays in force.
CREATE FUNCTION public.source_recheck_configure(is_enabled boolean, lead integer, lead_share integer, pause integer, retry integer,
  floor integer DEFAULT 60)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE added integer;
BEGIN
  IF (floor BETWEEN 1 AND 86400) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Recheck pause must be positive' USING ERRCODE='22023',
      HINT='min_pause_seconds must be between 1 and 86400 seconds';
  END IF;
  PERFORM pg_advisory_xact_lock(725190133);
  INSERT INTO public.source_recheck_settings(revision,enabled,lead_seconds,lead_percent,min_interval_seconds,retry_seconds,
      min_pause_seconds)
    SELECT coalesce(max(revision),0)+1,is_enabled,lead,lead_share,pause,retry,floor FROM public.source_recheck_settings
  RETURNING revision INTO added;
  IF is_enabled AND EXISTS (SELECT 1 FROM public.source_recheck_targets t
    JOIN public.source_identity_bindings b ON b.source_id=t.source_id
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm)
    WHERE NOT public.source_recheck_window(p.max_evidence_age_seconds)) THEN
    RAISE EXCEPTION 'Recheck window exceeds the evidence age' USING ERRCODE='23514',
      HINT='hold + max(lead_seconds, lead_percent% of the maximum evidence age) + retry_seconds must stay below the maximum evidence age';
  END IF;
  RETURN added;
END $$;

-- Owner registry CLI only: enroll a MANUAL Source for re-verification through a FIXTURE/SANDBOX supplier connector.
-- LIVE suppliers and nonsynthetic realms are refused (no reviewed real connector exists).
CREATE FUNCTION public.source_recheck_enroll(source_key uuid, supplier_code text, reference text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  supplier public.procurement_suppliers;
  existing public.source_recheck_targets;
BEGIN
  SELECT * INTO supplier FROM public.procurement_suppliers WHERE code=supplier_code;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
  IF supplier.environment NOT IN ('FIXTURE','SANDBOX') OR NOT EXISTS (SELECT 1 FROM public.sources s
    JOIN public.source_identity_bindings b ON b.source_id=s.id
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm) AND p.synthetic
    WHERE s.id=source_key AND s.source_type='MANUAL') THEN
    RAISE EXCEPTION 'Source not renewable' USING ERRCODE='23514';
  END IF;
  IF (public.source_recheck_current_settings()).enabled AND NOT EXISTS (SELECT 1 FROM public.source_identity_bindings b
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm)
    WHERE b.source_id=source_key AND public.source_recheck_window(p.max_evidence_age_seconds)) THEN
    RAISE EXCEPTION 'Recheck window exceeds the evidence age' USING ERRCODE='23514';
  END IF;
  SELECT * INTO existing FROM public.source_recheck_targets WHERE source_id=source_key;
  IF FOUND THEN
    IF (existing.supplier_id,existing.external_ref)<>(supplier.id,reference) THEN
      RAISE EXCEPTION 'Immutable recheck enrollment' USING ERRCODE='23514';
    END IF;
    RETURN source_key;
  END IF;
  INSERT INTO public.source_recheck_targets(source_id,supplier_id,external_ref,origin)
    VALUES(source_key,supplier.id,reference,'OWNER_REGISTRY');
  RETURN source_key;
END $$;

-- Picks one due Source: enrolled, renewable, in stock (ACTIVE) or serving a customer, current approved profile, a
-- valid recheck window, and effective evidence ending within hold + threshold + retry (R6: one retry of headroom
-- before renewal coverage of new sales would lapse). Emergency stop or disabled settings: nothing is claimed.
CREATE FUNCTION public.procurement_recheck_claim(worker text, lease_seconds integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  settings public.source_recheck_settings;
  t public.source_recheck_targets;
  profile uuid;
  hold integer;
  attempt uuid;
  supplier public.procurement_suppliers;
  now_at timestamptz := clock_timestamp();
BEGIN
  IF (length(worker) BETWEEN 1 AND 160 AND lease_seconds BETWEEN 2 AND 600) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid worker lease' USING ERRCODE='22023';
  END IF;
  IF (SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton) THEN RETURN NULL; END IF;
  settings := public.source_recheck_current_settings();
  IF settings.enabled IS DISTINCT FROM true THEN RETURN NULL; END IF;
  SELECT c.hold_seconds INTO hold FROM public.checkout_policies c ORDER BY c.revision DESC LIMIT 1;
  SELECT x.* INTO t FROM public.source_recheck_targets x
    JOIN public.procurement_suppliers sp ON sp.id=x.supplier_id AND sp.environment IN ('FIXTURE','SANDBOX')
    JOIN public.sources s ON s.id=x.source_id
    JOIN public.source_readiness r ON r.source_id=x.source_id
    JOIN public.source_identity_bindings b ON b.source_id=x.source_id
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm) AND p.synthetic AND p.enabled
    WHERE (x.lease_owner IS NULL OR x.lease_expires_at<=now_at) AND (x.next_check_at IS NULL OR x.next_check_at<=now_at)
      AND public.source_recheck_window(p.max_evidence_age_seconds)
      AND EXISTS (SELECT 1 FROM public.source_profile_reviews v WHERE v.profile_id=r.current_profile_id AND v.verdict='APPROVED')
      AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews v WHERE v.profile_id=r.current_profile_id AND v.verdict='REJECTED')
      AND (s.status='ACTIVE' OR EXISTS (SELECT 1 FROM public.source_assignments a WHERE a.source_id=x.source_id AND a.ended_at IS NULL))
      AND coalesce((SELECT min(e.valid_until) FROM public.source_effective_evidence(r.current_profile_id,now_at) e),'-infinity')
        <now_at+make_interval(secs=>coalesce(hold,0)+public.source_recheck_threshold(p.max_evidence_age_seconds)
          +settings.retry_seconds)
    ORDER BY x.next_check_at NULLS FIRST,x.source_id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT current_profile_id INTO STRICT profile FROM public.source_readiness WHERE source_id=t.source_id;
  UPDATE public.source_recheck_targets SET lease_owner=worker,lease_expires_at=now_at+make_interval(secs=>lease_seconds),
    fencing=fencing+1 WHERE source_id=t.source_id RETURNING * INTO t;
  INSERT INTO public.source_recheck_attempts(source_id,profile_id,fencing,worker) VALUES(t.source_id,profile,t.fencing,worker)
    RETURNING id INTO attempt;
  SELECT * INTO STRICT supplier FROM public.procurement_suppliers WHERE id=t.supplier_id;
  RETURN jsonb_build_object('sourceId',t.source_id,'attemptId',attempt,'fencing',t.fencing,'profileId',profile,
    'reference',t.external_ref,'sourceType',(SELECT source_type FROM public.sources WHERE id=t.source_id),
    'target',jsonb_build_object('supplier',supplier.code,'connector',supplier.connector,'environment',supplier.environment));
END $$;

CREATE FUNCTION public.procurement_recheck_leased(source_key uuid, worker text, generation bigint) RETURNS public.source_recheck_targets
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.source_recheck_targets;
BEGIN
  IF source_key IS NULL OR worker IS NULL OR generation IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO t FROM public.source_recheck_targets WHERE source_id=source_key FOR UPDATE;
  IF NOT FOUND OR t.lease_owner IS DISTINCT FROM worker OR t.fencing IS DISTINCT FROM generation
    OR t.lease_expires_at IS NULL OR t.lease_expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN t;
END $$;

-- Checked before every connector call of a recheck, including read retries.
CREATE FUNCTION public.procurement_recheck_gate(source_key uuid, worker text, generation bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.source_recheck_targets;
BEGIN
  t := public.procurement_recheck_leased(source_key,worker,generation);
  IF t.source_id IS NULL THEN RETURN 'LEASE_LOST'; END IF;
  IF (SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton) THEN RETURN 'EMERGENCY_STOP'; END IF;
  IF (public.source_recheck_current_settings()).enabled IS DISTINCT FROM true THEN RETURN 'RECHECK_DISABLED'; END IF;
  RETURN NULL;
END $$;

-- Records the outcome of one attempt exactly once (a repeated call returns the stored result). VALID appends one
-- renewal per reviewed evidence kind, capped by the maximum evidence age. INVALID and UNKNOWN write no evidence and
-- extend nothing; the Source fails closed on the horizon until a later recheck succeeds.
CREATE FUNCTION public.procurement_recheck_record(source_key uuid, worker text, generation bigint, verdict text, why text,
  observed timestamptz, reported_until timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  a public.source_recheck_attempts;
  done public.source_recheck_results;
  t public.source_recheck_targets;
  settings public.source_recheck_settings;
  supplier public.procurement_suppliers;
  policy public.source_provider_policies;
  outcome text;
  reason text;
  checked timestamptz;
  seen timestamptz;
  until timestamptz;
  hold integer;
  evidence_end timestamptz;
  pause interval;
  next_at timestamptz;
  window_seconds integer;
  short_cover boolean := false;
BEGIN
  IF verdict IS NULL OR verdict NOT IN ('VALID','INVALID','UNKNOWN') THEN
    RAISE EXCEPTION 'Invalid recheck verdict' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT * INTO a FROM public.source_recheck_attempts x WHERE x.source_id=source_key AND x.fencing=generation
    AND x.worker=procurement_recheck_record.worker;
  IF NOT FOUND THEN RETURN '{"ok":false,"reason":"NO_ATTEMPT"}'; END IF;
  SELECT * INTO done FROM public.source_recheck_results WHERE attempt_id=a.id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok',true,'replayed',true,'outcome',done.outcome,'reason',done.reason,'renewedUntil',done.renewed_until);
  END IF;
  t := public.procurement_recheck_leased(source_key,worker,generation);
  IF t.source_id IS NULL THEN RETURN '{"ok":false,"reason":"LEASE_LOST"}'; END IF;
  checked := clock_timestamp();
  settings := public.source_recheck_current_settings();
  SELECT * INTO STRICT supplier FROM public.procurement_suppliers WHERE id=t.supplier_id;
  SELECT p.* INTO policy FROM public.source_identity_bindings b
    JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm) WHERE b.source_id=source_key;
  reason := CASE WHEN why ~ '^[A-Z0-9_]{1,60}$' THEN why WHEN why IS NULL THEN NULL ELSE 'SUPPLIER_REPORTED' END;
  outcome := CASE verdict WHEN 'VALID' THEN 'RENEWED' WHEN 'INVALID' THEN 'FAILED' ELSE 'UNKNOWN' END;
  IF outcome='RENEWED' THEN
    seen := least(observed,checked);
    IF supplier.environment NOT IN ('FIXTURE','SANDBOX') OR policy.synthetic IS DISTINCT FROM true OR NOT policy.enabled THEN
      outcome := 'FAILED'; reason := 'NOT_RENEWABLE';
    ELSIF NOT EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.source_id=source_key AND r.current_profile_id=a.profile_id)
      OR NOT EXISTS (SELECT 1 FROM public.source_profile_reviews v WHERE v.profile_id=a.profile_id AND v.verdict='APPROVED')
      OR EXISTS (SELECT 1 FROM public.source_profile_reviews v WHERE v.profile_id=a.profile_id AND v.verdict='REJECTED') THEN
      outcome := 'FAILED'; reason := 'PROFILE_CHANGED';
    ELSIF observed IS NULL OR reported_until IS NULL OR NOT isfinite(observed) OR NOT isfinite(reported_until)
      OR observed>checked+interval '60 seconds' OR seen<a.started_at-interval '300 seconds' THEN
      outcome := 'UNKNOWN'; reason := 'INVALID_OBSERVATION';
    ELSE
      until := least(reported_until,seen+make_interval(secs=>policy.max_evidence_age_seconds));
      IF until<=checked THEN outcome := 'FAILED'; reason := 'VALIDITY_ENDED'; until := NULL; END IF;
    END IF;
  END IF;
  SELECT c.hold_seconds INTO hold FROM public.checkout_policies c ORDER BY c.revision DESC LIMIT 1;
  window_seconds := coalesce(hold,0)+coalesce(public.source_recheck_threshold(policy.max_evidence_age_seconds),0);
  IF outcome='RENEWED' THEN
    -- R7 (R6-01): the effective evidence once this renewal is appended (every reviewed kind gets `until`). If it
    -- cannot reach the reduced sale horizon (checked + hold + threshold), the renewal is still recorded but marked
    -- COVERAGE_INSUFFICIENT; checking again soon cannot make it reach that horizon.
    SELECT coalesce(min(greatest(e.valid_until,until)) <= checked+make_interval(secs=>window_seconds),true) INTO short_cover
      FROM (SELECT DISTINCT x.kind FROM public.source_profile_evidence x
        WHERE x.profile_id=a.profile_id AND x.method='SYNTHETIC_FIXTURE') k
      LEFT JOIN public.source_effective_evidence(a.profile_id,checked) e ON e.kind=k.kind;
    IF short_cover THEN reason := 'COVERAGE_INSUFFICIENT'; END IF;
  END IF;
  INSERT INTO public.source_recheck_results(attempt_id,outcome,reason,observed_at,renewed_until,recorded_at)
    VALUES(a.id,outcome,reason,CASE WHEN outcome='RENEWED' THEN seen END,CASE WHEN outcome='RENEWED' THEN until END,checked);
  IF outcome='RENEWED' THEN
    INSERT INTO public.source_evidence_renewals(attempt_id,profile_id,kind,method,digest,observed_at,valid_until,recorded_at)
      SELECT a.id,a.profile_id,e.kind,e.method,
        encode(sha256(convert_to(jsonb_build_array(e.kind,a.id,t.external_ref,seen,until)::text,'UTF8')),'hex'),seen,until,checked
      FROM public.source_profile_evidence e WHERE e.profile_id=a.profile_id AND e.method='SYNTHETIC_FIXTURE';
  END IF;
  -- R6 (R5-03): the next check follows the effective evidence, not only the pause. It is due when the evidence end
  -- comes within hold + threshold + retry (sales coverage keeps one retry of headroom); min_interval_seconds only
  -- caps how long a long-lived evidence waits, never pushes the check past that point. A short confirmation
  -- (already inside the window) is re-checked after least(retry, half the remaining evidence), always before it ends.
  -- R7 (R6-01): every outcome waits at least min_pause_seconds (> 0), so the same Source is never due again at once.
  -- A renewal whose confirmed evidence cannot reach the reduced sale horizon (evidence end <= checked + hold +
  -- threshold) is recorded with reason COVERAGE_INSUFFICIENT and follows the bounded retry cadence (least(retry, half
  -- the remaining evidence), never below min_pause), not the regular renewal point that already lies in the past;
  -- the horizon sale paths stay closed on their own (EVIDENCE_HORIZON_INSUFFICIENT) until a longer confirmation.
  SELECT min(e.valid_until) INTO evidence_end FROM public.source_effective_evidence(a.profile_id,checked) e;
  pause := make_interval(secs=>settings.retry_seconds);
  IF evidence_end>checked THEN pause := least(pause,(evidence_end-checked)/2); END IF;
  next_at := checked+pause;
  IF outcome='RENEWED' AND NOT short_cover THEN
    next_at := least(checked+make_interval(secs=>settings.min_interval_seconds),
      greatest(next_at,evidence_end-make_interval(secs=>window_seconds+settings.retry_seconds)));
  END IF;
  next_at := greatest(next_at,checked+make_interval(secs=>settings.min_pause_seconds));
  UPDATE public.source_recheck_targets SET lease_owner=NULL,lease_expires_at=NULL,next_check_at=next_at
    WHERE source_id=source_key;
  RETURN jsonb_build_object('ok',true,'outcome',outcome,'reason',reason,'renewedUntil',until,'nextCheckAt',next_at);
END $$;

-- Gives the lease back without a result (gate closed, worker stopping). Nothing is recorded or extended.
CREATE FUNCTION public.procurement_recheck_release(source_key uuid, worker text, generation bigint, delay_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.source_recheck_targets;
BEGIN
  t := public.procurement_recheck_leased(source_key,worker,generation);
  IF t.source_id IS NULL THEN RETURN false; END IF;
  UPDATE public.source_recheck_targets SET lease_owner=NULL,lease_expires_at=NULL,
    next_check_at=clock_timestamp()+make_interval(secs=>greatest((public.source_recheck_current_settings()).min_pause_seconds,
      least(coalesce(delay_seconds,0),86400)))
    WHERE source_id=source_key;
  RETURN true;
END $$;

-- Admin read: re-verification status per enrolled Source (no supplier text, no secrets).
CREATE FUNCTION public.procurement_recheck_status(page_limit integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'settings',(SELECT jsonb_build_object('revision',s.revision,'enabled',s.enabled,'leadSeconds',s.lead_seconds,
      'leadPercent',s.lead_percent,'minIntervalSeconds',s.min_interval_seconds,'retrySeconds',s.retry_seconds,
      'minPauseSeconds',s.min_pause_seconds,'recordedAt',s.recorded_at)
      FROM public.source_recheck_current_settings() s),
    'sources',coalesce((SELECT jsonb_agg(item ORDER BY ord) FROM (
      SELECT jsonb_build_object('sourceId',t.source_id,'name',s.name,'sourceType',s.source_type,'status',s.status,
        'supplier',sp.code,'environment',sp.environment,'reference',t.external_ref,'origin',t.origin,'enrolledAt',t.enrolled_at,
        'renewable',sp.environment IN ('FIXTURE','SANDBOX') AND coalesce(p.synthetic,false),
        'healthy',public.source_recheck_healthy(t.source_id),
        'blocked',public.source_recheck_blocked(t.source_id),
        'windowValid',public.source_recheck_window(p.max_evidence_age_seconds),
        'evidenceUntil',(SELECT min(e.valid_until) FROM public.source_effective_evidence(r.current_profile_id,clock_timestamp()) e),
        'nextCheckAt',t.next_check_at,
        -- R7 (QA5-03): the earliest time the worker can actually claim the Source: next_check_at, and not before its
        -- effective evidence comes within hold + threshold + retry (the claim condition).
        'nextClaimAt',(SELECT greatest(t.next_check_at,min(e.valid_until)-make_interval(secs=>
            coalesce((SELECT c.hold_seconds FROM public.checkout_policies c ORDER BY c.revision DESC LIMIT 1),0)
            +public.source_recheck_threshold(p.max_evidence_age_seconds)
            +(SELECT x.retry_seconds FROM public.source_recheck_current_settings() x)))
          FROM public.source_effective_evidence(r.current_profile_id,clock_timestamp()) e),
        'checking',t.lease_owner IS NOT NULL AND t.lease_expires_at>clock_timestamp(),
        'last',(SELECT jsonb_build_object('startedAt',a.started_at,'outcome',x.outcome,'reason',x.reason,
            'recordedAt',x.recorded_at,'renewedUntil',x.renewed_until)
          FROM public.source_recheck_attempts a LEFT JOIN public.source_recheck_results x ON x.attempt_id=a.id
          WHERE a.source_id=t.source_id ORDER BY a.fencing DESC LIMIT 1),
        'lastResult',(SELECT jsonb_build_object('outcome',x.outcome,'reason',x.reason,'recordedAt',x.recorded_at,
            'renewedUntil',x.renewed_until)
          FROM public.source_recheck_results x JOIN public.source_recheck_attempts a ON a.id=x.attempt_id
          WHERE a.source_id=t.source_id ORDER BY x.recorded_at DESC,a.fencing DESC LIMIT 1)) AS item,
        row_number() OVER (ORDER BY t.enrolled_at DESC,t.source_id) AS ord
      FROM public.source_recheck_targets t JOIN public.sources s ON s.id=t.source_id
      JOIN public.procurement_suppliers sp ON sp.id=t.supplier_id
      LEFT JOIN public.source_readiness r ON r.source_id=t.source_id
      LEFT JOIN public.source_identity_bindings b ON b.source_id=t.source_id
      LEFT JOIN public.source_provider_policies p ON (p.provider,p.realm)=(b.provider,b.realm)
      ORDER BY t.enrolled_at DESC,t.source_id LIMIT page_limit) page),'[]'));
$$;

-- ---------------------------------------------------------------------------
-- Privileges. Gateway runtime has no procurement authority. The worker role cannot change policy.
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.procurement_suppliers,public.procurement_wallets,public.procurement_accounts,public.procurement_offers,public.procurement_policies,public.procurement_controls,public.procurement_control_events,public.procurement_quotes,public.procurement_intents,public.procurement_jobs,public.procurement_job_items,public.procurement_deliveries,public.procurement_attempts,public.procurement_delivery_conflicts,public.procurement_observations,public.procurement_holds,public.procurement_balances,public.procurement_worker_heartbeats,public.procurement_outbox,public.telegram_live_rollouts,public.source_recheck_settings,public.source_recheck_targets,public.source_recheck_attempts,public.source_recheck_results,public.source_evidence_renewals FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_guard_policy(),
  public.procurement_guard_offer(),
  public.procurement_environment_block(uuid),
  public.procurement_current_policy(uuid),
  public.procurement_policy_block(public.procurement_policies,uuid),
  public.procurement_sold(uuid),
  public.procurement_wallet_usage(uuid,text,bigint,uuid),
  public.procurement_cap_block(public.procurement_policies,uuid,integer,bigint,bigint,uuid),
  public.procurement_spendable(uuid,integer,uuid),
  public.procurement_new_reference(),
  public.procurement_open(public.procurement_intents,public.procurement_policies),
  public.telegram_current_rollout(bigint),
  public.telegram_rollout_block(bigint,bigint,uuid,bigint,text,uuid),
  public.telegram_live_path(bigint,bigint,uuid,bigint,text,boolean,uuid),
  public.telegram_reserve_core(bigint,bigint,uuid,text,text[],text,text,boolean,boolean,uuid),
  public.commerce_compatibility_base(uuid,uuid,text[],timestamptz,integer,timestamptz,integer),
  public.procurement_buyer_offer(uuid,text),
  public.procurement_admin_actor(uuid),
  public.procurement_finish_unsent(public.procurement_jobs,text,text),
  public.procurement_leased(uuid,text,bigint),
  public.procurement_note_charge(public.procurement_jobs,bigint),
  public.procurement_close_rejected(public.procurement_jobs),
  public.procurement_buyer_block(public.procurement_intents),
  public.procurement_send_block(public.procurement_jobs,text),
  public.procurement_safe_observation(text,jsonb),
  public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text,boolean),
  public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text,boolean),
  public.procurement_buyer_preparable(bigint,uuid,text),
  public.procurement_buyer_demand(bigint,bigint,uuid,text,text[],text,text,boolean),
  public.procurement_claim_event(bigint),
  public.procurement_finish_event(bigint,uuid,uuid,text),
  public.procurement_approve_policy(uuid,uuid,jsonb),
  public.procurement_revoke_policy(uuid,uuid),
  public.procurement_set_controls(uuid,boolean,boolean,text),
  public.procurement_connection_target(uuid),
  public.procurement_quote_target(uuid,uuid),
  public.procurement_record_quote(uuid,uuid,uuid,integer,bigint,bigint,bigint,bigint,text,text,timestamptz,timestamptz),
  public.procurement_create_batch(uuid,uuid,integer,bigint,text,timestamptz),
  public.procurement_cancel_job(uuid,uuid),
  public.procurement_overview(integer,text[]),
  public.procurement_job_detail(uuid),
  public.procurement_heartbeat(text,integer,text,text,text),
  public.procurement_claim(text,integer),
  public.procurement_gate(uuid,text,bigint,text),
  public.procurement_observe(uuid,text,bigint,text,jsonb),
  public.procurement_record_balance(uuid,text,bigint,bigint,text,timestamptz,text[]),
  public.procurement_prepare_dispatch(uuid,text,bigint,text[],jsonb,jsonb),
  public.procurement_record_dispatch(uuid,text,bigint,text,text,text,bigint),
  public.procurement_record_lookup(uuid,text,bigint,boolean,text,text,bigint,text,integer),
  public.procurement_store_delivery(uuid,text,bigint,text,text,text,uuid,text,text,text,timestamptz,bytea,bytea,bytea,text,text),
  public.procurement_import(uuid,text,bigint,text[],boolean),
  public.procurement_release(uuid,text,bigint,integer,text),
  public.procurement_extend(uuid,text,bigint,integer),
  public.procurement_maintain_intents(),
  public.source_recheck_guard_target(),
  public.source_recheck_current_settings(),
  public.source_recheck_threshold(integer),
  public.source_effective_evidence(uuid,timestamptz),
  public.source_recheck_healthy(uuid),
  public.source_recheck_window(integer),
  public.source_recheck_blocked(uuid),
  public.source_recheck_configure(boolean,integer,integer,integer,integer,integer),
  public.source_recheck_enroll(uuid,text,text),
  public.procurement_recheck_leased(uuid,text,bigint),
  public.procurement_recheck_status(integer),
  public.procurement_recheck_claim(text,integer),
  public.procurement_recheck_gate(uuid,text,bigint),
  public.procurement_recheck_record(uuid,text,bigint,text,text,timestamptz,timestamptz),
  public.procurement_recheck_release(uuid,text,bigint,integer) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text,boolean),
      public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text,boolean),
      public.procurement_buyer_preparable(bigint,uuid,text),
      public.procurement_buyer_demand(bigint,bigint,uuid,text,text[],text,text,boolean),
      public.procurement_claim_event(bigint),
      public.procurement_finish_event(bigint,uuid,uuid,text),
      public.procurement_approve_policy(uuid,uuid,jsonb),
      public.procurement_revoke_policy(uuid,uuid),
      public.procurement_set_controls(uuid,boolean,boolean,text),
      public.procurement_connection_target(uuid),
      public.procurement_quote_target(uuid,uuid),
      public.procurement_record_quote(uuid,uuid,uuid,integer,bigint,bigint,bigint,bigint,text,text,timestamptz,timestamptz),
      public.procurement_create_batch(uuid,uuid,integer,bigint,text,timestamptz),
      public.procurement_cancel_job(uuid,uuid),
      public.procurement_overview(integer,text[]),
      public.procurement_job_detail(uuid) TO source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='procurement_worker') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_heartbeat(text,integer,text,text,text),
      public.procurement_claim(text,integer),
      public.procurement_gate(uuid,text,bigint,text),
      public.procurement_observe(uuid,text,bigint,text,jsonb),
      public.procurement_record_balance(uuid,text,bigint,bigint,text,timestamptz,text[]),
      public.procurement_prepare_dispatch(uuid,text,bigint,text[],jsonb,jsonb),
      public.procurement_record_dispatch(uuid,text,bigint,text,text,text,bigint),
      public.procurement_record_lookup(uuid,text,bigint,boolean,text,text,bigint,text,integer),
      public.procurement_store_delivery(uuid,text,bigint,text,text,text,uuid,text,text,text,timestamptz,bytea,bytea,bytea,text,text),
      public.procurement_import(uuid,text,bigint,text[],boolean),
      public.procurement_release(uuid,text,bigint,integer,text),
      public.procurement_extend(uuid,text,bigint,integer),
      public.procurement_maintain_intents(),
      public.procurement_recheck_claim(text,integer),
      public.procurement_recheck_gate(uuid,text,bigint),
      public.procurement_recheck_record(uuid,text,bigint,text,text,timestamptz,timestamptz),
      public.procurement_recheck_release(uuid,text,bigint,integer) TO procurement_worker;
  END IF;
END $$;
