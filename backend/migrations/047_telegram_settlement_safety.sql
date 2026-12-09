SELECT pg_advisory_xact_lock(725190133);

CREATE TRIGGER telegram_pilot_scope_immutable BEFORE UPDATE OR DELETE ON public.telegram_live_pilot
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.telegram_history_progress (
  bot_id bigint PRIMARY KEY,
  next_offset integer NOT NULL CHECK(next_offset>=0),
  anchor text CHECK(anchor IS NULL OR anchor ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK(state IN ('SCANNING','END_REACHED','HISTORY_CHANGED','PROVIDER_UNAVAILABLE')),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  requested_at timestamptz,
  CHECK((next_offset=0)=(anchor IS NULL))
);

CREATE TABLE public.telegram_refund_observations (
  bot_id bigint NOT NULL,
  event_key text NOT NULL,
  digest text NOT NULL,
  charge_id text NOT NULL,
  buyer_id bigint,
  payload text,
  amount bigint NOT NULL,
  currency text NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(bot_id,event_key,digest)
);
CREATE INDEX telegram_refund_observed_charge ON public.telegram_refund_observations(bot_id,charge_id);
CREATE TRIGGER telegram_refund_evidence_immutable BEFORE UPDATE OR DELETE ON public.telegram_refund_observations
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.telegram_history_cursor(bot bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM 'prod' THEN RETURN NULL; END IF;
  UPDATE public.telegram_history_progress SET next_offset=0,anchor=NULL,requested_at=NULL
    WHERE bot_id=bot AND requested_at IS NOT NULL;
  RETURN (SELECT jsonb_build_object('offset',next_offset,'anchor',anchor) FROM public.telegram_history_progress
    WHERE bot_id=bot);
END $$;

CREATE FUNCTION public.telegram_request_history_recheck(actor uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE scope public.telegram_live_pilot;
BEGIN
  IF NOT public.telegram_live_database() OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN' FOR SHARE
  ) THEN RAISE EXCEPTION 'Pilot reconciliation unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO scope FROM public.telegram_live_pilot WHERE singleton;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pilot reconciliation unavailable' USING ERRCODE='P0002'; END IF;
  INSERT INTO public.telegram_history_progress(bot_id,next_offset,state,requested_at)
    VALUES(scope.bot_id,0,'SCANNING',clock_timestamp())
    ON CONFLICT (bot_id) DO UPDATE SET requested_at=excluded.requested_at;
  RETURN scope.plan_version_id;
END $$;

CREATE FUNCTION public.telegram_history_checkpoint(bot bigint,page_offset integer,tail text,outcome text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  INSERT INTO public.telegram_history_progress AS progress(bot_id,next_offset,anchor,state)
  SELECT bot,page_offset,tail,outcome WHERE public.telegram_realm_for_bot(bot)='prod'
  ON CONFLICT (bot_id) DO UPDATE SET next_offset=excluded.next_offset,anchor=excluded.anchor,
    state=excluded.state,checked_at=clock_timestamp();
$$;

-- Run under the Commerce lock. Access stays revoked after dispatch rejection or uncertainty.
CREATE FUNCTION public.telegram_refund_revoke(checkout uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE receipt public.commerce_fulfillments;
BEGIN
  SELECT * INTO receipt FROM public.commerce_fulfillments WHERE order_id=checkout;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.entitlements SET status='REVOKED',revoked_at=clock_timestamp()
    WHERE id=receipt.entitlement_id AND revoked_at IS NULL;
  UPDATE public.api_keys SET active=false,revoked_at=clock_timestamp()
    WHERE preferred_entitlement_id=receipt.entitlement_id AND client_id=receipt.customer_id AND revoked_at IS NULL;
END $$;

CREATE FUNCTION public.telegram_request_refund(checkout uuid,actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE previous text;
BEGIN
  PERFORM public.commerce_lock();
  IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=actor AND active AND role='ADMIN' FOR SHARE) THEN
    RAISE EXCEPTION 'Refund operator unavailable' USING ERRCODE='P0002';
  END IF;
  SELECT state INTO previous FROM public.telegram_refunds WHERE order_id=checkout;
  IF FOUND THEN RETURN jsonb_build_object('state',previous,'replayed',true); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.telegram_checkouts t
    JOIN public.telegram_payment_observations m ON (m.order_id,m.bot_id)=(t.order_id,t.bot_id)
    WHERE t.order_id=checkout AND t.terms_version='live-v1' AND public.telegram_realm_for_bot(t.bot_id)='prod'
      AND (m.environment,m.disposition)=('prod','MATCHED') AND m.evidence->>'buyer'=t.buyer_id::text
      AND NOT public.telegram_payment_conflicted(checkout)) THEN
    RAISE EXCEPTION 'Verified refundable Stars payment required' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.telegram_refunds(order_id,actor_id,state) VALUES(checkout,actor,'REQUESTED');
  PERFORM public.telegram_refund_revoke(checkout);
  RETURN '{"state":"REQUESTED","replayed":false}';
END $$;

CREATE FUNCTION public.telegram_claim_refund(bot bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM 'prod' THEN RETURN NULL; END IF;
  PERFORM public.commerce_lock();
  UPDATE public.telegram_refunds r SET state='UNCERTAIN',finalized_at=clock_timestamp()
    FROM public.telegram_checkouts t WHERE t.order_id=r.order_id AND t.bot_id=bot
      AND r.state='DISPATCHING' AND r.attempted_at<clock_timestamp()-interval '1 minute';
  UPDATE public.telegram_refunds r SET state='DISPATCHING',attempted_at=clock_timestamp()
    FROM public.telegram_checkouts t JOIN public.telegram_payment_observations m
      ON (m.order_id,m.bot_id,m.environment,m.disposition)=(t.order_id,t.bot_id,'prod','MATCHED')
    WHERE t.order_id=r.order_id AND t.bot_id=bot AND t.terms_version='live-v1' AND r.state='REQUESTED'
      AND NOT public.telegram_payment_conflicted(t.order_id)
    RETURNING jsonb_build_object('order',r.order_id,'buyer',t.buyer_id::text,'charge',m.charge_id) INTO result;
  RETURN result;
END $$;

CREATE FUNCTION public.telegram_finish_refund(bot bigint,checkout uuid,outcome text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM 'prod'
    OR (outcome IN ('CONFIRMED','REJECTED','UNCERTAIN')) IS DISTINCT FROM true THEN RETURN; END IF;
  PERFORM public.commerce_lock();
  UPDATE public.telegram_refunds r SET state=outcome,finalized_at=clock_timestamp(),
    confirmation=CASE WHEN outcome='CONFIRMED' THEN 'REFUND_API' END
    FROM public.telegram_checkouts t WHERE t.order_id=r.order_id AND t.bot_id=bot AND r.order_id=checkout
    AND r.state='DISPATCHING';
END $$;

CREATE FUNCTION public.telegram_apply_refund_evidence(bot bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE observed record;
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM 'prod' THEN RETURN; END IF;
  PERFORM public.commerce_lock();
  SELECT t.order_id,CASE WHEN r.event_key LIKE 'update:%' THEN 'REFUND_UPDATE' ELSE 'STARS_HISTORY' END AS method
    INTO observed
    FROM public.telegram_checkouts t
    JOIN public.commerce_orders o ON o.id=t.order_id
    JOIN public.telegram_payment_observations m
      ON (m.order_id,m.bot_id,m.environment,m.disposition)=(t.order_id,t.bot_id,'prod','MATCHED')
    JOIN public.telegram_refund_observations r ON (r.bot_id,r.charge_id,r.buyer_id)=(t.bot_id,m.charge_id,t.buyer_id)
    WHERE t.bot_id=bot AND t.terms_version='live-v1' AND (o.price_amount,o.currency)=(r.amount,r.currency)
      AND (r.payload='tns1_'||o.id OR (r.payload IS NULL AND r.event_key LIKE 'history:%'))
      AND r.occurred_at>=to_timestamp((m.evidence->>'time')::bigint)
      AND r.occurred_at<=clock_timestamp()
    ORDER BY r.occurred_at,r.event_key LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.telegram_refunds AS refund(order_id,state,finalized_at,confirmation)
    VALUES(observed.order_id,'CONFIRMED',clock_timestamp(),observed.method)
    ON CONFLICT (order_id) DO UPDATE SET state='CONFIRMED',finalized_at=excluded.finalized_at,confirmation=excluded.confirmation
    WHERE refund.state<>'CONFIRMED';
  PERFORM public.telegram_refund_revoke(observed.order_id);
END $$;

CREATE FUNCTION public.telegram_observe_refund(bot bigint,event_id text,charge text,buyer bigint,invoice text,
  stars bigint,unit text,event_time bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.telegram_realm_for_bot(bot) IS DISTINCT FROM 'prod' THEN RETURN; END IF;
  INSERT INTO public.telegram_refund_observations(bot_id,event_key,digest,charge_id,buyer_id,payload,amount,currency,occurred_at)
    VALUES(bot,event_id,encode(sha256(convert_to(jsonb_build_array(charge,buyer,invoice,stars,unit,event_time)::text,'UTF8')),'hex'),
      charge,buyer,invoice,stars,unit,to_timestamp(event_time))
    ON CONFLICT DO NOTHING;
  PERFORM public.telegram_apply_refund_evidence(bot);
END $$;

CREATE FUNCTION public.telegram_pilot_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('provisioned',true,'planVersionId',p.plan_version_id,'maxStars',p.max_stars::text,
    'purchaseLimit',1,'reserved',t.order_id IS NOT NULL,'history',CASE WHEN h.bot_id IS NOT NULL THEN
      jsonb_build_object('state',h.state,'checkedAt',h.checked_at,'nextOffset',h.next_offset,'requestedAt',h.requested_at) END,
    'refund',CASE WHEN r.order_id IS NOT NULL THEN jsonb_build_object('state',r.state,'requestedAt',r.requested_at,
      'attemptedAt',r.attempted_at,'finalizedAt',r.finalized_at,'confirmation',r.confirmation) END,
    'refundEvidenceCount',(SELECT count(*) FROM public.telegram_refund_observations x WHERE x.bot_id=p.bot_id),
    'verifiedRefundXtr',CASE WHEN r.state='CONFIRMED' THEN (SELECT price_amount::text FROM public.commerce_orders WHERE id=t.order_id) END)
  FROM public.telegram_live_pilot p LEFT JOIN public.telegram_history_progress h USING(bot_id)
  LEFT JOIN public.telegram_checkouts t ON t.bot_id=p.bot_id AND t.terms_version='live-v1'
  LEFT JOIN public.telegram_refunds r ON r.order_id=t.order_id
  WHERE public.telegram_live_database();
$$;

REVOKE ALL ON public.telegram_refund_observations,public.telegram_history_progress FROM PUBLIC;
REVOKE ALL ON FUNCTION public.telegram_refund_revoke(uuid),public.telegram_request_refund(uuid,uuid),
  public.telegram_claim_refund(bigint),public.telegram_finish_refund(bigint,uuid,text),
  public.telegram_apply_refund_evidence(bigint),public.telegram_observe_refund(bigint,text,text,bigint,text,bigint,text,bigint),
  public.telegram_request_history_recheck(uuid),public.telegram_history_cursor(bigint),public.telegram_history_checkpoint(bigint,integer,text,text),public.telegram_pilot_status() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.telegram_request_refund(uuid,uuid),public.telegram_claim_refund(bigint),
      public.telegram_finish_refund(bigint,uuid,text),public.telegram_apply_refund_evidence(bigint),
      public.telegram_observe_refund(bigint,text,text,bigint,text,bigint,text,bigint),
      public.telegram_request_history_recheck(uuid),public.telegram_history_cursor(bigint),public.telegram_history_checkpoint(bigint,integer,text,text),
      public.telegram_pilot_status() TO source_admin;
  END IF;
END $$;

-- A later trusted event may complete history with an omitted payload. Compare the
-- independent service-message and transaction timestamps only within their own origin.
CREATE OR REPLACE FUNCTION public.telegram_payment_conflicted(checkout uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.telegram_payment_observations matched
    JOIN public.telegram_payment_observations adverse
      ON (adverse.environment,adverse.bot_id)=(matched.environment,matched.bot_id)
      AND (adverse.order_id=checkout OR adverse.charge_id=matched.charge_id OR adverse.event_key=matched.event_key)
    CROSS JOIN LATERAL (SELECT CASE matched.environment WHEN 'prod' THEN ARRAY['origin','payload','time']
      ELSE ARRAY['origin','payload'] END AS omitted) comparison
    WHERE matched.order_id=checkout AND matched.disposition='MATCHED'
      AND adverse.disposition NOT IN ('MATCHED','REPLAY')
      AND NOT (adverse.disposition='UNKNOWN_CHECKOUT' AND adverse.evidence->>'origin'='history'
        AND adverse.evidence->>'payload' IS NULL
        AND (adverse.evidence-comparison.omitted)=(matched.evidence-comparison.omitted))
  );
$$;
