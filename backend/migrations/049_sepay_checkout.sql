-- SePay transfers use the same canonical allowance and fulfillment ledgers as Stars.
SELECT pg_advisory_xact_lock(725190133);

ALTER TABLE public.commerce_orders
  DROP CONSTRAINT commerce_order_telegram_scope,
  ADD CONSTRAINT commerce_order_telegram_scope CHECK (
    CASE WHEN operation_key LIKE 'sepay:%' THEN
      NOT synthetic AND NOT telegram_test AND NOT internal_grant AND currency='VND' AND price_amount>0
      AND (status IN ('PAID_PENDING_FULFILLMENT','FULFILLED'))=(customer_id IS NOT NULL)
    ELSE
      (customer_id IS NOT NULL OR telegram_test OR operation_key LIKE 'telegram-live/%')
      AND (NOT (telegram_test OR operation_key LIKE 'telegram-live/%') OR
        (synthetic=telegram_test AND NOT internal_grant
          AND (status IN ('PAID_PENDING_FULFILLMENT','FULFILLED'))=(customer_id IS NOT NULL)))
    END),
  DROP CONSTRAINT commerce_orders_check,
  ADD CONSTRAINT commerce_order_checkout_interval CHECK (isfinite(created_at) AND
    CASE WHEN operation_key LIKE 'sepay:%' THEN
      payment_deadline>created_at AND payment_deadline<=created_at+interval '1 hour'
    ELSE payment_deadline=created_at+make_interval(secs=>hold_seconds) END);

ALTER TABLE public.commerce_payment_facts DROP CONSTRAINT commerce_payment_verifier,
  ADD CONSTRAINT commerce_payment_verifier CHECK (
    (verification_method IN ('SYNTHETIC_FIXTURE','TELEGRAM_TEST','TELEGRAM_STARS') AND verifying_admin_id IS NULL)
    OR (verification_method='OWNER_VERIFIED' AND verifying_admin_id IS NOT NULL)
    OR (verification_method='SEPAY_HMAC' AND verifying_admin_id IS NULL AND provider='sepay' AND currency='VND'));

CREATE TABLE public.sepay_orders (
  reference text PRIMARY KEY CHECK (reference ~ '^[A-Z0-9]{6,40}$'),
  order_id uuid NOT NULL UNIQUE REFERENCES public.commerce_orders,
  channel text NOT NULL CHECK (channel IN ('web','telegram')),
  owner text NOT NULL,
  bot_id bigint,
  account text NOT NULL CHECK (account ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  plan_name text NOT NULL,
  bank_code text NOT NULL CHECK (length(bank_code) BETWEEN 1 AND 32),
  bank_name text NOT NULL CHECK (length(bank_name) BETWEEN 1 AND 128),
  account_name text NOT NULL CHECK (length(account_name) BETWEEN 1 AND 128),
  sub_account text CHECK (length(sub_account) BETWEEN 1 AND 128),
  requested_source uuid REFERENCES public.sources,
  operator_retry_at timestamptz,
  gateway_url text NOT NULL CHECK (length(gateway_url) BETWEEN 1 AND 2048),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','expired','paid','review','fulfilled','refund_pending','refunded')),
  reason text,
  envelope text CHECK (length(envelope) BETWEEN 1 AND 16384),
  delivered_at timestamptz,
  buyer_notice_at timestamptz,
  refund_notice_at timestamptz,
  -- A short delivery lease: one poller sends a notice at a time, and a send
  -- that was never acknowledged is retried once the lease lapses.
  buyer_notice_claimed_at timestamptz,
  refund_notice_claimed_at timestamptz,
  -- Counts completed refunds; a refund notice acknowledges only the cycle it was sent for.
  refund_cycle integer NOT NULL DEFAULT 0 CHECK (refund_cycle>=0),
  CHECK (CASE WHEN channel='web' THEN owner ~ '^[a-f0-9]{64}$' AND bot_id IS NULL
    ELSE owner ~ '^[1-9][0-9]{0,15}$' AND bot_id IS NOT NULL AND bot_id>0 END),
  CHECK ((status='fulfilled')=(envelope IS NOT NULL)),
  CHECK (delivered_at IS NULL OR (status='fulfilled' AND channel='telegram')),
  CHECK (buyer_notice_at IS NULL OR (channel='telegram' AND reason='AMOUNT_MISMATCH')),
  CHECK (refund_notice_at IS NULL OR (channel='telegram' AND status='refunded'))
);
CREATE INDEX sepay_order_work ON public.sepay_orders(status,reference)
  WHERE status IN ('pending','paid','review','fulfilled');

-- Immutable normalized observation; mutable disposition and operator evidence are separate.
CREATE TABLE public.sepay_transfers (
  account text NOT NULL CHECK (account ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  transaction_id text NOT NULL CHECK (transaction_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  sub_account text CHECK (length(sub_account) BETWEEN 1 AND 128 AND sub_account !~ '[[:cntrl:]]'),
  code text CHECK (code ~ '^[A-Z0-9]{6,40}$'),
  amount_vnd bigint NOT NULL CHECK (amount_vnd BETWEEN 1 AND 9007199254740991),
  occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
  received_at timestamptz NOT NULL CHECK (isfinite(received_at) AND occurred_at<=received_at),
  bank_reference text CHECK (length(bank_reference) BETWEEN 1 AND 128 AND bank_reference !~ '[[:cntrl:]]'),
  recorded_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (account,transaction_id)
);
CREATE TRIGGER sepay_transfer_immutable BEFORE UPDATE OR DELETE ON public.sepay_transfers
  FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.sepay_transfer_dispositions (
  account text NOT NULL,
  transaction_id text NOT NULL,
  reference text REFERENCES public.sepay_orders,
  status text NOT NULL CHECK (status IN ('review','accepted','refund_pending','refunded')),
  reason text,
  payment_id uuid UNIQUE REFERENCES public.commerce_payment_facts,
  refund_claimed_by uuid REFERENCES public.admin_users,
  refund_claimed_at timestamptz,
  refund_confirmed_by uuid REFERENCES public.admin_users,
  refund_confirmed_at timestamptz,
  refund_bank_reference text CHECK (length(refund_bank_reference) BETWEEN 1 AND 128 AND refund_bank_reference !~ '[[:cntrl:]]'),
  refund_amount_vnd bigint CHECK (refund_amount_vnd BETWEEN 1 AND 9007199254740991),
  alerted_at timestamptz,
  refund_due_alerted_at timestamptz,
  conflict_digest text CHECK (conflict_digest ~ '^[a-f0-9]{64}$'),
  conflict_reviewed_at timestamptz,
  PRIMARY KEY (account,transaction_id),
  FOREIGN KEY (account,transaction_id) REFERENCES public.sepay_transfers,
  CHECK (payment_id IS NULL OR status='accepted'),
  CHECK ((status IN ('refund_pending','refunded'))=(refund_claimed_by IS NOT NULL AND refund_claimed_at IS NOT NULL)),
  CHECK ((status='refunded')=(refund_confirmed_by IS NOT NULL AND refund_confirmed_at IS NOT NULL
    AND refund_bank_reference IS NOT NULL AND refund_amount_vnd IS NOT NULL)),
  UNIQUE (account,refund_bank_reference)
);
CREATE UNIQUE INDEX sepay_one_accepted_transfer ON public.sepay_transfer_dispositions(reference)
  WHERE status='accepted';
CREATE INDEX sepay_transfer_review ON public.sepay_transfer_dispositions(status,account,transaction_id)
  WHERE status IN ('review','refund_pending');

CREATE TABLE public.sepay_operator_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES public.admin_users,
  action text NOT NULL CHECK (action IN ('assign','retry','refund_claim','refund_handover','refund_confirm','refund_correct','conflict_ack')),
  reference text REFERENCES public.sepay_orders,
  account text,
  transaction_id text,
  conflict_digest text CHECK (conflict_digest ~ '^[a-f0-9]{64}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (account,transaction_id) REFERENCES public.sepay_transfers
);
CREATE TRIGGER sepay_operator_event_immutable BEFORE UPDATE OR DELETE ON public.sepay_operator_events
  FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Each bank payout of a refund, with its own reference. A transfer is refunded
-- once its payouts add up to the amount received.
CREATE TABLE public.sepay_refund_payouts (
  account text NOT NULL,
  transaction_id text NOT NULL,
  bank_reference text NOT NULL CHECK (length(bank_reference) BETWEEN 1 AND 128 AND bank_reference !~ '[[:cntrl:]]'),
  -- Revision 0 is the payout as first recorded. A typo is corrected by a later
  -- revision of the same reference; the latest revision is the effective amount
  -- (0 when the reference turned out not to be a payout). Nothing is overwritten.
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  amount_vnd bigint NOT NULL CHECK (amount_vnd BETWEEN 0 AND 9007199254740991 AND (revision>0 OR amount_vnd>0)),
  confirmed_by uuid NOT NULL REFERENCES public.admin_users,
  confirmed_at timestamptz NOT NULL,
  PRIMARY KEY (account,bank_reference,revision),
  FOREIGN KEY (account,transaction_id) REFERENCES public.sepay_transfers
);
CREATE INDEX sepay_refund_payout_transfer ON public.sepay_refund_payouts(account,transaction_id);
CREATE TRIGGER sepay_refund_payout_immutable BEFORE UPDATE OR DELETE ON public.sepay_refund_payouts
  FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.sepay_order_result(shop public.sepay_orders, include_delivery boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'reference',shop.reference,'channel',shop.channel,'reason',shop.reason,
    'status',CASE WHEN shop.status='pending' AND o.payment_deadline<=statement_timestamp() THEN 'expired' ELSE shop.status END,
    'botId',shop.bot_id::text,'owner',CASE WHEN shop.channel='telegram' AND include_delivery THEN shop.owner END,
    'orderId',o.id,'planVersionId',o.plan_version_id,'planName',shop.plan_name,'amountVnd',o.price_amount::text,
    'account',shop.account,'bankCode',shop.bank_code,'bankName',shop.bank_name,
    'accountName',shop.account_name,'subAccount',shop.sub_account,
    'createdAt',o.created_at,'expiresAt',o.payment_deadline,'gatewayUrl',shop.gateway_url,
    'subscriptionId',f.entitlement_id,'customerId',f.customer_id,'keyId',f.initial_key_id,
    'subscriptionExpiresAt',e.expires_at,
    'keyEnvelope',CASE WHEN include_delivery AND e.status='ACTIVE' AND e.revoked_at IS NULL
      AND k.active AND k.expires_at>statement_timestamp() THEN shop.envelope END,
    'deliveredAt',shop.delivered_at,
    'receivedVnd',(SELECT sum(t.amount_vnd)::text FROM public.sepay_transfer_dispositions d
      JOIN public.sepay_transfers t USING(account,transaction_id) WHERE d.reference=shop.reference),
    'refundedVnd',(SELECT sum(d.refund_amount_vnd)::text FROM public.sepay_transfer_dispositions d
      WHERE d.reference=shop.reference AND d.status='refunded'),
    'refundPaidVnd',(SELECT nullif(sum(e.amount_vnd),0)::text
      FROM public.sepay_transfer_dispositions d CROSS JOIN LATERAL (SELECT DISTINCT ON (p.bank_reference) p.bank_reference,p.amount_vnd,p.revision,
        min(p.confirmed_at) OVER (PARTITION BY p.bank_reference) AS first_at
        FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(d.account,d.transaction_id)
        ORDER BY p.bank_reference,p.revision DESC) e
      WHERE d.reference=shop.reference),
    'refundReferences',(SELECT jsonb_agg(e.bank_reference ORDER BY e.first_at,e.bank_reference)
      FROM public.sepay_transfer_dispositions d CROSS JOIN LATERAL (SELECT DISTINCT ON (p.bank_reference) p.bank_reference,p.amount_vnd,p.revision,
        min(p.confirmed_at) OVER (PARTITION BY p.bank_reference) AS first_at
        FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(d.account,d.transaction_id)
        ORDER BY p.bank_reference,p.revision DESC) e
      WHERE d.reference=shop.reference AND e.amount_vnd>0)))
  FROM public.commerce_orders o
  LEFT JOIN public.commerce_fulfillments f ON f.order_id=o.id
  LEFT JOIN public.entitlements e ON e.id=f.entitlement_id
  LEFT JOIN public.api_keys k ON k.id=f.initial_key_id
  WHERE o.id=shop.order_id;
$$;

CREATE FUNCTION public.sepay_transfer_result(transfer public.sepay_transfers, disposition public.sepay_transfer_dispositions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('account',transfer.account,'transactionId',transfer.transaction_id,
    'code',transfer.code,'reference',disposition.reference,'amountVnd',transfer.amount_vnd,
    'occurredAt',transfer.occurred_at,'receivedAt',transfer.received_at,'bankReference',transfer.bank_reference,
    'status',disposition.status,'reason',disposition.reason,'paymentId',disposition.payment_id,
    'refundClaimedAt',disposition.refund_claimed_at,'refundConfirmedAt',disposition.refund_confirmed_at,
    'refundBankReference',disposition.refund_bank_reference,
    'conflictDigest',disposition.conflict_digest,
    'refundPaidVnd',(SELECT nullif(sum(e.amount_vnd),0)::text FROM (SELECT DISTINCT ON (p.bank_reference) p.bank_reference,p.amount_vnd,p.revision,
        min(p.confirmed_at) OVER (PARTITION BY p.bank_reference) AS first_at
        FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(transfer.account,transfer.transaction_id)
        ORDER BY p.bank_reference,p.revision DESC) e),
    'refundReferences',(SELECT jsonb_agg(e.bank_reference ORDER BY e.first_at,e.bank_reference)
      FROM (SELECT DISTINCT ON (p.bank_reference) p.bank_reference,p.amount_vnd,p.revision,
        min(p.confirmed_at) OVER (PARTITION BY p.bank_reference) AS first_at
        FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(transfer.account,transfer.transaction_id)
        ORDER BY p.bank_reference,p.revision DESC) e WHERE e.amount_vnd>0),
    'refundPayouts',(SELECT jsonb_agg(jsonb_build_object('reference',e.bank_reference,'amountVnd',e.amount_vnd::text,
        'corrected',e.revision>0,'revision',e.revision) ORDER BY e.first_at,e.bank_reference)
      FROM (SELECT DISTINCT ON (p.bank_reference) p.bank_reference,p.amount_vnd,p.revision,
        min(p.confirmed_at) OVER (PARTITION BY p.bank_reference) AS first_at
        FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(transfer.account,transfer.transaction_id)
        ORDER BY p.bank_reference,p.revision DESC) e)));
$$;

-- A closed order's refund state follows every transfer linked to it: refunded
-- only while nothing linked is still waiting, so a later transfer reopens it.
CREATE FUNCTION public.sepay_refund_progress(ref text)
RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  UPDATE public.sepay_orders s SET status=p.next,
    refund_cycle=s.refund_cycle+CASE WHEN p.next='refunded' THEN 1 ELSE 0 END,
    refund_notice_at=NULL,refund_notice_claimed_at=NULL
  FROM (SELECT CASE
      WHEN count(*) FILTER (WHERE d.status IN ('review','refund_pending','accepted'))=0
        AND count(*) FILTER (WHERE d.status='refunded')>0 THEN 'refunded'
      WHEN count(*) FILTER (WHERE d.status IN ('refund_pending','refunded'))>0 THEN 'refund_pending'
      ELSE 'review' END AS next
    FROM public.sepay_transfer_dispositions d WHERE d.reference=ref) p
  WHERE s.reference=ref AND s.status IS DISTINCT FROM p.next
    AND (s.status IN ('refund_pending','refunded') OR (s.status='review' AND s.reason='AMOUNT_MISMATCH'));
$$;

CREATE FUNCTION public.sepay_release(order_key uuid, checked timestamptz, expired boolean)
RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  WITH closed AS (
    UPDATE public.commerce_orders SET
      status=CASE WHEN expired THEN 'EXPIRED' ELSE 'CANCELLED' END,
      reason=CASE WHEN expired THEN 'EXPIRED_UNEXPOSED' ELSE 'CANCELLED_UNEXPOSED' END,
      payment_closed_at=checked
    WHERE id=order_key AND operation_key LIKE 'sepay:%' AND status='PENDING_PAYMENT' AND exposure='NEVER'
    RETURNING id,claim_generation,status,reason
  )
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  SELECT id,claim_generation,status,reason,checked FROM closed;
$$;

CREATE FUNCTION public.sepay_expire(checked timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.sepay_release(o.id,checked,true)
  FROM public.commerce_orders o JOIN public.sepay_orders s ON s.order_id=o.id
  WHERE o.status='PENDING_PAYMENT' AND o.payment_deadline<=checked;
  UPDATE public.sepay_orders s SET status='expired'
  FROM public.commerce_orders o WHERE o.id=s.order_id AND s.status='pending' AND o.payment_deadline<=checked;
END $$;

-- Sale evidence must cover the whole hold plus term. Real inventory cannot use
-- the Stars procurement renewal exception or synthetic inventory.
CREATE FUNCTION public.sepay_source(version_key uuid, approved text[], checked timestamptz, deadline timestamptz,
  reserved public.commerce_orders DEFAULT NULL, source_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH evaluated AS MATERIALIZED (
    SELECT s.id,r.credential_revision_id, public.commerce_compatibility_base(s.id,version_key,approved,
      checked,0,deadline,reserved.safety_margin_seconds) AS verdict
    FROM public.plan_versions v
    JOIN public.source_capability_profiles cp ON cp.product_id=v.product_id
    JOIN public.source_readiness r ON r.current_profile_id=cp.id
    JOIN public.sources s ON s.id=r.source_id
    JOIN public.source_identity_bindings b ON b.source_id=s.id
    WHERE v.id=version_key AND s.status='ACTIVE' AND (source_key IS NULL OR s.id=source_key)
      AND (reserved.id IS NULL OR (s.id,cp.id,r.credential_revision_id,b.allowance_id)=
        (reserved.source_id,reserved.profile_id,reserved.credential_revision_id,reserved.allowance_id))
      AND NOT EXISTS (SELECT 1 FROM public.commerce_orders o WHERE o.allowance_id=b.allowance_id
        AND o.claim_state IN ('RESERVED','QUARANTINED','ALLOCATED') AND o.id IS DISTINCT FROM reserved.id)
  )
  SELECT candidate.verdict||jsonb_build_object('credentialRevisionId',candidate.credential_revision_id)
  FROM evaluated candidate
  JOIN public.source_identity_bindings b ON b.source_id=candidate.id
  JOIN public.source_provider_policies policy ON (policy.provider,policy.realm)=(b.provider,b.realm)
  JOIN public.source_profile_reviews review ON review.profile_id=(candidate.verdict->>'profileId')::uuid AND review.verdict='APPROVED'
  JOIN public.plan_versions v ON v.id=version_key
  WHERE (candidate.verdict->>'preliminaryPublicInventoryEligible')::boolean AND NOT policy.synthetic
    AND NOT public.source_recheck_blocked(candidate.id)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(ARRAY['IDENTITY','INDEPENDENCE','PRODUCT_TIER','AGENT_CAPABILITY','ALLOWANCE_RESET',
        'SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION',CASE WHEN v.model_access_policy='INHERIT_SOURCE'
          THEN 'RESPONSES_PROTOCOL' ELSE 'MODEL_MAPPINGS' END]) AS required(kind)
      WHERE NOT EXISTS (SELECT 1 FROM public.source_profile_evidence e
        WHERE e.profile_id=review.profile_id AND e.kind=required.kind AND e.method='OWNER_REVIEW'
          AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,review.verified_at,checked,policy.max_evidence_age_seconds)
          AND e.valid_until>(candidate.verdict->>'requiredValidUntil')::timestamptz))
  ORDER BY (candidate.verdict->>'sourceType'='MANUAL') DESC,(candidate.verdict->>'validityOrder')::numeric,
    (candidate.verdict->>'inventoryPriority')::integer,candidate.id LIMIT 1;
$$;

CREATE FUNCTION public.sepay_reserve(version public.plan_versions, reference text, amount bigint, picked jsonb,
  opened timestamptz, deadline timestamptz)
RETURNS public.commerce_orders LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE reserved public.commerce_orders; policy public.checkout_policies;
BEGIN
  SELECT * INTO STRICT policy FROM public.checkout_policies ORDER BY revision DESC LIMIT 1;
  INSERT INTO public.commerce_orders(operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
    price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
    credential_revision_id,created_at,payment_deadline,synthetic)
  VALUES('sepay:'||reference||':'||gen_random_uuid(),version.plan_id,version.id,version.product_id,version.service_tier_id,
    version.duration_seconds,amount,'VND',policy.revision,policy.hold_seconds,(picked->>'safetyMarginSeconds')::integer,
    (picked->>'sourceId')::uuid,(picked->>'allowanceId')::uuid,(picked->>'profileId')::uuid,
    (picked->>'credentialRevisionId')::uuid,opened,deadline,false) RETURNING * INTO reserved;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
  VALUES(reserved.id,reserved.claim_generation,'RESERVED','OPERATIONAL_CHECKOUT',clock_timestamp());
  RETURN reserved;
END $$;

ALTER TABLE public.commerce_order_events DROP CONSTRAINT commerce_order_events_reason_check,
  ADD CONSTRAINT commerce_order_events_reason_check CHECK (reason IN (
    'SYNTHETIC_CHECKOUT','SYNTHETIC_EXPOSURE','EXPIRED_UNEXPOSED','CANCELLED_UNEXPOSED',
    'EXPIRY_EXPOSED','CANCEL_EXPOSED','SYNTHETIC_NONPAYMENT','SYNTHETIC_PAYMENT_VERIFIED','SYNTHETIC_FULFILLED',
    'OPERATIONAL_CHECKOUT','OWNER_PAYMENT_ATTEMPT','TELEGRAM_PRECHECKOUT','PAYMENT_VERIFIED',
    'FULFILLED','INTERNAL_GRANT','COMPLIMENTARY_GRANT','SEPAY_CHECKOUT_AUTHORIZED'));

CREATE OR REPLACE FUNCTION public.commerce_order_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END IF;
  IF OLD.operation_key LIKE 'sepay:%' AND NEW.status='PAID_PENDING_FULFILLMENT' THEN
    IF (to_jsonb(NEW)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason'])
      OR (OLD.status,OLD.exposure,NEW.exposure,NEW.reason) IS DISTINCT FROM ('PENDING_PAYMENT','NEVER','POSSIBLE','PAYMENT_VERIFIED')
      OR OLD.customer_id IS NOT NULL OR NEW.customer_id IS NULL OR NEW.attempt_id IS NULL
    THEN RAISE EXCEPTION 'Invalid SePay order transition' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (OLD.telegram_test OR OLD.operation_key LIKE 'telegram-live/%') AND NEW.exposure='SYNTHETIC_UNPAID' THEN RAISE EXCEPTION 'Telegram payment requires reconciliation' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['customer_id','status','claim_state','exposure','attempt_id','payment_closed_at','reason'])
    OR (NEW.customer_id IS DISTINCT FROM OLD.customer_id AND NOT ((OLD.telegram_test OR OLD.operation_key LIKE 'telegram-live/%') AND OLD.customer_id IS NULL AND NEW.status='PAID_PENDING_FULFILLMENT'))
    OR (OLD.attempt_id IS NOT NULL AND NEW.attempt_id IS DISTINCT FROM OLD.attempt_id)
    OR (OLD.payment_closed_at IS NOT NULL AND NEW.payment_closed_at IS DISTINCT FROM OLD.payment_closed_at)
    OR NOT (
      (OLD.status='PENDING_PAYMENT' AND OLD.exposure='NEVER' AND NEW.status='PENDING_PAYMENT' AND NEW.exposure='POSSIBLE')
      OR (OLD.status='PENDING_PAYMENT' AND OLD.exposure=NEW.exposure AND NEW.status IN ('EXPIRED','CANCELLED','PAYMENT_RECONCILIATION'))
      OR (OLD.status='PAYMENT_RECONCILIATION' AND NEW.status IN ('EXPIRED','CANCELLED') AND NEW.exposure='SYNTHETIC_UNPAID')
      OR (OLD.status IN ('PENDING_PAYMENT','PAYMENT_RECONCILIATION') AND OLD.exposure='POSSIBLE'
        AND NEW.exposure='POSSIBLE' AND NEW.status='PAID_PENDING_FULFILLMENT' AND NEW.reason=CASE WHEN OLD.synthetic THEN 'SYNTHETIC_PAYMENT_VERIFIED' ELSE 'PAYMENT_VERIFIED' END)
      OR (OLD.status='PAID_PENDING_FULFILLMENT' AND NEW.exposure='POSSIBLE' AND NEW.status='FULFILLED' AND NEW.reason=CASE WHEN OLD.synthetic THEN 'SYNTHETIC_FULFILLED' ELSE 'FULFILLED' END)
    ) THEN RAISE EXCEPTION 'Invalid Order transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.commerce_fulfill_scoped(payment_key uuid,new_key uuid,key_digest text,approved_endpoints text[],fixture boolean, telegram_bot bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  p public.commerce_payment_facts%ROWTYPE;
  o public.commerce_orders%ROWTYPE;
  f public.commerce_fulfillments%ROWTYPE;
  customer_active boolean;
  sepay_verified boolean;
  result jsonb;
  checked timestamptz;
  expires timestamptz;
  activation_bound timestamptz;
  cause text;
  entitlement_key uuid:=gen_random_uuid();
  assignment_key uuid:=gen_random_uuid();
BEGIN
  PERFORM public.commerce_lock();
  PERFORM public.commerce_check_endpoints(approved_endpoints);
  IF (new_key IS NOT NULL AND key_digest ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid fulfillment key metadata' USING ERRCODE='22023'; END IF;
  SELECT * INTO p FROM public.commerce_payment_facts WHERE id=payment_key AND exception IS NULL AND verification_method=CASE WHEN telegram_bot IS NOT NULL THEN public.telegram_verification(public.telegram_realm_for_bot(telegram_bot))
    WHEN fixture THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_VERIFIED' END
    OR id=payment_key AND exception IS NULL AND verification_method='SEPAY_HMAC' AND telegram_bot IS NULL AND NOT fixture;
  sepay_verified:=p.verification_method='SEPAY_HMAC';
  IF p.id IS NULL OR (CASE WHEN sepay_verified THEN NOT EXISTS (
    SELECT 1 FROM public.sepay_transfer_dispositions d JOIN public.sepay_transfers t USING(account,transaction_id)
    JOIN public.sepay_orders s ON s.reference=d.reference
    WHERE (d.payment_id,s.order_id,d.status)=(p.id,p.order_id,'accepted')
      AND t.recorded_xid<>pg_current_xact_id()
  ) ELSE p.recorded_xid=pg_current_xact_id() END)
  THEN RAISE EXCEPTION 'Committed canonical verified payment required' USING ERRCODE='23514'; END IF;
  SELECT * INTO f FROM public.commerce_fulfillments WHERE payment_id=p.id;
  IF FOUND THEN RETURN public.commerce_fulfillment_result(f,false); END IF;
  SELECT reason INTO cause FROM public.commerce_fulfillment_retries WHERE payment_id=p.id AND next_retry_at IS NULL;
  IF FOUND THEN RETURN jsonb_build_object('outcome','REVIEW','orderId',p.order_id,'reason',cause); END IF;

  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=p.order_id;
  SELECT active INTO customer_active FROM public.clients WHERE id=o.customer_id FOR SHARE;
  PERFORM public.commerce_lock_catalog(o.plan_version_id);
  PERFORM id FROM public.sources WHERE id=o.source_id FOR SHARE;
  PERFORM source_id FROM public.source_readiness WHERE source_id=o.source_id FOR SHARE;
  PERFORM pp.provider FROM public.source_provider_policies pp JOIN public.source_identity_bindings b
    ON (b.provider,b.realm)=(pp.provider,pp.realm) WHERE b.source_id=o.source_id FOR SHARE OF pp;
  PERFORM u.id FROM public.source_allowance_units u WHERE u.id=o.allowance_id FOR SHARE;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=p.order_id FOR UPDATE;
  checked:=clock_timestamp();
  activation_bound:=checked+interval '5 seconds';
  expires:=(CASE WHEN sepay_verified THEN activation_bound ELSE p.succeeded_at END)
    +make_interval(secs=>o.duration_seconds);
  IF (o.synthetic=fixture AND o.telegram_test=(telegram_bot IS NOT NULL AND fixture)
    AND (o.operation_key LIKE 'telegram-live/%')=(telegram_bot IS NOT NULL AND NOT fixture) AND NOT o.internal_grant AND o.status='PAID_PENDING_FULFILLMENT' AND o.claim_state='QUARANTINED' AND o.exposure='POSSIBLE'
    AND (o.customer_id,o.claim_generation,o.attempt_id,o.price_amount,o.currency)=
        (p.customer_id,p.claim_generation,p.attempt_id,p.amount,p.currency)
    AND p.amount>0 AND p.succeeded_at<o.payment_deadline
    AND EXISTS (SELECT 1 FROM public.commerce_order_events event
      WHERE (event.order_id,event.claim_generation,event.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
      AND p.succeeded_at>=CASE WHEN telegram_bot IS NULL THEN event.occurred_at ELSE date_trunc('second',event.occurred_at) END)) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Inconsistent paid claim' USING ERRCODE='23514'; END IF;

  result:=public.commerce_compatibility_at(o.source_id,o.plan_version_id,approved_endpoints,checked,
    0,CASE WHEN sepay_verified THEN activation_bound ELSE p.succeeded_at END,o.safety_margin_seconds);
  cause:=CASE
    WHEN customer_active IS DISTINCT FROM true THEN 'CUSTOMER_DISABLED'
    WHEN checked>=expires THEN 'SUBSCRIPTION_INTERVAL_ELAPSED'
    WHEN result->'operationalReasons' ? 'SOURCE_INACTIVE' THEN 'SOURCE_DISABLED'
    WHEN result->'operationalReasons' ? 'ALLOWANCE_REVIEW_REQUIRED' THEN 'ALLOWANCE_DISPUTED'
    WHEN ((result->>'capabilityCompatible')::boolean AND (result->>'operationallyEligible')::boolean
      AND (result->>'syntheticOnly')::boolean=fixture AND result->'inventoryReasons'=(CASE WHEN fixture THEN '["SYNTHETIC_ONLY"]' ELSE '[]' END)::jsonb
      AND (result->>'profileId')::uuid=o.profile_id AND (result->>'allowanceId')::uuid=o.allowance_id
      AND EXISTS (SELECT 1 FROM public.products WHERE id=o.product_id AND status='ACTIVE')
      AND public.subscription_models_available(o.plan_version_id,o.product_id)) IS DISTINCT FROM true THEN 'COMPATIBILITY_LOST'
  END;
  IF cause IS NOT NULL THEN
    INSERT INTO public.commerce_fulfillment_retries(payment_id,attempt_count,reason) VALUES(p.id,1,cause)
    ON CONFLICT (payment_id) DO UPDATE SET next_retry_at=NULL,reason=excluded.reason;
    RETURN jsonb_build_object('outcome','REVIEW','orderId',o.id,'reason',cause);
  END IF;

  SET CONSTRAINTS public.commerce_fulfillment_deadline DEFERRED;
  INSERT INTO public.source_assignments(id,client_id,source_id,created_at,created_by)
    VALUES(assignment_key,o.customer_id,o.source_id,checked,CASE WHEN fixture THEN 'SYNTHETIC_FULFILLMENT' ELSE 'OPERATIONAL_FULFILLMENT' END);
  -- Timestamp the start of activation after compatibility and assignment work.
  checked:=clock_timestamp();
  IF sepay_verified AND checked>=activation_bound THEN
    RAISE EXCEPTION 'SePay activation evidence window elapsed' USING ERRCODE='P0020';
  END IF;
  IF sepay_verified THEN expires:=checked+make_interval(secs=>o.duration_seconds); END IF;
  IF checked>=expires THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  INSERT INTO public.entitlements(id,client_id,plan_version_id,status,starts_at,expires_at,activated_at,
    grant_reference,grant_reason,grant_immediate,commercial_kind,created_at)
    VALUES(entitlement_key,o.customer_id,o.plan_version_id,'ACTIVE',
      CASE WHEN sepay_verified THEN checked ELSE p.succeeded_at END,expires,checked,
      'paid:'||o.id,CASE WHEN fixture THEN 'Verified synthetic payment' WHEN telegram_bot IS NOT NULL THEN 'Verified Telegram Stars payment' WHEN sepay_verified THEN 'Verified SePay transfer' ELSE 'Owner-verified payment' END,true,'SUBSCRIPTION',checked);
  INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch,created_at)
    VALUES(new_key,o.customer_id,key_digest,expires,'RESTRICTED',entitlement_key,false,checked);
  INSERT INTO public.commerce_fulfillments(order_id,claim_generation,payment_id,customer_id,entitlement_id,
    plan_version_id,product_id,source_id,allowance_id,profile_id,credential_revision_id,assignment_id,initial_key_id,fulfilled_at)
    VALUES(o.id,o.claim_generation,p.id,o.customer_id,entitlement_key,o.plan_version_id,o.product_id,
      o.source_id,o.allowance_id,o.profile_id,o.credential_revision_id,assignment_key,new_key,checked) RETURNING * INTO f;
  INSERT INTO public.commerce_delivery_keys(order_id,generation,key_id,created_at) VALUES(o.id,1,new_key,checked);
  UPDATE public.commerce_orders SET status='FULFILLED',reason=CASE WHEN fixture THEN 'SYNTHETIC_FULFILLED' ELSE 'FULFILLED' END WHERE id=o.id;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
    VALUES(o.id,o.claim_generation,'FULFILLED',CASE WHEN fixture THEN 'SYNTHETIC_FULFILLED' ELSE 'FULFILLED' END,checked);
  IF clock_timestamp()>=expires THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  RETURN public.commerce_fulfillment_result(f,true);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_assert_fulfillment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  order_key uuid;
BEGIN
  IF TG_TABLE_NAME='commerce_orders' THEN
    order_key:=NEW.id;
  ELSIF TG_TABLE_NAME='entitlements' THEN
    IF NEW.grant_actor IS NOT NULL THEN RETURN NULL; END IF;
    SELECT order_id INTO order_key FROM public.commerce_fulfillments WHERE entitlement_id=NEW.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Paid Subscription requires fulfillment' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='commerce_delivery_keys' THEN
    order_key:=NEW.order_id;
    IF NOT EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f JOIN public.entitlements e ON e.id=f.entitlement_id
      JOIN public.api_keys k ON k.id=NEW.key_id
      WHERE f.order_id=order_key AND k.client_id=e.client_id AND k.expires_at=e.expires_at
        AND k.policy_type='RESTRICTED' AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id
        AND (NEW.generation=1 OR EXISTS (SELECT 1 FROM public.commerce_delivery_keys prior
          JOIN public.api_keys previous_key ON previous_key.id=prior.key_id
          WHERE prior.order_id=order_key AND prior.generation=NEW.generation-1
            AND NOT previous_key.active AND previous_key.revoked_at IS NOT NULL))
    ) THEN RAISE EXCEPTION 'Invalid credential generation provenance' USING ERRCODE='23514'; END IF;
  ELSE
    order_key:=NEW.order_id;
  END IF;
  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=order_key;
  IF o.internal_grant OR o.reason='COMPLIMENTARY_GRANT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f
      JOIN public.entitlements e ON e.id=f.entitlement_id
      JOIN public.commerce_delivery_keys d ON (d.order_id,d.generation,d.key_id)=(o.id,1,f.initial_key_id)
      JOIN public.commerce_order_events a ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'FULFILLED')
      WHERE f.order_id=o.id AND f.payment_id IS NULL AND e.grant_actor IS NULL
        AND a.reason=o.reason AND e.commercial_kind='SUBSCRIPTION'
        AND CASE WHEN o.internal_grant THEN e.grant_reference='internal:'||o.id
          ELSE o.claim_state='ALLOCATED' AND f.allowance_id IS NOT NULL AND f.profile_id IS NOT NULL
            AND e.grant_reference IN (o.operation_key||':auto',o.operation_key||':'||o.source_id)
            AND EXISTS (SELECT 1 FROM public.plan_versions v WHERE v.id=o.plan_version_id
              AND (v.price_amount,v.currency)=(o.price_amount,o.currency))
          END
        AND e.starts_at=e.activated_at AND e.activated_at=f.fulfilled_at AND a.occurred_at=f.fulfilled_at
        AND e.expires_at=e.starts_at+make_interval(secs=>o.duration_seconds)
    ) THEN RAISE EXCEPTION 'Incomplete subscription grant provenance' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  IF o.status IN ('PAID_PENDING_FULFILLMENT','FULFILLED') AND NOT EXISTS (
    SELECT 1 FROM public.commerce_payment_facts p JOIN public.commerce_order_events a
      ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
    JOIN public.commerce_order_events v
      ON (v.order_id,v.claim_generation,v.event)=(o.id,o.claim_generation,'PAYMENT_VERIFIED')
    WHERE p.order_id=o.id AND p.exception IS NULL AND (CASE WHEN o.telegram_test OR o.operation_key LIKE 'telegram-live/%' THEN EXISTS (
        SELECT 1 FROM public.telegram_payment_observations observation JOIN public.telegram_checkouts t
          ON (t.order_id,t.bot_id)=(observation.order_id,observation.bot_id)
        WHERE observation.order_id=o.id AND observation.environment=CASE WHEN o.telegram_test THEN 'test' ELSE 'prod' END
          AND p.verification_method=public.telegram_verification(observation.environment)
          AND p.provider='telegram' AND p.merchant_realm=public.telegram_merchant(observation.environment,observation.bot_id)
          AND observation.disposition='MATCHED' AND observation.digest=p.evidence_digest)
      WHEN o.operation_key LIKE 'sepay:%' THEN EXISTS (
        SELECT 1 FROM public.sepay_transfer_dispositions d JOIN public.sepay_transfers t USING(account,transaction_id)
        JOIN public.sepay_orders s ON s.reference=d.reference
        WHERE (s.order_id,d.status,d.payment_id)=(o.id,'accepted',p.id) AND NOT o.synthetic
          AND s.account=t.account AND (s.sub_account IS NULL OR s.sub_account=t.sub_account)
          AND (p.provider,p.verification_method,p.merchant_realm,p.external_transaction_id,p.amount,p.succeeded_at,p.evidence_digest)
            =('sepay','SEPAY_HMAC',t.account,t.transaction_id,t.amount_vnd,t.occurred_at,t.digest)
      )
      ELSE p.verification_method IN ('OWNER_VERIFIED','SYNTHETIC_FIXTURE') AND (p.verification_method='SYNTHETIC_FIXTURE')=o.synthetic END) AND p.amount=o.price_amount AND p.amount>0 AND p.currency=o.currency
      AND (CASE WHEN o.telegram_test OR o.operation_key LIKE 'telegram-live/%' THEN p.succeeded_at>=date_trunc('second',a.occurred_at)
        ELSE p.succeeded_at>=a.occurred_at AND p.succeeded_at<o.payment_deadline END) AND p.verified_at=v.occurred_at
      AND EXISTS (SELECT 1 FROM public.commerce_payment_events event WHERE event.payment_id=p.id)
  ) THEN RAISE EXCEPTION 'Order requires verified payment' USING ERRCODE='23514'; END IF;
  IF o.status='FULFILLED' THEN
    IF o.operation_key LIKE 'sepay:%' AND NOT EXISTS (SELECT 1 FROM public.sepay_orders s
      WHERE s.order_id=o.id AND s.status='fulfilled' AND s.envelope IS NOT NULL)
    THEN RAISE EXCEPTION 'SePay delivery obligation required' USING ERRCODE='23514'; END IF;
    IF (o.telegram_test OR o.operation_key LIKE 'telegram-live/%') AND NOT EXISTS (
      SELECT 1 FROM public.telegram_credential_deliveries d WHERE (d.order_id,d.generation)=(o.id,1)
    ) THEN RAISE EXCEPTION 'Telegram delivery obligation required' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.commerce_fulfillments f
      JOIN public.commerce_payment_facts p ON p.id=f.payment_id AND p.exception IS NULL
      JOIN public.entitlements e ON e.id=f.entitlement_id
      JOIN public.commerce_delivery_keys d ON (d.order_id,d.generation,d.key_id)=(o.id,1,f.initial_key_id)
      JOIN public.api_keys k ON k.id=d.key_id
      JOIN public.commerce_order_events a ON (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'FULFILLED')
      WHERE f.order_id=o.id AND o.claim_state='ALLOCATED' AND e.grant_actor IS NULL
        AND e.grant_reference='paid:'||o.id AND e.commercial_kind='SUBSCRIPTION'
        AND e.starts_at=CASE WHEN p.verification_method='SEPAY_HMAC' THEN f.fulfilled_at ELSE p.succeeded_at END
        AND e.expires_at=e.starts_at+make_interval(secs=>o.duration_seconds)
        AND e.activated_at=f.fulfilled_at AND a.occurred_at=f.fulfilled_at AND e.activated_at>=p.verified_at
        AND k.client_id=e.client_id AND k.expires_at=e.expires_at AND k.policy_type='RESTRICTED'
        AND NOT k.auto_switch AND k.preferred_entitlement_id=e.id
    ) THEN RAISE EXCEPTION 'Incomplete fulfillment provenance' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME IN ('entitlements','commerce_fulfillments') THEN
    RAISE EXCEPTION 'Fulfillment requires an allocated Order' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.sepay_match_reason(shop public.sepay_orders, transfer public.sepay_transfers)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN shop.reference IS NULL THEN 'UNMATCHED_REFERENCE'
    WHEN shop.account<>transfer.account OR (shop.sub_account IS NOT NULL AND shop.sub_account IS DISTINCT FROM transfer.sub_account)
      THEN 'BANK_SCOPE_MISMATCH'
    WHEN transfer.occurred_at<o.created_at THEN 'BEFORE_CHECKOUT'
    -- Paid, fulfilled, cancelled or refunding orders accept nothing more.
    WHEN shop.status NOT IN ('pending','expired') THEN 'ADDITIONAL_PAYMENT'
    -- Late transfers keep the existing late-payment path whatever the amount.
    WHEN transfer.occurred_at>=o.payment_deadline THEN 'LATE_PAYMENT'
    WHEN o.price_amount<>transfer.amount_vnd THEN 'AMOUNT_MISMATCH'
  END FROM (SELECT 1) AS row LEFT JOIN public.commerce_orders o ON o.id=shop.order_id;
$$;

CREATE FUNCTION public.sepay_grant(shop public.sepay_orders, new_key uuid, key_digest text, encrypted_key text, approved text[])
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  v public.plan_versions;
  transfer public.sepay_transfers;
  picked jsonb;
  checked timestamptz;
  evidence_deadline timestamptz;
  customer uuid;
  payment uuid;
  result jsonb;
  cause text;
BEGIN
  IF shop.status<>'paid' THEN RETURN public.sepay_order_result(shop); END IF;
  IF (new_key IS NOT NULL AND key_digest ~ '^[a-f0-9]{64}$' AND length(encrypted_key) BETWEEN 40 AND 16384 AND encrypted_key ~ '^[A-Za-z0-9_-]+$') IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid SePay credential metadata' USING ERRCODE='22023'; END IF;
  SELECT t.* INTO STRICT transfer FROM public.sepay_transfers t JOIN public.sepay_transfer_dispositions d USING(account,transaction_id)
  WHERE d.reference=shop.reference AND d.status='accepted' AND d.payment_id IS NULL;
  IF transfer.recorded_xid=pg_current_xact_id()
    THEN RAISE EXCEPTION 'Committed SePay transfer required' USING ERRCODE='23514'; END IF;

  SELECT * INTO STRICT o FROM public.commerce_orders WHERE id=shop.order_id;
  SELECT * INTO STRICT v FROM public.plan_versions WHERE id=o.plan_version_id;
  PERFORM public.commerce_lock_catalog(v.id);
  IF shop.channel='telegram' THEN
    SELECT c.id INTO customer FROM public.telegram_customer_identities i
    JOIN public.clients c ON c.id=i.customer_id WHERE i.telegram_user_id=shop.owner::bigint FOR SHARE OF c;
  END IF;
  checked:=clock_timestamp();
  evidence_deadline:=greatest(o.payment_deadline,checked+interval '10 seconds');
  IF checked>=transfer.received_at+interval '30 minutes'
    AND NOT coalesce(shop.operator_retry_at>checked-interval '5 minutes',false) THEN
    cause:='REFUND_DECISION_REQUIRED';
  ELSIF customer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.clients WHERE id=customer AND active) THEN
    cause:='CUSTOMER_DISABLED';
  END IF;
  IF cause IS NULL AND o.status='PENDING_PAYMENT' THEN
    picked:=public.sepay_source(v.id,approved,checked,evidence_deadline,o,shop.requested_source);
  END IF;

  IF picked IS NULL THEN
    PERFORM public.sepay_release(o.id,checked,checked>=o.payment_deadline);
    IF cause IS NULL THEN
      picked:=public.sepay_source(v.id,approved,checked,evidence_deadline,NULL,shop.requested_source);
      IF picked IS NULL THEN cause:='NO_STOCK'; END IF;
    END IF;
    IF cause IS NOT NULL THEN
      UPDATE public.sepay_orders SET status='review',reason=cause WHERE reference=shop.reference RETURNING * INTO shop;
      RETURN public.sepay_order_result(shop);
    END IF;
    o:=public.sepay_reserve(v,shop.reference,o.price_amount,picked,o.created_at,o.payment_deadline);
    UPDATE public.sepay_orders SET order_id=o.id WHERE reference=shop.reference;
  END IF;

  -- Any unexpected error rolls back allocation, Customer creation and the
  -- canonical facts together. The previously committed bank receipt remains.
  IF customer IS NULL THEN
    customer:=gen_random_uuid();
    INSERT INTO public.clients(id,name) VALUES(customer,CASE WHEN shop.channel='telegram'
      THEN 'Telegram '||shop.owner ELSE 'Web '||shop.reference END);
    IF shop.channel='telegram' THEN
      INSERT INTO public.telegram_customer_identities(telegram_user_id,customer_id) VALUES(shop.owner::bigint,customer);
    END IF;
  END IF;
  checked:=clock_timestamp();
  UPDATE public.commerce_orders SET customer_id=customer,attempt_id=gen_random_uuid(),
    exposure='POSSIBLE',status='PAID_PENDING_FULFILLMENT',payment_closed_at=checked,reason='PAYMENT_VERIFIED'
    WHERE id=o.id RETURNING * INTO o;
  INSERT INTO public.commerce_order_events(order_id,claim_generation,event,reason,occurred_at) VALUES
    (o.id,o.claim_generation,'EXPOSURE_AUTHORIZED','SEPAY_CHECKOUT_AUTHORIZED',o.created_at),
    (o.id,o.claim_generation,'PAYMENT_VERIFIED','PAYMENT_VERIFIED',checked);
  INSERT INTO public.commerce_payment_facts(order_id,claim_generation,customer_id,attempt_id,provider,merchant_realm,
    external_transaction_id,amount,currency,succeeded_at,received_at,verified_at,evidence_digest,verification_method)
  VALUES(o.id,o.claim_generation,customer,o.attempt_id,'sepay',transfer.account,transfer.transaction_id,
    transfer.amount_vnd,'VND',transfer.occurred_at,transfer.received_at,checked,transfer.digest,'SEPAY_HMAC')
  RETURNING id INTO payment;
  INSERT INTO public.commerce_payment_events(provider,merchant_realm,event_id,payment_id,payload_digest,received_at)
  VALUES('sepay',transfer.account,transfer.transaction_id,payment,transfer.digest,transfer.received_at);
  UPDATE public.sepay_transfer_dispositions SET payment_id=payment WHERE (account,transaction_id)=(transfer.account,transfer.transaction_id);
  result:=public.commerce_fulfill_scoped(payment,new_key,key_digest,approved,false,NULL);
  IF result->>'outcome' IS DISTINCT FROM 'FULFILLED' THEN
    RAISE EXCEPTION 'SePay fulfillment must be atomic' USING ERRCODE='P0020';
  END IF;
  UPDATE public.sepay_orders SET status='fulfilled',reason=NULL,envelope=encrypted_key
    WHERE reference=shop.reference RETURNING * INTO shop;
  RETURN public.sepay_order_result(shop);
END $$;

CREATE OR REPLACE FUNCTION public.commerce_assert_fulfillment_deadline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz;
BEGIN
  IF NEW.payment_id IS NULL THEN
    SELECT expires_at INTO STRICT expiry FROM public.entitlements WHERE id=NEW.entitlement_id;
  ELSE
  SELECT (CASE WHEN p.verification_method='SEPAY_HMAC' THEN NEW.fulfilled_at ELSE p.succeeded_at END)
    +make_interval(secs=>o.duration_seconds) INTO STRICT expiry
  FROM public.commerce_payment_facts p JOIN public.commerce_orders o
    ON (o.id,o.claim_generation)=(p.order_id,p.claim_generation)
  WHERE p.id=NEW.payment_id;
  END IF;
  IF clock_timestamp()>=expiry THEN
    RAISE EXCEPTION 'Purchased interval elapsed during fulfillment' USING ERRCODE='P0020';
  END IF;
  RETURN NULL;
END $$;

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
    start_at:=CASE WHEN p.verification_method='SEPAY_HMAC' THEN f.fulfilled_at ELSE p.succeeded_at END;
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

CREATE FUNCTION public.sepay_checkout(action text, request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  shop public.sepay_orders;
  reserved public.commerce_orders;
  v public.plan_versions;
  transfer public.sepay_transfers;
  disposition public.sepay_transfer_dispositions;
  reference_key text:=request->>'reference';
  account_key text:=request->>'account';
  transfer_key text:=request->>'transactionId';
  channel_key text:=request->>'channel';
  owner_key text:=request->>'owner';
  bot bigint:=(request->>'botId')::bigint;
  page_limit integer:=coalesce((request->>'limit')::integer,30);
  approved text[];
  checked timestamptz;
  opened timestamptz;
  deadline timestamptz;
  version_key uuid;
  selected_source uuid;
  amount bigint;
  checkout_seconds integer;
  picked jsonb;
  actor uuid;
  cause text;
  stage_key text;
  orders jsonb;
  transfers jsonb;
  delivery jsonb;
  orders_summary jsonb;
  digest text;
  refunded_reference text;
  digest_amount bigint;
  search_pattern text;
  latest public.sepay_refund_payouts;
BEGIN
  IF jsonb_typeof(request) IS DISTINCT FROM 'object' OR page_limit NOT BETWEEN 1 AND 100
    THEN RAISE EXCEPTION 'Invalid SePay request' USING ERRCODE='22023'; END IF;
  IF action IN ('review','payout_lookup','assign','retry','refund_claim','refund_handover','refund_confirm','refund_correct','conflict_ack') THEN
    actor:=(request->>'actorId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN' FOR SHARE) THEN
      RAISE EXCEPTION 'SePay operator unavailable' USING ERRCODE='42501';
    END IF;
  END IF;
  IF action IN ('create','fulfill','retry') THEN
    approved:=ARRAY(SELECT endpoint FROM jsonb_array_elements_text(coalesce(request->'approvedEndpoints','[]')) AS endpoint
      WHERE endpoint LIKE 'https://%');
    PERFORM public.commerce_check_endpoints(approved);
  END IF;
  -- Stars takes the Customer identity lock before the Commerce lock.
  IF action='fulfill' THEN
    SELECT * INTO shop FROM public.sepay_orders WHERE reference=reference_key AND channel='telegram';
    IF FOUND THEN PERFORM pg_advisory_xact_lock(hashtextextended('shop-tns:telegram-user:'||shop.owner,0)); END IF;
  END IF;
  IF action NOT IN ('catalog','history','notices','payout_lookup') THEN
    PERFORM public.commerce_lock();
    checked:=clock_timestamp();
    PERFORM public.sepay_expire(checked);
  END IF;

  IF action IN ('catalog','create') THEN
    version_key:=(request->>'planVersionId')::uuid;
    amount:=(request->>'amountVnd')::bigint;
  END IF;
  IF action='catalog' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',pv.id,'name',p.name,'description',coalesce(product.description,''),
      'durationSeconds',pv.duration_seconds,'amountVnd',amount::text)),'[]') INTO orders
    FROM public.plan_versions pv JOIN public.plans p ON p.id=pv.plan_id JOIN public.products product ON product.id=pv.product_id
    WHERE pv.id=version_key AND amount BETWEEN 1 AND 9007199254740991 AND public.commerce_catalog_available(pv.id);
    RETURN jsonb_build_object('plans',orders);
  END IF;

  IF action IN ('create','lookup','history') AND NOT coalesce(
      (channel_key='web' AND bot IS NULL AND owner_key ~ '^[a-f0-9]{64}$')
      OR (channel_key='telegram' AND bot>0 AND owner_key ~ '^[1-9][0-9]{0,15}$'
        AND coalesce(request->>'chatId',owner_key)=owner_key),false) THEN
    RAISE EXCEPTION 'Invalid SePay buyer identity' USING ERRCODE='22023';
  END IF;
  IF action='history' THEN
    SELECT coalesce(jsonb_agg(row.result ORDER BY row.created_at DESC,row.id DESC),'[]') INTO orders FROM (
      SELECT public.sepay_order_result(s) AS result,o.created_at,o.id
      FROM public.sepay_orders s JOIN public.commerce_orders o ON o.id=s.order_id
      WHERE channel_key='telegram' AND s.channel=channel_key AND s.owner=owner_key AND s.bot_id=bot
      ORDER BY o.created_at DESC,o.id DESC LIMIT 12
    ) AS row;
    RETURN orders;
  END IF;
  SELECT * INTO shop FROM public.sepay_orders WHERE reference=reference_key;
  IF action='lookup' THEN
    IF (shop.channel,shop.owner,shop.bot_id) IS NOT DISTINCT FROM (channel_key,owner_key,bot) AND shop.reference IS NOT NULL
      THEN RETURN public.sepay_order_result(shop,true); END IF;
    RETURN '{"status":"not_found"}';
  END IF;
  IF action='create' THEN
    checkout_seconds:=(request->>'checkoutSeconds')::integer;
    IF (reference_key ~ '^SE[A-F0-9]{20}$' AND account_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'
      AND amount BETWEEN 1 AND 9007199254740991 AND checkout_seconds BETWEEN 1 AND 3600
      AND request->>'gatewayUrl' ~ '^https?://[^[:space:]]+$') IS DISTINCT FROM true
      THEN RAISE EXCEPTION 'Invalid SePay checkout settings' USING ERRCODE='22023'; END IF;
    IF shop.reference IS NOT NULL THEN
      IF (shop.channel,shop.owner,shop.bot_id) IS DISTINCT FROM (channel_key,owner_key,bot)
        OR NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE id=shop.order_id AND plan_version_id=version_key)
        THEN RETURN '{"status":"conflict","reason":"REFERENCE_CONFLICT"}'; END IF;
      RETURN public.sepay_order_result(shop,true);
    END IF;
    IF channel_key='telegram' THEN
      IF EXISTS (SELECT 1 FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id
        WHERE i.telegram_user_id=owner_key::bigint AND NOT c.active)
        THEN RETURN '{"status":"unavailable","reason":"CUSTOMER_DISABLED"}'; END IF;
      SELECT s.* INTO shop FROM public.sepay_orders s JOIN public.commerce_orders o ON o.id=s.order_id
      WHERE (s.channel,s.owner,s.bot_id,o.plan_version_id,s.status)=(channel_key,owner_key,bot,version_key,'pending')
      ORDER BY o.created_at DESC,o.id DESC LIMIT 1;
      IF FOUND THEN RETURN public.sepay_order_result(shop,true); END IF;
    END IF;
    SELECT * INTO v FROM public.plan_versions WHERE id=version_key;
    IF NOT FOUND THEN RETURN '{"status":"unavailable","reason":"PACKAGE_UNAVAILABLE"}'; END IF;
    PERFORM public.commerce_lock_catalog(v.id);
    IF NOT public.commerce_catalog_available(v.id) THEN RETURN '{"status":"unavailable","reason":"PACKAGE_UNAVAILABLE"}'; END IF;
    checked:=clock_timestamp();
    -- Bank timestamps have whole-second precision.
    opened:=date_trunc('second',checked);
    deadline:=opened+make_interval(secs=>checkout_seconds);
    picked:=public.sepay_source(v.id,approved,checked,deadline);
    IF picked IS NULL OR clock_timestamp()>=deadline THEN RETURN '{"status":"unavailable","reason":"NO_STOCK"}'; END IF;
    reserved:=public.sepay_reserve(v,reference_key,amount,picked,opened,deadline);
    INSERT INTO public.sepay_orders(reference,order_id,channel,owner,bot_id,account,gateway_url,
      plan_name,bank_code,bank_name,account_name,sub_account)
    VALUES(reference_key,reserved.id,channel_key,owner_key,bot,account_key,request->>'gatewayUrl',
      (SELECT name FROM public.plans WHERE id=v.plan_id),request->>'bankCode',request->>'bankName',
      request->>'accountName',nullif(request->>'subAccount','')) RETURNING * INTO shop;
    RETURN public.sepay_order_result(shop,true);
  END IF;

  IF action='record' THEN
    -- Verification belongs to the trusted service. Hash the typed fields for
    -- stable comparison of normalized observations on webhook replay.
    digest:=encode(sha256(convert_to(jsonb_build_array(account_key,transfer_key,nullif(request->>'subAccount',''),request->>'code',
      (request->>'amountVnd')::bigint,extract(epoch FROM (request->>'occurredAt')::timestamptz),
      nullif(request->>'bankReference',''))::text,'UTF8')),'hex');
    SELECT * INTO transfer FROM public.sepay_transfers WHERE (account,transaction_id)=(account_key,transfer_key);
    IF FOUND THEN
      SELECT * INTO STRICT disposition FROM public.sepay_transfer_dispositions WHERE (account,transaction_id)=(account_key,transfer_key);
      IF transfer.digest<>digest THEN
        UPDATE public.sepay_transfer_dispositions SET conflict_digest=digest,reason='TRANSFER_ID_CONFLICT',alerted_at=NULL,
          conflict_reviewed_at=NULL
          WHERE (account,transaction_id)=(account_key,transfer_key) AND conflict_digest IS DISTINCT FROM digest;
        UPDATE public.sepay_orders SET status='review',reason='TRANSFER_ID_CONFLICT'
          WHERE reference=disposition.reference AND status IN ('paid','review') AND disposition.status='accepted';
        RETURN '{"status":"conflict","reason":"TRANSFER_ID_CONFLICT"}';
      END IF;
      RETURN public.sepay_transfer_result(transfer,disposition);
    END IF;
    INSERT INTO public.sepay_transfers(account,transaction_id,sub_account,code,amount_vnd,occurred_at,received_at,bank_reference,digest)
    VALUES(account_key,transfer_key,nullif(request->>'subAccount',''),request->>'code',(request->>'amountVnd')::bigint,
      (request->>'occurredAt')::timestamptz,checked,nullif(request->>'bankReference',''),digest) RETURNING * INTO transfer;
    SELECT * INTO shop FROM public.sepay_orders WHERE reference=transfer.code;
    cause:=public.sepay_match_reason(shop,transfer);
    -- A transfer outside the order's bank scope stays unlinked: the admin sees its
    -- code, but it never counts toward the buyer's payment or refund.
    INSERT INTO public.sepay_transfer_dispositions(account,transaction_id,reference,status,reason)
    VALUES(account_key,transfer_key,CASE WHEN cause='BANK_SCOPE_MISMATCH' THEN NULL ELSE shop.reference END,
      CASE WHEN cause IS NULL THEN 'accepted' ELSE 'review' END,cause)
    RETURNING * INTO disposition;
    IF cause IS NULL THEN UPDATE public.sepay_orders SET status='paid',reason=NULL WHERE reference=shop.reference; END IF;
    -- A wrong amount closes the checkout. The buyer starts a new order and the
    -- received transfer is refunded; no top-up is accepted on the same order.
    IF cause='AMOUNT_MISMATCH' AND shop.status IN ('pending','expired') THEN
      PERFORM public.sepay_release(shop.order_id,checked,false);
      UPDATE public.sepay_orders SET status='review',reason=cause WHERE reference=shop.reference;
    END IF;
    IF disposition.reference IS NOT NULL THEN PERFORM public.sepay_refund_progress(disposition.reference); END IF;
    RETURN public.sepay_transfer_result(transfer,disposition);
  END IF;
  IF action='fulfill' THEN
    IF shop.reference IS NULL THEN RETURN '{"status":"not_found"}'; END IF;
    RETURN public.sepay_grant(shop,(request->>'keyId')::uuid,request->>'keyHash',request->>'keyEnvelope',approved);
  END IF;

  IF action='due' THEN
    SELECT coalesce(jsonb_agg(q.result ORDER BY q.fulfilled_at,q.reference),'[]') INTO delivery FROM (
      SELECT public.sepay_order_result(s,true) AS result,f.fulfilled_at,s.reference
      FROM public.sepay_orders s JOIN public.commerce_fulfillments f ON f.order_id=s.order_id
      JOIN public.api_keys k ON k.id=f.initial_key_id
      JOIN public.entitlements e ON e.id=f.entitlement_id
      WHERE s.channel='telegram' AND s.status='fulfilled' AND s.delivered_at IS NULL
        AND bot IS NOT NULL AND s.bot_id=bot AND k.active AND k.expires_at>checked
        AND e.status='ACTIVE' AND e.revoked_at IS NULL
      ORDER BY f.fulfilled_at,s.reference LIMIT page_limit
    ) q;
    UPDATE public.sepay_orders s SET status='review',reason='REFUND_DECISION_REQUIRED'
    FROM public.sepay_transfer_dispositions d JOIN public.sepay_transfers t USING(account,transaction_id)
    WHERE s.reference=d.reference AND s.status='paid' AND d.status='accepted' AND d.payment_id IS NULL
      AND t.received_at<=checked-interval '30 minutes'
      AND NOT coalesce(s.operator_retry_at>checked-interval '5 minutes',false);
    SELECT coalesce(jsonb_agg(q.result ORDER BY q.received_at,q.reference),'[]') INTO orders FROM (
      SELECT public.sepay_order_result(s) AS result,t.received_at,s.reference
      FROM public.sepay_orders s JOIN public.sepay_transfer_dispositions d ON d.reference=s.reference AND d.status='accepted'
      JOIN public.sepay_transfers t ON (t.account,t.transaction_id)=(d.account,d.transaction_id)
      WHERE s.status='paid' ORDER BY t.received_at,s.reference LIMIT page_limit
    ) q;
    SELECT coalesce(jsonb_agg(q.item ORDER BY q.received_at,q.stage),'[]') INTO transfers FROM (
      SELECT public.sepay_transfer_result(t,d)||jsonb_build_object(
        'stage',notification.stage,'reason',coalesce(d.reason,s.reason,'PAYMENT_UNRESOLVED')) AS item,
        t.received_at,notification.stage
      FROM public.sepay_transfer_dispositions d JOIN public.sepay_transfers t USING(account,transaction_id)
      LEFT JOIN public.sepay_orders s ON s.reference=d.reference
      CROSS JOIN (VALUES ('review'),('refund_due')) AS notification(stage)
      WHERE (notification.stage='review' AND d.alerted_at IS NULL
          AND (d.status='review' OR d.conflict_digest IS NOT NULL OR
            (d.status='accepted' AND d.payment_id IS NULL AND (s.status='review' OR t.received_at<=checked-interval '10 minutes'))))
        OR (notification.stage='refund_due' AND d.refund_due_alerted_at IS NULL AND t.received_at<=checked-interval '30 minutes'
          AND (d.status IN ('review','refund_pending') OR (d.status='accepted' AND d.payment_id IS NULL)))
      ORDER BY t.received_at,notification.stage,t.account,t.transaction_id LIMIT page_limit
    ) q;
    RETURN jsonb_build_object('fulfill',orders,'delivery',delivery,'review',transfers);
  END IF;
  IF action='notices' THEN
    IF bot IS NULL THEN RETURN '[]'; END IF;
    checked:=clock_timestamp();
    -- The cancellation goes first; the refund notice follows once it is acknowledged.
    WITH picked AS (
      SELECT s.reference,CASE WHEN s.reason='AMOUNT_MISMATCH' AND s.buyer_notice_at IS NULL
        THEN 'cancelled' ELSE 'refunded' END AS kind
      FROM public.sepay_orders s
      WHERE s.channel='telegram' AND s.bot_id=bot AND (
        (s.reason='AMOUNT_MISMATCH' AND s.buyer_notice_at IS NULL AND s.status IN ('review','refund_pending','refunded')
          AND NOT coalesce(s.buyer_notice_claimed_at>checked-interval '2 minutes',false))
        OR (s.status='refunded' AND s.refund_notice_at IS NULL
          AND (s.reason IS DISTINCT FROM 'AMOUNT_MISMATCH' OR s.buyer_notice_at IS NOT NULL)
          AND NOT coalesce(s.refund_notice_claimed_at>checked-interval '2 minutes',false)))
      ORDER BY s.reference LIMIT page_limit FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE public.sepay_orders s SET
        buyer_notice_claimed_at=CASE WHEN p.kind='cancelled' THEN checked ELSE s.buyer_notice_claimed_at END,
        refund_notice_claimed_at=CASE WHEN p.kind='refunded' THEN checked ELSE s.refund_notice_claimed_at END
      FROM picked p WHERE s.reference=p.reference RETURNING s.reference,p.kind
    )
    SELECT coalesce(jsonb_agg(public.sepay_order_result(s,true)||jsonb_build_object('notice',c.kind,'refundCycle',s.refund_cycle)
        ORDER BY s.reference),'[]')
      INTO orders FROM claimed c JOIN public.sepay_orders s ON s.reference=c.reference;
    RETURN orders;
  END IF;
  IF action='noticed' THEN
    IF (shop.channel,shop.bot_id) IS DISTINCT FROM ('telegram',bot) OR bot IS NULL
      OR owner_key IS DISTINCT FROM shop.owner THEN RETURN '{"status":"not_found"}'; END IF;
    IF request->>'notice'='refunded' THEN
      -- A delayed acknowledgement for an earlier refund cannot consume a later one.
      IF shop.status<>'refunded' OR (request->>'refundCycle')::integer IS DISTINCT FROM shop.refund_cycle
        THEN RETURN '{"status":"not_found"}'; END IF;
      UPDATE public.sepay_orders SET refund_notice_at=coalesce(refund_notice_at,checked)
        WHERE reference=shop.reference RETURNING * INTO shop;
    ELSE
      IF shop.reason IS DISTINCT FROM 'AMOUNT_MISMATCH' THEN RETURN '{"status":"not_found"}'; END IF;
      UPDATE public.sepay_orders SET buyer_notice_at=coalesce(buyer_notice_at,checked) WHERE reference=shop.reference RETURNING * INTO shop;
    END IF;
    RETURN public.sepay_order_result(shop);
  END IF;
  IF action='delivered' THEN
    IF (shop.channel,shop.bot_id,shop.status) IS DISTINCT FROM ('telegram',bot,'fulfilled') OR bot IS NULL
      OR owner_key IS DISTINCT FROM shop.owner THEN RETURN '{"status":"not_found"}'; END IF;
    UPDATE public.sepay_orders SET delivered_at=coalesce(delivered_at,checked) WHERE reference=shop.reference RETURNING * INTO shop;
    UPDATE public.commerce_delivery_keys SET authorized_at=coalesce(authorized_at,checked),acknowledged_at=checked
      WHERE order_id=shop.order_id AND generation=1 AND acknowledged_at IS NULL;
    RETURN public.sepay_order_result(shop);
  END IF;

  -- One reference's current owner, so the dashboard can take over a voided reference by naming that void.
  IF action='payout_lookup' THEN
    refunded_reference:=request->>'bankReference';
    IF (length(refunded_reference) BETWEEN 1 AND 128 AND refunded_reference !~ '[[:cntrl:]]') IS DISTINCT FROM true
      THEN RAISE EXCEPTION 'Invalid payout lookup' USING ERRCODE='22023'; END IF;
    SELECT * INTO latest FROM public.sepay_refund_payouts WHERE (account,bank_reference)=(account_key,refunded_reference)
      ORDER BY revision DESC LIMIT 1;
    IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
    RETURN jsonb_build_object('status','ok','reference',latest.bank_reference,'revision',latest.revision,
      'transactionId',latest.transaction_id,'amountVnd',latest.amount_vnd::text,'voided',latest.amount_vnd=0);
  END IF;

  IF action='review' THEN
    SELECT coalesce(jsonb_agg(q.result),'[]') INTO orders FROM (
      SELECT public.sepay_order_result(s) AS result FROM public.sepay_orders s JOIN public.commerce_orders o ON o.id=s.order_id
      WHERE s.status IN ('pending','expired','paid','review','refund_pending')
      ORDER BY (s.status IN ('paid','review','refund_pending')) DESC,o.created_at DESC,s.reference LIMIT page_limit
    ) q;
    -- Each lane is paged on its own, so one queue never hides another.
    IF (coalesce((request->>'attentionOffset')::integer,0)>=0 AND coalesce((request->>'refundingOffset')::integer,0)>=0
      AND coalesce((request->>'refundedOffset')::integer,0)>=0 AND coalesce(length(request->>'refundSearch'),0)<=128) IS DISTINCT FROM true
      THEN RAISE EXCEPTION 'Invalid SePay review page' USING ERRCODE='22023'; END IF;
    stage_key:=nullif(btrim(request->>'refundSearch'),'');
    -- Literal, case-insensitive substring search: LIKE metacharacters are escaped.
    search_pattern:='%'||replace(replace(replace(stage_key,'\','\\'),'%','\%'),'_','\_')||'%';
    SELECT coalesce(jsonb_agg(q.result ORDER BY q.name,q.position),'[]') INTO transfers FROM (
      SELECT row.result,row.name,row.position FROM (
        SELECT public.sepay_transfer_result(t,d)||jsonb_strip_nulls(jsonb_build_object('reason',coalesce(d.reason,s.reason),
          'channel',s.channel,'planName',s.plan_name,'orderAmountVnd',o.price_amount::text,
          'refundClaimedBy',claimer.display_name,'refundClaimedByMe',d.refund_claimed_by=actor,
          'conflict',d.conflict_digest IS NOT NULL AND d.conflict_reviewed_at IS NULL,
          'refundable',d.status='review' OR (d.status='accepted' AND d.payment_id IS NULL AND s.status='review'))) AS result,
          row_number() OVER (PARTITION BY lane.name ORDER BY
            CASE WHEN lane.name='refunding' THEN d.refund_claimed_at END,t.received_at,t.account,t.transaction_id) AS position,
          lane.name
        FROM public.sepay_transfer_dispositions d JOIN public.sepay_transfers t USING(account,transaction_id)
        LEFT JOIN public.sepay_orders s ON s.reference=d.reference
        LEFT JOIN public.commerce_orders o ON o.id=s.order_id
        LEFT JOIN public.admin_users claimer ON claimer.id=d.refund_claimed_by
        CROSS JOIN LATERAL (SELECT CASE
          WHEN d.status='refund_pending' THEN 'refunding'
          WHEN d.status='review' OR (d.status='accepted' AND d.conflict_digest IS NOT NULL AND d.conflict_reviewed_at IS NULL)
            OR (d.status='accepted' AND d.payment_id IS NULL AND s.status IN ('paid','review')) THEN 'attention'
        END AS name) lane
        WHERE lane.name IS NOT NULL
      ) row
      WHERE row.position>CASE row.name WHEN 'refunding' THEN coalesce((request->>'refundingOffset')::integer,0)
          ELSE coalesce((request->>'attentionOffset')::integer,0) END
        AND row.position<=page_limit+CASE row.name WHEN 'refunding' THEN coalesce((request->>'refundingOffset')::integer,0)
          ELSE coalesce((request->>'attentionOffset')::integer,0) END
    ) q;
    SELECT coalesce(jsonb_agg(q.result ORDER BY q.confirmed DESC,q.account,q.transaction_id),'[]') INTO delivery FROM (
      SELECT public.sepay_transfer_result(t,d)||jsonb_strip_nulls(jsonb_build_object('reason',coalesce(d.reason,s.reason),
        'channel',s.channel,'planName',s.plan_name,'orderAmountVnd',o.price_amount::text,
        'refundClaimedBy',claimer.display_name,'refundConfirmedBy',confirmer.display_name,'refundClaimedByMe',d.refund_claimed_by=actor,
        'refundAmountVnd',d.refund_amount_vnd::text)) AS result,d.refund_confirmed_at AS confirmed,t.account,t.transaction_id
      FROM public.sepay_transfer_dispositions d JOIN public.sepay_transfers t USING(account,transaction_id)
      LEFT JOIN public.sepay_orders s ON s.reference=d.reference
      LEFT JOIN public.commerce_orders o ON o.id=s.order_id
      LEFT JOIN public.admin_users claimer ON claimer.id=d.refund_claimed_by
      LEFT JOIN public.admin_users confirmer ON confirmer.id=d.refund_confirmed_by
      WHERE d.status='refunded' AND (stage_key IS NULL OR d.reference ILIKE search_pattern OR t.transaction_id ILIKE search_pattern
        OR t.bank_reference ILIKE search_pattern OR t.amount_vnd::text LIKE search_pattern
        OR EXISTS (SELECT 1 FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(t.account,t.transaction_id)
          AND p.bank_reference ILIKE search_pattern))
      ORDER BY d.refund_confirmed_at DESC,t.account,t.transaction_id
      OFFSET coalesce((request->>'refundedOffset')::integer,0) LIMIT page_limit
    ) q;
    SELECT jsonb_build_object(
        'attention',count(*) FILTER (WHERE d.status='review'
          OR (d.status='accepted' AND d.conflict_digest IS NOT NULL AND d.conflict_reviewed_at IS NULL)
          OR (d.status='accepted' AND d.payment_id IS NULL AND s.status IN ('paid','review'))),
        'refundPending',count(*) FILTER (WHERE d.status='refund_pending'),
        'refundPendingVnd',coalesce(sum(t.amount_vnd-coalesce((SELECT sum(e.amount_vnd) FROM (SELECT DISTINCT ON (p.bank_reference) p.bank_reference,p.amount_vnd,p.revision,
        min(p.confirmed_at) OVER (PARTITION BY p.bank_reference) AS first_at
        FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(t.account,t.transaction_id)
        ORDER BY p.bank_reference,p.revision DESC) e),0))
          FILTER (WHERE d.status='refund_pending'),0)::text,
        'refunded',count(*) FILTER (WHERE d.status='refunded'),
        'refundedVnd',coalesce(sum(d.refund_amount_vnd) FILTER (WHERE d.status='refunded'),0)::text,
        'refundedMatches',count(*) FILTER (WHERE d.status='refunded' AND (stage_key IS NULL OR d.reference ILIKE search_pattern
          OR t.transaction_id ILIKE search_pattern OR t.bank_reference ILIKE search_pattern OR t.amount_vnd::text LIKE search_pattern
          OR EXISTS (SELECT 1 FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(t.account,t.transaction_id)
            AND p.bank_reference ILIKE search_pattern))),
        'openOrders',(SELECT count(*) FROM public.sepay_orders WHERE status IN ('pending','expired','paid','review','refund_pending')),
        'pageSize',page_limit)
      INTO orders_summary
      FROM public.sepay_transfer_dispositions d JOIN public.sepay_transfers t USING(account,transaction_id)
      LEFT JOIN public.sepay_orders s ON s.reference=d.reference;
    RETURN jsonb_build_object('orders',orders,'transfers',transfers,'refunds',delivery,'summary',orders_summary);
  END IF;

  IF action='retry' THEN
    IF shop.status IS DISTINCT FROM 'review' THEN RETURN '{"status":"conflict","reason":"RETRY_UNAVAILABLE"}'; END IF;
    SELECT t.* INTO transfer FROM public.sepay_transfers t JOIN public.sepay_transfer_dispositions d USING(account,transaction_id)
      WHERE d.reference=shop.reference AND d.status='accepted' AND d.payment_id IS NULL AND d.conflict_digest IS NULL;
    IF NOT FOUND THEN RETURN '{"status":"conflict","reason":"RETRY_UNAVAILABLE"}'; END IF;
    selected_source:=(request->>'sourceId')::uuid;
    IF selected_source IS NOT NULL THEN
      SELECT * INTO STRICT reserved FROM public.commerce_orders WHERE id=shop.order_id;
      PERFORM public.commerce_lock_catalog(reserved.plan_version_id);
      deadline:=greatest(reserved.payment_deadline,checked+interval '10 seconds');
      IF (selected_source<>reserved.source_id OR public.sepay_source(reserved.plan_version_id,approved,checked,deadline,reserved,selected_source) IS NULL)
        AND public.sepay_source(reserved.plan_version_id,approved,checked,deadline,NULL,selected_source) IS NULL
        THEN RETURN '{"status":"conflict","reason":"SOURCE_UNAVAILABLE"}'; END IF;
    END IF;
    UPDATE public.sepay_orders SET status='paid',reason=NULL,requested_source=selected_source,operator_retry_at=checked
      WHERE reference=shop.reference RETURNING * INTO shop;
    INSERT INTO public.sepay_operator_events(actor_id,action,reference,account,transaction_id)
      VALUES(actor,action,shop.reference,transfer.account,transfer.transaction_id);
    RETURN public.sepay_order_result(shop);
  END IF;

  IF action IN ('assign','refund_claim','refund_handover','refund_confirm','refund_correct','conflict_ack','alerted') THEN
    SELECT * INTO transfer FROM public.sepay_transfers WHERE (account,transaction_id)=(account_key,transfer_key);
    IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
    SELECT * INTO STRICT disposition FROM public.sepay_transfer_dispositions WHERE (account,transaction_id)=(account_key,transfer_key);
    IF action='alerted' THEN
      stage_key:=coalesce(request->>'stage','review');
      IF stage_key='review' THEN
        UPDATE public.sepay_transfer_dispositions SET alerted_at=coalesce(alerted_at,checked)
          WHERE (account,transaction_id)=(account_key,transfer_key);
      ELSIF stage_key='refund_due' AND transfer.received_at<=checked-interval '30 minutes' THEN
        UPDATE public.sepay_transfer_dispositions SET refund_due_alerted_at=coalesce(refund_due_alerted_at,checked)
          WHERE (account,transaction_id)=(account_key,transfer_key);
      ELSE RETURN '{"status":"conflict","reason":"ALERT_UNAVAILABLE"}'; END IF;
      RETURN '{"acknowledged":true}';
    END IF;
    IF action='assign' THEN
      IF disposition.status='accepted' AND disposition.reference=reference_key
        THEN RETURN public.sepay_transfer_result(transfer,disposition); END IF;
      cause:=public.sepay_match_reason(shop,transfer);
      IF disposition.status<>'review' OR disposition.conflict_digest IS NOT NULL
        OR disposition.reference IS NOT NULL OR cause IS NOT NULL THEN
        RETURN jsonb_build_object('status','conflict','reason',coalesce(cause,'ASSIGNMENT_UNAVAILABLE'));
      END IF;
      UPDATE public.sepay_transfer_dispositions SET reference=shop.reference,status='accepted',reason=NULL,alerted_at=NULL
        WHERE (account,transaction_id)=(account_key,transfer_key) RETURNING * INTO disposition;
      UPDATE public.sepay_orders SET status='paid',reason=NULL,operator_retry_at=checked WHERE reference=shop.reference;
    ELSE
      SELECT * INTO shop FROM public.sepay_orders WHERE reference=disposition.reference;
      IF action='refund_claim' THEN
        IF disposition.status IN ('refund_pending','refunded') THEN
          RETURN public.sepay_transfer_result(transfer,disposition)||'{"claimed":false}'::jsonb;
        END IF;
        IF disposition.payment_id IS NOT NULL THEN RETURN '{"status":"conflict","reason":"ALREADY_FULFILLED"}'; END IF;
        IF disposition.status='accepted' THEN
          PERFORM public.sepay_release(shop.order_id,checked,false);
          UPDATE public.sepay_orders SET status='refund_pending',reason=NULL WHERE reference=shop.reference;
        END IF;
        UPDATE public.sepay_transfer_dispositions SET status='refund_pending',
          refund_claimed_by=actor,refund_claimed_at=checked
          WHERE (account,transaction_id)=(account_key,transfer_key) RETURNING * INTO disposition;
      ELSIF action='conflict_ack' THEN
        -- The acknowledgement names the conflicting payload the admin reviewed; a newer one stays open.
        IF disposition.conflict_digest IS NULL OR request->>'conflictDigest' IS DISTINCT FROM disposition.conflict_digest
          THEN RETURN '{"status":"conflict","reason":"CONFLICT_CHANGED"}'; END IF;
        UPDATE public.sepay_transfer_dispositions SET conflict_reviewed_at=coalesce(conflict_reviewed_at,checked)
          WHERE (account,transaction_id)=(account_key,transfer_key) RETURNING * INTO disposition;
      ELSIF action='refund_handover' THEN
        -- Only the claimant pays out. A takeover names the claim it replaces, so two
        -- admins acting on the same stale view cannot both gain payout authority.
        IF disposition.status<>'refund_pending' OR disposition.refund_claimed_by=actor
          THEN RETURN '{"status":"conflict","reason":"HANDOVER_UNAVAILABLE"}'; END IF;
        IF (request->>'expectedClaimedAt')::timestamptz IS DISTINCT FROM disposition.refund_claimed_at
          THEN RETURN '{"status":"conflict","reason":"HANDOVER_STALE"}'; END IF;
        UPDATE public.sepay_transfer_dispositions SET refund_claimed_by=actor,refund_claimed_at=checked
          WHERE (account,transaction_id)=(account_key,transfer_key) RETURNING * INTO disposition;
      ELSE
        -- Each bank payout is recorded with its own amount and reference; the
        -- transfer is refunded once the payouts reach the amount received.
        refunded_reference:=request->>'bankReference';
        amount:=(request->>'refundedVnd')::bigint;
        IF (length(refunded_reference) BETWEEN 1 AND 128 AND refunded_reference !~ '[[:cntrl:]]'
          AND amount BETWEEN CASE WHEN action='refund_correct' THEN 0 ELSE 1 END AND 9007199254740991) IS DISTINCT FROM true
          THEN RAISE EXCEPTION 'Invalid refund confirmation' USING ERRCODE='22023'; END IF;
        -- The latest revision of a reference is its effective owner and amount.
        SELECT * INTO latest FROM public.sepay_refund_payouts WHERE (account,bank_reference)=(account_key,refunded_reference)
          ORDER BY revision DESC LIMIT 1;
        IF action='refund_confirm' AND latest.bank_reference IS NOT NULL THEN
          IF latest.transaction_id=transfer_key AND latest.amount_vnd=amount THEN RETURN public.sepay_transfer_result(transfer,disposition); END IF;
          -- A reference voided (amount 0) on another transfer may be recorded on the right one, but only
          -- by naming that void's revision: an old or retried confirmation cannot reclaim it later.
          IF latest.amount_vnd>0 OR latest.transaction_id=transfer_key
            OR (request->>'expectedRevision')::bigint IS DISTINCT FROM latest.revision THEN
            RETURN '{"status":"conflict","reason":"REFUND_REFERENCE_USED"}'; END IF;
        END IF;
        IF action='refund_correct' THEN
          IF latest.transaction_id IS DISTINCT FROM transfer_key THEN RETURN '{"status":"conflict","reason":"PAYOUT_NOT_FOUND"}'; END IF;
          -- A correction names the revision it replaces; a retried request that already applied is harmless.
          IF latest.revision=(request->>'expectedRevision')::bigint+1 AND latest.amount_vnd=amount AND latest.confirmed_by=actor
            THEN RETURN public.sepay_transfer_result(transfer,disposition); END IF;
          IF latest.revision IS DISTINCT FROM (request->>'expectedRevision')::bigint
            THEN RETURN '{"status":"conflict","reason":"PAYOUT_CHANGED"}'; END IF;
        END IF;
        IF disposition.status<>'refund_pending' AND NOT (action='refund_correct' AND disposition.status='refunded')
          THEN RETURN '{"status":"conflict","reason":"REFUND_CONFIRMATION_UNAVAILABLE"}'; END IF;
        IF disposition.refund_claimed_by<>actor THEN RETURN '{"status":"conflict","reason":"REFUND_CLAIMED_BY_OTHER"}'; END IF;
        SELECT coalesce(sum(e.amount_vnd) FILTER (WHERE e.bank_reference<>refunded_reference),0)+amount INTO digest_amount
          FROM (SELECT DISTINCT ON (p.bank_reference) p.bank_reference,p.amount_vnd,p.revision,
        min(p.confirmed_at) OVER (PARTITION BY p.bank_reference) AS first_at
        FROM public.sepay_refund_payouts p WHERE (p.account,p.transaction_id)=(account_key,transfer_key)
        ORDER BY p.bank_reference,p.revision DESC) e;
        IF digest_amount>transfer.amount_vnd THEN RETURN '{"status":"conflict","reason":"REFUND_AMOUNT_EXCEEDED"}'; END IF;
        INSERT INTO public.sepay_refund_payouts(account,transaction_id,bank_reference,revision,amount_vnd,confirmed_by,confirmed_at)
          SELECT account_key,transfer_key,refunded_reference,coalesce(max(revision)+1,0),amount,actor,checked
          FROM public.sepay_refund_payouts WHERE (account,bank_reference)=(account_key,refunded_reference);
        IF digest_amount=transfer.amount_vnd AND disposition.status='refund_pending' THEN
          UPDATE public.sepay_transfer_dispositions SET status='refunded',refund_confirmed_by=actor,
            refund_confirmed_at=checked,refund_bank_reference=refunded_reference,refund_amount_vnd=digest_amount
            WHERE (account,transaction_id)=(account_key,transfer_key) RETURNING * INTO disposition;
        ELSIF digest_amount<transfer.amount_vnd AND disposition.status='refunded' THEN
          -- A correction showed the refund was never complete: reopen it. Order
          -- progress follows, and the buyer is told again when it completes.
          UPDATE public.sepay_transfer_dispositions SET status='refund_pending',refund_confirmed_by=NULL,
            refund_confirmed_at=NULL,refund_bank_reference=NULL,refund_amount_vnd=NULL
            WHERE (account,transaction_id)=(account_key,transfer_key) RETURNING * INTO disposition;
        END IF;
      END IF;
      IF disposition.reference IS NOT NULL THEN PERFORM public.sepay_refund_progress(disposition.reference); END IF;
    END IF;
    INSERT INTO public.sepay_operator_events(actor_id,action,reference,account,transaction_id,conflict_digest)
      VALUES(actor,action,disposition.reference,account_key,transfer_key,
        CASE WHEN action='conflict_ack' THEN disposition.conflict_digest END);
    RETURN public.sepay_transfer_result(transfer,disposition)
      || CASE WHEN action='refund_claim' THEN '{"claimed":true}'::jsonb ELSE '{}'::jsonb END;
  END IF;

  RAISE EXCEPTION 'Unknown SePay action' USING ERRCODE='22023';
END $$;

REVOKE ALL ON public.sepay_orders,public.sepay_transfers,public.sepay_transfer_dispositions,public.sepay_operator_events,
  public.sepay_refund_payouts FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sepay_order_result(public.sepay_orders,boolean),
  public.sepay_transfer_result(public.sepay_transfers,public.sepay_transfer_dispositions),
  public.sepay_refund_progress(text),
  public.sepay_release(uuid,timestamptz,boolean),public.sepay_expire(timestamptz),
  public.sepay_source(uuid,text[],timestamptz,timestamptz,public.commerce_orders,uuid),
  public.sepay_reserve(public.plan_versions,text,bigint,jsonb,timestamptz,timestamptz),
  public.sepay_match_reason(public.sepay_orders,public.sepay_transfers),
  public.sepay_grant(public.sepay_orders,uuid,text,text,text[]),public.sepay_checkout(text,jsonb) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.sepay_checkout(text,jsonb) TO source_admin;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.admin_operations_overview(since timestamptz,until_at timestamptz,approved text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF (isfinite(since) AND isfinite(until_at) AND until_at>since AND until_at-since<=interval '366 days') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid overview scope' USING ERRCODE='22023'; END IF;
  WITH active AS (
    SELECT e.id,e.client_id,e.expires_at,c.name AS customer_name
    FROM public.entitlements e JOIN public.clients c ON c.id=e.client_id
    WHERE e.commercial_kind='SUBSCRIPTION' AND e.status='ACTIVE' AND e.revoked_at IS NULL
      AND e.starts_at<=statement_timestamp() AND e.expires_at>statement_timestamp()
  ), attention AS (
    SELECT o.id,o.status,c.name AS customer_name,o.created_at,
      EXISTS (SELECT 1 FROM public.commerce_payment_facts p
        WHERE p.order_id=o.id AND p.exception IS NOT NULL) AS payment_exception,
      EXISTS (SELECT 1 FROM public.commerce_payment_facts p WHERE p.order_id=o.id AND NOT EXISTS
        (SELECT 1 FROM public.commerce_fulfillments f WHERE f.payment_id=p.id)) AS outstanding
    FROM public.commerce_orders o JOIN public.clients c ON c.id=o.customer_id
    WHERE NOT o.synthetic AND NOT o.internal_grant
  ), source_counts AS (
    SELECT status,count(*) AS count FROM public.sources GROUP BY status
  )
  SELECT jsonb_build_object('asOf',statement_timestamp(),
    'customers',(SELECT count(*) FROM public.clients),
    'activeCustomers',(SELECT count(*) FROM public.clients WHERE active),
    'activeSubscriptions',(SELECT count(*) FROM active),
    'expiringSubscriptions',(SELECT count(*) FROM active WHERE expires_at<=statement_timestamp()+interval '7 days'),
    'ordersNeedingAttention',(SELECT count(*) FROM attention WHERE outstanding OR status='PAYMENT_RECONCILIATION'),
    'paymentReconciliation',(SELECT count(*) FROM attention WHERE payment_exception OR status='PAYMENT_RECONCILIATION'),
    'outstandingOrders',(SELECT count(*) FROM attention WHERE outstanding),
    'eligibleAllowances',(SELECT count(DISTINCT allowance_id) FROM public.admin_operations_eligible_sources(approved)),
    'sourceInventory',(SELECT coalesce(jsonb_agg(to_jsonb(sc) ORDER BY status),'[]') FROM source_counts sc),
    'revenue',(SELECT coalesce(jsonb_agg(to_jsonb(paid) ORDER BY currency),'[]') FROM (
      SELECT p.currency,sum(p.amount)::text AS amount,count(*) AS payments
      FROM public.commerce_payment_facts p JOIN public.commerce_orders o ON o.id=p.order_id
      WHERE p.verification_method IN ('OWNER_VERIFIED','TELEGRAM_STARS','SEPAY_HMAC') AND NOT o.synthetic AND NOT o.internal_grant
        AND p.exception IS NULL AND p.succeeded_at>=since AND p.succeeded_at<until_at GROUP BY p.currency
    ) paid),
    'orders',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY created_at DESC,id DESC),'[]') FROM (
      SELECT * FROM attention WHERE outstanding OR status='PAYMENT_RECONCILIATION'
      ORDER BY created_at DESC,id DESC LIMIT 5) q),
    'expiring',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY expires_at,id),'[]') FROM (
      SELECT * FROM active WHERE expires_at<=statement_timestamp()+interval '7 days' ORDER BY expires_at,id LIMIT 5) q),
    'sourceProblems',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.observed_at DESC NULLS LAST,q.id),'[]') FROM (
      SELECT s.id,s.name,d.observed_at,d.outcome AS discovery_issue
      FROM public.source_model_observations d JOIN public.sources s ON s.id=d.source_id
      JOIN public.source_readiness r ON r.source_id=s.id AND r.credential_revision_id=d.revision
      WHERE d.outcome<>'SUCCESS' AND d.observed_at>statement_timestamp()-interval '24 hours'
      UNION ALL
      SELECT s.id,s.name,max(o.recorded_at),'EXECUTION_PROBLEM'
      FROM public.subscription_execution_outcomes o JOIN public.subscription_executions x USING (request_id)
      JOIN public.sources s ON s.id=x.source_id JOIN public.commerce_fulfillments f ON f.id=x.allocation_id
      JOIN public.source_readiness r ON r.source_id=s.id AND r.credential_revision_id=f.credential_revision_id
      WHERE NOT x.synthetic AND x.dispatch_id IS NOT NULL AND o.status IN ('failed','incomplete','timeout')
        AND o.recorded_at>statement_timestamp()-interval '24 hours'
      GROUP BY s.id,s.name
      ORDER BY observed_at DESC NULLS LAST,id LIMIT 5) q)) INTO result;
  RETURN result;
END $$;
