-- Apply as the trusted migration owner after migration 010. Standalone and repeatable.
BEGIN;

DO $$
DECLARE t record;
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='source_admin' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_class WHERE relowner='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_proc WHERE proowner='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner='source_admin'::regrole)
    OR EXISTS(SELECT 1 FROM pg_database WHERE datdba='source_admin'::regrole)
  THEN RAISE EXCEPTION 'Application role must have no elevated attributes, memberships or ownership'; END IF;

  -- Table REVOKE does not clear column ACLs. Reset both, including PUBLIC grants.
  FOR t IN SELECT c.relname,string_agg(quote_ident(a.attname),',' ORDER BY a.attnum) AS columns
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
      AND a.attnum>0 AND NOT a.attisdropped
    GROUP BY c.relname LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM source_admin,PUBLIC',t.relname);
    EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM source_admin,PUBLIC',t.columns,t.relname);
  END LOOP;

  -- Database-wide PUBLIC CREATE/TEMP removal affects other logins inheriting it.
  EXECUTE format('REVOKE CREATE,TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM source_admin',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO source_admin',current_database());
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM source_admin;
GRANT USAGE ON SCHEMA public TO source_admin;
ALTER ROLE source_admin SET search_path=public;

REVOKE ALL ON FUNCTION
  public.billing_complete_evidence(uuid,uuid),
  public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean),
  public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean),
  public.billing_guard_attribution(),
  public.billing_guard_exception(),
  public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[]),
  public.billing_claim(uuid,uuid),
  public.billing_observe(uuid,uuid,text,bigint,bigint,text),
  public.billing_finish(uuid,text,integer,integer,text),
  public.billing_recover(integer),
  public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint),
  public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid),
  public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint),
  public.revoke_admin_sessions_on_disable(),
  public.catalog_forbid_history_change(),
  public.catalog_guard_plan_version(),
  public.catalog_guard_plan_right(),
  public.catalog_guard_reservation(),
  public.catalog_number_ledger_entry(),
  public.catalog_eligible_sources(uuid,timestamptz,text[]),
  public.catalog_covered_models(uuid,timestamptz,text[]),
  public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]),
  public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[]),
  public.catalog_retire_version(uuid,uuid),
  public.catalog_audit(uuid,text,uuid,jsonb),
  public.catalog_activate(uuid,uuid,uuid,text[]),
  public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[]),
  public.catalog_revoke(uuid,uuid,text,uuid),
  public.catalog_adjust(uuid,uuid,text,bigint,text,uuid),
  public.catalog_reserve(uuid,text,uuid,uuid,bigint),
  public.catalog_finish_reservation(text,text,bigint)
FROM source_admin,PUBLIC;

GRANT SELECT(id,name,active,created_at,updated_at) ON public.clients TO source_admin;
GRANT INSERT ON public.clients TO source_admin;
GRANT UPDATE(name,active,updated_at) ON public.clients TO source_admin;
GRANT SELECT(id,client_id,label,active,expires_at,revoked_at,created_at,policy_type,preferred_entitlement_id,auto_switch) ON public.api_keys TO source_admin;
GRANT INSERT(id,client_id,key_hash,expires_at) ON public.api_keys TO source_admin;
GRANT UPDATE(label,active,revoked_at,policy_type,preferred_entitlement_id,auto_switch) ON public.api_keys TO source_admin;
GRANT SELECT(id,name,provider,base_url,source_type,assignment_mode,supported_models,status,expires_at,created_at,updated_at) ON public.sources TO source_admin;
GRANT INSERT ON public.sources TO source_admin;
GRANT UPDATE(status,updated_at) ON public.sources TO source_admin;
GRANT SELECT ON public.source_assignments TO source_admin;
GRANT INSERT ON public.source_assignments TO source_admin;
GRANT UPDATE(ended_at,ended_by) ON public.source_assignments TO source_admin;
GRANT SELECT ON public.api_requests TO source_admin;
GRANT SELECT(id,login,password_hash,display_name,role,active,created_at,updated_at,session_version) ON public.admin_users TO source_admin;
GRANT SELECT ON public.admin_sessions TO source_admin;
GRANT UPDATE(revoked_at) ON public.admin_sessions TO source_admin;
GRANT SELECT ON public.admin_audit_logs TO source_admin;
GRANT INSERT ON public.admin_audit_logs TO source_admin;
GRANT SELECT ON public.products TO source_admin;
GRANT INSERT(code,name,description,status) ON public.products TO source_admin;
GRANT UPDATE(name,description,status,updated_at) ON public.products TO source_admin;
GRANT SELECT ON public.product_models TO source_admin;
GRANT INSERT(product_id,public_model_id,protocol,status) ON public.product_models TO source_admin;
GRANT UPDATE(status,updated_at) ON public.product_models TO source_admin;
GRANT SELECT ON public.source_model_mappings TO source_admin;
GRANT SELECT ON public.plans TO source_admin;
GRANT INSERT(product_id,code,name) ON public.plans TO source_admin;
GRANT UPDATE(name,status,updated_at) ON public.plans TO source_admin;
GRANT SELECT ON public.plan_versions TO source_admin;
GRANT SELECT ON public.model_tariffs TO source_admin;
GRANT INSERT(product_model_id,version,input_rate_units,output_rate_units) ON public.model_tariffs TO source_admin;
GRANT SELECT ON public.plan_version_models TO source_admin;
GRANT SELECT ON public.entitlements TO source_admin;
GRANT SELECT ON public.credit_ledger TO source_admin;
GRANT SELECT ON public.catalog_source_coverage TO source_admin;
GRANT EXECUTE ON FUNCTION public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_eligible_sources(uuid,timestamptz,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_covered_models(uuid,timestamptz,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_retire_version(uuid,uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_activate(uuid,uuid,uuid,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_revoke(uuid,uuid,text,uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_adjust(uuid,uuid,text,bigint,text,uuid) TO source_admin;

GRANT SELECT ON public.request_billing TO source_admin;
GRANT SELECT ON public.billing_evidence TO source_admin;
GRANT SELECT ON public.billing_resolutions TO source_admin;
GRANT EXECUTE ON FUNCTION public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint) TO source_admin;

GRANT EXECUTE ON FUNCTION public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean) TO source_admin;

-- Assert effective privileges, including grants that another grantor could leave behind.
DO $$
BEGIN
  IF has_database_privilege('source_admin',current_database(),'CREATE,TEMP')
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
      AND has_schema_privilege('source_admin',oid,'CREATE'))
  THEN RAISE EXCEPTION 'Unexpected schema creation or database privileges'; END IF;

  IF EXISTS(WITH allowed(relation,operation,columns) AS (VALUES
      ('clients','SELECT',ARRAY['id','name','active','created_at','updated_at']::text[]),
      ('clients','INSERT',NULL::text[]),
      ('clients','UPDATE',ARRAY['name','active','updated_at']::text[]),
      ('api_keys','SELECT',ARRAY['id','client_id','label','active','expires_at','revoked_at','created_at','policy_type','preferred_entitlement_id','auto_switch']::text[]),
      ('api_keys','INSERT',ARRAY['id','client_id','key_hash','expires_at']::text[]),
      ('api_keys','UPDATE',ARRAY['label','active','revoked_at','policy_type','preferred_entitlement_id','auto_switch']::text[]),
      ('sources','SELECT',ARRAY['id','name','provider','base_url','source_type','assignment_mode','supported_models','status','expires_at','created_at','updated_at']::text[]),
      ('sources','INSERT',NULL::text[]),
      ('sources','UPDATE',ARRAY['status','updated_at']::text[]),
      ('source_assignments','SELECT',NULL::text[]),
      ('source_assignments','INSERT',NULL::text[]),
      ('source_assignments','UPDATE',ARRAY['ended_at','ended_by']::text[]),
      ('api_requests','SELECT',NULL::text[]),
      ('request_billing','SELECT',NULL::text[]),
      ('billing_evidence','SELECT',NULL::text[]),
      ('billing_resolutions','SELECT',NULL::text[]),

      ('admin_users','SELECT',ARRAY['id','login','password_hash','display_name','role','active','created_at','updated_at','session_version']::text[]),
      ('admin_sessions','SELECT',NULL::text[]),
      ('admin_sessions','UPDATE',ARRAY['revoked_at']::text[]),
      ('admin_audit_logs','SELECT',NULL::text[]),
      ('admin_audit_logs','INSERT',NULL::text[]),
      ('products','SELECT',NULL::text[]),
      ('products','INSERT',ARRAY['code','name','description','status']::text[]),
      ('products','UPDATE',ARRAY['name','description','status','updated_at']::text[]),
      ('product_models','SELECT',NULL::text[]),
      ('product_models','INSERT',ARRAY['product_id','public_model_id','protocol','status']::text[]),
      ('product_models','UPDATE',ARRAY['status','updated_at']::text[]),
      ('source_model_mappings','SELECT',NULL::text[]),
      ('plans','SELECT',NULL::text[]),
      ('plans','INSERT',ARRAY['product_id','code','name']::text[]),
      ('plans','UPDATE',ARRAY['name','status','updated_at']::text[]),
      ('plan_versions','SELECT',NULL::text[]),
      ('model_tariffs','SELECT',NULL::text[]),
      ('model_tariffs','INSERT',ARRAY['product_model_id','version','input_rate_units','output_rate_units']::text[]),
      ('plan_version_models','SELECT',NULL::text[]),
      ('entitlements','SELECT',NULL::text[]),
      ('credit_ledger','SELECT',NULL::text[]),
      ('catalog_source_coverage','SELECT',NULL::text[]))
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    LEFT JOIN allowed g ON g.relation=c.relname AND g.operation=p.operation
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
      AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('source_admin',c.oid,a.attnum,p.operation)
        IS DISTINCT FROM (g.relation IS NOT NULL AND (g.columns IS NULL OR a.attname=ANY(g.columns)))
        OR has_column_privilege('source_admin',c.oid,a.attnum,p.operation||' WITH GRANT OPTION')
        OR EXISTS (SELECT 1 FROM aclexplode(a.attacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
        AND (has_table_privilege('source_admin',c.oid,'DELETE,TRUNCATE,TRIGGER')
          OR CASE WHEN current_setting('server_version_num')::integer>=170000
            THEN has_table_privilege('source_admin',c.oid,'MAINTAIN') ELSE false END
          OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND CASE WHEN c.relkind='S' THEN has_sequence_privilege('source_admin',c.oid,'SELECT,USAGE,UPDATE') ELSE false END)
    OR EXISTS(WITH expected(signature,allowed,definer) AS (VALUES
      ('public.billing_complete_evidence(uuid,uuid)',false,true),
      ('public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean)',false,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean)',true,true),

      ('public.billing_guard_attribution()',false,false),
      ('public.billing_guard_exception()',false,false),
      ('public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[])',false,true),
      ('public.billing_claim(uuid,uuid)',false,true),
      ('public.billing_observe(uuid,uuid,text,bigint,bigint,text)',false,true),
      ('public.billing_finish(uuid,text,integer,integer,text)',false,true),
      ('public.billing_recover(integer)',false,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint)',true,true),

      ('public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)',false,true),
      ('public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)',true,true),
      ('public.revoke_admin_sessions_on_disable()',false,true),
      ('public.catalog_forbid_history_change()',false,false),
      ('public.catalog_guard_plan_version()',false,false),
      ('public.catalog_guard_plan_right()',false,false),
      ('public.catalog_guard_reservation()',false,false),
      ('public.catalog_number_ledger_entry()',false,false),
      ('public.catalog_eligible_sources(uuid,timestamptz,text[])',true,false),
      ('public.catalog_covered_models(uuid,timestamptz,text[])',true,false),
      ('public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[])',true,true),
      ('public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[])',true,true),
      ('public.catalog_retire_version(uuid,uuid)',true,true),
      ('public.catalog_audit(uuid,text,uuid,jsonb)',false,false),
      ('public.catalog_activate(uuid,uuid,uuid,text[])',true,true),
      ('public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[])',true,true),
      ('public.catalog_revoke(uuid,uuid,text,uuid)',true,true),
      ('public.catalog_adjust(uuid,uuid,text,bigint,text,uuid)',true,true),
      ('public.catalog_reserve(uuid,text,uuid,uuid,bigint)',false,true),
      ('public.catalog_finish_reservation(text,text,bigint)',false,true))
      SELECT 1 FROM expected e JOIN pg_proc p ON p.oid=e.signature::regprocedure
      WHERE has_function_privilege('source_admin',p.oid,'EXECUTE')<>e.allowed
        OR has_function_privilege('source_admin',p.oid,'EXECUTE WITH GRANT OPTION')
        OR EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) WHERE grantee=0)
        OR p.prosecdef<>e.definer
        OR p.proowner<>(SELECT relowner FROM pg_class WHERE oid='public.schema_migrations'::regclass)
        OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) s WHERE replace(s,' ','')='search_path=pg_catalog,pg_temp'))
  THEN RAISE EXCEPTION 'Unexpected application privileges remain; review grantors and ACLs'; END IF;
END $$;
COMMIT;
