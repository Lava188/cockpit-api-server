-- Task 3.9: procurement go-live hardening (Owner decisions 2026-12-16).
--  * Automatic purchase uses VND wallets only (minor scale 0). Non-VND wallets stay readable but cannot buy.
--  * A supplier quote above the approved catalog price stops the purchase and alerts the Admin.
--  * No fallback: a Buyer request keeps the highest-priority authorized offer. When that offer cannot buy
--    (price changed, quantity, caps, balance), the request stops and the Admin is alerted instead of silently
--    switching to another supplier.
--  * Only allow-listed Telegram Buyers can trigger automatic purchase (procurement_pilot_buyers).
--  * Durable Telegram alerts to Admin chats: job problems, review, ageing holds, Source failures, daily digest.
-- 001–050 are deployed and immutable; everything here is additive or CREATE OR REPLACE with the same signature.
SELECT pg_advisory_xact_lock(725190133);

-- ---------------------------------------------------------------------------
-- Pilot allow-list for Buyer-driven automatic purchase (Owner item 9). Empty = nobody.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_pilot_buyers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id bigint NOT NULL CHECK (bot_id>0),
  buyer_id bigint NOT NULL CHECK (buyer_id>0),
  note text CHECK (note IS NULL OR (length(btrim(note)) BETWEEN 1 AND 120 AND note !~ '[[:cntrl:]]')),
  enabled boolean NOT NULL DEFAULT true,
  updated_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (bot_id,buyer_id)
);

CREATE FUNCTION public.procurement_pilot_allowed(bot bigint, buyer bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.procurement_pilot_buyers WHERE bot_id=bot AND buyer_id=buyer AND enabled);
$$;

-- ---------------------------------------------------------------------------
-- Admin alerts (Owner items 4 and 6). One row per recipient and dedupe key, delivered by the Backend.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_alert_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id bigint NOT NULL UNIQUE CHECK (chat_id>0),
  enabled boolean NOT NULL DEFAULT true,
  updated_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.procurement_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.procurement_alert_recipients,
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 240),
  kind text NOT NULL CHECK (kind IN ('JOB','REVIEW','ADMISSION','SOURCE','AGEING','DIGEST','TEST')),
  reason text NOT NULL CHECK (reason ~ '^[A-Z0-9_]{1,80}$'),
  job_id uuid REFERENCES public.procurement_jobs,
  payload jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED','CANCELLED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0),
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  last_error text CHECK (last_error IS NULL OR last_error ~ '^[A-Z0-9_]{1,40}$'),
  telegram_message_id bigint CHECK (telegram_message_id>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  UNIQUE (recipient_id,dedupe_key),
  CHECK ((lease_token IS NULL)=(lease_until IS NULL)),
  CHECK (lease_token IS NULL OR status='PENDING'),
  CHECK ((status='PENDING')=(finished_at IS NULL)),
  CHECK ((status='SENT')=(telegram_message_id IS NOT NULL))
);
CREATE INDEX procurement_alert_due ON public.procurement_alerts(due_at,id) WHERE status='PENDING';
CREATE INDEX procurement_alert_recent ON public.procurement_alerts(recipient_id,created_at DESC);

CREATE TABLE public.procurement_alert_schedule (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  next_scan_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  digest_day date,
  -- Owner (2026-12-16): daily digest at 21:00 Vietnam time; holds older than this many minutes get one ageing alert.
  digest_local_time time NOT NULL DEFAULT '21:00',
  ageing_minutes integer NOT NULL DEFAULT 120 CHECK (ageing_minutes BETWEEN 10 AND 10080)
);
INSERT INTO public.procurement_alert_schedule DEFAULT VALUES;

-- Fan out to every enabled recipient. Duplicate keys are ignored, so a stuck job never floods the chat.
CREATE FUNCTION public.procurement_alert_enqueue(alert_kind text, why text, dedupe text, job_key uuid, body jsonb)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
  INSERT INTO public.procurement_alerts(recipient_id,dedupe_key,kind,reason,job_id,payload)
  SELECT r.id,left(dedupe,240),alert_kind,left(regexp_replace(upper(coalesce(why,'ERROR')),'[^A-Z0-9_]','_','g'),80),
    job_key,coalesce(body,'{}')
  FROM public.procurement_alert_recipients r WHERE r.enabled
  ON CONFLICT (recipient_id,dedupe_key) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Safe, short facts about a job for an alert: no credentials, customer ids or supplier response text.
CREATE FUNCTION public.procurement_alert_job_payload(job_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('reference',j.reference,'supplier',s.name,'offer',o.title,'quantity',j.quantity,
    'state',j.state,'heldMinor',CASE WHEN h.state='HELD' THEN h.amount_minor::text END,
    'actualMinor',h.actual_minor::text,'currency',j.currency,'minorScale',w.minor_scale,
    'quoteUnitMinor',j.dispatch_quote->>'unitMinor','quoteTotalMinor',j.dispatch_quote->>'totalMinor',
    'approvedUnitMinor',o.approved_unit_minor::text)
  FROM public.procurement_jobs j
  JOIN public.procurement_offers o ON o.id=j.offer_id
  JOIN public.procurement_suppliers s ON s.id=o.supplier_id
  JOIN public.procurement_wallets w ON w.id=j.wallet_id
  LEFT JOIN public.procurement_holds h ON h.job_id=j.id
  WHERE j.id=job_key;
$$;

-- Reasons that are routine waiting, Admin-initiated stops or Buyer-side changes: no Telegram alert.
CREATE FUNCTION public.procurement_alert_routine(why text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT why IS NULL OR why LIKE 'STATE\_%' OR why = ANY(ARRAY['LEASE_LOST','REPLAY_SAME_REFERENCE','STOCK_AVAILABLE',
    'AWAITING_DELIVERY','AWAITING_CHARGE','WORKER_STOPPING','INTENT_CLOSED','ADMIN_CANCELLED','NOT_FOUND_UNPROVEN',
    'CONCURRENCY_CAP','BALANCE_STALE','PURCHASES_STOPPED','EMERGENCY_STOP','PRE_DISPATCH_EMERGENCY_STOP',
    'TERMS_CHANGED','BUYER_INACTIVE','SCOPE_CHANGED','PILOT_NOT_ALLOWED','STATE','RELOOKUP_ONLY',
    'RELOOKUP_REQUESTED','RELOOKUP_EXPIRED','GOODS_RECEIVED','SUPPLIER_DISPUTE','NOT_CHARGED']);
$$;

CREATE FUNCTION public.procurement_job_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.state='RECONCILE_REVIEW' AND OLD.state IS DISTINCT FROM 'RECONCILE_REVIEW' THEN
    PERFORM public.procurement_alert_enqueue('REVIEW',coalesce(NEW.last_reason,'RECONCILE_REVIEW'),'review:'||NEW.id||':'||NEW.fencing,NEW.id,
      public.procurement_alert_job_payload(NEW.id));
  ELSIF NEW.review_required AND NOT OLD.review_required THEN
    PERFORM public.procurement_alert_enqueue('REVIEW',coalesce(NEW.last_reason,'RECONCILE_REVIEW'),'review:'||NEW.id||':'||NEW.fencing,NEW.id,
      public.procurement_alert_job_payload(NEW.id));
  ELSIF NEW.last_reason IS DISTINCT FROM OLD.last_reason AND NOT public.procurement_alert_routine(NEW.last_reason) THEN
    PERFORM public.procurement_alert_enqueue('JOB',NEW.last_reason,'job:'||NEW.id||':'||NEW.last_reason,NEW.id,
      public.procurement_alert_job_payload(NEW.id));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER procurement_job_alert AFTER UPDATE OF state,last_reason,review_required ON public.procurement_jobs
FOR EACH ROW EXECUTE FUNCTION public.procurement_job_alert();

-- A Source re-verification that failed or was inconclusive alerts once per Source, outcome and day.
CREATE FUNCTION public.procurement_source_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE source_key uuid; source_name text;
BEGIN
  IF NEW.outcome='RENEWED' THEN RETURN NULL; END IF;
  SELECT a.source_id INTO source_key FROM public.source_recheck_attempts a WHERE a.id=NEW.attempt_id;
  SELECT s.name INTO source_name FROM public.sources s WHERE s.id=source_key;
  PERFORM public.procurement_alert_enqueue('SOURCE',coalesce(NEW.reason,NEW.outcome),
    'source:'||source_key||':'||NEW.outcome||':'||coalesce(NEW.reason,'-')||':'||
      to_char(NEW.recorded_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD'),NULL,
    jsonb_build_object('source',left(coalesce(source_name,'?'),80),'outcome',NEW.outcome));
  RETURN NULL;
END $$;
CREATE TRIGGER procurement_source_alert AFTER INSERT ON public.source_recheck_results
FOR EACH ROW EXECUTE FUNCTION public.procurement_source_alert();

-- A Buyer request that cannot use its selected offer alerts once per offer, reason and hour (no Buyer ids).
CREATE FUNCTION public.procurement_alert_admission(offer_key uuid, why text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.procurement_alert_routine(why) OR why IN ('SCOPE','OPERATION_USED','NO_PROCUREMENT') THEN RETURN; END IF;
  PERFORM public.procurement_alert_enqueue('ADMISSION',why,'admission:'||coalesce(offer_key::text,'-')||':'||why||':'||
      to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24'),NULL,
    coalesce((SELECT jsonb_build_object('supplier',s.name,'offer',o.title,'approvedUnitMinor',o.approved_unit_minor::text,
        'currency',o.currency,'minorScale',o.minor_scale)
      FROM public.procurement_offers o JOIN public.procurement_suppliers s ON s.id=o.supplier_id WHERE o.id=offer_key),'{}'));
END $$;

-- ---------------------------------------------------------------------------
-- Quote above the approved price (Owner item 8). Catalog offers carry the Admin-approved unit price; the quote's
-- unit price and its payable total (fees included, discounts deducted) must both stay within it. Offers created
-- before 050 without a catalog price keep the 3.7 rule: the confirmed batch ceiling (max_total_minor).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_quote_price_block(j public.procurement_jobs, quote jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE unit bigint;
BEGIN
  SELECT o.approved_unit_minor INTO unit FROM public.procurement_offers o WHERE o.id=j.offer_id;
  IF unit IS NULL THEN RETURN NULL; END IF;
  IF jsonb_typeof(quote) IS DISTINCT FROM 'object' OR coalesce(quote->>'unitMinor','') !~ '^[0-9]{1,18}$'
    OR coalesce(quote->>'totalMinor','') !~ '^[0-9]{1,18}$' THEN RETURN 'QUOTE_AMOUNT_MISSING'; END IF;
  IF (quote->>'unitMinor')::numeric>unit OR (quote->>'totalMinor')::numeric>unit::numeric*j.quantity THEN
    RETURN 'QUOTE_ABOVE_APPROVED_PRICE';
  END IF;
  -- Review fix: the parts must add up (unit × quantity + fee − discount = total), so a total cannot hide a fee.
  IF coalesce(quote->>'feeMinor','0') !~ '^[0-9]{1,18}$' OR coalesce(quote->>'discountMinor','0') !~ '^[0-9]{1,18}$'
    OR (quote->>'unitMinor')::numeric*j.quantity+coalesce(quote->>'feeMinor','0')::numeric
      -coalesce(quote->>'discountMinor','0')::numeric<>(quote->>'totalMinor')::numeric THEN
    RETURN 'QUOTE_ARITHMETIC_MISMATCH';
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- VND only (Owner item 7): a new policy revision needs a VND wallet at scale 0. Existing non-VND policies stay
-- readable; procurement_cap_block refuses every automatic purchase on them (AUTO_WALLET_NOT_VND).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_guard_policy_vnd() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.currency<>'VND' OR NOT EXISTS (SELECT 1 FROM public.procurement_accounts a
      JOIN public.procurement_wallets w ON w.id=a.wallet_id
      WHERE a.id=NEW.account_id AND w.currency='VND' AND w.minor_scale=0) THEN
    RAISE EXCEPTION 'Automatic purchase requires a VND wallet' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_policy_vnd BEFORE INSERT ON public.procurement_policies
FOR EACH ROW EXECUTE FUNCTION public.procurement_guard_policy_vnd();

-- ---------------------------------------------------------------------------
-- Replaced entry points (same signatures; ACLs are kept by CREATE OR REPLACE).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.procurement_cap_block(p public.procurement_policies, wallet_key uuid, quantity integer,
  amount bigint, buyer bigint, exclude_job uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  usage jsonb;
  st public.procurement_spend_settings;
  scope text;
BEGIN
  -- Task 3.9 (Owner item 7): automatic purchase spends only VND wallets at scale 0.
  IF NOT EXISTS (SELECT 1 FROM public.procurement_wallets w WHERE w.id=wallet_key AND w.currency='VND' AND w.minor_scale=0) THEN
    RETURN 'AUTO_WALLET_NOT_VND';
  END IF;
  IF amount>p.max_per_purchase_minor THEN RETURN 'PER_PURCHASE_CAP'; END IF;
  IF quantity>p.max_batch_quantity THEN RETURN 'BATCH_QUANTITY_CAP'; END IF;
  usage := public.procurement_wallet_usage(wallet_key,p.period_timezone,buyer,exclude_job);
  IF (usage->>'periodTotal')::bigint+amount>p.max_period_total_minor THEN RETURN 'PERIOD_CAP'; END IF;
  SELECT * INTO STRICT st FROM public.procurement_spend_settings WHERE singleton;
  SELECT CASE WHEN s.environment='LIVE' THEN 'LIVE' ELSE 'TEST' END INTO scope
  FROM public.procurement_wallets w JOIN public.procurement_suppliers s ON s.id=w.supplier_id
  WHERE w.id=wallet_key AND w.currency=st.currency AND w.minor_scale=st.minor_scale;
  -- Review B3: the cap currency at another minor scale cannot be compared safely, so it is refused.
  IF scope IS NULL AND EXISTS (SELECT 1 FROM public.procurement_wallets w WHERE w.id=wallet_key
      AND w.currency=st.currency AND w.minor_scale<>st.minor_scale) THEN
    RETURN 'DAILY_CAP';
  END IF;
  IF scope IS NOT NULL AND public.procurement_automatic_day_total(
      (clock_timestamp() AT TIME ZONE st.period_timezone)::date,scope,exclude_job)+amount>st.daily_cap_minor THEN
    RETURN 'DAILY_CAP';
  END IF;
  IF (usage->>'exposure')::bigint+amount>p.max_exposure_minor THEN RETURN 'EXPOSURE_CAP'; END IF;
  IF buyer IS NOT NULL AND (usage->>'buyerExposure')::bigint+amount>p.max_buyer_exposure_minor THEN RETURN 'BUYER_EXPOSURE_CAP'; END IF;
  IF (usage->>'unsoldUnits')::bigint+quantity>p.max_unsold_units THEN RETURN 'UNSOLD_UNITS_CAP'; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.procurement_buyer_offer(version_key uuid, sale_realm text) RETURNS public.procurement_offers
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.* FROM public.procurement_offers o
  JOIN public.procurement_suppliers s ON s.id=o.supplier_id
  JOIN public.procurement_accounts a ON a.supplier_id=s.id
  CROSS JOIN LATERAL public.procurement_current_policy(a.id) p
  WHERE version_key=ANY(o.plan_version_ids) AND p.buyer_demand_enabled
    AND s.purchase_mode='API'
    -- Task 3.9 (Owner item 6, no fallback): only the structural authorization picks the offer. Price drift,
    -- quantity, caps and balance are checked on the chosen offer, and a refusal stops instead of trying the next.
    AND p.revoked_at IS NULL AND clock_timestamp()>=p.valid_from AND clock_timestamp()<p.valid_until
    AND o.id=ANY(p.offer_ids)
    -- R1-02 (3.7): fixture/sandbox suppliers only feed the test realm; the prod realm offers no Buyer preparation.
    AND CASE sale_realm WHEN 'test' THEN s.environment IN ('FIXTURE','SANDBOX') ELSE false END
  ORDER BY o.priority,o.sku,o.id LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.procurement_buyer_demand(bot bigint,buyer bigint,version_key uuid,operation text,approved text[],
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
  block text;
  result jsonb;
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
  -- Task 3.9 (Owner item 9): only allow-listed Buyers can make the shop buy from a supplier.
  IF NOT public.procurement_pilot_allowed(bot,buyer) THEN RETURN '{"state":"UNAVAILABLE","reason":"PILOT_NOT_ALLOWED"}'; END IF;
  offer := public.procurement_buyer_offer(version_key,realm);
  IF offer.id IS NULL THEN RETURN '{"state":"UNAVAILABLE","reason":"NO_PROCUREMENT"}'; END IF;
  SELECT a.id INTO account_key FROM public.procurement_accounts a
    CROSS JOIN LATERAL public.procurement_current_policy(a.id) cp
    WHERE a.supplier_id=offer.supplier_id AND cp.buyer_demand_enabled AND cp.revoked_at IS NULL
      AND clock_timestamp()>=cp.valid_from AND clock_timestamp()<cp.valid_until AND offer.id=ANY(cp.offer_ids)
    ORDER BY a.external_ref,a.id LIMIT 1;
  p := public.procurement_current_policy(account_key);
  -- No fallback (Owner item 6): the chosen offer must be usable now, otherwise stop and alert the Admin.
  block := public.procurement_policy_block(p,offer.id);
  IF block IS NULL AND NOT public.procurement_offer_quantity_allowed(offer.id,1) THEN block := 'QUANTITY_OUT_OF_RANGE'; END IF;
  IF block IS NOT NULL THEN
    PERFORM public.procurement_alert_admission(offer.id,block);
    RETURN jsonb_build_object('state','UNAVAILABLE','reason',block);
  END IF;
  -- One sale unit. The hold is the approved per-Buyer ceiling until the supplier confirms the charge.
  hold := least(p.max_per_purchase_minor,p.max_buyer_exposure_minor);
  IF hold<=0 THEN RETURN '{"state":"UNAVAILABLE","reason":"BUYER_EXPOSURE_CAP"}'; END IF;
  i := ROW(gen_random_uuid(),'BUYER_DEMAND',bot,buyer,version_key,operation,realm,
    CASE WHEN realm='prod' THEN gateway_url END,rollout_enabled AND realm='prod',v.price_amount,v.duration_seconds,
    offer.id,account_key,p.id,NULL,1,hold,p.currency,clock_timestamp()+interval '1 hour',NULL,'OPEN',NULL,NULL,
    clock_timestamp(),clock_timestamp())::public.procurement_intents;
  result := public.procurement_open(i,p);
  IF result->>'state'='UNAVAILABLE' THEN PERFORM public.procurement_alert_admission(offer.id,result->>'reason'); END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.procurement_send_block(j public.procurement_jobs, send_kind text) RETURNS text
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
  -- Task 3.9: the pilot allow-list and the approved price are rechecked at the final gate before every send.
  IF block IS NULL AND i.kind='BUYER_DEMAND' AND NOT public.procurement_pilot_allowed(i.bot_id,i.buyer_id) THEN
    block := 'PILOT_NOT_ALLOWED';
  END IF;
  IF block IS NULL THEN block := public.procurement_quote_price_block(j,j.dispatch_quote); END IF;
  IF block IS NULL THEN block := public.procurement_cap_block(p,j.wallet_id,j.quantity,j.max_total_minor,i.buyer_id,j.id); END IF;
  RETURN block;
END $$;

CREATE OR REPLACE FUNCTION public.procurement_prepare_dispatch(job_key uuid, worker text, generation bigint, approved text[],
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
    -- Task 3.9: a Buyer removed from the pilot allow-list no longer makes the shop buy.
    IF NOT public.procurement_pilot_allowed(i.bot_id,i.buyer_id) THEN
      PERFORM public.procurement_finish_unsent(j,'CANCELLED','PILOT_NOT_ALLOWED');
      RETURN '{"ok":false,"reason":"PILOT_NOT_ALLOWED","final":true}';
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
  -- Task 3.9 (Owner item 8): a quote above the approved price stops this purchase and alerts the Admin.
  block := public.procurement_quote_price_block(j,quote_info);
  IF block IS NOT NULL THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED',block);
    RETURN jsonb_build_object('ok',false,'reason',block,'final',true);
  END IF;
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

-- ---------------------------------------------------------------------------
-- Alert schedule: one ageing alert per job whose money is still held past the threshold, and one digest of every
-- held amount per Vietnam day after 21:00. Runs at most once a minute whatever the caller's polling rate.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_alert_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s public.procurement_alert_schedule;
  local_now timestamp;
  n integer := 0;
  r record;
  items jsonb;
  totals jsonb;
  held_count integer;
BEGIN
  SELECT * INTO STRICT s FROM public.procurement_alert_schedule WHERE singleton FOR UPDATE;
  IF s.next_scan_at>clock_timestamp() THEN RETURN 0; END IF;
  local_now := clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh';
  FOR r IN SELECT j.id FROM public.procurement_holds h JOIN public.procurement_jobs j ON j.id=h.job_id
    WHERE h.state='HELD' AND h.created_at<=clock_timestamp()-make_interval(mins=>s.ageing_minutes)
      AND j.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED','RECONCILE_REVIEW')
  LOOP
    n := n+public.procurement_alert_enqueue('AGEING','HOLD_AGEING','age:'||r.id,r.id,public.procurement_alert_job_payload(r.id));
  END LOOP;
  IF local_now::time>=s.digest_local_time AND (s.digest_day IS NULL OR s.digest_day<local_now::date) THEN
    SELECT count(*)::integer INTO held_count FROM public.procurement_holds WHERE state='HELD';
    IF held_count>0 THEN
      SELECT jsonb_agg(x.item ORDER BY x.created_at) INTO items FROM (
        SELECT h.created_at,jsonb_build_object('reference',j.reference,'supplier',sp.name,'state',j.state,
          'heldMinor',h.amount_minor::text,'currency',j.currency,'minorScale',w.minor_scale,
          'ageMinutes',floor(extract(epoch FROM clock_timestamp()-h.created_at)/60)::integer) AS item
        FROM public.procurement_holds h JOIN public.procurement_jobs j ON j.id=h.job_id
        JOIN public.procurement_wallets w ON w.id=h.wallet_id JOIN public.procurement_suppliers sp ON sp.id=w.supplier_id
        WHERE h.state='HELD' ORDER BY h.created_at LIMIT 40) x;
      SELECT jsonb_agg(jsonb_build_object('currency',t.currency,'minorScale',t.minor_scale,'heldMinor',t.total::text)
          ORDER BY t.currency) INTO totals
      FROM (SELECT w.currency,w.minor_scale,sum(h.amount_minor) AS total FROM public.procurement_holds h
        JOIN public.procurement_wallets w ON w.id=h.wallet_id WHERE h.state='HELD' GROUP BY w.currency,w.minor_scale) t;
      n := n+public.procurement_alert_enqueue('DIGEST','DAILY_DIGEST','digest:'||local_now::date,NULL,
        jsonb_build_object('day',local_now::date,'count',held_count,'items',items,'totals',totals));
    END IF;
    UPDATE public.procurement_alert_schedule SET digest_day=local_now::date WHERE singleton;
  END IF;
  UPDATE public.procurement_alert_schedule SET next_scan_at=clock_timestamp()+interval '60 seconds' WHERE singleton;
  RETURN n;
END $$;

-- Delivery lease: one sender owns an alert for 60 seconds. Urgent alerts go before the digest. An ageing alert
-- whose hold was resolved meanwhile is cancelled instead of sent.
CREATE FUNCTION public.procurement_alert_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.procurement_alerts; chat bigint;
BEGIN
  LOOP
    SELECT x.* INTO a FROM public.procurement_alerts x JOIN public.procurement_alert_recipients r ON r.id=x.recipient_id
    WHERE x.status='PENDING' AND x.due_at<=clock_timestamp() AND r.enabled
      AND (x.lease_until IS NULL OR x.lease_until<clock_timestamp())
    ORDER BY x.kind='DIGEST',x.due_at,x.id FOR UPDATE OF x SKIP LOCKED LIMIT 1;
    IF a.id IS NULL THEN RETURN NULL; END IF;
    IF a.kind='AGEING' AND NOT EXISTS (SELECT 1 FROM public.procurement_holds WHERE job_id=a.job_id AND state='HELD') THEN
      UPDATE public.procurement_alerts SET status='CANCELLED',lease_token=NULL,lease_until=NULL,finished_at=clock_timestamp()
        WHERE id=a.id;
      a := NULL;
      CONTINUE;
    END IF;
    EXIT;
  END LOOP;
  UPDATE public.procurement_alerts SET attempts=attempts+1,lease_token=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '60 seconds' WHERE id=a.id RETURNING * INTO a;
  SELECT chat_id INTO STRICT chat FROM public.procurement_alert_recipients WHERE id=a.recipient_id;
  RETURN jsonb_build_object('id',a.id,'token',a.lease_token,'chatId',chat::text,'kind',a.kind,'reason',a.reason,
    'payload',a.payload,'attempt',a.attempts,'createdAt',a.created_at);
END $$;

CREATE FUNCTION public.procurement_alert_finish(alert_key uuid, token uuid, outcome text, message_id bigint,
  retry_seconds integer, error_code text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.procurement_alerts;
BEGIN
  IF outcome IS NULL OR outcome NOT IN ('SENT','RETRY','FAILED')
    OR (outcome='SENT' AND (message_id IS NULL OR message_id<=0))
    OR (error_code IS NOT NULL AND error_code !~ '^[A-Z0-9_]{1,40}$') THEN
    RAISE EXCEPTION 'Invalid alert outcome' USING ERRCODE='22023';
  END IF;
  SELECT * INTO a FROM public.procurement_alerts WHERE id=alert_key FOR UPDATE;
  IF token IS NULL OR a.id IS NULL OR a.status<>'PENDING' OR a.lease_token IS DISTINCT FROM token THEN RETURN false; END IF;
  IF outcome='SENT' THEN
    UPDATE public.procurement_alerts SET status='SENT',telegram_message_id=message_id,lease_token=NULL,lease_until=NULL,
      last_error=NULL,finished_at=clock_timestamp() WHERE id=a.id;
  ELSIF outcome='FAILED' OR a.attempts>=12 THEN
    UPDATE public.procurement_alerts SET status='FAILED',lease_token=NULL,lease_until=NULL,
      last_error=coalesce(error_code,'FAILED'),finished_at=clock_timestamp() WHERE id=a.id;
  ELSE
    UPDATE public.procurement_alerts SET lease_token=NULL,lease_until=NULL,last_error=error_code,
      due_at=clock_timestamp()+make_interval(secs=>least(greatest(coalesce(retry_seconds,60),1),3600)) WHERE id=a.id;
  END IF;
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------
-- Admin: alert recipients, test message, pilot allow-list. Audited by the Backend's audited mutation.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_alert_settings(actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  RETURN jsonb_build_object('recipients',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'chatId',r.chat_id::text,
      'enabled',r.enabled,'updatedAt',r.updated_at,
      'pendingCount',(SELECT count(*) FROM public.procurement_alerts a WHERE a.recipient_id=r.id AND a.status='PENDING'),
      'failedCount',(SELECT count(*) FROM public.procurement_alerts a WHERE a.recipient_id=r.id AND a.status='FAILED'
        AND a.finished_at>clock_timestamp()-interval '7 days'),
      'lastDelivery',(SELECT jsonb_build_object('status',a.status,'at',a.finished_at,'error',a.last_error,'kind',a.kind)
        FROM public.procurement_alerts a WHERE a.recipient_id=r.id AND a.status IN ('SENT','FAILED')
        ORDER BY a.finished_at DESC,a.id LIMIT 1),
      'lastError',(SELECT a.last_error FROM public.procurement_alerts a WHERE a.recipient_id=r.id AND a.status='PENDING'
        AND a.last_error IS NOT NULL ORDER BY a.due_at LIMIT 1)) ORDER BY r.created_at,r.id)
    FROM public.procurement_alert_recipients r),'[]'),
    'recent',coalesce((SELECT jsonb_agg(x ORDER BY x->>'createdAt' DESC) FROM (
      SELECT jsonb_build_object('id',a.id,'kind',a.kind,'reason',a.reason,'status',a.status,'createdAt',a.created_at,
        'reference',a.payload->>'reference') AS x
      FROM public.procurement_alerts a ORDER BY a.created_at DESC,a.id LIMIT 20) y),'[]'));
END $$;

CREATE FUNCTION public.procurement_alert_recipient_set(actor uuid, recipient_key uuid, chat bigint, enable boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.procurement_alert_recipients; replayed boolean := false;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF enable IS NULL THEN RAISE EXCEPTION 'Invalid alert recipient' USING ERRCODE='22023'; END IF;
  IF recipient_key IS NULL THEN
    IF chat IS NULL OR chat<=0 THEN RAISE EXCEPTION 'Invalid alert recipient' USING ERRCODE='22023'; END IF;
    SELECT * INTO r FROM public.procurement_alert_recipients WHERE chat_id=chat FOR UPDATE;
    IF r.id IS NULL THEN
      INSERT INTO public.procurement_alert_recipients(chat_id,enabled,updated_by) VALUES(chat,enable,actor) RETURNING * INTO r;
      RETURN jsonb_build_object('id',r.id,'chatId',r.chat_id::text,'enabled',r.enabled,'created',true,'replayed',false);
    END IF;
    replayed := r.enabled=enable;
  ELSE
    SELECT * INTO r FROM public.procurement_alert_recipients WHERE id=recipient_key FOR UPDATE;
    IF r.id IS NULL THEN RAISE EXCEPTION 'Alert recipient not found' USING ERRCODE='P0002'; END IF;
    IF chat IS NOT NULL AND chat<>r.chat_id THEN RAISE EXCEPTION 'Alert chat is fixed' USING ERRCODE='22023'; END IF;
    replayed := r.enabled=enable;
  END IF;
  IF NOT replayed THEN
    UPDATE public.procurement_alert_recipients SET enabled=enable,updated_by=actor,updated_at=clock_timestamp()
      WHERE id=r.id RETURNING * INTO r;
    IF NOT enable THEN
      UPDATE public.procurement_alerts SET status='CANCELLED',lease_token=NULL,lease_until=NULL,finished_at=clock_timestamp()
        WHERE recipient_id=r.id AND status='PENDING';
    END IF;
  END IF;
  RETURN jsonb_build_object('id',r.id,'chatId',r.chat_id::text,'enabled',r.enabled,'created',false,'replayed',replayed);
END $$;

-- One test message per recipient per 10 minutes: a repeated click inside the window returns the queued one.
CREATE FUNCTION public.procurement_alert_test(actor uuid, recipient_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.procurement_alert_recipients; a public.procurement_alerts; window_key text;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO r FROM public.procurement_alert_recipients WHERE id=recipient_key FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Alert recipient not found' USING ERRCODE='P0002'; END IF;
  IF NOT r.enabled THEN RAISE EXCEPTION 'Alert recipient disabled' USING ERRCODE='55000'; END IF;
  window_key := 'test:'||floor(extract(epoch FROM clock_timestamp())/600)::bigint;
  INSERT INTO public.procurement_alerts(recipient_id,dedupe_key,kind,reason)
  VALUES(r.id,window_key,'TEST','TEST_MESSAGE') ON CONFLICT (recipient_id,dedupe_key) DO NOTHING RETURNING * INTO a;
  IF a.id IS NULL THEN
    SELECT * INTO STRICT a FROM public.procurement_alerts WHERE recipient_id=r.id AND dedupe_key=window_key;
    RETURN jsonb_build_object('alertId',a.id,'status',a.status,'replayed',true);
  END IF;
  RETURN jsonb_build_object('alertId',a.id,'status',a.status,'replayed',false);
END $$;

CREATE FUNCTION public.procurement_pilot_list(actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'botId',p.bot_id::text,'buyerId',p.buyer_id::text,
      'note',p.note,'enabled',p.enabled,'updatedAt',p.updated_at,
      'customer',(SELECT c.name FROM public.telegram_customer_identities ci JOIN public.clients c ON c.id=ci.customer_id
        WHERE ci.telegram_user_id=p.buyer_id))
    ORDER BY p.enabled DESC,p.updated_at DESC,p.id) FROM public.procurement_pilot_buyers p),'[]');
END $$;

CREATE FUNCTION public.procurement_pilot_set(actor uuid, pilot_key uuid, bot bigint, buyer bigint, enable boolean, label text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p public.procurement_pilot_buyers; clean text; created boolean := false;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.procurement_admin_actor(actor);
  IF enable IS NULL THEN RAISE EXCEPTION 'Invalid pilot Buyer' USING ERRCODE='22023'; END IF;
  clean := nullif(btrim(label),'');
  IF clean IS NOT NULL AND (length(clean)>120 OR clean ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'Invalid pilot Buyer' USING ERRCODE='22023';
  END IF;
  IF pilot_key IS NULL THEN
    IF bot IS NULL OR buyer IS NULL OR bot<=0 OR buyer<=0 THEN RAISE EXCEPTION 'Invalid pilot Buyer' USING ERRCODE='22023'; END IF;
    SELECT * INTO p FROM public.procurement_pilot_buyers WHERE (bot_id,buyer_id)=(bot,buyer) FOR UPDATE;
    IF p.id IS NULL THEN
      INSERT INTO public.procurement_pilot_buyers(bot_id,buyer_id,note,enabled,updated_by)
      VALUES(bot,buyer,clean,enable,actor) RETURNING * INTO p;
      created := true;
    END IF;
  ELSE
    SELECT * INTO p FROM public.procurement_pilot_buyers WHERE id=pilot_key FOR UPDATE;
    IF p.id IS NULL THEN RAISE EXCEPTION 'Pilot Buyer not found' USING ERRCODE='P0002'; END IF;
    IF (bot IS NOT NULL AND bot<>p.bot_id) OR (buyer IS NOT NULL AND buyer<>p.buyer_id) THEN
      RAISE EXCEPTION 'Pilot Buyer is fixed' USING ERRCODE='22023';
    END IF;
  END IF;
  IF NOT created AND (p.enabled IS DISTINCT FROM enable OR (label IS NOT NULL AND p.note IS DISTINCT FROM clean)) THEN
    UPDATE public.procurement_pilot_buyers SET enabled=enable,note=CASE WHEN label IS NULL THEN note ELSE clean END,
      updated_by=actor,updated_at=clock_timestamp() WHERE id=p.id RETURNING * INTO p;
  END IF;
  RETURN jsonb_build_object('id',p.id,'botId',p.bot_id::text,'buyerId',p.buyer_id::text,'note',p.note,'enabled',p.enabled,
    'updatedAt',p.updated_at,'created',created);
END $$;

-- ---------------------------------------------------------------------------
-- Stuck holds: Admin resolution queue (Owner item 2, approved 2026-12-16).
-- Money is never released automatically on timeout or "not found". A job that may have reached the supplier
-- and stopped at its automatic bound waits in "Đơn cần xử lý" until an Admin picks one of four final actions,
-- each with a note and evidence:
--   RELOOKUP          one more bounded batch of lookups with the same reference (3 cycles within 15 minutes,
--                     never a create or replay); at the bound the job returns to review with its hold.
--   GOODS_RECEIVED    goods imported through the validated Source path and linked to the job; settle at the
--                     actual charge; CLOSED.
--   CHARGED_NO_GOODS  supplier debited without delivering; settle at the charge; CLOSED, outcome
--                     SUPPLIER_DISPUTE; the Owner claims the refund outside the system.
--   NOT_CHARGED       wallet balance before == after proves no debit; release the hold; CLOSED.
-- Every action is immutable, idempotent by the client request id, and refused during a live worker lease.
-- ---------------------------------------------------------------------------
ALTER TABLE public.procurement_jobs
  ADD COLUMN relookup_until timestamptz,
  ADD COLUMN relookup_left integer CHECK (relookup_left BETWEEN 0 AND 3),
  ADD COLUMN relookup_fence bigint,
  ADD COLUMN resolution_outcome text CHECK (resolution_outcome IN ('GOODS_RECEIVED','SUPPLIER_DISPUTE','NOT_CHARGED')),
  ADD CONSTRAINT procurement_relookup_window CHECK ((relookup_until IS NULL)=(relookup_left IS NULL)),
  ADD CONSTRAINT procurement_resolution_closed CHECK (resolution_outcome IS NULL OR state='CLOSED');

CREATE TABLE public.procurement_resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  request_id uuid NOT NULL UNIQUE,
  digest char(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  action text NOT NULL CHECK (action IN ('RELOOKUP','GOODS_RECEIVED','CHARGED_NO_GOODS','NOT_CHARGED')),
  note text NOT NULL CHECK (length(note) BETWEEN 3 AND 1000),
  evidence_kind text NOT NULL CHECK (evidence_kind IN ('SUPPLIER_ORDER','TRANSACTION','BALANCE','OTHER')),
  evidence_ref text NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 300),
  before_minor bigint,
  after_minor bigint,
  charge_minor bigint CHECK (charge_minor>=0),
  previous_state text NOT NULL,
  previous_reason text,
  result jsonb NOT NULL,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX procurement_resolutions_job ON public.procurement_resolutions(job_id,created_at);
CREATE UNIQUE INDEX procurement_resolution_final ON public.procurement_resolutions(job_id) WHERE action<>'RELOOKUP';
CREATE TRIGGER procurement_resolution_immutable BEFORE UPDATE OR DELETE ON public.procurement_resolutions
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Goods the Admin received for a job, imported through the validated Source path (EXTERNAL_PURCHASED,
-- supplier reference <supplier code>:<job reference>:<ordinal>).
CREATE TABLE public.procurement_job_sources (
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 1000),
  source_id uuid NOT NULL UNIQUE REFERENCES public.sources,
  linked_by uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (job_id,ordinal)
);
CREATE TRIGGER procurement_job_source_immutable BEFORE UPDATE OR DELETE ON public.procurement_job_sources
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Why a job cannot take a final resolution now; NULL when it can. Caller holds the job row lock.
CREATE FUNCTION public.procurement_resolution_block(j public.procurement_jobs) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN j.resolution_outcome IS NOT NULL THEN 'ALREADY_RESOLVED'
    WHEN j.lease_owner IS NOT NULL AND j.lease_expires_at>clock_timestamp() THEN 'LIVE_WORKER_LEASE'
    WHEN j.relookup_until IS NOT NULL THEN 'RELOOKUP_ACTIVE'
    WHEN j.dispatch_prepared_at IS NULL THEN 'JOB_NOT_RESOLVABLE'
    WHEN NOT (j.state='RECONCILE_REVIEW' OR (j.review_required
      AND j.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED'))) THEN 'JOB_NOT_RESOLVABLE'
    WHEN NOT EXISTS (SELECT 1 FROM public.procurement_holds h WHERE h.job_id=j.id AND h.state='HELD') THEN 'HOLD_NOT_HELD'
  END;
$$;

-- Wallet snapshots around the dispatch: the latest one before it and the latest one after it. Advisory only.
CREATE FUNCTION public.procurement_resolution_balances(j public.procurement_jobs) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object(
    'before',(SELECT jsonb_build_object('availableMinor',b.available_minor::text,'observedAt',b.observed_at)
      FROM public.procurement_balances b WHERE b.wallet_id=j.wallet_id AND b.observed_at<=j.dispatch_prepared_at
      ORDER BY b.observed_at DESC,b.id LIMIT 1),
    'after',(SELECT jsonb_build_object('availableMinor',b.available_minor::text,'observedAt',b.observed_at,
        'reflectsOrder',j.reference=ANY(b.reflected_references))
      FROM public.procurement_balances b WHERE b.wallet_id=j.wallet_id AND b.observed_at>j.dispatch_prepared_at
      ORDER BY b.observed_at DESC,b.id LIMIT 1));
$$;

CREATE FUNCTION public.procurement_resolution_row(j public.procurement_jobs) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('jobId',j.id,'reference',j.reference,'state',j.state,'reason',j.last_reason,
    'supplier',jsonb_build_object('id',s.id,'code',s.code,'name',s.name),
    'offer',jsonb_build_object('id',o.id,'sku',o.sku,'name',o.title),
    'supplierOrderId',j.supplier_order_id,'quantity',j.quantity,
    'heldMinor',h.amount_minor::text,'chargedMinor',j.charged_minor::text,'currency',j.currency,
    'holdCreatedAt',h.created_at,'dispatchedAt',coalesce(j.dispatched_at,j.dispatch_prepared_at),
    'leaseUntil',CASE WHEN j.lease_expires_at>clock_timestamp() THEN j.lease_expires_at END,
    'relookupUntil',j.relookup_until,'relookupLeft',j.relookup_left,
    'block',public.procurement_resolution_block(j),
    'balances',public.procurement_resolution_balances(j),
    'linkedSources',(SELECT count(*) FROM public.procurement_job_sources l WHERE l.job_id=j.id),
    'deliveries',(SELECT count(*) FROM public.procurement_deliveries d WHERE d.job_id=j.id))
  FROM public.procurement_offers o
  JOIN public.procurement_suppliers s ON s.id=o.supplier_id
  JOIN public.procurement_holds h ON h.job_id=j.id
  WHERE o.id=j.offer_id;
$$;

-- Queue: every possibly-sent job still holding money that needs (or is getting) Admin attention, oldest
-- hold first on the cursor (holdCreatedAt, jobId) newest first.
CREATE FUNCTION public.procurement_resolution_queue(actor uuid, page_limit integer, after_at timestamptz, after_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE lim integer := least(greatest(coalesce(page_limit,25),1),100); rows jsonb;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT coalesce(jsonb_agg(public.procurement_resolution_row(x) ORDER BY h_at DESC,(x).id DESC),'[]') INTO rows
  FROM (SELECT j AS x,h.created_at AS h_at FROM public.procurement_jobs j JOIN public.procurement_holds h ON h.job_id=j.id
    WHERE h.state='HELD' AND j.dispatch_prepared_at IS NOT NULL AND j.resolution_outcome IS NULL
      AND (j.state='RECONCILE_REVIEW' OR j.relookup_until IS NOT NULL OR (j.review_required
        AND j.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED')))
      AND (after_at IS NULL OR (h.created_at,j.id)<(after_at,after_id))
    ORDER BY h.created_at DESC,j.id DESC LIMIT lim+1) q(x,h_at);
  RETURN jsonb_build_object('items',CASE WHEN jsonb_array_length(rows)>lim THEN rows-lim ELSE rows END,
    'more',jsonb_array_length(rows)>lim,
    'totals',coalesce((SELECT jsonb_object_agg(currency,total::text) FROM (SELECT j.currency,sum(h.amount_minor) total
      FROM public.procurement_jobs j JOIN public.procurement_holds h ON h.job_id=j.id
      WHERE h.state='HELD' AND j.dispatch_prepared_at IS NOT NULL AND j.resolution_outcome IS NULL
        AND (j.state='RECONCILE_REVIEW' OR j.relookup_until IS NOT NULL OR (j.review_required
          AND j.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED')))
      GROUP BY j.currency) t),'{}'));
END $$;

CREATE FUNCTION public.procurement_resolution_detail(actor uuid, job_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; block text;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procurement job not found' USING ERRCODE='P0002'; END IF;
  block := public.procurement_resolution_block(j);
  RETURN jsonb_build_object('job',public.procurement_resolution_row(j),'outcome',j.resolution_outcome,
    'eligibleActions',CASE WHEN block IS NOT NULL THEN '[]'::jsonb
      WHEN EXISTS (SELECT 1 FROM public.procurement_job_sources l WHERE l.job_id=j.id) THEN jsonb_build_array('GOODS_RECEIVED')
      ELSE jsonb_build_array('RELOOKUP','GOODS_RECEIVED','CHARGED_NO_GOODS','NOT_CHARGED') END,
    'eligibleOrdinals',coalesce((SELECT jsonb_agg(n ORDER BY n) FROM generate_series(1,j.quantity) n
      WHERE block IS NULL AND NOT EXISTS (SELECT 1 FROM public.procurement_job_sources l WHERE l.job_id=j.id AND l.ordinal=n)
        AND NOT EXISTS (SELECT 1 FROM public.procurement_job_items i WHERE i.job_id=j.id AND i.ordinal=n AND i.source_id IS NOT NULL)),'[]'),
    'linkedSources',coalesce((SELECT jsonb_agg(jsonb_build_object('ordinal',l.ordinal,'sourceId',l.source_id,'name',s.name,
        'linkedAt',l.linked_at) ORDER BY l.ordinal) FROM public.procurement_job_sources l JOIN public.sources s ON s.id=l.source_id
      WHERE l.job_id=j.id),'[]'),
    'actions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'action',r.action,'note',r.note,
        'evidenceKind',r.evidence_kind,'evidenceRef',r.evidence_ref,'beforeMinor',r.before_minor::text,
        'afterMinor',r.after_minor::text,'chargeMinor',r.charge_minor::text,'createdAt',r.created_at,'actorId',r.actor_id)
      ORDER BY r.created_at,r.id) FROM public.procurement_resolutions r WHERE r.job_id=j.id),'[]'),
    'lookupHistory',coalesce((SELECT jsonb_agg(x ORDER BY x->>'recordedAt') FROM (
      SELECT jsonb_build_object('recordedAt',o.recorded_at,'kind',o.kind,'found',o.payload->'found',
        'orderId',o.payload->'orderId','status',o.payload->'status','chargedMinor',o.payload->'chargedMinor',
        'reason',o.payload->'reason','phase',o.payload->'phase') AS x
      FROM public.procurement_observations o WHERE o.job_id=j.id AND o.kind IN ('CREATE','LOOKUP','DELIVERY','ERROR')
      ORDER BY o.recorded_at DESC LIMIT 50) y),'[]'));
END $$;

-- Import target for one received item of a job, read before the network validation of the credential.
CREATE FUNCTION public.procurement_job_source_target(actor uuid, job_key uuid, item_ordinal integer, credential_digest text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  o public.procurement_offers;
  saved_source uuid;
  saved_digest text;
  block text;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procurement job not found' USING ERRCODE='P0002'; END IF;
  IF (item_ordinal BETWEEN 1 AND j.quantity AND credential_digest ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid manual purchase slot' USING ERRCODE='22023';
  END IF;
  SELECT * INTO STRICT o FROM public.procurement_offers WHERE id=j.offer_id;
  SELECT s.id,s.fingerprint INTO saved_source,saved_digest
  FROM public.procurement_job_sources l JOIN public.sources s ON s.id=l.source_id
  WHERE l.job_id=j.id AND l.ordinal=item_ordinal;
  IF saved_source IS NOT NULL AND saved_digest IS DISTINCT FROM credential_digest THEN
    RAISE EXCEPTION 'Manual purchase slot is occupied' USING ERRCODE='23505';
  END IF;
  IF saved_source IS NULL THEN
    block := public.procurement_resolution_block(j);
    IF block IS NOT NULL THEN RAISE EXCEPTION '%',block USING ERRCODE='55000'; END IF;
    IF EXISTS (SELECT 1 FROM public.procurement_job_items i WHERE i.job_id=j.id AND i.ordinal=item_ordinal AND i.source_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Manual purchase slot is occupied' USING ERRCODE='23505';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.source_adapter_policies ap
      WHERE (ap.provider,ap.realm,ap.adapter,ap.adapter_version,ap.base_url)
        =(o.provider,o.realm,o.adapter,o.adapter_version,o.base_url) AND ap.enabled) THEN
      RAISE EXCEPTION 'Adapter policy unavailable' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN jsonb_build_object('baseUrl',o.base_url,'provider',o.provider,'productId',o.product_id,
    'supplierReference',(SELECT code FROM public.procurement_suppliers WHERE id=o.supplier_id)||':'||j.reference||':'||item_ordinal,
    'saved',CASE WHEN saved_source IS NOT NULL THEN
      jsonb_build_object('id',saved_source,'status','SAVED','validation',public.source_read_import_validation(saved_source)) END);
END $$;

CREATE FUNCTION public.procurement_import_job_source(actor uuid, job_key uuid, item_ordinal integer,
  source_key uuid, display_name text, endpoint text, expires timestamptz, priority integer, encrypted bytea, iv bytea,
  tag bytea, encryption_version text, credential_digest text, identifiers text[], tested text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  target jsonb;
  j public.procurement_jobs;
  offer public.procurement_offers;
  checked timestamptz;
BEGIN
  PERFORM public.commerce_lock();
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  target := public.procurement_job_source_target(actor,job_key,item_ordinal,credential_digest);
  IF target->>'saved' IS NOT NULL THEN
    RETURN jsonb_build_object('result',target->'saved','replayed',true);
  END IF;
  SELECT * INTO STRICT offer FROM public.procurement_offers WHERE id=j.offer_id FOR SHARE;
  IF endpoint IS DISTINCT FROM offer.base_url THEN
    RAISE EXCEPTION 'Manual purchase endpoint changed' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.source_adapter_policies ap
    WHERE (ap.provider,ap.realm,ap.adapter,ap.adapter_version,ap.base_url)
      =(offer.provider,offer.realm,offer.adapter,offer.adapter_version,offer.base_url) AND ap.enabled FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Adapter policy unavailable' USING ERRCODE='23514'; END IF;
  checked := public.source_import_validated(source_key,display_name,offer.provider,endpoint,'EXTERNAL_PURCHASED',expires,
    priority,encrypted,iv,tag,encryption_version,credential_digest,offer.product_id,NULL,target->>'supplierReference',identifiers,tested);
  INSERT INTO public.procurement_job_sources(job_id,ordinal,source_id,linked_by) VALUES (j.id,item_ordinal,source_key,actor);
  RETURN jsonb_build_object('result',jsonb_build_object('id',source_key,'status','SAVED',
    'validation',jsonb_build_object('testedModel',tested,'validatedAt',checked)),'replayed',false);
END $$;

-- Final close shared by the three settling actions. The hold is settled at the charge or released.
CREATE FUNCTION public.procurement_resolution_close(j public.procurement_jobs, outcome text, charge bigint, release boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE i public.procurement_intents;
BEGIN
  IF NOT release THEN PERFORM public.procurement_note_charge(j,charge); END IF;
  UPDATE public.procurement_holds SET state=CASE WHEN release THEN 'RELEASED' ELSE 'SETTLED' END,
    actual_minor=CASE WHEN release THEN 0 ELSE charge END,updated_at=clock_timestamp() WHERE job_id=j.id AND state='HELD';
  UPDATE public.procurement_job_items SET state='MISSING',reason=outcome,updated_at=clock_timestamp()
    WHERE job_id=j.id AND state='PENDING';
  UPDATE public.procurement_jobs SET state='CLOSED',resolution_outcome=outcome,last_reason=outcome,review_required=false,
    lease_owner=NULL,lease_expires_at=NULL,fencing=fencing+1,relookup_until=NULL,relookup_left=NULL,
    updated_at=clock_timestamp() WHERE id=j.id;
  UPDATE public.procurement_intents SET state='FAILED',reason=outcome,updated_at=clock_timestamp()
    WHERE id=j.intent_id AND state='OPEN' RETURNING * INTO i;
  IF i.kind='BUYER_DEMAND' THEN
    INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id) VALUES(i.id,'PREPARATION_FAILED',i.bot_id,i.buyer_id)
      ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- One Admin resolution. fields: {action,note,evidence:{kind,ref,beforeMinor?,afterMinor?},chargeMinor?,confirmNoCharge?}.
CREATE FUNCTION public.procurement_resolve(actor uuid, job_key uuid, request_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  prior public.procurement_resolutions;
  act text := fields->>'action';
  note_text text := btrim(fields->>'note');
  ev_kind text := fields#>>'{evidence,kind}';
  ev_ref text := btrim(fields#>>'{evidence,ref}');
  before_amt bigint;
  after_amt bigint;
  charge bigint;
  sum_digest text;
  block text;
  linked integer;
  received integer;
  result jsonb;
  resolution_key uuid := gen_random_uuid();
  prev_state text;
  prev_reason text;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF request_key IS NULL OR act IS NULL OR act NOT IN ('RELOOKUP','GOODS_RECEIVED','CHARGED_NO_GOODS','NOT_CHARGED')
    OR note_text IS NULL OR length(note_text) NOT BETWEEN 3 AND 1000
    OR ev_kind IS NULL OR ev_kind NOT IN ('SUPPLIER_ORDER','TRANSACTION','BALANCE','OTHER')
    OR ev_ref IS NULL OR length(ev_ref) NOT BETWEEN 1 AND 300 OR ev_ref ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023';
  END IF;
  BEGIN
    before_amt := (fields#>>'{evidence,beforeMinor}')::bigint;
    after_amt := (fields#>>'{evidence,afterMinor}')::bigint;
    charge := (fields->>'chargeMinor')::bigint;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023';
  END;
  IF charge<0 THEN RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023'; END IF;
  PERFORM public.commerce_lock();
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procurement job not found' USING ERRCODE='P0002'; END IF;
  -- The digest binds the request to the goods linked to the job (immutable once settled).
  sum_digest := encode(sha256(convert_to(jsonb_build_object('actor',actor,'job',job_key,'action',act,'note',note_text,
    'kind',ev_kind,'ref',ev_ref,'before',before_amt,'after',after_amt,'charge',charge,
    'confirm',coalesce((fields->>'confirmNoCharge')::boolean,false),
    'goods',CASE WHEN act='GOODS_RECEIVED' THEN (SELECT jsonb_agg(l.source_id ORDER BY l.ordinal)
      FROM public.procurement_job_sources l WHERE l.job_id=job_key) END)::text,'UTF8')),'hex');
  -- Replay first: an identical retry returns the recorded result even though the job has moved on.
  SELECT * INTO prior FROM public.procurement_resolutions WHERE request_id=request_key;
  IF FOUND THEN
    IF prior.job_id<>job_key OR prior.digest<>sum_digest THEN RAISE EXCEPTION 'RESOLUTION_REPLAY_MISMATCH' USING ERRCODE='55000'; END IF;
    RETURN prior.result||jsonb_build_object('replayed',true);
  END IF;
  prev_state := j.state;
  prev_reason := j.last_reason;
  -- A worker whose lease expired is fenced out by the action below.
  block := public.procurement_resolution_block(j);
  IF block IS NOT NULL THEN RAISE EXCEPTION '%',block USING ERRCODE='55000'; END IF;

  SELECT count(*) INTO linked FROM public.procurement_job_sources WHERE job_id=j.id;
  SELECT count(*) INTO received FROM public.procurement_job_items WHERE job_id=j.id AND source_id IS NOT NULL;

  IF act='RELOOKUP' THEN
    IF charge IS NOT NULL OR before_amt IS NOT NULL OR after_amt IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023';
    END IF;
    -- Goods the Admin already imported for this job must be settled, not raced by automatic delivery import.
    IF linked>0 THEN RAISE EXCEPTION 'GOODS_ALREADY_LINKED' USING ERRCODE='55000'; END IF;
    UPDATE public.procurement_jobs SET state='UNKNOWN',review_required=true,last_reason='RELOOKUP_REQUESTED',
      next_attempt_at=clock_timestamp(),relookup_until=clock_timestamp()+interval '15 minutes',relookup_left=3,
      lease_owner=NULL,lease_expires_at=NULL,fencing=fencing+1,relookup_fence=fencing+1,updated_at=clock_timestamp()
      WHERE id=j.id RETURNING * INTO j;
    -- No Buyer deadline extension: a Buyer still waiting gets the standard notice; found goods go to stock.
    WITH failed AS (UPDATE public.procurement_intents SET state='FAILED',reason='RECONCILE_REVIEW',updated_at=clock_timestamp()
      WHERE id=j.intent_id AND state='OPEN' RETURNING *)
    INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id)
      SELECT id,'PREPARATION_FAILED',bot_id,buyer_id FROM failed WHERE kind='BUYER_DEMAND' ON CONFLICT DO NOTHING;
  ELSIF act='GOODS_RECEIVED' THEN
    IF charge IS NULL THEN RAISE EXCEPTION 'CHARGE_REQUIRED' USING ERRCODE='22023'; END IF;
    IF linked+received=0 THEN RAISE EXCEPTION 'GOODS_NOT_LINKED' USING ERRCODE='55000'; END IF;
    IF charge=0 AND ev_kind='OTHER' THEN RAISE EXCEPTION 'CHARGE_REQUIRED' USING ERRCODE='22023'; END IF;
    -- Every linked Source must still be usable at settlement.
    IF EXISTS (SELECT 1 FROM public.procurement_job_sources l JOIN public.sources src ON src.id=l.source_id
      WHERE l.job_id=j.id AND src.status<>'ACTIVE') THEN RAISE EXCEPTION 'SOURCE_VALIDATION_FAILED' USING ERRCODE='55000'; END IF;
    IF j.charged_minor IS NOT NULL AND j.charged_minor<>charge THEN RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000'; END IF;
    -- Received items are linked to the job; they stay QUARANTINED here and sell through normal inventory.
    INSERT INTO public.procurement_job_items(job_id,ordinal,state,supplier_item_id,source_id,reason)
    SELECT j.id,l.ordinal,'QUARANTINED','admin:'||resolution_key||':'||l.ordinal,l.source_id,'ADMIN_RECEIVED'
    FROM public.procurement_job_sources l WHERE l.job_id=j.id
    ON CONFLICT (job_id,ordinal) DO UPDATE SET state='QUARANTINED',supplier_item_id=EXCLUDED.supplier_item_id,
      source_id=EXCLUDED.source_id,reason='ADMIN_RECEIVED',updated_at=clock_timestamp()
      WHERE public.procurement_job_items.state IN ('PENDING','MISSING','FAILED') AND public.procurement_job_items.source_id IS NULL;
    PERFORM public.procurement_resolution_close(j,'GOODS_RECEIVED',charge,false);
  ELSIF act='CHARGED_NO_GOODS' THEN
    IF charge IS NULL OR charge<=0 THEN RAISE EXCEPTION 'CHARGE_REQUIRED' USING ERRCODE='22023'; END IF;
    IF ev_kind='OTHER' THEN RAISE EXCEPTION 'BALANCE_EVIDENCE_REQUIRED' USING ERRCODE='22023'; END IF;
    IF linked+received>0 OR EXISTS (SELECT 1 FROM public.procurement_deliveries WHERE job_id=j.id)
      OR (j.charged_minor IS NOT NULL AND j.charged_minor<>charge) THEN
      RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000';
    END IF;
    PERFORM public.procurement_resolution_close(j,'SUPPLIER_DISPUTE',charge,false);
  ELSE
    IF coalesce((fields->>'confirmNoCharge')::boolean,false) IS NOT TRUE OR ev_kind<>'BALANCE'
      OR before_amt IS NULL OR after_amt IS NULL OR before_amt<>after_amt THEN
      RAISE EXCEPTION 'BALANCE_EVIDENCE_REQUIRED' USING ERRCODE='22023';
    END IF;
    IF charge IS NOT NULL AND charge<>0 THEN RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023'; END IF;
    IF coalesce(j.charged_minor,0)>0 OR linked+received>0 OR EXISTS (SELECT 1 FROM public.procurement_deliveries WHERE job_id=j.id)
      OR EXISTS (SELECT 1 FROM public.procurement_observations o WHERE o.job_id=j.id AND o.kind IN ('CREATE','LOOKUP')
        AND coalesce(o.payload->>'chargedMinor','') ~ '^[1-9][0-9]*$')
      OR EXISTS (SELECT 1 FROM public.procurement_balances b WHERE b.wallet_id=j.wallet_id
        AND b.observed_at>j.dispatch_prepared_at AND j.reference=ANY(b.reflected_references)) THEN
      RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000';
    END IF;
    PERFORM public.procurement_resolution_close(j,'NOT_CHARGED',NULL,true);
  END IF;

  SELECT * INTO STRICT j FROM public.procurement_jobs WHERE id=job_key;
  result := jsonb_build_object('id',resolution_key,'jobId',j.id,'action',act,'state',j.state,'outcome',j.resolution_outcome,
    'hold',(SELECT jsonb_build_object('state',h.state,'actualMinor',h.actual_minor::text) FROM public.procurement_holds h WHERE h.job_id=j.id),
    'relookupUntil',j.relookup_until);
  INSERT INTO public.procurement_resolutions(id,job_id,request_id,digest,action,note,evidence_kind,evidence_ref,before_minor,
    after_minor,charge_minor,previous_state,previous_reason,result,actor_id)
  VALUES (resolution_key,j.id,request_key,sum_digest,act,note_text,ev_kind,ev_ref,before_amt,after_amt,charge,
    prev_state,prev_reason,result,actor);
  RETURN result||jsonb_build_object('replayed',false);
END $$;

-- Worker entry points replaced with the same signatures so an Admin relookup window is bounded by itself:
-- no create or replay inside it, three claims within 15 minutes, then back to review with the hold kept.
CREATE OR REPLACE FUNCTION public.procurement_claim(worker text, lease_seconds integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  controls public.procurement_controls;
  j public.procurement_jobs;
  action text;
BEGIN
  IF (length(worker) BETWEEN 1 AND 160 AND lease_seconds BETWEEN 2 AND 600) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid worker lease' USING ERRCODE='22023';
  END IF;
  -- Task 3.9: an Admin relookup window that ran out (time or cycles) returns to review with its hold, even
  -- while the emergency stop blocks connector calls.
  UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,last_reason='RELOOKUP_EXHAUSTED_REVIEW',
    relookup_until=NULL,relookup_left=NULL,lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
  WHERE id IN (SELECT x.id FROM public.procurement_jobs x WHERE x.relookup_until IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.procurement_holds h WHERE h.job_id=x.id AND h.state='HELD')
      AND (relookup_until<=clock_timestamp() OR relookup_left<=0)
      AND (lease_owner IS NULL OR lease_expires_at<=clock_timestamp()) LIMIT 20 FOR UPDATE SKIP LOCKED);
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
      AND x.resolution_outcome IS NULL
      AND (x.relookup_until IS NULL OR (x.relookup_until>clock_timestamp() AND x.relookup_left>0))
      AND (x.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED')
        OR (x.state='BUDGET_HELD' AND NOT controls.stop_new_purchases
          AND (SELECT count(*) FROM public.procurement_jobs f WHERE f.account_id=x.account_id
            AND f.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN'))
            <coalesce((public.procurement_current_policy(x.account_id)).max_concurrency,0)))
    ORDER BY (x.state<>'BUDGET_HELD') DESC,x.next_attempt_at,x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.procurement_jobs SET lease_owner=worker,lease_expires_at=clock_timestamp()+make_interval(secs=>lease_seconds),
    fencing=fencing+1,relookup_left=relookup_left-1,updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
  INSERT INTO public.procurement_attempts(job_id,fencing,worker) VALUES(j.id,j.fencing,worker);
  -- A durable dispatch marker without a recorded outcome means the create may have happened: look up only.
  action := CASE WHEN j.state='BUDGET_HELD' THEN 'DISPATCH' ELSE 'RECONCILE' END;
  -- Each claim inside an Admin relookup window spends one of its three cycles (decremented above).
  RETURN jsonb_build_object('jobId',j.id,'fencing',j.fencing,'action',action,'state',j.state,'reference',j.reference,
    'correlationId',j.correlation_id,'quantity',j.quantity,'maxTotalMinor',j.max_total_minor::text,'currency',j.currency,
    'supplierOrderId',j.supplier_order_id,'lookupAttempts',j.lookup_attempts,'deadlineAt',j.deadline_at,
    'accountId',j.account_id,'target',public.procurement_connection_target(j.account_id),
    'dispatchQuote',j.dispatch_quote,
    'offer',(SELECT jsonb_build_object('id',o.id,'sku',o.sku,'currency',o.currency) FROM public.procurement_offers o WHERE o.id=j.offer_id),
    'maxAge',(public.procurement_current_policy(j.account_id)).balance_max_age_seconds);
END $$;

CREATE OR REPLACE FUNCTION public.procurement_record_lookup(job_key uuid, worker text, generation bigint, is_found boolean,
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
      IF j.relookup_until IS NULL AND j.lookup_attempts<max_lookups AND j.dispatch_connector_revision IS NOT DISTINCT FROM connector_revision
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
    IF charged=0 AND j.charged_minor IS NOT DISTINCT FROM 0 THEN
      PERFORM public.procurement_close_rejected(j);
      RETURN '{"action":"STOP","reason":"SUPPLIER_REJECTED"}';
    END IF;
    -- Rejected with an unknown or non-zero charge: the hold stays, settlement waits for evidence.
    UPDATE public.procurement_jobs SET state='UNKNOWN',review_required=true,
      last_reason=CASE WHEN charged IS NULL THEN 'REJECTED_CHARGE_UNPROVEN' ELSE 'REJECTED_AFTER_CHARGE' END WHERE id=j.id;
    why := CASE WHEN charged IS NULL THEN 'REJECTED_CHARGE_UNPROVEN' ELSE 'REJECTED_AFTER_CHARGE' END;
  ELSE
    -- Found and progressing: bounded by the job deadline rather than the unproven-lookup budget.
    IF coalesce(j.relookup_until,j.deadline_at)<=clock_timestamp() THEN why := 'DELIVERY_OVERDUE'; END IF;
    UPDATE public.procurement_jobs SET supplier_order_id=order_ref,supplier_status=status,
      dispatched_at=coalesce(dispatched_at,clock_timestamp()),
      state=CASE WHEN j.state IN ('DISPATCH_PREPARED','DISPATCHED','UNKNOWN') THEN 'PENDING' ELSE j.state END,
      last_reason=CASE WHEN why IS NULL THEN NULL ELSE last_reason END WHERE id=j.id RETURNING * INTO j;
    PERFORM public.procurement_note_charge(j,charged);
    IF why IS NULL THEN RETURN '{"action":"FETCH"}'; END IF;
  END IF;
  -- Waiting outcome. Bound the automatic reconciliation by attempts and deadline; the hold stays.
  -- Task 3.9: inside an Admin relookup window the bound is the window, not the original budget/deadline.
  IF (CASE WHEN j.relookup_until IS NOT NULL THEN j.relookup_left<=0 OR j.relookup_until<=clock_timestamp()
      ELSE j.lookup_attempts>=max_lookups OR j.deadline_at<=clock_timestamp() END) THEN
    UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,relookup_until=NULL,relookup_left=NULL,
      last_reason=left(why||'_REVIEW',80),lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=j.id;
    RETURN jsonb_build_object('action','STOP','reason','RECONCILE_REVIEW');
  END IF;
  RETURN jsonb_build_object('action','WAIT','reason',why);
END $$;

CREATE OR REPLACE FUNCTION public.procurement_release(job_key uuid, worker text, generation bigint, delay_seconds integer, why text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN false; END IF;
  -- QA-02/R1-12: a job that may have reached the supplier and is past its deadline stops automatic
  -- reconciliation here too, so failing lookup reads (timeouts, 5xx) cannot poll forever. The hold stays.
  IF j.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED') AND (CASE WHEN j.relookup_until IS NOT NULL
      THEN j.relookup_left<=0 OR j.relookup_until<=clock_timestamp() ELSE j.deadline_at<=clock_timestamp() END) THEN
    UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,lease_owner=NULL,lease_expires_at=NULL,
      relookup_until=NULL,relookup_left=NULL,
      last_reason=left(coalesce(why,'DEADLINE')||'_REVIEW',80),updated_at=clock_timestamp() WHERE id=j.id;
    RETURN true;
  END IF;
  -- Task 3.9 (Owner item 6, QA/review finding 7): a supplier quote or balance failure before anything was sent
  -- stops the purchase and alerts the Admin. It is never retried later without the Admin.
  IF j.state='BUDGET_HELD' AND j.dispatch_prepared_at IS NULL
    AND (why LIKE 'PRE\_DISPATCH\_%' OR why='QUOTE_UNUSABLE')
    AND why NOT IN ('PRE_DISPATCH_EMERGENCY_STOP','PRE_DISPATCH_LEASE_LOST','PRE_DISPATCH_PURCHASES_STOPPED') THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED',left(why,80));
    RETURN true;
  END IF;
  UPDATE public.procurement_jobs SET lease_owner=NULL,lease_expires_at=NULL,
    -- Inside a relookup window cycles stay within the 15 minutes (at most 4 minutes apart).
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(greatest(delay_seconds,0),
      CASE WHEN j.relookup_until IS NOT NULL THEN 240 ELSE 86400 END)),
    last_reason=coalesce(left(why,80),last_reason),
    updated_at=clock_timestamp() WHERE id=j.id;
  RETURN true;
END $$;


-- Review fixes (Codex review 2026-12-16): charge evidence, receipt fencing, relookup read gate.
CREATE OR REPLACE FUNCTION public.procurement_note_charge(j public.procurement_jobs, charged bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE known bigint;
BEGIN
  IF charged IS NULL THEN RETURN; END IF;
  -- Review fix: a known charge is evidence. A different later report (for example a zero-charge rejection after
  -- a debit) never overwrites it; the job keeps its hold and goes to review.
  SELECT charged_minor INTO known FROM public.procurement_jobs WHERE id=j.id FOR UPDATE;
  IF known IS NOT NULL AND known<>charged THEN
    UPDATE public.procurement_jobs SET review_required=true,last_reason='CHARGE_CONFLICT',updated_at=clock_timestamp() WHERE id=j.id;
    RETURN;
  END IF;
  UPDATE public.procurement_jobs SET charged_minor=charged,overrun=overrun OR charged>max_total_minor WHERE id=j.id;
  UPDATE public.procurement_holds SET actual_minor=charged,updated_at=clock_timestamp() WHERE job_id=j.id;
  IF charged>j.max_total_minor AND NOT (SELECT stop_new_purchases FROM public.procurement_controls WHERE singleton) THEN
    UPDATE public.procurement_controls SET stop_new_purchases=true,reason='SUPPLIER_OVERRUN',updated_by=NULL,
      updated_at=clock_timestamp() WHERE singleton;
    INSERT INTO public.procurement_control_events(stop_new_purchases,emergency_connection_stop,reason)
      SELECT true,emergency_connection_stop,'SUPPLIER_OVERRUN '||j.reference FROM public.procurement_controls WHERE singleton;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.procurement_store_delivery(job_key uuid, worker text, generation bigint, job_reference text,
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
  -- Task 3.9: nothing is written after an Admin resolution or a terminal state, nor from a lease issued
  -- before the latest Admin relookup grant.
  IF EXISTS (SELECT 1 FROM public.procurement_jobs WHERE id=job_key AND (resolution_outcome IS NOT NULL
      OR state IN ('CLOSED','CANCELLED','REJECTED_FINAL') OR generation<coalesce(relookup_fence,0))) THEN
    RETURN false;
  END IF;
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

CREATE OR REPLACE FUNCTION public.procurement_gate(job_key uuid, worker text, generation bigint, call_kind text) RETURNS text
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
  -- Task 3.9: an Admin relookup window is enforced at every connector read, not only at claim.
  IF j.relookup_until IS NOT NULL AND j.relookup_until<=clock_timestamp() THEN RETURN 'RELOOKUP_EXPIRED'; END IF;
  IF call_kind IN ('create','replay') THEN RETURN public.procurement_send_block(j,call_kind); END IF;
  RETURN NULL;
END $$;

-- Leaving the possibly-sent states always ends an Admin relookup window.
CREATE FUNCTION public.procurement_job_window_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.state NOT IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED') THEN
    NEW.relookup_until := NULL;
    NEW.relookup_left := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_job_window_guard BEFORE UPDATE OF state ON public.procurement_jobs
FOR EACH ROW EXECUTE FUNCTION public.procurement_job_window_guard();

-- ---------------------------------------------------------------------------
-- Privileges. Tables have no direct grants; every entry point is a definer function.
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.procurement_pilot_buyers, public.procurement_alert_recipients, public.procurement_alerts,
  public.procurement_alert_schedule FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_pilot_allowed(bigint,bigint),
  public.procurement_alert_enqueue(text,text,text,uuid,jsonb), public.procurement_alert_job_payload(uuid),
  public.procurement_alert_routine(text), public.procurement_job_alert(), public.procurement_source_alert(),
  public.procurement_alert_admission(uuid,text), public.procurement_quote_price_block(public.procurement_jobs,jsonb),
  public.procurement_guard_policy_vnd(), public.procurement_alert_scan(), public.procurement_alert_claim(),
  public.procurement_alert_finish(uuid,uuid,text,bigint,integer,text), public.procurement_alert_settings(uuid),
  public.procurement_alert_recipient_set(uuid,uuid,bigint,boolean), public.procurement_alert_test(uuid,uuid),
  public.procurement_pilot_list(uuid), public.procurement_pilot_set(uuid,uuid,bigint,bigint,boolean,text),
  public.procurement_resolution_block(public.procurement_jobs), public.procurement_resolution_balances(public.procurement_jobs),
  public.procurement_resolution_row(public.procurement_jobs), public.procurement_resolution_close(public.procurement_jobs,text,bigint,boolean),
  public.procurement_resolution_queue(uuid,integer,timestamptz,uuid), public.procurement_resolution_detail(uuid,uuid),
  public.procurement_job_source_target(uuid,uuid,integer,text),
  public.procurement_import_job_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text),
  public.procurement_resolve(uuid,uuid,uuid,jsonb), public.procurement_job_window_guard() FROM PUBLIC;
REVOKE ALL ON TABLE public.procurement_resolutions, public.procurement_job_sources FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_alert_scan(), public.procurement_alert_claim(),
      public.procurement_alert_finish(uuid,uuid,text,bigint,integer,text), public.procurement_alert_settings(uuid),
      public.procurement_alert_recipient_set(uuid,uuid,bigint,boolean), public.procurement_alert_test(uuid,uuid),
      public.procurement_pilot_list(uuid), public.procurement_pilot_set(uuid,uuid,bigint,bigint,boolean,text),
      public.procurement_resolution_queue(uuid,integer,timestamptz,uuid), public.procurement_resolution_detail(uuid,uuid),
      public.procurement_job_source_target(uuid,uuid,integer,text),
      public.procurement_import_job_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text),
      public.procurement_resolve(uuid,uuid,uuid,jsonb) TO source_admin;
  END IF;
END $$;
