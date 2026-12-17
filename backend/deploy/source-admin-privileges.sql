-- Apply as the database owner after migration 040, with old applications and workers stopped.
BEGIN;

DO $migration$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='011_subscription_catalog.sql')
    THEN RAISE EXCEPTION 'Subscription Catalog migration 011 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='012_subscription_commercial_eligibility.sql')
    THEN RAISE EXCEPTION 'Subscription commercial eligibility migration 012 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='013_subscription_gateway_foundation.sql')
    THEN RAISE EXCEPTION 'Subscription Gateway foundation migration 013 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='014_legacy_fulfillment_deactivation.sql')
    THEN RAISE EXCEPTION 'Legacy fulfillment deactivation migration 014 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='015_source_identity_compatibility.sql'
      AND checksum='223d029e3913f72b32cd396d387b050ca8836f8ac3f39b157bf455bd5dc27d11')
    THEN RAISE EXCEPTION 'Matching Source Identity migration 015 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='016_legacy_identity_review_safety.sql'
      AND checksum='05298a94d4c05b1174066da5aad7e317cfa8103f7a1013ba151f27082b8bd852')
    THEN RAISE EXCEPTION 'Matching Legacy Identity Review migration 016 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='017_dynamic_inventory_reservations.sql'
      AND checksum='a426c9d0c519962d2bd234768b32fdd0d964521f1dde448f5d7d62320e23bf1d')
    THEN RAISE EXCEPTION 'Matching Dynamic Inventory migration 017 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='018_expiration_worker_reliability.sql'
      AND checksum='3b87021a2b7b00522fdd6205b92219281542d9a1ba758dc1203b28cbe6772028')
    THEN RAISE EXCEPTION 'Matching Expiration Worker Reliability migration 018 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='019_dedicated_allocation_fulfillment.sql'
      AND checksum='8453134f7f40d2826e43239db11ad63909477d3834bb0a219e40e03a3089313a')
    THEN RAISE EXCEPTION 'Matching Dedicated Allocation and Fulfillment migration 019 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='020_fulfillment_safety.sql'
      AND checksum='905ed65fc13bf4396a6411b94d1831347eda0768d848ec00aac2c95c876dd858')
    THEN RAISE EXCEPTION 'Matching Fulfillment Safety migration 020 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='021_subscription_execution_admission.sql'
      AND checksum='96c091561eda89d6a35bb03d4efa681a77941cd56d7c487e452bb9ba1b66fc39')
    THEN RAISE EXCEPTION 'Matching Subscription Execution migration 021 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='022_execution_admission_safety.sql'
      AND checksum='a95abad171b8e7b3ad2b0863b1bf805137dc590b7e4173f0bf7fde7d1677c3df')
    THEN RAISE EXCEPTION 'Matching Execution Admission Safety migration 022 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='023_subscription_monitoring.sql'
      AND checksum='5820c57efabe4f0873bb1de8aa4d14c123c809c866e0f6af1e0873de4e6d5360')
    THEN RAISE EXCEPTION 'Matching Subscription Monitoring migration 023 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='024_subscription_monitoring_safety.sql'
      AND checksum='ddebde9dd6828f8c595c6ae19492d505a0074277de22aee77c97efd30a1fde2a')
    THEN RAISE EXCEPTION 'Matching Subscription Monitoring Safety migration 024 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='025_operational_gateway.sql'
      AND checksum='76904752964c7a6f98f2dd6dc4ec56ed3ad47ccca5520eb3fcf18dc80d7e1f80')
    THEN RAISE EXCEPTION 'Matching operational migration 025 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='026_internal_real_authorization.sql'
      AND checksum='4211eb97a2be2f5a70ff6829cf2df0fd2dea1adf4e4d17b72e8e498a47e0086f')
    THEN RAISE EXCEPTION 'Matching operational migration 026 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='027_simplified_source_onboarding.sql'
      AND checksum='082370c89a777802a348edb26923e07af27075a67f64c37b2a6a0671e2aa58d3')
    THEN RAISE EXCEPTION 'Matching Source onboarding migration 027 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='028_source_driven_model_access.sql'
      AND checksum='2ae3699aec0dbc5d31607b1b1e9006226a02267f94d01f13142079a37e8b8c56')
    THEN RAISE EXCEPTION 'Matching model access migration 028 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='029_source_inventory_discovery.sql'
      AND checksum='419f0a9cae2be3701ec1cfffc59c9276daa5eb9ead1f2431d91787b19fdfccf4')
    THEN RAISE EXCEPTION 'Matching Source inventory migration 029 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='030_validated_source_import.sql'
      AND checksum='16c835b27b5f3b0d1b307b698b16d578f5c337fd9992469a9470d2dec3c12ead')
    THEN RAISE EXCEPTION 'Matching Source import migration 030 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='031_source_lifecycle.sql'
      AND checksum='cb627de68f1f644624784de85f8baa649d02076fe530bb6b242cfe84dbc2e9ba')
    THEN RAISE EXCEPTION 'Matching Source lifecycle migration 031 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='032_commerce_dashboard_reads.sql'
    AND checksum='c84fea95ad66017847b835d87b952b0a5ac7fb518a1e62225f3792d2e7f95f7d')
    THEN RAISE EXCEPTION 'Matching commerce dashboard migration 032 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='033_inherited_https_acceptance.sql'
    AND checksum='9e326ca51809c3e9305f81b3dc623be4543e45c69707eaac4eb65457955e98ec')
    THEN RAISE EXCEPTION 'Matching inherited HTTPS migration 033 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='034_source_allocation_read.sql'
      AND checksum='06137d46ac0c82d128be5bb3d228c91007ce31e5c8f49b85aab773a952bac590')
    THEN RAISE EXCEPTION 'Matching Source allocation read migration 034 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='035_operations_monitoring.sql'
    AND checksum='11be25cb9a9f7940682094d5fc1d4d576e45e856f27bbcaac755b54fdcb45736')
    THEN RAISE EXCEPTION 'Matching operations monitoring migration 035 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='036_complimentary_grants.sql'
    AND checksum='1fef732bb20b182f7ec7c5aa795bfda6efb3c554e54054dbfb4d1b96eadaefd1')
    THEN RAISE EXCEPTION 'Matching migration 036 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='037_operator_timezone.sql'
    AND checksum='d5358a67cb9105cdcd60bc11c21fa33c52ead8d52400052d323f2c764314cbe7')
    THEN RAISE EXCEPTION 'Matching migration 037 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='038_optional_catalog_codes.sql'
    AND checksum='88ce0bbf9f85be308cebd960a49a35df75408b888de6f48474be5a7853a5dd0b')
    THEN RAISE EXCEPTION 'Matching migration 038 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='039_grant_source_selection.sql'
    AND checksum='2bffe4740c70f339f044cf6f8fcc6ce31fca1d2ceb693efb06aa497fafa35bb8')
    THEN RAISE EXCEPTION 'Matching migration 039 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='040_lifecycle_access.sql'
    AND checksum='167dc724dd71474f5d012f05ced5048877ca7646db1b484065c18b0081e08cc6')
    THEN RAISE EXCEPTION 'Matching migration 040 required'; END IF;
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
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions','source_provider_policies','source_adapter_policies','source_upstream_accounts','source_allowance_units','source_identity_bindings','source_credential_revisions','source_capability_profiles','source_readiness','source_profile_plans','source_profile_models','source_profile_evidence','source_profile_reviews','checkout_policies','commerce_orders','commerce_order_events','commerce_expiration_retries','commerce_payment_facts','commerce_payment_events','commerce_fulfillments','commerce_delivery_keys','commerce_fulfillment_retries','subscription_executions','subscription_execution_outcomes','subscription_execution_finalizations','subscription_execution_retries','subscription_execution_usage','internal_real_grants','source_onboarding_remediations','internal_source_discoveries','source_intake','source_model_observations')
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
  public.commerce_order_guard(),
  public.commerce_lock(),
  public.commerce_check_endpoints(text[]),
  public.commerce_lock_catalog(uuid),
  public.commerce_catalog_available(uuid),
  public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer),
  public.commerce_quote(uuid,uuid,text[],boolean),
  public.commerce_public_stock(uuid,text[]),
  public.commerce_fixture_stock(uuid,text[]),
  public.commerce_order_summary(public.commerce_orders),
  public.commerce_orders_read(uuid,integer,integer,boolean),
  public.commerce_checkout_fixture(uuid,uuid,text,text[]),
  public.commerce_close_reservation(public.commerce_orders,boolean,timestamptz),
  public.commerce_expire_fixture(integer),
  public.commerce_cancel_fixture(uuid,uuid,uuid),
  public.commerce_expose_fixture(uuid,uuid,uuid,uuid,text[]),
  public.commerce_reconcile_fixture(uuid,uuid,uuid),
  public.commerce_assert_fulfillment(),
  public.commerce_guard_delivery_key(),
  public.commerce_payment_result(public.commerce_payment_facts),
  public.commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text),
  public.commerce_fulfillment_result(public.commerce_fulfillments,boolean),
  public.commerce_fulfill_fixture(uuid,uuid,text,text[]),
  public.commerce_fulfillment_status_fixture(uuid),
  public.commerce_lease_fulfillment_fixture(integer,uuid),
  public.commerce_note_fulfillment_failure_fixture(uuid,uuid),
  public.commerce_assert_fulfillment_deadline(),
  public.commerce_classify_elapsed_fixture(uuid,uuid),
  public.subscription_execution_guard(),
  public.subscription_execution_candidate(uuid,uuid,uuid,text,text[]),
  public.subscription_execution_lock_identity(uuid,uuid),
  public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean),
  public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[]),
  public.subscription_executions_read(integer,integer),
  public.subscription_record_fixture(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint),
  public.subscription_apply_outcome(uuid,boolean),
  public.subscription_finalize_fixture(uuid,uuid,uuid),
  public.subscription_recovery_candidates_fixture(integer),
  public.subscription_recover_fixture(uuid),
  public.subscription_retry_fixture(uuid),
  public.subscription_models_fixture(uuid,uuid,text[]),
  public.commerce_guard_delivery_history(),
  public.commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text),
  public.commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean),
  public.commerce_fulfillment_read(text,uuid,integer,integer),
  public.commerce_paid_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
  public.commerce_candidates_fixture(uuid,uuid,text),
  public.source_guard_allowance_identity(),
  public.source_guard_profile_shape(),
  public.source_track_credentials(),
  public.source_readiness_lock(),
  public.source_import_unverified(uuid,text,text,text,text,text[],timestamptz,integer,bytea,bytea,bytea,text,text),
  public.source_associate_identity(uuid,text,text,text,text,text,text,integer,uuid),
  public.source_submit_profile(uuid,uuid,uuid[],text[],text,text,timestamptz,uuid[],text[],uuid),
  public.source_evidence_current(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,integer),
  public.source_submit_evidence(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid),
  public.source_review_profile(uuid,uuid,text,text,uuid),
  public.source_compatibility(uuid,uuid,text[]),
  public.source_profile_history(uuid,integer,integer),
  public.source_disable(uuid),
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


REVOKE ALL ON FUNCTION
  public.commerce_checkout_operational(uuid,uuid,text,text[]),
  public.commerce_checkout_scoped(uuid,uuid,text,text[],boolean),
  public.commerce_expose_operational(uuid,uuid,uuid,uuid,text[]),
  public.commerce_expose_scoped(uuid,uuid,uuid,uuid,text[],boolean),
  public.commerce_verify_payment_scoped(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid),
  public.commerce_verify_payment_operational(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid),
  public.commerce_fulfill_operational(uuid,uuid,text,text[]),
  public.commerce_fulfill_scoped(uuid,uuid,text,text[],boolean),
  public.commerce_expire_operational(integer),
  public.commerce_expire_scoped(integer,boolean),
  public.commerce_grant_internal(uuid,uuid,uuid,text,uuid,uuid,text,text[]),
  public.subscription_execution_candidate_scoped(uuid,uuid,uuid,text,text[],text),
  public.subscription_admit_operational(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean),
  public.subscription_admit_scoped(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,text),
  public.subscription_dispatch_operational(uuid,uuid,uuid,text,text[],boolean),
  public.subscription_dispatch_scoped(uuid,uuid,uuid,text,text[],text),
  public.subscription_models_operational(uuid,uuid,text[],boolean),
  public.subscription_models_scoped(uuid,uuid,text[],text),
  public.subscription_record_operational(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint,bigint,bigint,text,boolean,text),
  public.subscription_record_scoped(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint,boolean,bigint,bigint,text,boolean,text),
  public.subscription_finalize_operational(uuid,uuid,uuid),
  public.subscription_finalize_scoped(uuid,uuid,uuid,boolean),
  public.subscription_recovery_candidates_operational(integer),
  public.subscription_recovery_candidates_scoped(integer,boolean),
  public.subscription_recover_operational(uuid),
  public.subscription_recover_scoped(uuid,boolean),
  public.subscription_retry_operational(uuid),
  public.subscription_retry_scoped(uuid,boolean),
  public.commerce_issue_restricted(uuid,uuid,uuid,text,text,text[],boolean)
FROM source_admin,PUBLIC;
REVOKE ALL ON FUNCTION
  public.source_internal_real_resource(uuid),
  public.source_record_intake(uuid,uuid,uuid,text),
  public.source_inventory_facts(uuid,boolean,text[],timestamptz),
  public.source_import_credential_exists(text),
  public.source_read_import_validation(uuid),
  public.source_import_validated(uuid,text,text,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,uuid,uuid,text,text[],text),
  public.source_lifecycle_history(uuid),
  public.source_lifecycle_read(uuid),
  public.source_lifecycle_lock(uuid,text,text),
  public.source_edit_metadata(uuid,text,jsonb),
  public.source_lifecycle_connection(uuid,text,uuid,boolean),
  public.source_finish_lifecycle_validation(uuid,text,boolean,jsonb,text,bytea,bytea,bytea,text,text,text[],text),
  public.source_guard_credential_history(),
  public.source_delete_disposable(uuid,text),
  public.source_find_duplicate(text,uuid),
  public.source_begin_import_model_observation(uuid,uuid,uuid,text[]),
  public.source_begin_model_observation(uuid,uuid,uuid,text[]),
  public.source_finish_model_observation(uuid,uuid,uuid,text,text[]),
  public.source_claim_internal_discovery(uuid,uuid,uuid,text[]),
  public.source_finish_internal_discovery(uuid,uuid,text,integer),
  public.source_remediate_internal_onboarding(uuid,uuid,uuid),
  public.internal_owner_authorization_valid(jsonb),
  public.internal_owner_source(uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz,jsonb),
  public.source_guard_internal_real_binding(),
  public.internal_real_profile(uuid,uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz),
  public.commerce_grant_internal_scoped(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb),
  public.commerce_grant_internal_real(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb),
  public.subscription_admit_bounded(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean,integer,bigint),
  public.commerce_reissue_key_operational(uuid,uuid,integer,uuid,uuid,text,text[],boolean)
FROM source_admin,PUBLIC;
GRANT EXECUTE ON FUNCTION
  public.source_lifecycle_read(uuid),
  public.source_edit_metadata(uuid,text,jsonb),
  public.source_finish_lifecycle_validation(uuid,text,boolean,jsonb,text,bytea,bytea,bytea,text,text,text[],text),
  public.source_delete_disposable(uuid,text),
  public.source_find_duplicate(text,uuid)
TO source_admin;

GRANT EXECUTE ON FUNCTION
  public.source_import_credential_exists(text),
  public.source_read_import_validation(uuid),
  public.source_import_validated(uuid,text,text,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,uuid,uuid,text,text[],text),
  public.source_record_intake(uuid,uuid,uuid,text),
  public.source_inventory_facts(uuid,boolean,text[],timestamptz),
  public.source_finish_model_observation(uuid,uuid,uuid,text,text[])
TO source_admin;

GRANT EXECUTE ON FUNCTION
  public.commerce_grant_internal_real(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb),
  public.source_remediate_internal_onboarding(uuid,uuid,uuid),
  public.commerce_reissue_key_operational(uuid,uuid,integer,uuid,uuid,text,text[],boolean)
TO source_admin;

GRANT EXECUTE ON FUNCTION
  public.commerce_checkout_operational(uuid,uuid,text,text[]),
  public.commerce_expose_operational(uuid,uuid,uuid,uuid,text[]),
  public.commerce_verify_payment_operational(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid),
  public.commerce_fulfill_operational(uuid,uuid,text,text[]),
  public.commerce_grant_internal(uuid,uuid,uuid,text,uuid,uuid,text,text[]),
  public.commerce_issue_restricted(uuid,uuid,uuid,text,text,text[],boolean)
TO source_admin;

GRANT SELECT(id,name,active,created_at,updated_at) ON public.clients TO source_admin;
GRANT INSERT ON public.clients TO source_admin;
GRANT UPDATE(name,active,updated_at) ON public.clients TO source_admin;
GRANT SELECT(id,client_id,label,active,expires_at,revoked_at,created_at,policy_type,preferred_entitlement_id,auto_switch) ON public.api_keys TO source_admin;
GRANT INSERT(id,client_id,key_hash,expires_at) ON public.api_keys TO source_admin;
GRANT UPDATE(label,active,revoked_at,policy_type,preferred_entitlement_id,auto_switch) ON public.api_keys TO source_admin;
GRANT SELECT(id,name,provider,base_url,source_type,assignment_mode,supported_models,status,expires_at,created_at,updated_at) ON public.sources TO source_admin;
GRANT SELECT ON public.source_assignments TO source_admin;
GRANT EXECUTE ON FUNCTION public.subscription_executions_read(integer,integer) TO source_admin;
GRANT EXECUTE ON FUNCTION public.source_disable(uuid),
  public.commerce_public_stock(uuid,text[]),public.commerce_orders_read(uuid,integer,integer,boolean),
  public.commerce_fulfillment_read(text,uuid,integer,integer) TO source_admin;
GRANT EXECUTE ON FUNCTION
  public.source_import_unverified(uuid,text,text,text,text,text[],timestamptz,integer,bytea,bytea,bytea,text,text),
  public.source_associate_identity(uuid,text,text,text,text,text,text,integer,uuid),
  public.source_submit_profile(uuid,uuid,uuid[],text[],text,text,timestamptz,uuid[],text[],uuid),
  public.source_submit_evidence(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid),
  public.source_review_profile(uuid,uuid,text,text,uuid),
  public.source_compatibility(uuid,uuid,text[]),
  public.source_profile_history(uuid,integer,integer) TO source_admin;
GRANT SELECT(version,checksum) ON public.schema_migrations TO source_admin;
GRANT SELECT ON public.api_requests TO source_admin;
GRANT SELECT ON public.subscription_execution_usage TO source_admin;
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
GRANT SELECT(id,plan_id,product_id,version,credit_units,duration_seconds,price_amount,currency,publication_status,created_at,published_at,commercial_kind,service_tier_id,tier_snapshot,model_access_policy) ON public.plan_versions TO source_admin;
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
GRANT EXECUTE ON FUNCTION public.subscription_models_available(uuid,uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_eligible_sources(uuid,timestamptz,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_covered_models(uuid,timestamptz,text[]) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_retire_version(uuid,uuid) TO source_admin;
GRANT EXECUTE ON FUNCTION public.catalog_revoke(uuid,uuid,text,uuid) TO source_admin;

GRANT SELECT ON public.request_billing TO source_admin;
GRANT SELECT ON public.billing_evidence TO source_admin;
GRANT SELECT ON public.billing_resolutions TO source_admin;

-- Assert effective privileges, including grants that another grantor could leave behind.
REVOKE ALL ON FUNCTION public.source_allocated_restore_target(uuid,text[],timestamptz),
  public.source_can_restore_allocated(uuid,text[]),
  public.source_restore_allocated(uuid,text,text[]) FROM PUBLIC, gateway_runtime, source_admin;
GRANT EXECUTE ON FUNCTION public.source_can_restore_allocated(uuid,text[]),
  public.source_restore_allocated(uuid,text,text[]) TO source_admin;
REVOKE ALL ON FUNCTION public.admin_key_lifecycle(boolean,timestamptz,timestamptz,timestamptz),
  public.admin_subscription_lifecycle(text,timestamptz,timestamptz,boolean,timestamptz),
  public.admin_effective_access(uuid,uuid,uuid,text,text[]),
  public.api_key_revocation_guard() FROM PUBLIC, gateway_runtime, source_admin;
GRANT EXECUTE ON FUNCTION public.admin_key_lifecycle(boolean,timestamptz,timestamptz,timestamptz),
  public.admin_subscription_lifecycle(text,timestamptz,timestamptz,boolean,timestamptz),
  public.admin_effective_access(uuid,uuid,uuid,text,text[]) TO source_admin;
REVOKE ALL ON FUNCTION public.commerce_inventory_candidates(uuid,text[],timestamptz,integer,boolean,uuid,text),
  public.commerce_complimentary_preflight(uuid,uuid,text[],text,integer,integer,uuid) FROM PUBLIC, gateway_runtime, source_admin;
GRANT EXECUTE ON FUNCTION public.commerce_complimentary_preflight(uuid,uuid,text[],text,integer,integer,uuid) TO source_admin;
REVOKE ALL ON FUNCTION public.commerce_complimentary_sources(uuid,text[],timestamptz,integer,uuid,text),
  public.commerce_complimentary_preflight(uuid,uuid,text[],text),
  public.commerce_grant_complimentary(uuid,uuid,uuid,uuid,text,uuid,text,text[]) FROM PUBLIC, gateway_runtime, source_admin;
GRANT EXECUTE ON FUNCTION public.commerce_complimentary_preflight(uuid,uuid,text[],text),
  public.commerce_grant_complimentary(uuid,uuid,uuid,uuid,text,uuid,text,text[]) TO source_admin;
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
      ('source_assignments','SELECT',NULL::text[]),
      ('schema_migrations','SELECT',ARRAY['version','checksum']::text[]),
      ('api_requests','SELECT',NULL::text[]),
      ('subscription_execution_usage','SELECT',NULL::text[]),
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
      ('plan_versions','SELECT',ARRAY['id','plan_id','product_id','version','credit_units','duration_seconds','price_amount','currency','publication_status','created_at','published_at','commercial_kind','service_tier_id','tier_snapshot','model_access_policy']::text[]),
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
    WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions','source_provider_policies','source_adapter_policies','source_upstream_accounts','source_allowance_units','source_identity_bindings','source_credential_revisions','source_capability_profiles','source_readiness','source_profile_plans','source_profile_models','source_profile_evidence','source_profile_reviews','checkout_policies','commerce_orders','commerce_order_events','commerce_expiration_retries','commerce_payment_facts','commerce_payment_events','commerce_fulfillments','commerce_delivery_keys','commerce_fulfillment_retries','subscription_executions','subscription_execution_outcomes','subscription_execution_finalizations','subscription_execution_retries','subscription_execution_usage','internal_real_grants','source_onboarding_remediations','internal_source_discoveries','source_intake','source_model_observations')
      AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('source_admin',c.oid,a.attnum,p.operation)
        IS DISTINCT FROM (g.relation IS NOT NULL AND (g.columns IS NULL OR a.attname=ANY(g.columns)))
        OR has_column_privilege('source_admin',c.oid,a.attnum,p.operation||' WITH GRANT OPTION')
        OR EXISTS (SELECT 1 FROM aclexplode(a.attacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('clients','api_keys','sources','source_assignments','api_requests','schema_migrations','categories','service_tiers','admin_users','admin_sessions','admin_audit_logs','products','product_models','source_model_mappings','plans','plan_versions','model_tariffs','plan_version_models','entitlements','credit_ledger','credit_reservations','catalog_source_coverage','request_billing','billing_evidence','billing_resolutions','source_provider_policies','source_adapter_policies','source_upstream_accounts','source_allowance_units','source_identity_bindings','source_credential_revisions','source_capability_profiles','source_readiness','source_profile_plans','source_profile_models','source_profile_evidence','source_profile_reviews','checkout_policies','commerce_orders','commerce_order_events','commerce_expiration_retries','commerce_payment_facts','commerce_payment_events','commerce_fulfillments','commerce_delivery_keys','commerce_fulfillment_retries','subscription_executions','subscription_execution_outcomes','subscription_execution_finalizations','subscription_execution_retries','subscription_execution_usage','internal_real_grants','source_onboarding_remediations','internal_source_discoveries','source_intake','source_model_observations')
        AND ((c.relname=ANY(ARRAY['source_provider_policies','source_adapter_policies','source_upstream_accounts','source_allowance_units','source_identity_bindings','source_credential_revisions','source_capability_profiles','source_readiness','source_profile_plans','source_profile_models','source_profile_evidence','source_profile_reviews','checkout_policies','commerce_orders','commerce_order_events','commerce_expiration_retries','commerce_payment_facts','commerce_payment_events','commerce_fulfillments','commerce_delivery_keys','commerce_fulfillment_retries','subscription_executions','subscription_execution_outcomes','subscription_execution_finalizations','subscription_execution_retries','subscription_execution_usage','internal_real_grants','source_onboarding_remediations','internal_source_discoveries','source_intake','source_model_observations'])
          AND c.relowner<>(SELECT relowner FROM pg_class WHERE oid='public.schema_migrations'::regclass))
          OR has_table_privilege('source_admin',c.oid,'DELETE,TRUNCATE,TRIGGER')
          OR CASE WHEN current_setting('server_version_num')::integer>=170000
            THEN has_table_privilege('source_admin',c.oid,'MAINTAIN') ELSE false END
          OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) WHERE grantee=0)))
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND CASE WHEN c.relkind='S' THEN has_sequence_privilege('source_admin',c.oid,'SELECT,USAGE,UPDATE') ELSE false END)
    OR EXISTS(WITH expected(signature,allowed,definer) AS (VALUES
      ('public.source_internal_real_resource(uuid)',false,false),
      ('public.source_record_intake(uuid,uuid,uuid,text)',true,true),
      ('public.source_inventory_facts(uuid,boolean,text[],timestamptz)',true,true),
      ('public.source_import_credential_exists(text)',true,true),
      ('public.source_read_import_validation(uuid)',true,true),
      ('public.source_import_validated(uuid,text,text,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,uuid,uuid,text,text[],text)',true,true),
      ('public.source_lifecycle_history(uuid)',false,false),
      ('public.source_lifecycle_read(uuid)',true,true),
      ('public.source_lifecycle_lock(uuid,text,text)',false,false),
      ('public.source_edit_metadata(uuid,text,jsonb)',true,true),
      ('public.source_lifecycle_connection(uuid,text,uuid,boolean)',false,true),
      ('public.source_finish_lifecycle_validation(uuid,text,boolean,jsonb,text,bytea,bytea,bytea,text,text,text[],text)',true,true),
      ('public.source_guard_credential_history()',false,false),
      ('public.source_delete_disposable(uuid,text)',true,true),
      ('public.source_find_duplicate(text,uuid)',true,true),
      ('public.source_begin_import_model_observation(uuid,uuid,uuid,text[])',false,true),
      ('public.source_begin_model_observation(uuid,uuid,uuid,text[])',false,true),
      ('public.source_finish_model_observation(uuid,uuid,uuid,text,text[])',true,true),
      ('public.source_claim_internal_discovery(uuid,uuid,uuid,text[])',false,true),
      ('public.source_finish_internal_discovery(uuid,uuid,text,integer)',false,true),
      ('public.source_remediate_internal_onboarding(uuid,uuid,uuid)',true,true),
      ('public.internal_owner_authorization_valid(jsonb)',false,false),
      ('public.internal_owner_source(uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz,jsonb)',false,false),
      ('public.source_guard_internal_real_binding()',false,false),
      ('public.internal_real_profile(uuid,uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz)',false,false),
      ('public.commerce_grant_internal_scoped(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb)',false,false),
      ('public.source_allocated_restore_target(uuid,text[],timestamptz)',false,false),
      ('public.source_can_restore_allocated(uuid,text[])',true,true),
      ('public.source_restore_allocated(uuid,text,text[])',true,true),
      ('public.admin_key_lifecycle(boolean,timestamptz,timestamptz,timestamptz)',true,false),
      ('public.admin_subscription_lifecycle(text,timestamptz,timestamptz,boolean,timestamptz)',true,false),
      ('public.admin_effective_access(uuid,uuid,uuid,text,text[])',true,true),
      ('public.api_key_revocation_guard()',false,false),
      ('public.commerce_inventory_candidates(uuid,text[],timestamptz,integer,boolean,uuid,text)',false,false),
      ('public.commerce_complimentary_preflight(uuid,uuid,text[],text,integer,integer,uuid)',true,true),
      ('public.commerce_complimentary_sources(uuid,text[],timestamptz,integer,uuid,text)',false,false),
      ('public.commerce_complimentary_preflight(uuid,uuid,text[],text)',true,true),
      ('public.commerce_grant_complimentary(uuid,uuid,uuid,uuid,text,uuid,text,text[])',true,true),
      ('public.commerce_grant_internal_real(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb)',true,true),
      ('public.subscription_admit_bounded(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean,integer,bigint)',false,true),
      ('public.commerce_reissue_key_operational(uuid,uuid,integer,uuid,uuid,text,text[],boolean)',true,true),
      ('public.commerce_order_guard()',false,false),
      ('public.commerce_lock()',false,false),
      ('public.commerce_check_endpoints(text[])',false,false),
      ('public.commerce_lock_catalog(uuid)',false,false),
      ('public.commerce_catalog_available(uuid)',false,false),
      ('public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer)',false,false),
      ('public.commerce_quote(uuid,uuid,text[],boolean)',false,false),
      ('public.commerce_public_stock(uuid,text[])',true,true),
      ('public.commerce_fixture_stock(uuid,text[])',false,true),
      ('public.commerce_order_summary(public.commerce_orders)',false,false),
      ('public.commerce_orders_read(uuid,integer,integer,boolean)',true,true),
      ('public.commerce_checkout_fixture(uuid,uuid,text,text[])',false,true),
      ('public.commerce_close_reservation(public.commerce_orders,boolean,timestamptz)',false,false),
      ('public.commerce_expire_fixture(integer)',false,true),
      ('public.commerce_cancel_fixture(uuid,uuid,uuid)',false,true),
      ('public.commerce_expose_fixture(uuid,uuid,uuid,uuid,text[])',false,true),
      ('public.commerce_reconcile_fixture(uuid,uuid,uuid)',false,true),
      ('public.commerce_assert_fulfillment()',false,true),
      ('public.commerce_guard_delivery_key()',false,true),
      ('public.commerce_payment_result(public.commerce_payment_facts)',false,false),
      ('public.commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text)',false,true),
      ('public.commerce_fulfillment_result(public.commerce_fulfillments,boolean)',false,false),
      ('public.commerce_fulfill_fixture(uuid,uuid,text,text[])',false,true),
      ('public.commerce_fulfillment_status_fixture(uuid)',false,true),
      ('public.commerce_lease_fulfillment_fixture(integer,uuid)',false,true),
      ('public.commerce_note_fulfillment_failure_fixture(uuid,uuid)',false,true),
      ('public.commerce_assert_fulfillment_deadline()',false,true),
      ('public.commerce_classify_elapsed_fixture(uuid,uuid)',false,true),
      ('public.subscription_execution_guard()',false,false),
      ('public.subscription_execution_candidate(uuid,uuid,uuid,text,text[])',false,false),
      ('public.subscription_execution_lock_identity(uuid,uuid)',false,false),
      ('public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean)',false,true),
      ('public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[])',false,true),
      ('public.subscription_executions_read(integer,integer)',true,true),
      ('public.subscription_record_fixture(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint)',false,true),
      ('public.subscription_apply_outcome(uuid,boolean)',false,false),
      ('public.subscription_finalize_fixture(uuid,uuid,uuid)',false,true),
      ('public.subscription_recovery_candidates_fixture(integer)',false,true),
      ('public.subscription_recover_fixture(uuid)',false,true),
      ('public.subscription_retry_fixture(uuid)',false,true),
      ('public.subscription_models_fixture(uuid,uuid,text[])',false,true),
      ('public.commerce_guard_delivery_history()',false,false),
      ('public.commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text)',false,true),
      ('public.commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean)',false,true),
      ('public.commerce_fulfillment_read(text,uuid,integer,integer)',true,true),
      ('public.commerce_paid_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz)',false,false),
      ('public.commerce_candidates_fixture(uuid,uuid,text)',false,true),
      ('public.source_guard_allowance_identity()',false,false),
      ('public.source_guard_profile_shape()',false,false),
      ('public.source_track_credentials()',false,false),
      ('public.source_readiness_lock()',false,false),
      ('public.source_import_unverified(uuid,text,text,text,text,text[],timestamptz,integer,bytea,bytea,bytea,text,text)',true,true),
      ('public.source_associate_identity(uuid,text,text,text,text,text,text,integer,uuid)',true,true),
      ('public.source_submit_profile(uuid,uuid,uuid[],text[],text,text,timestamptz,uuid[],text[],uuid)',true,true),
      ('public.source_evidence_current(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,integer)',false,false),
      ('public.source_submit_evidence(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid)',true,true),
      ('public.source_review_profile(uuid,uuid,text,text,uuid)',true,true),
      ('public.source_compatibility(uuid,uuid,text[])',true,true),
      ('public.source_profile_history(uuid,integer,integer)',true,true),
      ('public.source_disable(uuid)',true,true),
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
      ('public.subscription_grant_pending(uuid,uuid,text,text,uuid)',false,true),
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
      ('public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[])',false,true),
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
REVOKE ALL ON FUNCTION public.commerce_dashboard_orders(uuid,integer,integer,boolean,uuid),
  public.commerce_dashboard_fulfillment(text,uuid,integer,integer,uuid,uuid),
  public.commerce_subscription_allocation(uuid,uuid),public.commerce_is_package_key(uuid,uuid) FROM PUBLIC, source_admin;
GRANT EXECUTE ON FUNCTION public.commerce_dashboard_orders(uuid,integer,integer,boolean,uuid),
  public.commerce_dashboard_fulfillment(text,uuid,integer,integer,uuid,uuid),
  public.commerce_subscription_allocation(uuid,uuid),public.commerce_is_package_key(uuid,uuid) TO source_admin;

REVOKE ALL ON FUNCTION public.commerce_source_allocations(uuid,integer,integer) FROM PUBLIC, source_admin;
GRANT EXECUTE ON FUNCTION public.commerce_source_allocations(uuid,integer,integer) TO source_admin;

REVOKE ALL ON FUNCTION public.admin_operations_executions(text,uuid,timestamptz,timestamptz,jsonb,integer,integer),
  public.admin_operations_source_health(uuid[]),public.admin_operations_overview(timestamptz,timestamptz,text[]),
  public.admin_operations_eligible_sources(text[]),public.admin_operations_attention_orders(integer,integer,uuid) FROM PUBLIC, source_admin;
GRANT EXECUTE ON FUNCTION public.admin_operations_executions(text,uuid,timestamptz,timestamptz,jsonb,integer,integer),
  public.admin_operations_source_health(uuid[]),public.admin_operations_overview(timestamptz,timestamptz,text[]),
  public.admin_operations_eligible_sources(text[]),public.admin_operations_attention_orders(integer,integer,uuid) TO source_admin;

-- Migration 041 also grants access on upgrades with an existing source_admin.
DO $$ BEGIN
  IF to_regclass('public.telegram_customer_identities') IS NOT NULL THEN
    GRANT SELECT (telegram_user_id,customer_id), INSERT (telegram_user_id,customer_id)
      ON public.telegram_customer_identities TO source_admin;
  END IF;
END $$;

-- Migration 042 may be absent during a historical deployment or upgrade.
DO $$ BEGIN
  IF to_regclass('public.telegram_checkouts') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.telegram_checkouts,public.telegram_payment_observations FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.telegram_reserve(bigint,bigint,uuid,text,text[]),
      public.telegram_dispatch(uuid,bigint),
      public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[]),
      public.telegram_note_approval(bigint,text),
      public.telegram_observe(text,bigint,text,jsonb),
      public.telegram_attach_payment(uuid,uuid),
      public.telegram_checkout_maintenance(bigint),
      public.telegram_commerce_read(text,integer,integer) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.telegram_reserve(bigint,bigint,uuid,text,text[]),
      public.telegram_dispatch(uuid,bigint),
      public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[]),
      public.telegram_note_approval(bigint,text),
      public.telegram_observe(text,bigint,text,jsonb),
      public.telegram_attach_payment(uuid,uuid),
      public.telegram_checkout_maintenance(bigint),
      public.telegram_commerce_read(text,integer,integer) TO source_admin;
  END IF;
END $$;

-- Task 3.4 uses protected Telegram operations and no direct table access.
DO $$ BEGIN
  IF to_regclass('public.telegram_fulfillment_work') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.telegram_fulfillment_work,public.telegram_credential_deliveries FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.telegram_test_stock(uuid,text[]),
    public.telegram_lease_fulfillment(bigint),
    public.telegram_fulfill(bigint,uuid,uuid,uuid,text,text[]),
    public.telegram_fulfillment_retry(bigint,uuid,uuid),
    public.telegram_begin_delivery(bigint,uuid,uuid),
    public.telegram_finish_delivery(bigint,uuid,uuid,text,bigint),
    public.telegram_expire_deliveries(bigint),
    public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text),
    public.telegram_paid_references(bigint,bigint),
    public.telegram_test_database(),
    public.telegram_payment_conflicted(uuid),
    public.telegram_delivery_purchase(bigint,uuid),
    public.commerce_fulfill_scoped(uuid,uuid,text,text[],boolean,bigint) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.telegram_test_stock(uuid,text[]),
    public.telegram_lease_fulfillment(bigint),
    public.telegram_fulfill(bigint,uuid,uuid,uuid,text,text[]),
    public.telegram_fulfillment_retry(bigint,uuid,uuid),
    public.telegram_begin_delivery(bigint,uuid,uuid),
    public.telegram_finish_delivery(bigint,uuid,uuid,text,bigint),
    public.telegram_expire_deliveries(bigint),
    public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text),
    public.telegram_paid_references(bigint,bigint) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.telegram_notifications') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.telegram_notifications, public.telegram_notification_preferences, public.telegram_reminder_policy FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.telegram_checkout_labels(),
    public.telegram_owned_orders(bigint,bigint,text),
    public.telegram_recovery_status(bigint,uuid),
    public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text),
    public.telegram_customer_orders(bigint,bigint,text,text,integer),
    public.telegram_customer_packages(bigint,bigint,text,uuid,text,integer,text,text[]),
    public.telegram_reminder_preference(bigint,bigint,text,boolean),
    public.telegram_schedule_expiry(uuid),
    public.telegram_record_notification(),
    public.telegram_notification_useful(public.telegram_notifications),
    public.telegram_claim_notification(bigint),
    public.telegram_finish_notification(bigint,uuid,integer,text,bigint,integer),
    public.telegram_notification_read(integer,integer),
    public.telegram_fulfillment_retry_request(uuid,uuid,text[]),
    public.telegram_admin_checkouts(integer,integer) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text),
    public.telegram_customer_orders(bigint,bigint,text,text,integer),
    public.telegram_customer_packages(bigint,bigint,text,uuid,text,integer,text,text[]),
    public.telegram_reminder_preference(bigint,bigint,text,boolean),
    public.telegram_claim_notification(bigint),
    public.telegram_finish_notification(bigint,uuid,integer,text,bigint,integer),
    public.telegram_notification_read(integer,integer),
    public.telegram_fulfillment_retry_request(uuid,uuid,text[]),
    public.telegram_admin_checkouts(integer,integer) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.telegram_live_pilot') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.telegram_live_pilot, public.telegram_refunds FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.telegram_live_database(),public.telegram_realm_for_bot(bigint),
  public.telegram_verification(text),public.telegram_merchant(text,bigint),
  public.telegram_live_scope(bigint),public.telegram_live_invoice_rejected(bigint,uuid),
  public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text),
  public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text),
  public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text,text[]),
  public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text,text[]) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.telegram_live_scope(bigint),public.telegram_live_invoice_rejected(bigint,uuid),
      public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text),
      public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text),
      public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text,text[]) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.telegram_history_progress') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.telegram_history_progress, public.telegram_refund_observations FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.telegram_refund_revoke(uuid),public.telegram_request_refund(uuid,uuid),
  public.telegram_claim_refund(bigint),public.telegram_finish_refund(bigint,uuid,text),
  public.telegram_apply_refund_evidence(bigint),public.telegram_observe_refund(bigint,text,text,bigint,text,bigint,text,bigint),
  public.telegram_request_history_recheck(uuid),public.telegram_history_cursor(bigint),public.telegram_history_checkpoint(bigint,integer,text,text),public.telegram_pilot_status() FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.telegram_request_refund(uuid,uuid),public.telegram_claim_refund(bigint),
      public.telegram_finish_refund(bigint,uuid,text),public.telegram_apply_refund_evidence(bigint),
      public.telegram_observe_refund(bigint,text,text,bigint,text,bigint,text,bigint),
      public.telegram_request_history_recheck(uuid),public.telegram_history_cursor(bigint),public.telegram_history_checkpoint(bigint,integer,text,text),
      public.telegram_pilot_status() TO source_admin;
  END IF;
END $$;

-- Task 3.7 procurement: no table access; only the listed SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_jobs') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_suppliers, public.procurement_wallets, public.procurement_accounts, public.procurement_offers, public.procurement_policies, public.procurement_controls, public.procurement_control_events, public.procurement_quotes, public.procurement_intents, public.procurement_jobs, public.procurement_job_items, public.procurement_deliveries, public.procurement_attempts, public.procurement_delivery_conflicts, public.procurement_observations, public.procurement_holds, public.procurement_balances, public.procurement_worker_heartbeats, public.procurement_outbox, public.telegram_live_rollouts, public.source_recheck_settings, public.source_recheck_targets, public.source_recheck_attempts, public.source_recheck_results, public.source_evidence_renewals FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_guard_policy(),
    public.procurement_guard_offer(),
    public.procurement_environment_block(uuid),
    public.procurement_current_policy(uuid),
    public.procurement_policy_block(public.procurement_policies,uuid),
    public.procurement_sold(uuid),
    public.procurement_wallet_usage(uuid,text,bigint,uuid),
    public.procurement_cap_block(public.procurement_policies,uuid,integer,bigint,bigint,uuid),
    public.procurement_spendable(uuid,integer,uuid),
    public.procurement_new_reference(),
    public.procurement_open(public.procurement_intents,public.procurement_policies),
    public.telegram_current_rollout(bigint),
    public.telegram_rollout_block(bigint,bigint,uuid,bigint,text,uuid),
    public.telegram_live_path(bigint,bigint,uuid,bigint,text,boolean,uuid),
    public.telegram_reserve_core(bigint,bigint,uuid,text,text[],text,text,boolean,boolean,uuid),
    public.commerce_compatibility_base(uuid,uuid,text[],timestamptz,integer,timestamptz,integer),
    public.procurement_buyer_offer(uuid,text),
    public.procurement_admin_actor(uuid),
    public.procurement_finish_unsent(public.procurement_jobs,text,text),
    public.procurement_leased(uuid,text,bigint),
    public.procurement_note_charge(public.procurement_jobs,bigint),
    public.procurement_close_rejected(public.procurement_jobs),
    public.procurement_buyer_block(public.procurement_intents),
    public.procurement_send_block(public.procurement_jobs,text),
    public.procurement_safe_observation(text,jsonb),
    public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text,boolean),
    public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text,boolean),
    public.procurement_buyer_preparable(bigint,uuid,text),
    public.procurement_buyer_demand(bigint,bigint,uuid,text,text[],text,text,boolean),
    public.procurement_claim_event(bigint),
    public.procurement_finish_event(bigint,uuid,uuid,text),
    public.procurement_approve_policy(uuid,uuid,jsonb),
    public.procurement_revoke_policy(uuid,uuid),
    public.procurement_set_controls(uuid,boolean,boolean,text),
    public.procurement_connection_target(uuid),
    public.procurement_quote_target(uuid,uuid),
    public.procurement_record_quote(uuid,uuid,uuid,integer,bigint,bigint,bigint,bigint,text,text,timestamptz,timestamptz),
    public.procurement_create_batch(uuid,uuid,integer,bigint,text,timestamptz),
    public.procurement_cancel_job(uuid,uuid),
    public.procurement_overview(integer,text[]),
    public.procurement_job_detail(uuid),
    public.procurement_heartbeat(text,integer,text,text,text),
    public.procurement_claim(text,integer),
    public.procurement_gate(uuid,text,bigint,text),
    public.procurement_observe(uuid,text,bigint,text,jsonb),
    public.procurement_record_balance(uuid,text,bigint,bigint,text,timestamptz,text[]),
    public.procurement_prepare_dispatch(uuid,text,bigint,text[],jsonb,jsonb),
    public.procurement_record_dispatch(uuid,text,bigint,text,text,text,bigint),
    public.procurement_record_lookup(uuid,text,bigint,boolean,text,text,bigint,text,integer),
    public.procurement_store_delivery(uuid,text,bigint,text,text,text,uuid,text,text,text,timestamptz,bytea,bytea,bytea,text,text),
    public.procurement_import(uuid,text,bigint,text[],boolean),
    public.procurement_release(uuid,text,bigint,integer,text),
    public.procurement_extend(uuid,text,bigint,integer),
    public.procurement_maintain_intents(),
    public.source_recheck_guard_target(),
    public.source_recheck_current_settings(),
    public.source_recheck_threshold(integer),
    public.source_effective_evidence(uuid,timestamptz),
    public.source_recheck_healthy(uuid),
    public.source_recheck_window(integer),
    public.source_recheck_blocked(uuid),
    public.source_recheck_configure(boolean,integer,integer,integer,integer,integer),
    public.source_recheck_enroll(uuid,text,text),
    public.procurement_recheck_leased(uuid,text,bigint),
    public.procurement_recheck_status(integer),
    public.procurement_recheck_claim(text,integer),
    public.procurement_recheck_gate(uuid,text,bigint),
    public.procurement_recheck_record(uuid,text,bigint,text,text,timestamptz,timestamptz),
    public.procurement_recheck_release(uuid,text,bigint,integer) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text,boolean),
    public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text,boolean),
    public.procurement_buyer_preparable(bigint,uuid,text),
    public.procurement_buyer_demand(bigint,bigint,uuid,text,text[],text,text,boolean),
    public.procurement_claim_event(bigint),
    public.procurement_finish_event(bigint,uuid,uuid,text),
    public.procurement_approve_policy(uuid,uuid,jsonb),
    public.procurement_revoke_policy(uuid,uuid),
    public.procurement_set_controls(uuid,boolean,boolean,text),
    public.procurement_connection_target(uuid),
    public.procurement_quote_target(uuid,uuid),
    public.procurement_record_quote(uuid,uuid,uuid,integer,bigint,bigint,bigint,bigint,text,text,timestamptz,timestamptz),
    public.procurement_create_batch(uuid,uuid,integer,bigint,text,timestamptz),
    public.procurement_cancel_job(uuid,uuid),
    public.procurement_overview(integer,text[]),
    public.procurement_job_detail(uuid) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.sepay_orders') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.sepay_orders, public.sepay_transfers, public.sepay_transfer_dispositions, public.sepay_operator_events, public.sepay_refund_payouts FROM PUBLIC, source_admin;
    REVOKE ALL ON SEQUENCE public.sepay_operator_events_id_seq FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.sepay_order_result(public.sepay_orders,boolean),
      public.sepay_transfer_result(public.sepay_transfers,public.sepay_transfer_dispositions),
      public.sepay_refund_progress(text),
      public.sepay_release(uuid,timestamptz,boolean),
      public.sepay_expire(timestamptz),
      public.sepay_source(uuid,text[],timestamptz,timestamptz,public.commerce_orders,uuid),
      public.sepay_reserve(public.plan_versions,text,bigint,jsonb,timestamptz,timestamptz),
      public.sepay_match_reason(public.sepay_orders,public.sepay_transfers),
      public.sepay_grant(public.sepay_orders,uuid,text,text,text[]),
      public.sepay_checkout(text,jsonb) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.sepay_checkout(text,jsonb) TO source_admin;
  END IF;
END $$;

-- Task 3.8 supplier catalog and manual purchases: no table access; only SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_catalog_items') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_catalog_items, public.procurement_spend_settings, public.procurement_manual_purchases, public.procurement_manual_purchase_sources, public.procurement_catalog_events FROM PUBLIC, source_admin;
    REVOKE ALL ON SEQUENCE public.procurement_catalog_events_id_seq FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_offer_drift(uuid),
      public.procurement_clean_text(text,integer,boolean),
      public.procurement_spend_day(date,text),
      public.procurement_automatic_day_total(date,text,uuid),
      public.procurement_admin_save_supplier(uuid,uuid,jsonb),
      public.procurement_admin_add_account(uuid,uuid,jsonb),
      public.procurement_admin_save_catalog_item(uuid,uuid,jsonb),
      public.procurement_sync_catalog(uuid,uuid,jsonb,timestamptz),
      public.procurement_admin_create_offer(uuid,jsonb),
      public.procurement_admin_update_offer(uuid,uuid,jsonb),
      public.procurement_admin_set_spend(uuid,jsonb),
      public.procurement_record_manual_purchase(uuid,jsonb),
      public.procurement_link_manual_source(uuid,uuid,uuid),
      public.procurement_catalog_view(integer),
      public.procurement_catalog_target(uuid),
      public.procurement_manual_source_target(uuid,uuid,integer,text),
      public.procurement_import_manual_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text),
      public.procurement_offer_quantity_allowed(uuid,integer),
      public.procurement_guard_manual_source() FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.procurement_admin_save_supplier(uuid,uuid,jsonb),
      public.procurement_admin_add_account(uuid,uuid,jsonb),
      public.procurement_admin_save_catalog_item(uuid,uuid,jsonb),
      public.procurement_sync_catalog(uuid,uuid,jsonb,timestamptz),
      public.procurement_admin_create_offer(uuid,jsonb),
      public.procurement_admin_update_offer(uuid,uuid,jsonb),
      public.procurement_admin_set_spend(uuid,jsonb),
      public.procurement_record_manual_purchase(uuid,jsonb),
      public.procurement_catalog_view(integer),
      public.procurement_catalog_target(uuid),
      public.procurement_manual_source_target(uuid,uuid,integer,text),
      public.procurement_import_manual_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text) TO source_admin;
  END IF;
END $$;

-- Task 3.9 alerts, pilot allow-list and purchase guards: no table access; only SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_alerts') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_pilot_buyers, public.procurement_alert_recipients, public.procurement_alerts, public.procurement_alert_schedule FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_pilot_allowed(bigint,bigint),
      public.procurement_alert_enqueue(text,text,text,uuid,jsonb),
      public.procurement_alert_job_payload(uuid),
      public.procurement_alert_routine(text),
      public.procurement_job_alert(),
      public.procurement_source_alert(),
      public.procurement_alert_admission(uuid,text),
      public.procurement_quote_price_block(public.procurement_jobs,jsonb),
      public.procurement_guard_policy_vnd(),
      public.procurement_alert_scan(),
      public.procurement_alert_claim(),
      public.procurement_alert_finish(uuid,uuid,text,bigint,integer,text),
      public.procurement_alert_settings(uuid),
      public.procurement_alert_recipient_set(uuid,uuid,bigint,boolean),
      public.procurement_alert_test(uuid,uuid),
      public.procurement_pilot_list(uuid),
      public.procurement_pilot_set(uuid,uuid,bigint,bigint,boolean,text),
      public.procurement_resolution_block(public.procurement_jobs),
      public.procurement_resolution_balances(public.procurement_jobs),
      public.procurement_resolution_row(public.procurement_jobs),
      public.procurement_resolution_close(public.procurement_jobs,text,bigint,boolean),
      public.procurement_resolution_queue(uuid,integer,timestamptz,uuid),
      public.procurement_resolution_detail(uuid,uuid),
      public.procurement_job_source_target(uuid,uuid,integer,text),
      public.procurement_import_job_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text),
      public.procurement_resolve(uuid,uuid,uuid,jsonb),
      public.procurement_job_window_guard() FROM PUBLIC, source_admin;
    REVOKE ALL ON TABLE public.procurement_resolutions, public.procurement_job_sources FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.procurement_alert_scan(),
      public.procurement_alert_claim(),
      public.procurement_alert_finish(uuid,uuid,text,bigint,integer,text),
      public.procurement_alert_settings(uuid),
      public.procurement_alert_recipient_set(uuid,uuid,bigint,boolean),
      public.procurement_alert_test(uuid,uuid),
      public.procurement_pilot_list(uuid),
      public.procurement_pilot_set(uuid,uuid,bigint,bigint,boolean,text),
      public.procurement_resolution_queue(uuid,integer,timestamptz,uuid),
      public.procurement_resolution_detail(uuid,uuid),
      public.procurement_job_source_target(uuid,uuid,integer,text),
      public.procurement_import_job_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text),
      public.procurement_resolve(uuid,uuid,uuid,jsonb) TO source_admin;
  END IF;
END $$;

-- Task 3.10 connector profiles, bindings and native credit lots: no table access; only SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_connector_profiles') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_native_wallets, public.procurement_connector_profiles, public.procurement_connector_revisions, public.procurement_connector_reviews, public.procurement_account_bindings, public.procurement_credit_lots, public.procurement_credit_entries FROM PUBLIC, source_admin;
    REVOKE ALL ON SEQUENCE public.procurement_connector_reviews_id_seq, public.procurement_credit_entries_id_seq FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_connector_secret_free(jsonb),
      public.procurement_connector_capabilities_valid(jsonb),
      public.procurement_connector_hosts_valid(text[]),
      public.procurement_connector_approved(uuid,text,text),
      public.procurement_guard_binding(),
      public.procurement_job_pin_connector(),
      public.procurement_connector_revision_json(public.procurement_connector_revisions,boolean),
      public.procurement_connector_insert_revision(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_review_insert(uuid,public.procurement_connector_revisions,text,text,text,jsonb,boolean,text),
      public.procurement_connector_binding_json(public.procurement_account_bindings),
      public.procurement_credit_entry_guard(),
      public.procurement_credit_lock(uuid),
      public.procurement_credit_lot_balances(uuid),
      public.procurement_credit_allocate(uuid,bigint),
      public.procurement_credit_job_wallet(uuid),
      public.procurement_credit_job_state(uuid),
      public.procurement_connector_profile_create(uuid,uuid,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_revision_add(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_review_record(uuid,uuid,text,text,text,jsonb,boolean,text),
      public.procurement_connector_binding_activate(uuid,uuid,uuid,text,text),
      public.procurement_connector_binding_revoke(uuid,uuid,text),
      public.procurement_connector_list(uuid),
      public.procurement_connector_detail(uuid,uuid),
      public.procurement_native_wallet_declare(uuid,uuid,text,integer),
      public.procurement_credit_topup(uuid,uuid,jsonb),
      public.procurement_credit_correction(uuid,uuid,uuid,bigint,bigint,text),
      public.procurement_credit_manual_debit(uuid,uuid,uuid,bigint),
      public.procurement_credit_summary(uuid,uuid),
      public.procurement_job_connector(uuid),
      public.procurement_connector_read_test_record(uuid,text,boolean,jsonb),
      public.procurement_credit_reserve(uuid,bigint),
      public.procurement_credit_settle(uuid,bigint),
      public.procurement_credit_release(uuid) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.procurement_connector_profile_create(uuid,uuid,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_revision_add(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_review_record(uuid,uuid,text,text,text,jsonb,boolean,text),
      public.procurement_connector_binding_activate(uuid,uuid,uuid,text,text),
      public.procurement_connector_binding_revoke(uuid,uuid,text),
      public.procurement_connector_list(uuid),
      public.procurement_connector_detail(uuid,uuid),
      public.procurement_native_wallet_declare(uuid,uuid,text,integer),
      public.procurement_credit_topup(uuid,uuid,jsonb),
      public.procurement_credit_correction(uuid,uuid,uuid,bigint,bigint,text),
      public.procurement_credit_summary(uuid,uuid) TO source_admin;
  END IF;
END $$;

-- Task 3.10 W6: native balance evidence, connection tests and the wiring entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_connector_tests') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_native_balances, public.procurement_connector_tests FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_binding_block(uuid),
      public.procurement_job_binding_block(public.procurement_jobs),
      public.procurement_credit_low_alert(uuid,uuid,jsonb),
      public.procurement_credit_job_release(),
      public.procurement_profile_charge(public.procurement_jobs,text,bigint,bigint),
      public.procurement_supplier_read_pin(uuid),
      public.procurement_connector_tests_expire(),
      public.procurement_connector_test_json(public.procurement_connector_tests),
      public.procurement_credit_digest(date),
      public.procurement_credit_low_set(uuid,bigint),
      public.procurement_catalog_pin(uuid,uuid),
      public.procurement_record_manual_coin_purchase(uuid,jsonb,uuid,bigint),
      public.procurement_connector_test_request(uuid,uuid,text,text,uuid,text),
      public.procurement_connector_test_get(uuid,uuid),
      public.procurement_record_native_balance(uuid,text,bigint,bigint,text,timestamptz),
      public.procurement_credit_charge(uuid,text,bigint,bigint),
      public.procurement_credit_value(uuid,bigint),
      public.procurement_job_review(uuid,text,bigint,text),
      public.procurement_credential_rejected(uuid,text,bigint),
      public.procurement_credit_short(uuid,text,bigint,bigint),
      public.procurement_recheck_pin(text),
      public.procurement_connector_test_claim(text,integer),
      public.procurement_connector_test_finish(uuid,text,boolean,jsonb,jsonb) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.procurement_credit_low_set(uuid,bigint),
      public.procurement_catalog_pin(uuid,uuid),
      public.procurement_record_manual_coin_purchase(uuid,jsonb,uuid,bigint),
      public.procurement_connector_test_request(uuid,uuid,text,text,uuid,text),
      public.procurement_connector_test_get(uuid,uuid) TO source_admin;
  END IF;
END $$;

-- Task 3.10 W6 follow-up: queued supplier quotes and catalog syncs, Admin credit actions on coin jobs.
DO $$ BEGIN
  IF to_regclass('public.procurement_credit_requests') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_credit_requests, public.procurement_manual_debits FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_connector_request_limit(uuid),
      public.procurement_connector_request_error(text),
      public.procurement_resolution_coin(public.procurement_jobs,text,bigint,bigint),
      public.procurement_connector_quote_request(uuid,uuid,uuid,integer),
      public.procurement_catalog_sync_request(uuid,uuid),
      public.procurement_credit_resolve(uuid,uuid,uuid,jsonb),
      public.procurement_resolution_credit(uuid,uuid),
      public.procurement_connector_request_finish(uuid,text,boolean,jsonb),
      public.procurement_connector_request_gate(uuid,text) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.procurement_connector_quote_request(uuid,uuid,uuid,integer),
      public.procurement_catalog_sync_request(uuid,uuid),
      public.procurement_credit_resolve(uuid,uuid,uuid,jsonb),
      public.procurement_resolution_credit(uuid,uuid) TO source_admin;
  END IF;
END $$;

-- Task 3.10 W6c (W8 review): private helpers; fenced entry points only.
DO $$ BEGIN
  IF to_regprocedure('public.procurement_text_sensitive(text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.procurement_text_sensitive(text),
      public.procurement_connector_approval_block(public.procurement_connector_revisions,text,text),
      public.procurement_connector_eligibility(public.procurement_connector_revisions,text),
      public.procurement_denomination_matches(uuid,public.procurement_connector_revisions) FROM PUBLIC, source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.sepay_source_requests') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.sepay_source_requests FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.sepay_source_request(text,jsonb) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.sepay_source_request(text,jsonb) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.procurement_auto_imports') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_auto_imports FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_auto_import_claim(),
      public.procurement_auto_import_finish(uuid,text,uuid,text[],text,text) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.procurement_auto_import_claim(),
      public.procurement_auto_import_finish(uuid,text,uuid,text[],text,text) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.procurement_auto_approvals') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_auto_approve_rules, public.procurement_auto_approvals FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.procurement_auto_approve_set(uuid,uuid,boolean,boolean,boolean),
      public.procurement_auto_approve_view(), public.procurement_auto_approve_rule(uuid,text),
      public.procurement_auto_approve_claim(),
      public.procurement_auto_approve_finish(uuid,text,uuid,text,text) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.procurement_auto_approve_set(uuid,uuid,boolean,boolean,boolean),
      public.procurement_auto_approve_view(), public.procurement_auto_approve_claim(),
      public.procurement_auto_approve_finish(uuid,text,uuid,text,text) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.sepay_plan_prices') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.sepay_plan_prices FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.sepay_plan_price_set(uuid,uuid,integer,boolean), public.sepay_plan_price_list(),
      public.sepay_source_request_with_quote(text,jsonb) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.sepay_plan_price_set(uuid,uuid,integer,boolean), public.sepay_plan_price_list(),
      public.sepay_source_request_with_quote(text,jsonb) TO source_admin;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.sepay_autobuy_orders') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.sepay_autobuy_rules, public.sepay_autobuy_orders FROM PUBLIC, source_admin;
    REVOKE ALL ON FUNCTION public.sepay_autobuy_holder(uuid), public.sepay_autobuy_guard_reservation(), public.sepay_autobuy_holds(uuid), public.sepay_autobuy_view(public.sepay_autobuy_orders),
      public.sepay_autobuy_fail(public.sepay_autobuy_orders,text), public.sepay_autobuy(text,jsonb) FROM PUBLIC, source_admin;
    GRANT EXECUTE ON FUNCTION public.sepay_autobuy(text,jsonb) TO source_admin;
  END IF;
END $$;

COMMIT;
