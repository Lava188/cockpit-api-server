-- Apply as the trusted migration owner AFTER migration 005. Standalone and repeatable.
-- Changes only the named role, project objects and documented PUBLIC defaults.
BEGIN;
DO $$
DECLARE t record;
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='source_admin' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_class WHERE relowner='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_database WHERE datdba='source_admin'::regrole)
  THEN RAISE EXCEPTION 'Application role must have no elevated attributes, memberships or ownership'; END IF;
  -- Table REVOKE does not clear column ACLs. Reset both, including PUBLIC grants.
  FOR t IN SELECT c.relname,string_agg(quote_ident(a.attname),',' ORDER BY a.attnum) AS columns
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','api_requests','sources','source_assignments','schema_migrations','admin_users','admin_sessions','admin_audit_logs') AND a.attnum>0 AND NOT a.attisdropped
    GROUP BY c.relname LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM source_admin,PUBLIC',t.relname);
    EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM source_admin,PUBLIC',t.columns,t.relname);
  END LOOP;
  -- Database-wide PUBLIC CREATE/TEMP removal affects other logins inheriting it.
  -- Never compensate by silently granting privileges to unrelated roles.
  EXECUTE format('REVOKE CREATE,TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM source_admin',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO source_admin',current_database());
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM source_admin;
GRANT USAGE ON SCHEMA public TO source_admin;
DO $$
BEGIN
  -- Unexpected access in another schema is rejected, never silently modified.
  IF EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
      AND has_schema_privilege('source_admin',oid,'CREATE'))
  THEN RAISE EXCEPTION 'Unexpected schema creation privileges'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) FROM source_admin,PUBLIC;
REVOKE ALL ON FUNCTION public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint) FROM source_admin,PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_admin_sessions_on_disable() FROM source_admin,PUBLIC;
ALTER ROLE source_admin SET search_path=public;

-- Metadata SELECT only: no Source ciphertext/nonce/tag/fingerprint/key version or customer key hash.
GRANT SELECT(id,name,provider,base_url,source_type,assignment_mode,supported_models,status,expires_at,created_at,updated_at) ON public.sources TO source_admin;
GRANT SELECT ON public.source_assignments TO source_admin;
GRANT INSERT ON public.sources,public.source_assignments TO source_admin;
GRANT UPDATE(status,updated_at) ON public.sources TO source_admin;
GRANT UPDATE(ended_at,ended_by) ON public.source_assignments TO source_admin;
GRANT SELECT(id,name,active,created_at,updated_at) ON public.clients TO source_admin;
GRANT SELECT(id,client_id,label,active,expires_at,revoked_at,created_at) ON public.api_keys TO source_admin;
GRANT INSERT ON public.clients,public.api_keys TO source_admin;
GRANT UPDATE(name,active,updated_at) ON public.clients TO source_admin;
GRANT UPDATE(label,active,revoked_at) ON public.api_keys TO source_admin;
GRANT SELECT ON public.api_requests TO source_admin;
-- Password hash is needed to verify login, session version rejects pre-disable verification.
GRANT SELECT(id,login,password_hash,display_name,role,active,created_at,updated_at,session_version) ON public.admin_users TO source_admin;
GRANT SELECT ON public.admin_sessions TO source_admin;
GRANT UPDATE(revoked_at) ON public.admin_sessions TO source_admin;
-- No direct session INSERT: issuance must synchronize with Admin disable via this function.
GRANT EXECUTE ON FUNCTION public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint) TO source_admin;
GRANT SELECT,INSERT ON public.admin_audit_logs TO source_admin;

-- Fail closed if another grantor or a surviving effective grant defeats cleanup.
DO $$
BEGIN
  IF EXISTS(WITH allowed(table_name,operation,columns) AS (VALUES
      ('clients','SELECT',ARRAY['id','name','active','created_at','updated_at']::text[]),
      ('clients','INSERT',NULL::text[]),
      ('clients','UPDATE',ARRAY['name','active','updated_at']::text[]),
      ('api_keys','SELECT',ARRAY['id','client_id','label','active','expires_at','revoked_at','created_at']::text[]),
      ('api_keys','INSERT',NULL::text[]),
      ('api_keys','UPDATE',ARRAY['label','active','revoked_at']::text[]),
      ('sources','SELECT',ARRAY['id','name','provider','base_url','source_type','assignment_mode','supported_models','status','expires_at','created_at','updated_at']::text[]),
      ('sources','INSERT',NULL::text[]),
      ('sources','UPDATE',ARRAY['status','updated_at']::text[]),
      ('source_assignments','SELECT',NULL::text[]),
      ('source_assignments','INSERT',NULL::text[]),
      ('source_assignments','UPDATE',ARRAY['ended_at','ended_by']::text[]),
      ('api_requests','SELECT',NULL::text[]),
      ('admin_users','SELECT',ARRAY['id','login','password_hash','display_name','role','active','created_at','updated_at','session_version']::text[]),
      ('admin_sessions','SELECT',NULL::text[]),
      ('admin_sessions','UPDATE',ARRAY['revoked_at']::text[]),
      ('admin_audit_logs','SELECT',NULL::text[]),
      ('admin_audit_logs','INSERT',NULL::text[]))
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    LEFT JOIN allowed g ON g.table_name=c.relname AND g.operation=p.operation
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','api_requests','sources','source_assignments','schema_migrations','admin_users','admin_sessions','admin_audit_logs') AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('source_admin',c.oid,a.attnum,p.operation)
        IS DISTINCT FROM (g.table_name IS NOT NULL AND (g.columns IS NULL OR a.attname=ANY(g.columns)))
        OR has_column_privilege('source_admin',c.oid,a.attnum,p.operation||' WITH GRANT OPTION')))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN (VALUES ('DELETE'),('TRUNCATE'),('TRIGGER')) p(operation)
      WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','api_requests','sources','source_assignments','schema_migrations','admin_users','admin_sessions','admin_audit_logs') AND has_table_privilege('source_admin',c.oid,p.operation))
    OR NOT has_function_privilege('source_admin','public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)','EXECUTE')
    OR has_function_privilege('source_admin','public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)','EXECUTE')
    OR has_function_privilege('source_admin','public.revoke_admin_sessions_on_disable()','EXECUTE')
    OR has_function_privilege('source_admin','public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)','EXECUTE WITH GRANT OPTION')
  THEN RAISE EXCEPTION 'Unexpected application privileges remain; review grantors and ACLs'; END IF;
END $$;
COMMIT;
