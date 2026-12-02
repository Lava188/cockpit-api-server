-- Close legacy application mutation authority without rewriting historical rows.
-- Roles may not yet exist on a clean installation. Provisioning scripts repeat
-- these revocations and assert the full effective matrix after role creation.
DO $revoke$
DECLARE target text; relation_name text; columns text;
BEGIN
  FOREACH target IN ARRAY ARRAY['PUBLIC','gateway_runtime','source_admin'] LOOP
    IF target <> 'PUBLIC' AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=target) THEN
      CONTINUE;
    END IF;
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION public.subscription_grant_pending(uuid,uuid,text,text,uuid), public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]) FROM %s',
      CASE WHEN target='PUBLIC' THEN 'PUBLIC' ELSE pg_catalog.quote_ident(target) END);
    FOREACH relation_name IN ARRAY ARRAY['sources','source_assignments'] LOOP
      SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname),',' ORDER BY a.attnum) INTO columns
        FROM pg_catalog.pg_attribute a
        WHERE a.attrelid=pg_catalog.to_regclass('public.'||relation_name) AND a.attnum>0 AND NOT a.attisdropped;
      EXECUTE pg_catalog.format('REVOKE INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON TABLE public.%I FROM %s',relation_name,
        CASE WHEN target='PUBLIC' THEN 'PUBLIC' ELSE pg_catalog.quote_ident(target) END);
      EXECUTE pg_catalog.format('REVOKE INSERT (%s),UPDATE (%s),REFERENCES (%s) ON TABLE public.%I FROM %s',columns,columns,columns,relation_name,
        CASE WHEN target='PUBLIC' THEN 'PUBLIC' ELSE pg_catalog.quote_ident(target) END);
      IF pg_catalog.current_setting('server_version_num')::integer>=170000 THEN
        EXECUTE pg_catalog.format('REVOKE MAINTAIN ON TABLE public.%I FROM %s',relation_name,
          CASE WHEN target='PUBLIC' THEN 'PUBLIC' ELSE pg_catalog.quote_ident(target) END);
      END IF;
    END LOOP;
  END LOOP;
END $revoke$;

CREATE FUNCTION public.source_disable(source_identity uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $disable$
DECLARE source_status text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(725190133);
  SELECT s.status INTO source_status FROM public.sources s WHERE s.id=source_identity FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  -- Repeated containment is a successful no-op, preserving the first timestamp.
  IF source_status <> 'DISABLED' THEN
    UPDATE public.sources SET status='DISABLED',updated_at=pg_catalog.clock_timestamp() WHERE id=source_identity;
  END IF;
  RETURN source_identity;
END $disable$;
REVOKE ALL ON FUNCTION public.source_disable(uuid) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    REVOKE ALL ON FUNCTION public.source_disable(uuid) FROM gateway_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.source_disable(uuid) TO source_admin;
  END IF;
END $grant$;
