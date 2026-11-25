-- Apply as the trusted migration owner AFTER migration 005. Standalone and repeatable.
-- Changes only the named role, project objects and documented PUBLIC defaults.
BEGIN;
DO $$
DECLARE t record;
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member='gateway_runtime'::regrole)
    OR EXISTS(SELECT 1 FROM pg_class WHERE relowner='gateway_runtime'::regrole)
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner='gateway_runtime'::regrole)
    OR EXISTS(SELECT 1 FROM pg_database WHERE datdba='gateway_runtime'::regrole)
  THEN RAISE EXCEPTION 'Application role must have no elevated attributes, memberships or ownership'; END IF;
  -- Table REVOKE does not clear column ACLs. Reset both, including PUBLIC grants.
  FOR t IN SELECT c.relname,string_agg(quote_ident(a.attname),',' ORDER BY a.attnum) AS columns
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','api_requests','sources','source_assignments','schema_migrations','admin_users','admin_sessions','admin_audit_logs') AND a.attnum>0 AND NOT a.attisdropped
    GROUP BY c.relname LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM gateway_runtime,PUBLIC',t.relname);
    EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM gateway_runtime,PUBLIC',t.columns,t.relname);
  END LOOP;
  -- Database-wide PUBLIC CREATE/TEMP removal affects other logins inheriting it.
  -- Never compensate by silently granting privileges to unrelated roles.
  EXECUTE format('REVOKE CREATE,TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM gateway_runtime',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO gateway_runtime',current_database());
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM gateway_runtime;
GRANT USAGE ON SCHEMA public TO gateway_runtime;
DO $$
BEGIN
  -- Unexpected access in another schema is rejected, never silently modified.
  IF EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
      AND has_schema_privilege('gateway_runtime',oid,'CREATE'))
  THEN RAISE EXCEPTION 'Unexpected schema creation privileges'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) FROM gateway_runtime,PUBLIC;
REVOKE ALL ON FUNCTION public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint) FROM gateway_runtime,PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_admin_sessions_on_disable() FROM gateway_runtime,PUBLIC;
ALTER ROLE gateway_runtime SET search_path=public;

GRANT SELECT(id,active) ON public.clients TO gateway_runtime;
GRANT SELECT(id,client_id,key_hash,active,expires_at,revoked_at) ON public.api_keys TO gateway_runtime;
GRANT SELECT(version) ON public.schema_migrations TO gateway_runtime;
GRANT SELECT ON public.api_requests,public.sources,public.source_assignments TO gateway_runtime;
GRANT INSERT(id,client_id,api_key_id,endpoint,requested_model,status) ON public.api_requests TO gateway_runtime;
GRANT UPDATE(status,http_status,duration_ms,input_tokens,output_tokens,total_tokens,completed_at) ON public.api_requests TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) TO gateway_runtime;

-- Fail closed if another grantor or a surviving effective grant defeats cleanup.
DO $$
BEGIN
  IF EXISTS(WITH allowed(table_name,operation,columns) AS (VALUES
      ('clients','SELECT',ARRAY['id','active']::text[]),
      ('api_keys','SELECT',ARRAY['id','client_id','key_hash','active','expires_at','revoked_at']::text[]),
      ('schema_migrations','SELECT',ARRAY['version']::text[]),
      ('api_requests','SELECT',NULL::text[]),
      ('api_requests','INSERT',ARRAY['id','client_id','api_key_id','endpoint','requested_model','status']::text[]),
      ('api_requests','UPDATE',ARRAY['status','http_status','duration_ms','input_tokens','output_tokens','total_tokens','completed_at']::text[]),
      ('sources','SELECT',NULL::text[]),
      ('source_assignments','SELECT',NULL::text[]))
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    LEFT JOIN allowed g ON g.table_name=c.relname AND g.operation=p.operation
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','api_requests','sources','source_assignments','schema_migrations','admin_users','admin_sessions','admin_audit_logs') AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('gateway_runtime',c.oid,a.attnum,p.operation)
        IS DISTINCT FROM (g.table_name IS NOT NULL AND (g.columns IS NULL OR a.attname=ANY(g.columns)))
        OR has_column_privilege('gateway_runtime',c.oid,a.attnum,p.operation||' WITH GRANT OPTION')))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN (VALUES ('DELETE'),('TRUNCATE'),('TRIGGER')) p(operation)
      WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','api_requests','sources','source_assignments','schema_migrations','admin_users','admin_sessions','admin_audit_logs') AND has_table_privilege('gateway_runtime',c.oid,p.operation))
    OR NOT has_function_privilege('gateway_runtime','public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)','EXECUTE')
    OR has_function_privilege('gateway_runtime','public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)','EXECUTE')
    OR has_function_privilege('gateway_runtime','public.revoke_admin_sessions_on_disable()','EXECUTE')
    OR has_function_privilege('gateway_runtime','public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)','EXECUTE WITH GRANT OPTION')
  THEN RAISE EXCEPTION 'Unexpected application privileges remain; review grantors and ACLs'; END IF;
END $$;
COMMIT;
