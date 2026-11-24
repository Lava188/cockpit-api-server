-- Run as database/schema owner on the intended database after migrations.
-- gateway_runtime must be a separately created SQL login, never a Neon console admin.
-- Does not change table ownership or delete data. No sequence grants: IDs are UUIDs.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member='gateway_runtime'::regrole)
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime'
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    OR EXISTS (SELECT 1 FROM pg_class WHERE relowner='gateway_runtime'::regrole)
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner='gateway_runtime'::regrole)
    OR EXISTS (SELECT 1 FROM pg_database WHERE datdba='gateway_runtime'::regrole)
  THEN RAISE EXCEPTION 'Runtime role must have no elevated attributes, memberships or object ownership'; END IF;
END $$;

-- A role cannot opt out of privileges inherited from PUBLIC. Keep TEMP for
-- pre-existing login roles before removing the database-wide PUBLIC grant.
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_database d,
    LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
    WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='TEMPORARY') THEN
    FOR r IN SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname <> 'gateway_runtime' LOOP
      EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO %I',current_database(),r.rolname);
    END LOOP;
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
  END IF;
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM gateway_runtime',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO gateway_runtime',current_database());
END $$;

REVOKE ALL ON SCHEMA public FROM gateway_runtime;
GRANT USAGE ON SCHEMA public TO gateway_runtime;
REVOKE ALL ON public.clients, public.api_keys, public.api_requests, public.schema_migrations FROM gateway_runtime;
GRANT SELECT (id,active) ON public.clients TO gateway_runtime;
GRANT SELECT (id,client_id,key_hash,active,expires_at,revoked_at) ON public.api_keys TO gateway_runtime;
GRANT SELECT (version) ON public.schema_migrations TO gateway_runtime;
GRANT SELECT ON public.api_requests TO gateway_runtime;
GRANT INSERT (id,client_id,api_key_id,endpoint,requested_model,status) ON public.api_requests TO gateway_runtime;
GRANT UPDATE (status,http_status,duration_ms,input_tokens,output_tokens,total_tokens,completed_at) ON public.api_requests TO gateway_runtime;
ALTER ROLE gateway_runtime SET search_path = public;
-- Future migrations must explicitly add only newly required grants. Do not use
-- GRANT ALL, blanket default privileges, role memberships, or ownership transfers.

REVOKE ALL ON public.sources, public.source_assignments FROM gateway_runtime;
GRANT SELECT ON public.sources, public.source_assignments TO gateway_runtime;

GRANT EXECUTE ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) TO gateway_runtime;
