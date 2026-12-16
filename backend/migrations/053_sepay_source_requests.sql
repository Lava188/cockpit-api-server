CREATE TABLE public.sepay_source_requests (
  reference text PRIMARY KEY,
  channel text NOT NULL,
  owner text NOT NULL,
  bot_id bigint,
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions(id),
  plan_name text NOT NULL,
  amount_vnd bigint NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  order_reference text REFERENCES public.sepay_orders(reference),
  CHECK (expires_at > created_at)
);

CREATE INDEX sepay_source_requests_queue_idx ON public.sepay_source_requests (created_at, reference)
  WHERE order_reference IS NULL;
CREATE INDEX sepay_source_requests_buyer_idx ON public.sepay_source_requests (bot_id, owner, created_at DESC)
  WHERE channel='telegram' AND order_reference IS NULL;

CREATE FUNCTION public.sepay_source_request(action text, request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  waiting public.sepay_source_requests;
  result jsonb;
  channel_key text:=request->>'channel';
  owner_key text:=request->>'owner';
  reference_key text:=request->>'reference';
  bot bigint:=(request->>'botId')::bigint;
  version_key uuid:=(request->>'planVersionId')::uuid;
  amount bigint:=(request->>'amountVnd')::bigint;
  checked timestamptz;
  may_open boolean:=coalesce((request->>'mayOpen')::boolean,false);
  page_offset integer:=coalesce((request->>'sourceOffset')::integer,0);
BEGIN
  IF action='queue' THEN
    IF NOT EXISTS (SELECT 1 FROM public.admin_users WHERE id=(request->>'actorId')::uuid AND active AND role='ADMIN') THEN
      RAISE EXCEPTION 'SePay operator unavailable' USING ERRCODE='42501';
    END IF;
    checked:=statement_timestamp();
    RETURN jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object('reference',q.reference,'planName',q.plan_name,
        'planVersionId',q.plan_version_id,'amountVnd',q.amount_vnd::text,'channel',q.channel,'createdAt',q.created_at,
        'expiresAt',q.expires_at) ORDER BY q.created_at,q.reference),'[]') FROM (
          SELECT * FROM public.sepay_source_requests WHERE order_reference IS NULL AND expires_at>checked
          ORDER BY created_at,reference LIMIT 50 OFFSET page_offset
        ) q),
      'total', (SELECT count(*) FROM public.sepay_source_requests WHERE order_reference IS NULL AND expires_at>checked)
    );
  END IF;

  IF NOT coalesce(
    (channel_key='web' AND bot IS NULL AND owner_key ~ '^[a-f0-9]{64}$')
    OR (channel_key='telegram' AND bot>0 AND owner_key ~ '^[1-9][0-9]{0,15}$'
      AND coalesce(request->>'chatId',owner_key)=owner_key),false) THEN
    RAISE EXCEPTION 'Invalid SePay buyer identity' USING ERRCODE='22023';
  END IF;

  IF action='history' THEN
    result:=public.sepay_checkout(action,request);
    RETURN (SELECT coalesce(jsonb_agg(r.item ORDER BY r.created_at DESC,r.item->>'reference'),'[]') FROM (
      SELECT item,(item->>'createdAt')::timestamptz AS created_at FROM jsonb_array_elements(result) item
      UNION ALL
      SELECT jsonb_build_object('reference',w.reference,'planName',w.plan_name,
        'status',CASE WHEN w.expires_at<=statement_timestamp() THEN 'source_request_expired' ELSE 'awaiting_source' END),
        w.created_at
      FROM public.sepay_source_requests w WHERE channel_key='telegram' AND w.channel='telegram'
        AND w.bot_id=bot AND w.owner=owner_key AND w.order_reference IS NULL
      ORDER BY created_at DESC LIMIT 12
    ) r);
  END IF;

  IF action NOT IN ('create','lookup') OR (reference_key ~ '^SE[A-F0-9]{20}$') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid SePay source request' USING ERRCODE='22023';
  END IF;

  PERFORM public.commerce_lock();
  checked:=clock_timestamp();
  SELECT * INTO waiting FROM public.sepay_source_requests WHERE reference=reference_key;
  IF FOUND AND (waiting.channel,waiting.owner,waiting.bot_id) IS DISTINCT FROM (channel_key,owner_key,bot) THEN
    RETURN CASE WHEN action='lookup' THEN '{"status":"not_found"}'::jsonb ELSE '{"status":"conflict"}'::jsonb END;
  END IF;
  IF waiting.order_reference IS NOT NULL THEN
    RETURN public.sepay_checkout('lookup',request||jsonb_build_object('reference',waiting.order_reference));
  END IF;

  IF waiting.reference IS NULL THEN
    IF action='lookup' THEN RETURN public.sepay_checkout('lookup',request); END IF;
    IF channel_key='telegram' THEN
      SELECT * INTO waiting FROM public.sepay_source_requests w
      WHERE w.channel='telegram' AND w.owner=owner_key AND w.bot_id=bot AND w.plan_version_id=version_key
        AND w.amount_vnd=amount AND w.order_reference IS NULL AND expires_at>checked
      ORDER BY created_at DESC LIMIT 1;
    END IF;
  END IF;

  IF waiting.reference IS NULL THEN
    result:=public.sepay_checkout('create',request);
    IF result->>'reason' IS DISTINCT FROM 'NO_STOCK' OR NOT may_open THEN RETURN result; END IF;
    INSERT INTO public.sepay_source_requests(reference,channel,owner,bot_id,plan_version_id,plan_name,amount_vnd,created_at,expires_at)
    SELECT reference_key,channel_key,owner_key,bot,version_key,p.name,amount,checked,checked+interval '24 hours'
    FROM public.plan_versions v JOIN public.plans p ON p.id=v.plan_id WHERE v.id=version_key
    RETURNING * INTO waiting;
  ELSIF waiting.expires_at>checked AND may_open
    AND (waiting.plan_version_id,waiting.amount_vnd)=(version_key,amount) THEN
    result:=public.sepay_checkout('create',request||jsonb_build_object('reference',waiting.reference));
    IF result->>'status'='pending' THEN
      UPDATE public.sepay_source_requests SET order_reference=result->>'reference' WHERE reference=waiting.reference;
      RETURN result;
    END IF;
  END IF;

  RETURN jsonb_build_object('reference',waiting.reference,'channel',waiting.channel,
    'status',CASE WHEN waiting.expires_at<=checked THEN 'source_request_expired' ELSE 'awaiting_source' END,
    'planName',waiting.plan_name,'amountVnd',waiting.amount_vnd::text,'expiresAt',waiting.expires_at);
END $$;

REVOKE ALL ON TABLE public.sepay_source_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sepay_source_request(text,jsonb) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.sepay_source_request(text,jsonb) TO source_admin;
  END IF;
END $$;
