ALTER TABLE public.telegram_checkouts ADD COLUMN product_label text, ADD COLUMN plan_label text;

-- Private Telegram projections. Checkout identity is always scoped to the original test Bot and Buyer.
CREATE FUNCTION public.telegram_owned_orders(bot bigint,buyer bigint,realm text)
RETURNS TABLE(order_id uuid) LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.id FROM public.telegram_checkouts t JOIN public.commerce_orders o ON o.id=t.order_id
  LEFT JOIN public.telegram_customer_identities i ON i.telegram_user_id=buyer
  LEFT JOIN public.clients c ON c.id=i.customer_id
  WHERE realm='test' AND public.telegram_test_database() AND (t.bot_id,t.buyer_id)=(bot,buyer)
    AND o.telegram_test AND (i.customer_id IS NULL OR c.active)
    AND (o.customer_id IS NULL OR o.customer_id=i.customer_id)
$$;

CREATE FUNCTION public.telegram_recovery_status(bot bigint,checkout uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior public.telegram_credential_deliveries;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.telegram_delivery_purchase(bot,checkout)) THEN RETURN 'UNAVAILABLE'; END IF;
  SELECT * INTO prior FROM public.telegram_credential_deliveries WHERE order_id=checkout ORDER BY generation DESC LIMIT 1;
  IF NOT FOUND THEN RETURN 'UNAVAILABLE'; END IF;
  IF prior.generation>=6 THEN RETURN 'LIMIT'; END IF;
  IF prior.state IN ('PENDING','SENDING') OR prior.resolved_at>clock_timestamp()-interval '1 minute' THEN RETURN 'WAIT'; END IF;
  RETURN 'AVAILABLE';
END $$;

CREATE FUNCTION public.telegram_confirm_recovery(bot bigint,buyer bigint,reference_code text,expected_generation integer,
  operation uuid,new_key uuid,key_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE checkout uuid;
BEGIN
  PERFORM public.commerce_lock();
  SELECT t.order_id INTO checkout FROM public.telegram_owned_orders(bot,buyer,'test') own
  JOIN public.telegram_checkouts t USING(order_id) WHERE t.customer_reference=reference_code;
  IF NOT FOUND OR expected_generation IS DISTINCT FROM
    (SELECT max(generation) FROM public.telegram_credential_deliveries WHERE order_id=checkout)
    THEN RETURN NULL; END IF;
  RETURN public.telegram_recover_key(bot,buyer,reference_code,operation,new_key,key_digest);
END $$;

CREATE FUNCTION public.telegram_customer_orders(bot bigint,buyer bigint,realm text,reference_code text,page_offset integer)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_agg(q.info ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb)
  FROM (
    SELECT o.created_at,o.id,jsonb_build_object(
      'reference',t.customer_reference,'product',coalesce(t.product_label,product.name),'tier',v.tier_snapshot->>'name','plan',coalesce(t.plan_label,plan.name),
      'historicalLabels',t.plan_label IS NULL,
      'duration',o.duration_seconds,'amount',o.price_amount::text,'currency',o.currency,'createdAt',o.created_at,
      'paidAt',coalesce(p.succeeded_at,to_timestamp((m.evidence->>'time')::bigint)),
      'state',CASE WHEN o.status='PENDING_PAYMENT' AND o.exposure='NEVER' AND o.payment_deadline<=statement_timestamp()
        THEN 'EXPIRED' ELSE o.status END,
      'payment',CASE WHEN public.telegram_payment_conflicted(o.id) OR o.status='PAYMENT_RECONCILIATION' THEN 'RECONCILIATION'
        WHEN p.id IS NOT NULL THEN 'VERIFIED' WHEN m.id IS NOT NULL THEN 'ASSOCIATING'
        WHEN o.exposure='POSSIBLE' THEN 'VERIFYING' ELSE 'UNPAID' END,
      'fulfillment',CASE WHEN f.id IS NOT NULL THEN 'FULFILLED' WHEN w.order_id IS NOT NULL AND w.next_attempt_at IS NULL
        THEN 'ATTENTION' WHEN p.id IS NOT NULL THEN 'PENDING' ELSE 'NONE' END,
      'delivery',d.state,'generation',d.generation,'packageId',f.entitlement_id,'test',true,
      'recovery',CASE WHEN reference_code IS NOT NULL AND f.id IS NOT NULL THEN public.telegram_recovery_status(bot,o.id) END
    ) AS info
    FROM public.telegram_owned_orders(bot,buyer,realm) own
    JOIN public.commerce_orders o ON o.id=own.order_id JOIN public.telegram_checkouts t ON t.order_id=o.id
    JOIN public.plan_versions v ON v.id=o.plan_version_id JOIN public.plans plan ON plan.id=o.plan_id
    JOIN public.products product ON product.id=o.product_id
    LEFT JOIN public.commerce_payment_facts p ON p.order_id=o.id AND p.exception IS NULL
    LEFT JOIN public.telegram_payment_observations m ON m.order_id=o.id AND m.disposition='MATCHED'
    LEFT JOIN public.commerce_fulfillments f ON f.order_id=o.id LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=o.id
    LEFT JOIN LATERAL (SELECT generation,state FROM public.telegram_credential_deliveries
      WHERE order_id=o.id ORDER BY generation DESC LIMIT 1) d ON true
    WHERE reference_code IS NULL OR t.customer_reference=reference_code
    ORDER BY o.created_at DESC,o.id DESC LIMIT 5 OFFSET greatest(0,page_offset)
  ) q
$$;

CREATE FUNCTION public.telegram_customer_packages(bot bigint,buyer bigint,realm text,package_id uuid,
  lifecycle text,page_offset integer,gateway_mode text,approved text[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF package_id IS NOT NULL THEN PERFORM public.commerce_lock(); END IF;
  RETURN (SELECT coalesce(jsonb_agg(q.info ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb)
  FROM (
    SELECT e.id,e.created_at,jsonb_build_object('packageId',e.id,'reference',t.customer_reference,
      'product',coalesce(t.product_label,product.name),'tier',v.tier_snapshot->>'name','plan',coalesce(t.plan_label,plan.name),
      'historicalLabels',t.plan_label IS NULL,'duration',v.duration_seconds,
      'startsAt',e.starts_at,'expiresAt',e.expires_at,'state',state.value,'test',coalesce(o.telegram_test,false),
      'internal',coalesce(o.internal_grant,false),
      'key',CASE WHEN package_id IS NOT NULL AND k.id IS NOT NULL THEN jsonb_build_object(
        'masked',right(k.id::text,8),'state',public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,statement_timestamp()),
        'issuedAt',k.created_at,'generation',dk.generation) END,
      'sourceAvailable',CASE WHEN package_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM public.source_assignments a JOIN public.sources s ON s.id=a.source_id
        WHERE a.id=f.assignment_id AND a.ended_at IS NULL AND s.status='ACTIVE' AND s.expires_at>statement_timestamp()) END,
      'access',CASE WHEN package_id IS NOT NULL THEN public.admin_effective_access(c.id,k.id,e.id,gateway_mode,approved)->>'reason' END,
      'recovery',CASE WHEN package_id IS NOT NULL AND t.order_id IS NOT NULL
        THEN public.telegram_recovery_status(bot,o.id) END,'generation',dk.generation) AS info
    FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id AND c.active
    JOIN public.entitlements e ON e.client_id=c.id JOIN public.plan_versions v ON v.id=e.plan_version_id
    JOIN public.plans plan ON plan.id=v.plan_id JOIN public.products product ON product.id=v.product_id
    LEFT JOIN public.commerce_fulfillments f ON f.entitlement_id=e.id AND f.customer_id=c.id
    LEFT JOIN public.commerce_orders o ON o.id=f.order_id
    LEFT JOIN public.telegram_checkouts t ON t.order_id=o.id
    LEFT JOIN LATERAL (SELECT key_id,generation FROM public.commerce_delivery_keys
      WHERE order_id=o.id ORDER BY generation DESC LIMIT 1) dk ON package_id IS NOT NULL
    LEFT JOIN LATERAL (SELECT id,active,revoked_at,expires_at,created_at FROM public.api_keys
      WHERE package_id IS NOT NULL AND client_id=c.id AND policy_type='RESTRICTED'
        AND (id=dk.key_id OR dk.key_id IS NULL AND preferred_entitlement_id=e.id)
      ORDER BY created_at DESC,id DESC LIMIT 1) k ON true
    CROSS JOIN LATERAL (SELECT public.admin_subscription_lifecycle(e.status,e.revoked_at,e.expires_at,
      false,statement_timestamp()) AS value) state
    WHERE i.telegram_user_id=buyer AND (package_id IS NULL OR e.id=package_id)
      AND (lifecycle IS NULL OR state.value=lifecycle)
      AND (t.order_id IS NULL AND NOT coalesce(o.synthetic AND NOT o.internal_grant,false)
        OR t.order_id IN (SELECT order_id FROM public.telegram_owned_orders(bot,buyer,realm)))
    ORDER BY e.created_at DESC,e.id DESC LIMIT 5 OFFSET greatest(0,page_offset)
  ) q);
END $$;

-- Names are captured when checkout is created. Older rows retain a truthful Catalog-name fallback.
CREATE FUNCTION public.telegram_checkout_labels() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  SELECT p.name,pl.name INTO STRICT NEW.product_label,NEW.plan_label FROM public.commerce_orders o
  JOIN public.products p ON p.id=o.product_id JOIN public.plans pl ON pl.id=o.plan_id WHERE o.id=NEW.order_id;
  RETURN NEW;
END $$;
CREATE TRIGGER telegram_checkout_labels BEFORE INSERT ON public.telegram_checkouts
FOR EACH ROW EXECUTE FUNCTION public.telegram_checkout_labels();

CREATE TABLE public.telegram_notification_preferences (
  bot_id bigint NOT NULL,buyer_id bigint NOT NULL REFERENCES public.telegram_customer_identities(telegram_user_id),
  reminders boolean NOT NULL, PRIMARY KEY(bot_id,buyer_id)
);

CREATE FUNCTION public.telegram_reminder_preference(bot bigint,buyer bigint,realm text,setting boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF realm IS DISTINCT FROM 'test' OR NOT public.telegram_test_database() OR NOT EXISTS (
    SELECT 1 FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id AND c.active
    WHERE i.telegram_user_id=buyer FOR SHARE OF c,i) THEN RETURN NULL; END IF;
  IF setting IS NOT NULL THEN
    INSERT INTO public.telegram_notification_preferences AS prefs VALUES(bot,buyer,setting)
    ON CONFLICT (bot_id,buyer_id) DO UPDATE SET reminders=excluded.reminders;
  END IF;
  RETURN coalesce((SELECT reminders FROM public.telegram_notification_preferences WHERE (bot_id,buyer_id)=(bot,buyer)),true);
END $$;

-- Policy applies to new schedules only. Offsets are seconds, band limits are purchased durations.
CREATE TABLE public.telegram_reminder_policy (
  minimum_duration integer PRIMARY KEY CHECK(minimum_duration>0),
  early_offset integer NOT NULL, late_offset integer NOT NULL,
  CHECK (minimum_duration>early_offset AND early_offset>late_offset AND late_offset>0)
);
INSERT INTO public.telegram_reminder_policy VALUES (86400,21600,3600),(259200,86400,3600),(604800,86400,3600),(2592000,259200,86400);

CREATE TABLE public.telegram_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.telegram_checkouts,
  kind text NOT NULL CHECK(kind IN ('PAYMENT','RECONCILIATION','FULFILLMENT_ATTENTION','RECOVERY_REQUIRED','REMINDER','EXPIRED')),
  discriminator integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','SENDING','ACCEPTED','FAILED','UNCERTAIN','SUPPRESSED')),
  due_at timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  attempted_at timestamptz,
  message_id bigint CHECK(message_id>0),
  reason text CHECK(reason IN ('RATE_LIMITED','BOT_REJECTED','SEND_UNCERTAIN','INTERRUPTED','OBSOLETE')),
  UNIQUE(order_id,kind,discriminator),
  CHECK ((state='ACCEPTED')=(message_id IS NOT NULL))
);
CREATE INDEX telegram_notifications_due ON public.telegram_notifications(next_attempt_at,id) WHERE state='PENDING';
CREATE INDEX telegram_notifications_sending ON public.telegram_notifications(attempted_at,id) WHERE state='SENDING';

CREATE FUNCTION public.telegram_schedule_expiry(checkout uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  INSERT INTO public.telegram_notifications(order_id,kind,discriminator,due_at,next_attempt_at)
  SELECT o.id,timing.kind,timing.offset_seconds,timing.due,timing.due
  FROM public.commerce_orders o JOIN public.commerce_fulfillments f ON f.order_id=o.id
  JOIN public.entitlements e ON e.id=f.entitlement_id
  LEFT JOIN LATERAL (SELECT early_offset,late_offset FROM public.telegram_reminder_policy
    WHERE minimum_duration<=o.duration_seconds ORDER BY minimum_duration DESC LIMIT 1) policy ON true
  CROSS JOIN LATERAL (VALUES ('EXPIRED',0,e.expires_at),
    ('REMINDER',policy.early_offset,e.expires_at-make_interval(secs=>policy.early_offset)),
    ('REMINDER',policy.late_offset,e.expires_at-make_interval(secs=>policy.late_offset))) timing(kind,offset_seconds,due)
  WHERE o.id=checkout AND o.telegram_test AND timing.due>greatest(e.starts_at,e.created_at)
  ON CONFLICT (order_id,kind,discriminator) DO NOTHING
$$;

CREATE FUNCTION public.telegram_record_notification() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE event_kind text; generation integer:=0; due timestamptz:=clock_timestamp();
BEGIN
  IF TG_TABLE_NAME='telegram_payment_observations' THEN
    IF NEW.environment<>'test' OR NEW.order_id IS NULL THEN RETURN NEW; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.telegram_checkouts t WHERE t.order_id=NEW.order_id AND t.bot_id=NEW.bot_id
      AND t.buyer_id::text=NEW.evidence->>'buyer' AND NEW.evidence->>'eligible'='true') THEN RETURN NEW; END IF;
    event_kind:=CASE WHEN NEW.disposition='MATCHED' THEN 'PAYMENT' WHEN NEW.disposition<>'REPLAY' THEN 'RECONCILIATION' END;
  ELSIF TG_TABLE_NAME='telegram_fulfillment_work' THEN
    IF NEW.next_attempt_at IS NULL AND NEW.reason<>'FULFILLED' THEN event_kind:='FULFILLMENT_ATTENTION'; END IF;
  ELSE
    IF TG_OP='INSERT' AND NEW.generation=1 THEN PERFORM public.telegram_schedule_expiry(NEW.order_id); END IF;
    IF NEW.state IN ('FAILED','UNCERTAIN','RECOVERY_REQUIRED') THEN
      event_kind:='RECOVERY_REQUIRED'; generation:=NEW.generation;
    END IF;
  END IF;
  IF event_kind IS NOT NULL THEN
    INSERT INTO public.telegram_notifications(order_id,kind,discriminator,due_at,next_attempt_at)
    VALUES(NEW.order_id,event_kind,generation,due,due) ON CONFLICT (order_id,kind,discriminator) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER telegram_notify_payment AFTER INSERT ON public.telegram_payment_observations
FOR EACH ROW EXECUTE FUNCTION public.telegram_record_notification();
CREATE TRIGGER telegram_notify_fulfillment AFTER INSERT OR UPDATE ON public.telegram_fulfillment_work
FOR EACH ROW EXECUTE FUNCTION public.telegram_record_notification();
CREATE TRIGGER telegram_notify_delivery AFTER INSERT OR UPDATE ON public.telegram_credential_deliveries
FOR EACH ROW EXECUTE FUNCTION public.telegram_record_notification();

-- Existing matched observations may have received the old inline notice. Only future payments emit notices.
SELECT public.telegram_schedule_expiry(order_id) FROM public.telegram_checkouts
WHERE EXISTS (SELECT 1 FROM public.commerce_fulfillments f WHERE f.order_id=telegram_checkouts.order_id);

CREATE FUNCTION public.telegram_notification_useful(event public.telegram_notifications)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((
    SELECT CASE event.kind
      WHEN 'PAYMENT' THEN NOT public.telegram_payment_conflicted(o.id)
      WHEN 'RECONCILIATION' THEN o.status='PAYMENT_RECONCILIATION' OR public.telegram_payment_conflicted(o.id)
        OR NOT EXISTS (SELECT 1 FROM public.telegram_payment_observations m WHERE m.order_id=o.id AND m.disposition='MATCHED')
      WHEN 'FULFILLMENT_ATTENTION' THEN o.status='PAID_PENDING_FULFILLMENT' AND w.next_attempt_at IS NULL AND w.reason<>'FULFILLED'
      WHEN 'RECOVERY_REQUIRED' THEN e.status='ACTIVE' AND e.revoked_at IS NULL AND e.expires_at>statement_timestamp()
        AND event.discriminator=d.generation AND d.state IN ('FAILED','UNCERTAIN','RECOVERY_REQUIRED')
      WHEN 'REMINDER' THEN e.status='ACTIVE' AND e.revoked_at IS NULL AND e.starts_at<=statement_timestamp()
        AND e.expires_at>statement_timestamp() AND coalesce(prefs.reminders,true)
        AND NOT EXISTS (SELECT 1 FROM public.telegram_notifications later WHERE later.order_id=o.id
          AND later.kind='REMINDER' AND later.due_at>event.due_at AND later.due_at<=statement_timestamp())
      WHEN 'EXPIRED' THEN e.status IN ('ACTIVE','EXPIRED') AND e.revoked_at IS NULL AND e.expires_at<=statement_timestamp()
        AND e.expires_at>statement_timestamp()-interval '1 day'
    END
    FROM public.commerce_orders o JOIN public.telegram_checkouts t ON t.order_id=o.id
    LEFT JOIN public.telegram_customer_identities i ON i.telegram_user_id=t.buyer_id
    LEFT JOIN public.clients c ON c.id=i.customer_id
    LEFT JOIN public.commerce_fulfillments f ON f.order_id=o.id
    LEFT JOIN public.entitlements e ON e.id=f.entitlement_id AND e.client_id=i.customer_id
    LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=o.id
    LEFT JOIN public.telegram_notification_preferences prefs ON (prefs.bot_id,prefs.buyer_id)=(t.bot_id,t.buyer_id)
    LEFT JOIN LATERAL (SELECT generation,state FROM public.telegram_credential_deliveries
      WHERE order_id=o.id ORDER BY generation DESC LIMIT 1) d ON true
    WHERE o.id=event.order_id AND o.telegram_test AND (o.customer_id IS NULL OR o.customer_id=i.customer_id)
      AND (event.kind IN ('PAYMENT','RECONCILIATION','FULFILLMENT_ATTENTION') OR c.active)
  ),false)
$$;

CREATE FUNCTION public.telegram_claim_notification(bot bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE event public.telegram_notifications; checkout public.telegram_checkouts;
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN NULL; END IF;
  WITH stale AS (
    SELECT n.id FROM public.telegram_notifications n JOIN public.telegram_checkouts t USING(order_id)
    WHERE t.bot_id=bot AND n.state='SENDING' AND n.attempted_at<clock_timestamp()-interval '1 minute'
    ORDER BY n.attempted_at,n.id LIMIT 10 FOR UPDATE OF n SKIP LOCKED
  )
  UPDATE public.telegram_notifications n SET state='UNCERTAIN',reason='INTERRUPTED' FROM stale WHERE n.id=stale.id;
  FOR event IN
    SELECT n.* FROM public.telegram_notifications n JOIN public.telegram_checkouts t USING(order_id)
    WHERE t.bot_id=bot AND n.state='PENDING' AND n.next_attempt_at<=clock_timestamp()
    ORDER BY n.next_attempt_at,n.id LIMIT 10 FOR UPDATE OF n SKIP LOCKED
  LOOP
    IF NOT public.telegram_notification_useful(event) THEN
      UPDATE public.telegram_notifications SET state='SUPPRESSED',reason='OBSOLETE' WHERE id=event.id;
      CONTINUE;
    END IF;
    UPDATE public.telegram_notifications SET state='SENDING',attempts=attempts+1,attempted_at=clock_timestamp(),
      reason=NULL WHERE id=event.id RETURNING * INTO event;
    SELECT * INTO STRICT checkout FROM public.telegram_checkouts WHERE order_id=event.order_id;
    RETURN jsonb_build_object('id',event.id,'kind',event.kind,'attempt',event.attempts,'buyer',checkout.buyer_id::text,
      'reference',checkout.customer_reference);
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION public.telegram_finish_notification(bot bigint,event_id uuid,attempt integer,outcome text,
  message bigint,retry_seconds integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN; END IF;
  IF (outcome IN ('ACCEPTED','FAILED','UNCERTAIN','RATE_LIMITED')
    AND CASE WHEN outcome='ACCEPTED' THEN message>0 ELSE message IS NULL END) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid notification outcome' USING ERRCODE='22023'; END IF;
  UPDATE public.telegram_notifications n SET
    state=CASE WHEN outcome='RATE_LIMITED' THEN CASE WHEN n.attempts<3 AND retry_seconds<=3600 THEN 'PENDING' ELSE 'FAILED' END ELSE outcome END,
    next_attempt_at=CASE WHEN outcome='RATE_LIMITED' AND n.attempts<3 AND retry_seconds<=3600 THEN clock_timestamp()+
      make_interval(secs=>greatest(15*(1<<n.attempts),least(3600,retry_seconds))) ELSE n.next_attempt_at END,
    reason=CASE outcome WHEN 'FAILED' THEN 'BOT_REJECTED' WHEN 'UNCERTAIN' THEN 'SEND_UNCERTAIN'
      WHEN 'RATE_LIMITED' THEN 'RATE_LIMITED' END,
    message_id=message
  FROM public.telegram_checkouts t WHERE t.order_id=n.order_id AND t.bot_id=bot
    AND n.id=event_id AND n.state='SENDING' AND n.attempts=attempt;
END $$;

CREATE FUNCTION public.telegram_notification_read(page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('data',coalesce(jsonb_agg(q.info ORDER BY q.due_at DESC,q.id DESC),'[]'::jsonb),
    'limit',page_limit,'offset',page_offset)
  FROM (
    SELECT n.id,n.due_at,jsonb_build_object('id',n.id,'orderId',n.order_id,'reference',t.customer_reference,
      'subscriptionId',f.entitlement_id,'environment','test','kind',n.kind,'state',n.state,'attempts',n.attempts,
      'dueAt',n.due_at,'nextAttemptAt',CASE WHEN n.state='PENDING' THEN n.next_attempt_at END,'reason',n.reason) AS info
    FROM public.telegram_notifications n JOIN public.telegram_checkouts t USING(order_id)
    LEFT JOIN public.commerce_fulfillments f ON f.order_id=n.order_id
    ORDER BY n.due_at DESC,n.id DESC LIMIT least(100,greatest(0,page_limit)) OFFSET greatest(0,page_offset)
  ) q
$$;
CREATE FUNCTION public.telegram_fulfillment_retry_request(checkout uuid,expected_lease uuid,approved text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders;
  p public.commerce_payment_facts;
  t public.telegram_checkouts;
  w public.telegram_fulfillment_work;
  eligibility jsonb;
  checked timestamptz;
BEGIN
  IF NOT public.telegram_test_database() THEN RETURN '{"reason":"OUTSIDE_TEST_SCOPE"}'; END IF;
  PERFORM public.commerce_lock();
  SELECT * INTO w FROM public.telegram_fulfillment_work WHERE order_id=checkout AND lease_token=expected_lease
    AND next_attempt_at IS NULL AND reason IN ('DATABASE_RETRY_EXHAUSTED','CUSTOMER_DISABLED','SOURCE_DISABLED',
      'ALLOWANCE_DISPUTED','COMPATIBILITY_LOST');
  IF NOT FOUND THEN RETURN '{"reason":"RETRY_UNAVAILABLE"}'; END IF;
  SELECT * INTO t FROM public.telegram_checkouts WHERE order_id=checkout;
  SELECT * INTO o FROM public.commerce_orders WHERE id=checkout AND status='PAID_PENDING_FULFILLMENT'
    AND claim_state='QUARANTINED' AND exposure='POSSIBLE' AND telegram_test AND synthetic AND NOT internal_grant;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.commerce_fulfillments WHERE order_id=checkout)
    THEN RETURN '{"reason":"RETRY_UNAVAILABLE"}'; END IF;
  SELECT * INTO p FROM public.commerce_payment_facts WHERE order_id=checkout AND exception IS NULL
    AND verification_method='TELEGRAM_TEST' AND provider='telegram' AND merchant_realm='test-'||t.bot_id
    AND currency='XTR' AND succeeded_at<o.payment_deadline AND recorded_xid<>pg_current_xact_id();
  IF NOT FOUND OR public.telegram_payment_conflicted(checkout) OR t.precheckout_id IS NULL
    OR (o.customer_id,o.claim_generation,o.attempt_id,o.price_amount,o.currency)
      IS DISTINCT FROM (p.customer_id,p.claim_generation,p.attempt_id,p.amount,p.currency)
    OR NOT EXISTS (SELECT 1 FROM public.telegram_customer_identities i
      WHERE (i.telegram_user_id,i.customer_id)=(t.buyer_id,o.customer_id))
    OR NOT EXISTS (SELECT 1 FROM public.telegram_payment_observations m
      JOIN public.commerce_payment_events pe ON pe.payment_id=p.id AND pe.event_id=m.id::text
      WHERE m.order_id=checkout AND m.environment='test' AND m.bot_id=t.bot_id AND m.disposition='MATCHED'
        AND m.digest=p.evidence_digest AND pe.payload_digest=m.digest
        AND m.evidence->>'buyer'=t.buyer_id::text AND m.evidence->>'payload'='tns1_'||checkout
        AND m.evidence->>'eligible'='true' AND m.evidence->>'fraction'='0'
        AND m.evidence->>'currency'=p.currency AND m.evidence->>'amount'=p.amount::text
        AND to_timestamp((m.evidence->>'time')::bigint)=p.succeeded_at
        AND p.external_transaction_id=encode(sha256(convert_to(m.charge_id,'UTF8')),'hex'))
    THEN RETURN '{"reason":"PAYMENT_RECONCILIATION"}'; END IF;
  PERFORM public.commerce_lock_catalog(o.plan_version_id);
  PERFORM 1 FROM public.clients WHERE id=o.customer_id AND active FOR SHARE;
  IF NOT FOUND THEN RETURN '{"reason":"CUSTOMER_DISABLED"}'; END IF;
  PERFORM 1 FROM public.sources WHERE id=o.source_id AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RETURN '{"reason":"SOURCE_DISABLED"}'; END IF;
  PERFORM 1 FROM public.source_readiness WHERE source_id=o.source_id
    AND (current_profile_id,credential_revision_id)=(o.profile_id,o.credential_revision_id) FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.commerce_order_events a
    WHERE (a.order_id,a.claim_generation,a.event)=(o.id,o.claim_generation,'EXPOSURE_AUTHORIZED')
      AND p.succeeded_at>=date_trunc('second',a.occurred_at))
    THEN RETURN '{"reason":"INVALID_RESERVED_CLAIM"}'; END IF;
  checked:=clock_timestamp();
  IF checked>=p.succeeded_at+make_interval(secs=>o.duration_seconds)
    THEN RETURN '{"reason":"SUBSCRIPTION_INTERVAL_ELAPSED"}'; END IF;
  PERFORM public.commerce_check_endpoints(approved);
  eligibility:=public.commerce_compatibility_at(o.source_id,o.plan_version_id,approved,checked,
    0,p.succeeded_at,o.safety_margin_seconds);
  IF ((eligibility->>'capabilityCompatible')::boolean AND (eligibility->>'operationallyEligible')::boolean
    AND (eligibility->>'syntheticOnly')::boolean AND eligibility->'inventoryReasons'='["SYNTHETIC_ONLY"]'::jsonb
    AND (eligibility->>'profileId')::uuid=o.profile_id AND (eligibility->>'allowanceId')::uuid=o.allowance_id
    AND EXISTS (SELECT 1 FROM public.products WHERE id=o.product_id AND status='ACTIVE')
    AND public.subscription_models_available(o.plan_version_id,o.product_id)) IS DISTINCT FROM true
    THEN RETURN '{"reason":"COMPATIBILITY_LOST"}'; END IF;

  DELETE FROM public.commerce_fulfillment_retries WHERE payment_id=p.id AND next_retry_at IS NULL
    AND reason IN ('CUSTOMER_DISABLED','SOURCE_DISABLED','ALLOWANCE_DISPUTED','COMPATIBILITY_LOST');
  DELETE FROM public.telegram_fulfillment_work WHERE order_id=checkout;
  RETURN jsonb_build_object('scheduled',true,'previousReason',w.reason,'previousAttempts',w.attempts);
END $$;

CREATE FUNCTION public.telegram_admin_checkouts(page_limit integer,page_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('data',coalesce(jsonb_agg(entry.item || jsonb_build_object('retryToken',
    CASE WHEN public.telegram_test_database() AND entry.item->>'orderStatus'='PAID_PENDING_FULFILLMENT'
       AND entry.item->>'paymentState'='VERIFIED_PAID'
       AND c.active AND source.status='ACTIVE' AND payment.succeeded_at+make_interval(secs=>o.duration_seconds)>statement_timestamp()
       AND w.next_attempt_at IS NULL AND w.reason IN ('DATABASE_RETRY_EXHAUSTED','CUSTOMER_DISABLED','SOURCE_DISABLED',
         'ALLOWANCE_DISPUTED','COMPATIBILITY_LOST')
    THEN w.lease_token END) ORDER BY entry.ordinality),'[]'::jsonb),'limit',page_limit,'offset',page_offset)
  FROM jsonb_array_elements(public.telegram_commerce_read('checkouts',page_limit,page_offset)->'data')
    WITH ORDINALITY entry(item,ordinality)
  LEFT JOIN public.telegram_fulfillment_work w ON w.order_id=(entry.item->>'id')::uuid
  LEFT JOIN public.commerce_orders o ON o.id=w.order_id
  LEFT JOIN public.clients c ON c.id=o.customer_id
  LEFT JOIN public.sources source ON source.id=o.source_id
  LEFT JOIN public.commerce_payment_facts payment ON payment.order_id=o.id AND payment.exception IS NULL
$$;

REVOKE ALL ON TABLE public.telegram_notifications, public.telegram_notification_preferences, public.telegram_reminder_policy FROM PUBLIC;
REVOKE ALL ON FUNCTION public.telegram_checkout_labels(),
    public.telegram_owned_orders(bigint,bigint,text),
    public.telegram_recovery_status(bigint,uuid),
    public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text),
    public.telegram_customer_orders(bigint,bigint,text,text,integer),
    public.telegram_customer_packages(bigint,bigint,text,uuid,text,integer,text,text[]),
    public.telegram_reminder_preference(bigint,bigint,text,boolean),
    public.telegram_schedule_expiry(uuid),
    public.telegram_record_notification(),
    public.telegram_notification_useful(public.telegram_notifications),
    public.telegram_claim_notification(bigint),
    public.telegram_finish_notification(bigint,uuid,integer,text,bigint,integer),
    public.telegram_notification_read(integer,integer),
    public.telegram_fulfillment_retry_request(uuid,uuid,text[]),
    public.telegram_admin_checkouts(integer,integer) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text),
    public.telegram_customer_orders(bigint,bigint,text,text,integer),
    public.telegram_customer_packages(bigint,bigint,text,uuid,text,integer,text,text[]),
    public.telegram_reminder_preference(bigint,bigint,text,boolean),
    public.telegram_claim_notification(bigint),
    public.telegram_finish_notification(bigint,uuid,integer,text,bigint,integer),
    public.telegram_notification_read(integer,integer),
    public.telegram_fulfillment_retry_request(uuid,uuid,text[]),
    public.telegram_admin_checkouts(integer,integer) TO source_admin;
  END IF;
END $$;
