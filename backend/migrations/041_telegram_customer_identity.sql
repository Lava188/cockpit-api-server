CREATE TABLE public.telegram_customer_identities (
  telegram_user_id bigint PRIMARY KEY CHECK (telegram_user_id > 0),
  customer_id uuid NOT NULL UNIQUE REFERENCES public.clients(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON public.telegram_customer_identities FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT SELECT (telegram_user_id,customer_id), INSERT (telegram_user_id,customer_id)
      ON public.telegram_customer_identities TO source_admin;
  END IF;
END $$;
