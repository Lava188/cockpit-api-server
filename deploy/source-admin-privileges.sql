-- Apply with the migration owner after creating a separate source_admin login.
-- This login must have no ownership, elevated attributes, or role memberships.
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='source_admin' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_class WHERE relowner='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_database WHERE datdba='source_admin'::regrole)
  THEN RAISE EXCEPTION 'Administrative role must be restricted'; END IF;
END $$;
REVOKE ALL ON SCHEMA public FROM source_admin;
GRANT USAGE ON SCHEMA public TO source_admin;
REVOKE ALL ON clients,api_keys,api_requests,sources,source_assignments,schema_migrations FROM source_admin;
GRANT SELECT(id,active) ON clients TO source_admin;
GRANT SELECT ON sources,source_assignments TO source_admin;
GRANT INSERT ON sources,source_assignments TO source_admin;
GRANT UPDATE(status,updated_at) ON sources TO source_admin;
GRANT UPDATE(ended_at,ended_by) ON source_assignments TO source_admin;
ALTER ROLE source_admin SET search_path=public;
