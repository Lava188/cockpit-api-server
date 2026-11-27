-- Accepted Task A checkpoint role scripts, for owner-only populated upgrade tests.
-- Apply as the database owner after migration 013, with old applications and workers stopped.
BEGIN;

DO $migration$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='011_subscription_catalog.sql')
    THEN RAISE EXCEPTION 'Subscription Catalog migration 011 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='012_subscription_commercial_eligibility.sql')
    THEN RAISE EXCEPTION 'Subscription commercial eligibility migration 012 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='013_subscription_gateway_foundation.sql')
    THEN RAISE EXCEPTION 'Subscription Gateway foundation migration 013 required'; END IF;
END $migration$;

DO $$
DECLARE t record;
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member='gateway_runtime'::regrole)
    OR EXISTS(SELECT 1 FROM pg_class WHERE relowner='gateway_runtime'::regrole)
    OR EXISTS(SELECT 1 FROM pg_proc WHERE proowner='gateway_runtime'::regrole)
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner='gateway_runtime'::regrole)
    OR EXISTS(SELECT 1 FROM pg_database WHERE datdba='gateway_runtime'::regrole)
  THEN RAISE EXCEPTION 'Application role must have no elevated attributes, memberships or ownership'; END IF;

  -- Table REVOKE does not clear column ACLs. Reset both, including PUBLIC grants.
  FOR t IN SELECT c.relname,string_agg(quote_ident(a.attname),',' ORDER BY a.attnum) AS columns
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
      AND a.attnum>0 AND NOT a.attisdropped
    GROUP BY c.relname LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM gateway_runtime,PUBLIC',t.relname);
    EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM gateway_runtime,PUBLIC',t.columns,t.relname);
  END LOOP;

  -- Database-wide PUBLIC CREATE/TEMP removal affects other logins inheriting it.
  EXECUTE format('REVOKE CREATE,TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM gateway_runtime',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO gateway_runtime',current_database());
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM gateway_runtime;
GRANT USAGE ON SCHEMA public TO gateway_runtime;
ALTER ROLE gateway_runtime SET search_path=public;

REVOKE ALL ON FUNCTION
  public.subscription_candidates(uuid,uuid,text),
  public.subscription_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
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
  public.catalog_finish_reservation(text,text,bigint),
  public.subscription_valid_requirements(jsonb),
  public.subscription_guard_identity(),
  public.subscription_guard_financial_insert(),
  public.subscription_require_category(uuid),
  public.subscription_guard_product_category(),
  public.subscription_create_product(uuid,text,text,text,text),
  public.subscription_require_tier(uuid,uuid),
  public.subscription_create_tier(uuid,text,text,text,jsonb),
  public.subscription_create_plan(uuid,uuid,text,text,integer),
  public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[]),
  public.subscription_grant_pending(uuid,uuid,text,text,uuid),
  public.subscription_models_available(uuid,uuid)
FROM gateway_runtime,PUBLIC;

GRANT EXECUTE ON FUNCTION public.subscription_candidates(uuid,uuid,text) TO gateway_runtime;

GRANT SELECT(id,active) ON public.clients TO gateway_runtime;
GRANT SELECT(id,client_id,key_hash,active,expires_at,revoked_at) ON public.api_keys TO gateway_runtime;
GRANT SELECT(id,client_id,api_key_id,endpoint,requested_model,status,http_status,input_tokens,output_tokens,total_tokens,duration_ms,created_at,completed_at,billing_status) ON public.api_requests TO gateway_runtime;
GRANT SELECT(version) ON public.schema_migrations TO gateway_runtime;

GRANT SELECT(request_id,charged_units) ON public.request_billing TO gateway_runtime;

-- Assert effective privileges, including grants that another grantor could leave behind.
DO $$
BEGIN
  IF has_database_privilege('gateway_runtime',current_database(),'CREATE,TEMP')
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
      AND has_schema_privilege('gateway_runtime',oid,'CREATE'))
  THEN RAISE EXCEPTION 'Unexpected schema creation or database privileges'; END IF;

  IF EXISTS(WITH allowed(relation,operation,columns) AS (VALUES
      ('clients','SELECT',ARRAY['id','active']::text[]),
      ('api_keys','SELECT',ARRAY['id','client_id','key_hash','active','expires_at','revoked_at']::text[]),

      ('api_requests','SELECT',ARRAY['id','client_id','api_key_id','endpoint','requested_model','status','http_status','input_tokens','output_tokens','total_tokens','duration_ms','created_at','completed_at','billing_status']::text[]),
      ('request_billing','SELECT',ARRAY['request_id','charged_units']::text[]),

      ('schema_migrations','SELECT',ARRAY['version']::text[]))
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    LEFT JOIN allowed g ON g.relation=c.relname AND g.operation=p.operation
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
      AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('gateway_runtime',c.oid,a.attnum,p.operation)
        IS DISTINCT FROM (g.relation IS NOT NULL AND (g.columns IS NULL OR a.attname=ANY(g.columns)))
        OR has_column_privilege('gateway_runtime',c.oid,a.attnum,p.operation||' WITH GRANT OPTION')
        OR EXISTS (SELECT 1 FROM aclexplode(a.attacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
        AND (has_table_privilege('gateway_runtime',c.oid,'DELETE,TRUNCATE,TRIGGER')
          OR CASE WHEN current_setting('server_version_num')::integer>=170000
            THEN has_table_privilege('gateway_runtime',c.oid,'MAINTAIN') ELSE false END
          OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND CASE WHEN c.relkind='S' THEN has_sequence_privilege('gateway_runtime',c.oid,'SELECT,USAGE,UPDATE') ELSE false END)
    OR EXISTS(WITH expected(signature,allowed,definer) AS (VALUES
      ('public.subscription_candidates(uuid,uuid,text)',true,true),
      ('public.subscription_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz)',false,false),
      ('public.billing_complete_evidence(uuid,uuid)',false,true),
      ('public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean)',false,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean)',false,true),

      ('public.billing_guard_attribution()',false,false),
      ('public.billing_guard_exception()',false,false),
      ('public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[])',false,true),
      ('public.billing_claim(uuid,uuid)',false,true),
      ('public.billing_observe(uuid,uuid,text,bigint,bigint,text)',false,true),
      ('public.billing_finish(uuid,text,integer,integer,text)',false,true),
      ('public.billing_recover(integer)',false,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint)',false,true),

      ('public.subscription_valid_requirements(jsonb)',false,false),
      ('public.subscription_guard_identity()',false,false),
      ('public.subscription_guard_financial_insert()',false,false),
      ('public.subscription_require_category(uuid)',false,false),
      ('public.subscription_guard_product_category()',false,false),
      ('public.subscription_create_product(uuid,text,text,text,text)',false,true),
      ('public.subscription_require_tier(uuid,uuid)',false,false),
      ('public.subscription_create_tier(uuid,text,text,text,jsonb)',false,true),
      ('public.subscription_create_plan(uuid,uuid,text,text,integer)',false,true),
      ('public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[])',false,true),
      ('public.subscription_grant_pending(uuid,uuid,text,text,uuid)',false,true),
      ('public.subscription_models_available(uuid,uuid)',false,false),
      ('public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)',false,true),
      ('public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)',false,true),
      ('public.revoke_admin_sessions_on_disable()',false,true),
      ('public.catalog_forbid_history_change()',false,false),
      ('public.catalog_guard_plan_version()',false,false),
      ('public.catalog_guard_plan_right()',false,false),
      ('public.catalog_guard_reservation()',false,false),
      ('public.catalog_number_ledger_entry()',false,false),
      ('public.catalog_eligible_sources(uuid,timestamptz,text[])',false,false),
      ('public.catalog_covered_models(uuid,timestamptz,text[])',false,false),
      ('public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[])',false,true),
      ('public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[])',false,true),
      ('public.catalog_retire_version(uuid,uuid)',false,true),
      ('public.catalog_audit(uuid,text,uuid,jsonb)',false,false),
      ('public.catalog_activate(uuid,uuid,uuid,text[])',false,true),
      ('public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[])',false,true),
      ('public.catalog_revoke(uuid,uuid,text,uuid)',false,true),
      ('public.catalog_adjust(uuid,uuid,text,bigint,text,uuid)',false,true),
      ('public.catalog_reserve(uuid,text,uuid,uuid,bigint)',false,true),
      ('public.catalog_finish_reservation(text,text,bigint)',false,true))
      SELECT 1 FROM expected e JOIN pg_proc p ON p.oid=e.signature::regprocedure
      WHERE has_function_privilege('gateway_runtime',p.oid,'EXECUTE')<>e.allowed
        OR has_function_privilege('gateway_runtime',p.oid,'EXECUTE WITH GRANT OPTION')
        OR EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) WHERE grantee=0)
        OR p.prosecdef<>e.definer
        OR p.proowner<>(SELECT relowner FROM pg_class WHERE oid='public.schema_migrations'::regclass)
        OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) s WHERE replace(s,' ','')='search_path=pg_catalog,pg_temp'))
  THEN RAISE EXCEPTION 'Unexpected application privileges remain; review grantors and ACLs'; END IF;
END $$;
COMMIT;

-- Apply as the database owner after migration 013, with old applications and workers stopped.
BEGIN;

DO $migration$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='011_subscription_catalog.sql')
    THEN RAISE EXCEPTION 'Subscription Catalog migration 011 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='012_subscription_commercial_eligibility.sql')
    THEN RAISE EXCEPTION 'Subscription commercial eligibility migration 012 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='013_subscription_gateway_foundation.sql')
    THEN RAISE EXCEPTION 'Subscription Gateway foundation migration 013 required'; END IF;
END $migration$;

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
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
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
  public.subscription_candidates(uuid,uuid,text),
  public.subscription_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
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
  public.catalog_finish_reservation(text,text,bigint),
  public.subscription_valid_requirements(jsonb),
  public.subscription_guard_identity(),
  public.subscription_guard_financial_insert(),
  public.subscription_require_category(uuid),
  public.subscription_guard_product_category(),
  public.subscription_create_product(uuid,text,text,text,text),
  public.subscription_require_tier(uuid,uuid),
  public.subscription_create_tier(uuid,text,text,text,jsonb),
  public.subscription_create_plan(uuid,uuid,text,text,integer),
  public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[]),
  public.subscription_grant_pending(uuid,uuid,text,text,uuid),
  public.subscription_models_available(uuid,uuid)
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
GRANT SELECT(id,code,name,description,status,created_at,updated_at,category_id) ON public.products TO source_admin;
GRANT UPDATE(name,description,status,updated_at,category_id) ON public.products TO source_admin;
GRANT SELECT ON public.product_models TO source_admin;
GRANT INSERT(product_id,public_model_id,protocol,status) ON public.product_models TO source_admin;
GRANT UPDATE(status,updated_at) ON public.product_models TO source_admin;
GRANT SELECT ON public.source_model_mappings TO source_admin;
GRANT SELECT(id,product_id,code,name,status,created_at,updated_at,commercial_kind,service_tier_id,duration_seconds) ON public.plans TO source_admin;
GRANT UPDATE(name,status,updated_at) ON public.plans TO source_admin;
GRANT SELECT(id,plan_id,product_id,version,credit_units,duration_seconds,price_amount,currency,publication_status,created_at,published_at,commercial_kind,service_tier_id,tier_snapshot) ON public.plan_versions TO source_admin;
GRANT SELECT ON public.model_tariffs TO source_admin;
GRANT SELECT(plan_version_id,product_id,product_model_id,tariff_id,commercial_kind) ON public.plan_version_models TO source_admin;
GRANT SELECT(id,client_id,plan_version_id,status,starts_at,expires_at,activated_at,revoked_at,balance_units,reserved_units,grant_reference,grant_reason,grant_actor,grant_immediate,created_at,commercial_kind) ON public.entitlements TO source_admin;
GRANT SELECT ON public.credit_ledger TO source_admin;
GRANT SELECT ON public.catalog_source_coverage TO source_admin;
GRANT SELECT(id,code,name,description,status,created_at,updated_at) ON public.categories TO source_admin;
GRANT INSERT(code,name,description,status) ON public.categories TO source_admin;
GRANT UPDATE(name,description,status,updated_at) ON public.categories TO source_admin;
GRANT SELECT(id,product_id,code,name,description,status,requirements,created_at,updated_at) ON public.service_tiers TO source_admin;
GRANT UPDATE(name,description,status,requirements,updated_at) ON public.service_tiers TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_valid_requirements(jsonb) TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_require_category(uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_create_product(uuid,text,text,text,text) TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_create_tier(uuid,text,text,text,jsonb) TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_create_plan(uuid,uuid,text,text,integer) TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_grant_pending(uuid,uuid,text,text,uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_models_available(uuid,uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_eligible_sources(uuid,timestamptz,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_covered_models(uuid,timestamptz,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_retire_version(uuid,uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_revoke(uuid,uuid,text,uuid) TO source_admin;

GRANT SELECT ON public.request_billing TO source_admin;
GRANT SELECT ON public.billing_evidence TO source_admin;
GRANT SELECT ON public.billing_resolutions TO source_admin;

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
      ('products','SELECT',ARRAY['id','code','name','description','status','created_at','updated_at','category_id']::text[]),
      ('products','UPDATE',ARRAY['name','description','status','updated_at','category_id']::text[]),
      ('product_models','SELECT',NULL::text[]),
      ('product_models','INSERT',ARRAY['product_id','public_model_id','protocol','status']::text[]),
      ('product_models','UPDATE',ARRAY['status','updated_at']::text[]),
      ('source_model_mappings','SELECT',NULL::text[]),
      ('plans','SELECT',ARRAY['id','product_id','code','name','status','created_at','updated_at','commercial_kind','service_tier_id','duration_seconds']::text[]),
      ('plans','UPDATE',ARRAY['name','status','updated_at']::text[]),
      ('plan_versions','SELECT',ARRAY['id','plan_id','product_id','version','credit_units','duration_seconds','price_amount','currency','publication_status','created_at','published_at','commercial_kind','service_tier_id','tier_snapshot']::text[]),
      ('model_tariffs','SELECT',NULL::text[]),
      ('plan_version_models','SELECT',ARRAY['plan_version_id','product_id','product_model_id','tariff_id','commercial_kind']::text[]),
      ('entitlements','SELECT',ARRAY['id','client_id','plan_version_id','status','starts_at','expires_at','activated_at','revoked_at','balance_units','reserved_units','grant_reference','grant_reason','grant_actor','grant_immediate','created_at','commercial_kind']::text[]),
      ('credit_ledger','SELECT',NULL::text[]),
      ('categories','SELECT',ARRAY['id','code','name','description','status','created_at','updated_at']::text[]),
      ('categories','INSERT',ARRAY['code','name','description','status']::text[]),
      ('categories','UPDATE',ARRAY['name','description','status','updated_at']::text[]),
      ('service_tiers','SELECT',ARRAY['id','product_id','code','name','description','status','requirements','created_at','updated_at']::text[]),
      ('service_tiers','UPDATE',ARRAY['name','description','status','requirements','updated_at']::text[]),
      ('catalog_source_coverage','SELECT',NULL::text[]))
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    LEFT JOIN allowed g ON g.relation=c.relname AND g.operation=p.operation
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
      AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('source_admin',c.oid,a.attnum,p.operation)
        IS DISTINCT FROM (g.relation IS NOT NULL AND (g.columns IS NULL OR a.attname=ANY(g.columns)))
        OR has_column_privilege('source_admin',c.oid,a.attnum,p.operation||' WITH GRANT OPTION')
        OR EXISTS (SELECT 1 FROM aclexplode(a.attacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
        AND (has_table_privilege('source_admin',c.oid,'DELETE,TRUNCATE,TRIGGER')
          OR CASE WHEN current_setting('server_version_num')::integer>=170000
            THEN has_table_privilege('source_admin',c.oid,'MAINTAIN') ELSE false END
          OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND CASE WHEN c.relkind='S' THEN has_sequence_privilege('source_admin',c.oid,'SELECT,USAGE,UPDATE') ELSE false END)
    OR EXISTS(WITH expected(signature,allowed,definer) AS (VALUES
      ('public.subscription_candidates(uuid,uuid,text)',false,true),
      ('public.subscription_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz)',false,false),
      ('public.billing_complete_evidence(uuid,uuid)',false,true),
      ('public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean)',false,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean)',false,true),

      ('public.billing_guard_attribution()',false,false),
      ('public.billing_guard_exception()',false,false),
      ('public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[])',false,true),
      ('public.billing_claim(uuid,uuid)',false,true),
      ('public.billing_observe(uuid,uuid,text,bigint,bigint,text)',false,true),
      ('public.billing_finish(uuid,text,integer,integer,text)',false,true),
      ('public.billing_recover(integer)',false,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint)',false,true),

      ('public.subscription_valid_requirements(jsonb)',true,false),
      ('public.subscription_guard_identity()',false,false),
      ('public.subscription_guard_financial_insert()',false,false),
      ('public.subscription_require_category(uuid)',true,false),
      ('public.subscription_guard_product_category()',false,false),
      ('public.subscription_create_product(uuid,text,text,text,text)',true,true),
      ('public.subscription_require_tier(uuid,uuid)',false,false),
      ('public.subscription_create_tier(uuid,text,text,text,jsonb)',true,true),
      ('public.subscription_create_plan(uuid,uuid,text,text,integer)',true,true),
      ('public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[])',true,true),
      ('public.subscription_grant_pending(uuid,uuid,text,text,uuid)',true,true),
      ('public.subscription_models_available(uuid,uuid)',true,false),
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
      ('public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[])',false,true),
      ('public.catalog_retire_version(uuid,uuid)',true,true),
      ('public.catalog_audit(uuid,text,uuid,jsonb)',false,false),
      ('public.catalog_activate(uuid,uuid,uuid,text[])',false,true),
      ('public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[])',false,true),
      ('public.catalog_revoke(uuid,uuid,text,uuid)',true,true),
      ('public.catalog_adjust(uuid,uuid,text,bigint,text,uuid)',false,true),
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
