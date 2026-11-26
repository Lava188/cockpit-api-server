-- Apply as the trusted migration owner after migration 010. Standalone and repeatable.
BEGIN;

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
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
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
FROM gateway_runtime,PUBLIC;

GRANT SELECT(id,active) ON public.clients TO gateway_runtime;
GRANT SELECT(id,client_id,key_hash,active,expires_at,revoked_at,policy_type,preferred_entitlement_id,auto_switch) ON public.api_keys TO gateway_runtime;
GRANT SELECT ON public.sources TO gateway_runtime;
GRANT SELECT ON public.source_assignments TO gateway_runtime;
GRANT SELECT ON public.api_requests TO gateway_runtime;
GRANT SELECT(version) ON public.schema_migrations TO gateway_runtime;


GRANT SELECT(request_id,execution_id,execution_deadline,source_id,assignment_id,public_model_id,upstream_model_id,charged_units) ON public.request_billing TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[]) TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.billing_claim(uuid,uuid) TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.billing_observe(uuid,uuid,text,bigint,bigint,text) TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.billing_finish(uuid,text,integer,integer,text) TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.billing_recover(integer) TO gateway_runtime;

GRANT SELECT ON public.products TO gateway_runtime;
GRANT SELECT ON public.product_models TO gateway_runtime;
GRANT SELECT ON public.source_model_mappings TO gateway_runtime;
GRANT SELECT ON public.plan_version_models TO gateway_runtime;
GRANT SELECT ON public.model_tariffs TO gateway_runtime;
GRANT SELECT ON public.entitlements TO gateway_runtime;
GRANT SELECT ON public.catalog_source_coverage TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.catalog_eligible_sources(uuid,timestamptz,text[]) TO gateway_runtime;
GRANT EXECUTE ON FUNCTION public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean) TO gateway_runtime;

GRANT EXECUTE ON FUNCTION public.billing_complete_evidence(uuid,uuid) TO gateway_runtime;

-- Assert effective privileges, including grants that another grantor could leave behind.
DO $$
BEGIN
  IF has_database_privilege('gateway_runtime',current_database(),'CREATE,TEMP')
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
      AND has_schema_privilege('gateway_runtime',oid,'CREATE'))
  THEN RAISE EXCEPTION 'Unexpected schema creation or database privileges'; END IF;

  IF EXISTS(WITH allowed(relation,operation,columns) AS (VALUES
      ('clients','SELECT',ARRAY['id','active']::text[]),
      ('api_keys','SELECT',ARRAY['id','client_id','key_hash','active','expires_at','revoked_at','policy_type','preferred_entitlement_id','auto_switch']::text[]),
      ('sources','SELECT',NULL::text[]),
      ('products','SELECT',NULL::text[]),
      ('product_models','SELECT',NULL::text[]),
      ('source_model_mappings','SELECT',NULL::text[]),
      ('plan_version_models','SELECT',NULL::text[]),
      ('model_tariffs','SELECT',NULL::text[]),
      ('entitlements','SELECT',NULL::text[]),
      ('catalog_source_coverage','SELECT',NULL::text[]),

      ('source_assignments','SELECT',NULL::text[]),
      ('api_requests','SELECT',NULL::text[]),
      ('request_billing','SELECT',ARRAY['request_id','execution_id','execution_deadline','source_id','assignment_id','public_model_id','upstream_model_id','charged_units']::text[]),

      ('schema_migrations','SELECT',ARRAY['version']::text[]))
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    LEFT JOIN allowed g ON g.relation=c.relname AND g.operation=p.operation
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
      AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('gateway_runtime',c.oid,a.attnum,p.operation)
        IS DISTINCT FROM (g.relation IS NOT NULL AND (g.columns IS NULL OR a.attname=ANY(g.columns)))
        OR has_column_privilege('gateway_runtime',c.oid,a.attnum,p.operation||' WITH GRANT OPTION')
        OR EXISTS (SELECT 1 FROM aclexplode(a.attacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions')
        AND (has_table_privilege('gateway_runtime',c.oid,'DELETE,TRUNCATE,TRIGGER')
          OR CASE WHEN current_setting('server_version_num')::integer>=170000
            THEN has_table_privilege('gateway_runtime',c.oid,'MAINTAIN') ELSE false END
          OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND CASE WHEN c.relkind='S' THEN has_sequence_privilege('gateway_runtime',c.oid,'SELECT,USAGE,UPDATE') ELSE false END)
    OR EXISTS(WITH expected(signature,allowed,definer) AS (VALUES
      ('public.billing_complete_evidence(uuid,uuid)',true,true),
      ('public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean)',true,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean)',false,true),

      ('public.billing_guard_attribution()',false,false),
      ('public.billing_guard_exception()',false,false),
      ('public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[])',true,true),
      ('public.billing_claim(uuid,uuid)',true,true),
      ('public.billing_observe(uuid,uuid,text,bigint,bigint,text)',true,true),
      ('public.billing_finish(uuid,text,integer,integer,text)',true,true),
      ('public.billing_recover(integer)',true,true),
      ('public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint)',false,true),

      ('public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)',false,true),
      ('public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)',false,true),
      ('public.revoke_admin_sessions_on_disable()',false,true),
      ('public.catalog_forbid_history_change()',false,false),
      ('public.catalog_guard_plan_version()',false,false),
      ('public.catalog_guard_plan_right()',false,false),
      ('public.catalog_guard_reservation()',false,false),
      ('public.catalog_number_ledger_entry()',false,false),
      ('public.catalog_eligible_sources(uuid,timestamptz,text[])',true,false),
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
