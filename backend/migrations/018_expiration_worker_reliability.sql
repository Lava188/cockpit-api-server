-- Expiration retry state is operational metadata, scoped to an immutable claim.
CREATE TABLE public.commerce_expiration_retries (
  order_id uuid NOT NULL,
  claim_generation uuid NOT NULL,
  failure_count integer NOT NULL CHECK (failure_count BETWEEN 1 AND 1000000),
  first_failed_at timestamptz NOT NULL CHECK (isfinite(first_failed_at)),
  last_failed_at timestamptz NOT NULL CHECK (isfinite(last_failed_at) AND last_failed_at>=first_failed_at),
  next_retry_at timestamptz NOT NULL CHECK (isfinite(next_retry_at) AND next_retry_at>=last_failed_at),
  last_error_code text NOT NULL CHECK (last_error_code IN ('CONSTRAINT','DATA','LOCK_UNAVAILABLE','TRANSITION_REJECTED')),
  resolved_at timestamptz CHECK (isfinite(resolved_at) AND resolved_at>=last_failed_at),
  PRIMARY KEY(order_id,claim_generation),
  FOREIGN KEY(order_id,claim_generation) REFERENCES public.commerce_orders(id,claim_generation)
);
CREATE INDEX commerce_expiration_retry_due ON public.commerce_expiration_retries(next_retry_at,order_id,claim_generation)
  WHERE resolved_at IS NULL;

REVOKE ALL ON TABLE public.commerce_expiration_retries FROM PUBLIC;
DO $roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    REVOKE ALL ON TABLE public.commerce_expiration_retries FROM source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    REVOKE ALL ON TABLE public.commerce_expiration_retries FROM gateway_runtime;
  END IF;
END $roles$;

CREATE OR REPLACE FUNCTION public.commerce_expire_fixture(batch_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.commerce_orders%ROWTYPE;
  retry public.commerce_expiration_retries%ROWTYPE;
  cutoff timestamptz;
  checked timestamptz;
  failed_at timestamptz;
  failure_code text;
  failures integer := 0;
  metadata_failures integer := 0;
  processed integer := 0;
  counter integer;
  delay_seconds integer;
  backoff_deferred boolean;
BEGIN
  PERFORM public.commerce_lock();
  IF (batch_limit BETWEEN 1 AND 100) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid batch size' USING ERRCODE='22023'; END IF;
  cutoff := clock_timestamp();

  SELECT EXISTS (
    SELECT 1 FROM public.commerce_expiration_retries r
    JOIN public.commerce_orders pending ON (pending.id,pending.claim_generation)=(r.order_id,r.claim_generation)
    WHERE r.resolved_at IS NULL AND r.next_retry_at>cutoff
      AND pending.synthetic AND pending.status='PENDING_PAYMENT' AND pending.payment_deadline<=cutoff
  ) INTO backoff_deferred;

  -- Skip rows held outside the advisory protocol. Cap the number of candidates
  -- locked and attempted, and order by the next time each candidate is eligible.
  FOR o IN
    SELECT ready.* FROM public.commerce_orders ready
    LEFT JOIN public.commerce_expiration_retries r
      ON (ready.id,ready.claim_generation)=(r.order_id,r.claim_generation)
    WHERE ready.synthetic AND ready.status='PENDING_PAYMENT' AND ready.payment_deadline<=cutoff
      AND (r.order_id IS NULL OR (r.resolved_at IS NULL AND r.next_retry_at<=cutoff))
    ORDER BY coalesce(r.next_retry_at,ready.payment_deadline),ready.payment_deadline,ready.id
    LIMIT batch_limit FOR UPDATE OF ready SKIP LOCKED
  LOOP
    checked := clock_timestamp();
    EXIT WHEN checked>=cutoff+interval '5 seconds';
    IF NOT o.synthetic OR o.status<>'PENDING_PAYMENT' OR o.payment_deadline>checked THEN CONTINUE; END IF;
    SELECT * INTO retry FROM public.commerce_expiration_retries
      WHERE order_id=o.id AND claim_generation=o.claim_generation;
    IF FOUND AND (retry.resolved_at IS NOT NULL OR retry.next_retry_at>checked) THEN CONTINUE; END IF;

    failure_code := NULL;
    BEGIN
      PERFORM public.commerce_close_reservation(o,false,checked);
      UPDATE public.commerce_expiration_retries SET resolved_at=checked
        WHERE order_id=o.id AND claim_generation=o.claim_generation AND resolved_at IS NULL;
      processed := processed+1;
    EXCEPTION WHEN integrity_constraint_violation OR data_exception OR lock_not_available OR raise_exception THEN
      -- This savepoint rolls back the lifecycle update and event together.
      -- Cancellation, transaction failures, and unexpected schema errors propagate.
      failure_code := CASE left(SQLSTATE,2) WHEN '23' THEN 'CONSTRAINT' WHEN '22' THEN 'DATA'
        WHEN '55' THEN 'LOCK_UNAVAILABLE' ELSE 'TRANSITION_REJECTED' END;
    END;

    IF failure_code IS NOT NULL THEN
      failures := failures+1;
      failed_at := clock_timestamp();
      counter := least(coalesce(retry.failure_count,0)+1,1000000);
      delay_seconds := (ARRAY[30,60,120,240,300])[least(counter,5)];
      BEGIN
        INSERT INTO public.commerce_expiration_retries(order_id,claim_generation,failure_count,first_failed_at,
          last_failed_at,next_retry_at,last_error_code)
        VALUES(o.id,o.claim_generation,counter,failed_at,failed_at,failed_at+make_interval(secs=>delay_seconds),failure_code)
        ON CONFLICT (order_id,claim_generation) DO UPDATE SET failure_count=excluded.failure_count,
          last_failed_at=excluded.last_failed_at,next_retry_at=excluded.next_retry_at,last_error_code=excluded.last_error_code
        WHERE commerce_expiration_retries.resolved_at IS NULL;
      EXCEPTION WHEN integrity_constraint_violation OR data_exception OR lock_not_available OR raise_exception THEN
        -- Backoff was not persisted. Keep the Order blocking, and continue
        -- with the remaining candidates in this bounded batch.
        metadata_failures := metadata_failures+1;
      END;
    END IF;
  END LOOP;

  PERFORM set_config('commerce.expiration_cycle',jsonb_build_object('processed',processed,
    'orderFailures',failures,'metadataFailures',metadata_failures,'backoffDeferred',backoff_deferred)::text,true);
  RETURN processed;
END $$;
