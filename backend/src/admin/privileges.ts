import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

type TablePolicy=Record<string,Record<string,string[]|'*'>>;
const protectedTables: TablePolicy = {
  internal_real_grants: {},
  source_onboarding_remediations: {},
  internal_source_discoveries: {},
  source_intake: {},
  source_model_observations: {},
  checkout_policies: {},
  commerce_orders: {},
  commerce_order_events: {},
  commerce_expiration_retries: {},
  commerce_payment_facts: {},
  commerce_payment_events: {},
  commerce_fulfillments: {},
  commerce_delivery_keys: {},
  commerce_fulfillment_retries: {},
  subscription_executions: {},
  subscription_execution_outcomes: { },
  subscription_execution_finalizations: { },
  subscription_execution_retries: { },
  subscription_execution_usage: { },

  source_provider_policies: {},
  source_adapter_policies: {},
  source_upstream_accounts: {},
  source_allowance_units: {},
  source_identity_bindings: {},
  source_credential_revisions: {},
  source_capability_profiles: {},
  source_readiness: {},
  source_profile_plans: {},
  source_profile_models: {},
  source_profile_evidence: {},
  source_profile_reviews: {},
};
const adminPolicy: TablePolicy = {
  ...protectedTables,
  subscription_execution_usage: {SELECT:'*'},
  clients: {'SELECT':['id','name','active','created_at','updated_at'],'INSERT':'*','UPDATE':['name','active','updated_at']},
  api_keys: {'SELECT':['id','client_id','label','active','expires_at','revoked_at','created_at','policy_type','preferred_entitlement_id','auto_switch'],'INSERT':['id','client_id','key_hash','expires_at'],'UPDATE':['label','active','revoked_at','policy_type','preferred_entitlement_id','auto_switch']},
  sources: {'SELECT':['id','name','provider','base_url','source_type','assignment_mode','supported_models','status','expires_at','created_at','updated_at']},
  source_assignments: {'SELECT':'*'},
  api_requests: {'SELECT':'*'},
  schema_migrations: {'SELECT':['version','checksum']},
  admin_users: {'SELECT':['id','login','password_hash','display_name','role','active','created_at','updated_at','session_version']},
  admin_sessions: {'SELECT':'*','UPDATE':['revoked_at']},
  admin_audit_logs: {'SELECT':'*','INSERT':'*'},
  products: {'SELECT':['id','code','name','description','status','created_at','updated_at','category_id'],'UPDATE':['name','description','status','updated_at','category_id']},
  product_models: {'SELECT':'*','INSERT':['product_id','public_model_id','protocol','status'],'UPDATE':['status','updated_at']},
  source_model_mappings: {'SELECT':'*'},
  plans: {'SELECT':['id','product_id','code','name','status','created_at','updated_at','commercial_kind','service_tier_id','duration_seconds'],'UPDATE':['name','status','updated_at']},
  plan_versions: {'SELECT':['id','plan_id','product_id','version','credit_units','duration_seconds','price_amount','currency','publication_status','created_at','published_at','commercial_kind','service_tier_id','tier_snapshot','model_access_policy']},
  model_tariffs: {'SELECT':'*'},
  plan_version_models: {'SELECT':['plan_version_id','product_id','product_model_id','tariff_id','commercial_kind']},
  entitlements: {'SELECT':['id','client_id','plan_version_id','status','starts_at','expires_at','activated_at','revoked_at','balance_units','reserved_units','grant_reference','grant_reason','grant_actor','grant_immediate','created_at','commercial_kind']},
  credit_ledger: {'SELECT':'*'},
  credit_reservations: {},
  request_billing: {'SELECT':'*'},
  billing_evidence: {'SELECT':'*'},
  billing_resolutions: {'SELECT':'*'},

  categories: {'SELECT':['id','code','name','description','status','created_at','updated_at'],'INSERT':['code','name','description','status'],'UPDATE':['name','description','status','updated_at']},
  service_tiers: {'SELECT':['id','product_id','code','name','description','status','requirements','created_at','updated_at'],'UPDATE':['name','description','status','requirements','updated_at']},
  catalog_source_coverage: {'SELECT':'*'},
};
// Maintenance runtime can authenticate and read Customer-scoped historical Usage.
const gatewayPolicy: TablePolicy = {
  subscription_execution_usage: {SELECT:['request_id','customer_id','entitlement_id','outcome_reason','usage_state','persistence_state']},
  clients: {'SELECT':['id','active']},
  api_keys: {'SELECT':['id','client_id','key_hash','active','expires_at','revoked_at']},
  api_requests: {'SELECT':['id','client_id','api_key_id','endpoint','requested_model','status','http_status','input_tokens','output_tokens','total_tokens','duration_ms','created_at','completed_at','billing_status']},
  schema_migrations: {'SELECT':['version','checksum']},
  request_billing: {'SELECT':['request_id','charged_units']},
};
const functions = [
  ['public.source_lifecycle_history(uuid)',null,false],
  ['public.source_lifecycle_read(uuid)','admin',true],
  ['public.source_lifecycle_lock(uuid,text,text)',null,false],
  ['public.source_edit_metadata(uuid,text,jsonb)','admin',true],
  ['public.source_lifecycle_connection(uuid,text,uuid,boolean)','gateway',true],
  ['public.source_finish_lifecycle_validation(uuid,text,boolean,jsonb,text,bytea,bytea,bytea,text,text,text[],text)','admin',true],
  ['public.source_guard_credential_history()',null,false],
  ['public.source_delete_disposable(uuid,text)','admin',true],
  ['public.source_find_duplicate(text,uuid)','admin',true],
  ['public.source_record_intake(uuid,uuid,uuid,text)','admin',true],
  ['public.source_inventory_facts(uuid,boolean,text[],timestamptz)','admin',true],
  ['public.source_import_credential_exists(text)','admin',true],
  ['public.source_read_import_validation(uuid)','admin',true],
  ['public.source_import_validated(uuid,text,text,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,uuid,uuid,text,text[],text)','admin',true],
  ['public.source_begin_import_model_observation(uuid,uuid,uuid,text[])','gateway',true],
  ['public.source_begin_model_observation(uuid,uuid,uuid,text[])',null,true],
  ['public.source_finish_model_observation(uuid,uuid,uuid,text,text[])','admin',true],
  ['public.source_internal_real_resource(uuid)',null,false],
  ['public.source_claim_internal_discovery(uuid,uuid,uuid,text[])','gateway',true],
  ['public.source_finish_internal_discovery(uuid,uuid,text,integer)','gateway',true],
  ['public.source_remediate_internal_onboarding(uuid,uuid,uuid)','admin',true],
  ['public.internal_owner_authorization_valid(jsonb)',null,false],
  ['public.internal_owner_source(uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz,jsonb)',null,false],
  ['public.source_guard_internal_real_binding()',null,false],
  ['public.internal_real_profile(uuid,uuid,uuid,uuid,text,uuid,text,text[],timestamptz,timestamptz)',null,false],
  ['public.commerce_grant_internal_scoped(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb)',null,false],
  ['public.source_allocated_restore_target(uuid,text[],timestamptz)',null,false],
  ['public.source_can_restore_allocated(uuid,text[])','admin',true],
  ['public.source_restore_allocated(uuid,text,text[])','admin',true],
  ['public.admin_key_lifecycle(boolean,timestamptz,timestamptz,timestamptz)','admin',false],
  ['public.admin_subscription_lifecycle(text,timestamptz,timestamptz,boolean,timestamptz)','admin',false],
  ['public.admin_effective_access(uuid,uuid,uuid,text,text[])','admin',true],
  ['public.api_key_revocation_guard()',null,false],
  ['public.commerce_inventory_candidates(uuid,text[],timestamptz,integer,boolean,uuid,text)',null,false],
  ['public.commerce_complimentary_preflight(uuid,uuid,text[],text,integer,integer,uuid)','admin',true],
  ['public.commerce_complimentary_sources(uuid,text[],timestamptz,integer,uuid,text)',null,false],
  ['public.commerce_complimentary_preflight(uuid,uuid,text[],text)','admin',true],
  ['public.commerce_grant_complimentary(uuid,uuid,uuid,uuid,text,uuid,text,text[])','admin',true],
  ['public.commerce_grant_internal_real(uuid,uuid,uuid,text,uuid,uuid,text,text[],jsonb)','admin',true],
  ['public.subscription_admit_bounded(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean,integer,bigint)','gateway',true],
  ['public.commerce_reissue_key_operational(uuid,uuid,integer,uuid,uuid,text,text[],boolean)','admin',true],
  ['public.commerce_checkout_operational(uuid,uuid,text,text[])','admin',true],
  ['public.commerce_checkout_scoped(uuid,uuid,text,text[],boolean)',null,false],
  ['public.commerce_expose_operational(uuid,uuid,uuid,uuid,text[])','admin',true],
  ['public.commerce_expose_scoped(uuid,uuid,uuid,uuid,text[],boolean)',null,false],
  ['public.commerce_verify_payment_scoped(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid)',null,false],
  ['public.commerce_verify_payment_operational(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text,uuid)','admin',true],
  ['public.commerce_fulfill_operational(uuid,uuid,text,text[])','admin',true],
  ['public.commerce_fulfill_scoped(uuid,uuid,text,text[],boolean)',null,false],
  ['public.commerce_expire_operational(integer)','gateway',true],
  ['public.commerce_expire_scoped(integer,boolean)',null,false],
  ['public.commerce_grant_internal(uuid,uuid,uuid,text,uuid,uuid,text,text[])','admin',true],
  ['public.subscription_execution_candidate_scoped(uuid,uuid,uuid,text,text[],text)',null,false],
  ['public.subscription_admit_operational(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,boolean)','gateway',true],
  ['public.subscription_admit_scoped(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean,text)',null,false],
  ['public.subscription_dispatch_operational(uuid,uuid,uuid,text,text[],boolean)','gateway',true],
  ['public.subscription_dispatch_scoped(uuid,uuid,uuid,text,text[],text)',null,false],
  ['public.subscription_models_operational(uuid,uuid,text[],boolean)','gateway',true],
  ['public.subscription_models_scoped(uuid,uuid,text[],text)',null,false],
  ['public.subscription_record_operational(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint,bigint,bigint,text,boolean,text)','gateway',true],
  ['public.subscription_record_scoped(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint,boolean,bigint,bigint,text,boolean,text)',null,false],
  ['public.subscription_finalize_operational(uuid,uuid,uuid)','gateway',true],
  ['public.subscription_finalize_scoped(uuid,uuid,uuid,boolean)',null,false],
  ['public.subscription_recovery_candidates_operational(integer)','gateway',true],
  ['public.subscription_recovery_candidates_scoped(integer,boolean)',null,false],
  ['public.subscription_recover_operational(uuid)','gateway',true],
  ['public.subscription_recover_scoped(uuid,boolean)',null,false],
  ['public.subscription_retry_operational(uuid)','gateway',true],
  ['public.subscription_retry_scoped(uuid,boolean)',null,false],
  ['public.commerce_issue_restricted(uuid,uuid,uuid,text,text,text[],boolean)','admin',true],
  ['public.commerce_order_guard()',null,false],
  ['public.commerce_lock()',null,false],
  ['public.commerce_check_endpoints(text[])',null,false],
  ['public.commerce_lock_catalog(uuid)',null,false],
  ['public.commerce_catalog_available(uuid)',null,false],
  ['public.commerce_compatibility_at(uuid,uuid,text[],timestamptz,integer,timestamptz,integer)',null,false],
  ['public.commerce_quote(uuid,uuid,text[],boolean)',null,false],
  ['public.commerce_public_stock(uuid,text[])','admin',true],
  ['public.commerce_fixture_stock(uuid,text[])',null,true],
  ['public.commerce_order_summary(public.commerce_orders)',null,false],
  ['public.commerce_orders_read(uuid,integer,integer,boolean)','admin',true],
  ['public.commerce_checkout_fixture(uuid,uuid,text,text[])',null,true],
  ['public.commerce_close_reservation(public.commerce_orders,boolean,timestamptz)',null,false],
  ['public.commerce_expire_fixture(integer)',null,true],
  ['public.commerce_cancel_fixture(uuid,uuid,uuid)',null,true],
  ['public.commerce_expose_fixture(uuid,uuid,uuid,uuid,text[])',null,true],
  ['public.commerce_reconcile_fixture(uuid,uuid,uuid)',null,true],
  ['public.commerce_assert_fulfillment()',null,true],
  ['public.commerce_guard_delivery_key()',null,true],
  ['public.commerce_payment_result(public.commerce_payment_facts)',null,false],
  ['public.commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text)',null,true],
  ['public.commerce_fulfillment_result(public.commerce_fulfillments,boolean)',null,false],
  ['public.commerce_fulfill_fixture(uuid,uuid,text,text[])',null,true],
  ['public.commerce_fulfillment_status_fixture(uuid)',null,true],
  ['public.commerce_lease_fulfillment_fixture(integer,uuid)',null,true],
  ['public.commerce_note_fulfillment_failure_fixture(uuid,uuid)',null,true],
  ['public.commerce_assert_fulfillment_deadline()',null,true],
  ['public.commerce_classify_elapsed_fixture(uuid,uuid)',null,true],
  ['public.subscription_execution_guard()',null,false],
  ['public.subscription_execution_candidate(uuid,uuid,uuid,text,text[])',null,false],
  ['public.subscription_execution_lock_identity(uuid,uuid)',null,false],
  ['public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean)',null,true],
  ['public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[])',null,true],
  ['public.subscription_executions_read(integer,integer)','admin',true],
  ['public.subscription_record_fixture(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint)',null,true],
  ['public.subscription_apply_outcome(uuid,boolean)',null,false],
  ['public.subscription_finalize_fixture(uuid,uuid,uuid)',null,true],
  ['public.subscription_recovery_candidates_fixture(integer)',null,true],
  ['public.subscription_recover_fixture(uuid)',null,true],
  ['public.subscription_retry_fixture(uuid)',null,true],
  ['public.subscription_models_fixture(uuid,uuid,text[])',null,true],
  ['public.commerce_guard_delivery_history()',null,false],
  ['public.commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text)',null,true],
  ['public.commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean)',null,true],
  ['public.commerce_dashboard_orders(uuid,integer,integer,boolean,uuid)','admin',true],
  ['public.commerce_dashboard_fulfillment(text,uuid,integer,integer,uuid,uuid)','admin',true],
  ['public.commerce_source_allocations(uuid,integer,integer)','admin',true],
  ['public.admin_operations_executions(text,uuid,timestamptz,timestamptz,jsonb,integer,integer)','admin',true],
  ['public.admin_operations_source_health(uuid[])','admin',true],
  ['public.admin_operations_overview(timestamptz,timestamptz,text[])','admin',true],
  ['public.admin_operations_eligible_sources(text[])','admin',true],
  ['public.admin_operations_attention_orders(integer,integer,uuid)','admin',true],
  ['public.commerce_subscription_allocation(uuid,uuid)','admin',true],
  ['public.commerce_is_package_key(uuid,uuid)','admin',true],
  ['public.commerce_fulfillment_read(text,uuid,integer,integer)','admin',true],
  ['public.commerce_paid_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz)',null,false],
  ['public.commerce_candidates_fixture(uuid,uuid,text)',null,true],
  ['public.source_guard_allowance_identity()',null,false],
  ['public.source_guard_profile_shape()',null,false],
  ['public.source_track_credentials()',null,false],
  ['public.source_readiness_lock()',null,false],
  ['public.source_import_unverified(uuid,text,text,text,text,text[],timestamptz,integer,bytea,bytea,bytea,text,text)','admin',true],
  ['public.source_associate_identity(uuid,text,text,text,text,text,text,integer,uuid)','admin',true],
  ['public.source_submit_profile(uuid,uuid,uuid[],text[],text,text,timestamptz,uuid[],text[],uuid)','admin',true],
  ['public.source_evidence_current(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,integer)',null,false],
  ['public.source_submit_evidence(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid)','admin',true],
  ['public.source_review_profile(uuid,uuid,text,text,uuid)','admin',true],
  ['public.source_compatibility(uuid,uuid,text[])','admin',true],
  ['public.source_profile_history(uuid,integer,integer)','admin',true],
  ['public.source_disable(uuid)','admin',true],
  ['public.subscription_candidates(uuid,uuid,text)','gateway',true],
  ['public.subscription_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz)',null,false],
  ['public.billing_complete_evidence(uuid,uuid)',null,true],
  ['public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean)',null,true],
  ['public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean)',null,true],

  ['public.billing_guard_attribution()',null,false],
  ['public.billing_guard_exception()',null,false],
  ['public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[])',null,true],
  ['public.billing_claim(uuid,uuid)',null,true],
  ['public.billing_observe(uuid,uuid,text,bigint,bigint,text)',null,true],
  ['public.billing_finish(uuid,text,integer,integer,text)',null,true],
  ['public.billing_recover(integer)',null,true],
  ['public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint)',null,true],

  ['public.subscription_valid_requirements(jsonb)','admin',false],
  ['public.subscription_guard_identity()',null,false],
  ['public.subscription_guard_financial_insert()',null,false],
  ['public.subscription_require_category(uuid)','admin',false],
  ['public.subscription_guard_product_category()',null,false],
  ['public.subscription_create_product(uuid,text,text,text,text)','admin',true],
  ['public.subscription_require_tier(uuid,uuid)',null,false],
  ['public.subscription_create_tier(uuid,text,text,text,jsonb)','admin',true],
  ['public.subscription_create_plan(uuid,uuid,text,text,integer)','admin',true],
  ['public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[])','admin',true],
  ['public.subscription_grant_pending(uuid,uuid,text,text,uuid)',null,true],
  ['public.subscription_models_available(uuid,uuid)','admin',false],
  ['public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)',null,true],
  ['public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)','admin',true],
  ['public.revoke_admin_sessions_on_disable()',null,true],
  ['public.catalog_forbid_history_change()',null,false],
  ['public.catalog_guard_plan_version()',null,false],
  ['public.catalog_guard_plan_right()',null,false],
  ['public.catalog_guard_reservation()',null,false],
  ['public.catalog_number_ledger_entry()',null,false],
  ['public.catalog_eligible_sources(uuid,timestamptz,text[])','admin',false],
  ['public.catalog_covered_models(uuid,timestamptz,text[])','admin',false],
  ['public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[])',null,true],
  ['public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[])',null,true],
  ['public.catalog_retire_version(uuid,uuid)','admin',true],
  ['public.catalog_audit(uuid,text,uuid,jsonb)',null,false],
  ['public.catalog_activate(uuid,uuid,uuid,text[])',null,true],
  ['public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[])',null,true],
  ['public.catalog_revoke(uuid,uuid,text,uuid)','admin',true],
  ['public.catalog_adjust(uuid,uuid,text,bigint,text,uuid)',null,true],
  ['public.catalog_reserve(uuid,text,uuid,uuid,bigint)',null,true],
  ['public.catalog_finish_reservation(text,text,bigint)',null,true],
] as const;

type Queryable=Pick<Pool,'query'>;
const telegramPaymentFunctions = [
  'public.telegram_reserve(bigint,bigint,uuid,text,text[])',
  'public.telegram_dispatch(uuid,bigint)',
  'public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[])',
  'public.telegram_note_approval(bigint,text)',
  'public.telegram_observe(text,bigint,text,jsonb)',
  'public.telegram_attach_payment(uuid,uuid)',
  'public.telegram_checkout_maintenance(bigint)',
  'public.telegram_commerce_read(text,integer,integer)',
] as const;
const telegramPaymentTables = ['telegram_checkouts','telegram_payment_observations'];
const telegramFulfillmentFunctions = [
  ['public.telegram_test_stock(uuid,text[])',true],
  ['public.telegram_lease_fulfillment(bigint)',true],
  ['public.telegram_fulfill(bigint,uuid,uuid,uuid,text,text[])',true],
  ['public.telegram_fulfillment_retry(bigint,uuid,uuid)',true],
  ['public.telegram_begin_delivery(bigint,uuid,uuid)',true],
  ['public.telegram_finish_delivery(bigint,uuid,uuid,text,bigint)',true],
  ['public.telegram_expire_deliveries(bigint)',true],
  ['public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text)',true],
  ['public.telegram_paid_references(bigint,bigint)',true],
  ['public.telegram_test_database()',false],
  ['public.telegram_payment_conflicted(uuid)',false],
  ['public.telegram_delivery_purchase(bigint,uuid)',false],
  ['public.commerce_fulfill_scoped(uuid,uuid,text,text[],boolean,bigint)',false],
] as const;
const telegramFulfillmentTables = ['telegram_fulfillment_work','telegram_credential_deliveries'];


const telegramSelfServiceFunctions = [
  ['public.telegram_checkout_labels()',false],
  ['public.telegram_owned_orders(bigint,bigint,text)',false],
  ['public.telegram_recovery_status(bigint,uuid)',false],
  ['public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text)',true],
  ['public.telegram_customer_orders(bigint,bigint,text,text,integer)',true],
  ['public.telegram_customer_packages(bigint,bigint,text,uuid,text,integer,text,text[])',true],
  ['public.telegram_reminder_preference(bigint,bigint,text,boolean)',true],
  ['public.telegram_schedule_expiry(uuid)',false],
  ['public.telegram_record_notification()',false],
  ['public.telegram_notification_useful(public.telegram_notifications)',false],
  ['public.telegram_claim_notification(bigint)',true],
  ['public.telegram_finish_notification(bigint,uuid,integer,text,bigint,integer)',true],
  ['public.telegram_notification_read(integer,integer)',true],
  ['public.telegram_fulfillment_retry_request(uuid,uuid,text[])',true],
  ['public.telegram_admin_checkouts(integer,integer)',true],
] as const;
const telegramSelfServiceTables = ['telegram_notifications', 'telegram_notification_preferences', 'telegram_reminder_policy'];

const telegramPilotFunctions = [
  ['public.telegram_live_database()',false],
  ['public.telegram_realm_for_bot(bigint)',false],
  ['public.telegram_verification(text)',false],
  ['public.telegram_merchant(text,bigint)',false],
  ['public.telegram_live_scope(bigint)',true],
  ['public.telegram_live_invoice_rejected(bigint,uuid)',true],
  ['public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text)',true],
  ['public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text)',true],
  ['public.telegram_recover_key(bigint,bigint,text,uuid,uuid,text,text[])',false],
  ['public.telegram_confirm_recovery(bigint,bigint,text,integer,uuid,uuid,text,text[])',true],
] as const;
const telegramSettlementFunctions = [
  ['public.telegram_refund_revoke(uuid)',false],
  ['public.telegram_request_refund(uuid,uuid)',true],
  ['public.telegram_claim_refund(bigint)',true],
  ['public.telegram_finish_refund(bigint,uuid,text)',true],
  ['public.telegram_apply_refund_evidence(bigint)',true],
  ['public.telegram_observe_refund(bigint,text,text,bigint,text,bigint,text,bigint)',true],
  ['public.telegram_request_history_recheck(uuid)',true],
  ['public.telegram_history_cursor(bigint)',true],
  ['public.telegram_history_checkpoint(bigint,integer,text,text)',true],
  ['public.telegram_pilot_status()',true],
] as const;

const procurementFunctions = [
  ['public.procurement_guard_policy()',null,false],
  ['public.procurement_guard_offer()',null,false],
  ['public.procurement_environment_block(uuid)',null,false],
  ['public.procurement_current_policy(uuid)',null,false],
  ['public.procurement_policy_block(public.procurement_policies,uuid)',null,false],
  ['public.procurement_sold(uuid)',null,false],
  ['public.procurement_wallet_usage(uuid,text,bigint,uuid)',null,false],
  ['public.procurement_cap_block(public.procurement_policies,uuid,integer,bigint,bigint,uuid)',null,false],
  ['public.procurement_spendable(uuid,integer,uuid)',null,false],
  ['public.procurement_new_reference()',null,false],
  ['public.procurement_open(public.procurement_intents,public.procurement_policies)',null,false],
  ['public.telegram_current_rollout(bigint)',null,false],
  ['public.telegram_rollout_block(bigint,bigint,uuid,bigint,text,uuid)',null,false],
  ['public.telegram_live_path(bigint,bigint,uuid,bigint,text,boolean,uuid)',null,false],
  ['public.telegram_reserve_core(bigint,bigint,uuid,text,text[],text,text,boolean,boolean,uuid)',null,false],
  ['public.commerce_compatibility_base(uuid,uuid,text[],timestamptz,integer,timestamptz,integer)',null,false],
  ['public.procurement_buyer_offer(uuid,text)',null,false],
  ['public.procurement_admin_actor(uuid)',null,false],
  ['public.procurement_finish_unsent(public.procurement_jobs,text,text)',null,false],
  ['public.procurement_leased(uuid,text,bigint)',null,false],
  ['public.procurement_note_charge(public.procurement_jobs,bigint)',null,false],
  ['public.procurement_close_rejected(public.procurement_jobs)',null,false],
  ['public.procurement_buyer_block(public.procurement_intents)',null,false],
  ['public.procurement_send_block(public.procurement_jobs,text)',null,false],
  ['public.procurement_safe_observation(text,jsonb)',null,false],
  ['public.telegram_reserve(bigint,bigint,uuid,text,text[],text,text,boolean)','admin',true],
  ['public.telegram_authorize(bigint,bigint,uuid,text,bigint,text,text[],text,text,boolean)','admin',true],
  ['public.procurement_buyer_preparable(bigint,uuid,text)','admin',true],
  ['public.procurement_buyer_demand(bigint,bigint,uuid,text,text[],text,text,boolean)','admin',true],
  ['public.procurement_claim_event(bigint)','admin',true],
  ['public.procurement_finish_event(bigint,uuid,uuid,text)','admin',true],
  ['public.procurement_approve_policy(uuid,uuid,jsonb)','admin',true],
  ['public.procurement_revoke_policy(uuid,uuid)','admin',true],
  ['public.procurement_set_controls(uuid,boolean,boolean,text)','admin',true],
  ['public.procurement_connection_target(uuid)','admin',true],
  ['public.procurement_quote_target(uuid,uuid)','admin',true],
  ['public.procurement_record_quote(uuid,uuid,uuid,integer,bigint,bigint,bigint,bigint,text,text,timestamptz,timestamptz)','admin',true],
  ['public.procurement_create_batch(uuid,uuid,integer,bigint,text,timestamptz)','admin',true],
  ['public.procurement_cancel_job(uuid,uuid)','admin',true],
  ['public.procurement_overview(integer,text[])','admin',true],
  ['public.procurement_job_detail(uuid)','admin',true],
  ['public.procurement_heartbeat(text,integer,text,text,text)','worker',true],
  ['public.procurement_claim(text,integer)','worker',true],
  ['public.procurement_gate(uuid,text,bigint,text)','worker',true],
  ['public.procurement_observe(uuid,text,bigint,text,jsonb)','worker',true],
  ['public.procurement_record_balance(uuid,text,bigint,bigint,text,timestamptz,text[])','worker',true],
  ['public.procurement_prepare_dispatch(uuid,text,bigint,text[],jsonb,jsonb)','worker',true],
  ['public.procurement_record_dispatch(uuid,text,bigint,text,text,text,bigint)','worker',true],
  ['public.procurement_record_lookup(uuid,text,bigint,boolean,text,text,bigint,text,integer)','worker',true],
  ['public.procurement_store_delivery(uuid,text,bigint,text,text,text,uuid,text,text,text,timestamptz,bytea,bytea,bytea,text,text)','worker',true],
  ['public.procurement_import(uuid,text,bigint,text[],boolean)','worker',true],
  ['public.procurement_release(uuid,text,bigint,integer,text)','worker',true],
  ['public.procurement_extend(uuid,text,bigint,integer)','worker',true],
  ['public.procurement_maintain_intents()','worker',true],
  ['public.source_recheck_guard_target()',null,false],
  ['public.source_recheck_current_settings()',null,false],
  ['public.source_recheck_threshold(integer)',null,false],
  ['public.source_effective_evidence(uuid,timestamptz)',null,false],
  ['public.source_recheck_healthy(uuid)',null,false],
  ['public.source_recheck_window(integer)',null,false],
  ['public.source_recheck_blocked(uuid)',null,false],
  ['public.source_recheck_configure(boolean,integer,integer,integer,integer,integer)',null,false],
  ['public.source_recheck_enroll(uuid,text,text)',null,false],
  ['public.procurement_recheck_leased(uuid,text,bigint)',null,false],
  ['public.procurement_recheck_status(integer)',null,false],
  ['public.procurement_recheck_claim(text,integer)','worker',true],
  ['public.procurement_recheck_gate(uuid,text,bigint)','worker',true],
  ['public.procurement_recheck_record(uuid,text,bigint,text,text,timestamptz,timestamptz)','worker',true],
  ['public.procurement_recheck_release(uuid,text,bigint,integer)','worker',true],
] as const;
const procurementTables = ['procurement_suppliers','procurement_wallets','procurement_accounts','procurement_offers','procurement_policies','procurement_controls','procurement_control_events','procurement_quotes','procurement_intents','procurement_jobs','procurement_job_items','procurement_deliveries','procurement_attempts','procurement_delivery_conflicts','procurement_observations','procurement_holds','procurement_balances','procurement_worker_heartbeats','procurement_outbox','telegram_live_rollouts','source_recheck_settings','source_recheck_targets','source_recheck_attempts','source_recheck_results','source_evidence_renewals'];

const sepayFunctions = [
  ['public.sepay_order_result(public.sepay_orders,boolean)',null,false],
  ['public.sepay_transfer_result(public.sepay_transfers,public.sepay_transfer_dispositions)',null,false],
  ['public.sepay_refund_progress(text)',null,false],
  ['public.sepay_release(uuid,timestamptz,boolean)',null,false],
  ['public.sepay_expire(timestamptz)',null,false],
  ['public.sepay_source(uuid,text[],timestamptz,timestamptz,public.commerce_orders,uuid)',null,false],
  ['public.sepay_reserve(public.plan_versions,text,bigint,jsonb,timestamptz,timestamptz)',null,false],
  ['public.sepay_match_reason(public.sepay_orders,public.sepay_transfers)',null,false],
  ['public.sepay_grant(public.sepay_orders,uuid,text,text,text[])',null,false],
  ['public.sepay_checkout(text,jsonb)','admin',true],
] as const;
const sepayTables = ['sepay_orders', 'sepay_transfers', 'sepay_transfer_dispositions', 'sepay_operator_events', 'sepay_refund_payouts'];
const supplierCatalogFunctions = [
  ['public.procurement_offer_drift(uuid)',null,false],
  ['public.procurement_clean_text(text,integer,boolean)',null,false],
  ['public.procurement_spend_day(date,text)',null,false],
  ['public.procurement_automatic_day_total(date,text,uuid)',null,false],
  ['public.procurement_admin_save_supplier(uuid,uuid,jsonb)','admin',true],
  ['public.procurement_admin_add_account(uuid,uuid,jsonb)','admin',true],
  ['public.procurement_admin_save_catalog_item(uuid,uuid,jsonb)','admin',true],
  ['public.procurement_sync_catalog(uuid,uuid,jsonb,timestamptz)','admin',true],
  ['public.procurement_admin_create_offer(uuid,jsonb)','admin',true],
  ['public.procurement_admin_update_offer(uuid,uuid,jsonb)','admin',true],
  ['public.procurement_admin_set_spend(uuid,jsonb)','admin',true],
  ['public.procurement_record_manual_purchase(uuid,jsonb)','admin',true],
  ['public.procurement_link_manual_source(uuid,uuid,uuid)',null,true],
  ['public.procurement_catalog_view(integer)','admin',true],
  ['public.procurement_catalog_target(uuid)','admin',true],
  ['public.procurement_manual_source_target(uuid,uuid,integer,text)','admin',true],
  ['public.procurement_import_manual_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text)','admin',true],
  ['public.procurement_guard_manual_source()',null,true],
  ['public.procurement_offer_quantity_allowed(uuid,integer)',null,false],
] as const;
const supplierCatalogTables = ['procurement_catalog_items','procurement_spend_settings','procurement_manual_purchases',
  'procurement_manual_purchase_sources','procurement_catalog_events'];
const hardeningFunctions = [
  ['public.procurement_pilot_allowed(bigint,bigint)',null,false],
  ['public.procurement_alert_enqueue(text,text,text,uuid,jsonb)',null,false],
  ['public.procurement_alert_job_payload(uuid)',null,false],
  ['public.procurement_alert_routine(text)',null,false],
  ['public.procurement_job_alert()',null,true],
  ['public.procurement_source_alert()',null,true],
  ['public.procurement_alert_admission(uuid,text)',null,false],
  ['public.procurement_quote_price_block(public.procurement_jobs,jsonb)',null,false],
  ['public.procurement_guard_policy_vnd()',null,false],
  ['public.procurement_alert_scan()','admin',true],
  ['public.procurement_alert_claim()','admin',true],
  ['public.procurement_alert_finish(uuid,uuid,text,bigint,integer,text)','admin',true],
  ['public.procurement_alert_settings(uuid)','admin',true],
  ['public.procurement_alert_recipient_set(uuid,uuid,bigint,boolean)','admin',true],
  ['public.procurement_alert_test(uuid,uuid)','admin',true],
  ['public.procurement_pilot_list(uuid)','admin',true],
  ['public.procurement_pilot_set(uuid,uuid,bigint,bigint,boolean,text)','admin',true],
  ['public.procurement_resolution_block(public.procurement_jobs)',null,false],
  ['public.procurement_resolution_balances(public.procurement_jobs)',null,false],
  ['public.procurement_resolution_row(public.procurement_jobs)',null,false],
  ['public.procurement_resolution_close(public.procurement_jobs,text,bigint,boolean)',null,false],
  ['public.procurement_job_window_guard()',null,false],
  ['public.procurement_resolution_queue(uuid,integer,timestamptz,uuid)','admin',true],
  ['public.procurement_resolution_detail(uuid,uuid)','admin',true],
  ['public.procurement_job_source_target(uuid,uuid,integer,text)','admin',true],
  ['public.procurement_import_job_source(uuid,uuid,integer,uuid,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,text[],text)','admin',true],
  ['public.procurement_resolve(uuid,uuid,uuid,jsonb)','admin',true],
] as const;
const hardeningTables = ['procurement_pilot_buyers','procurement_alert_recipients','procurement_alerts','procurement_alert_schedule',
  'procurement_resolutions','procurement_job_sources'];
const connectorFunctions = [
  ['public.procurement_connector_secret_free(jsonb)',null,false],
  ['public.procurement_connector_capabilities_valid(jsonb)',null,false],
  ['public.procurement_connector_hosts_valid(text[])',null,false],
  ['public.procurement_connector_approved(uuid,text,text)',null,false],
  ['public.procurement_guard_binding()',null,false],
  ['public.procurement_job_pin_connector()',null,false],
  ['public.procurement_connector_revision_json(public.procurement_connector_revisions,boolean)',null,false],
  ['public.procurement_connector_insert_revision(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[])',null,false],
  ['public.procurement_connector_review_insert(uuid,public.procurement_connector_revisions,text,text,text,jsonb,boolean,text)',null,false],
  ['public.procurement_connector_binding_json(public.procurement_account_bindings)',null,false],
  ['public.procurement_credit_entry_guard()',null,false],
  ['public.procurement_credit_lock(uuid)',null,false],
  ['public.procurement_credit_lot_balances(uuid)',null,false],
  ['public.procurement_credit_allocate(uuid,bigint)',null,false],
  ['public.procurement_credit_job_wallet(uuid)',null,false],
  ['public.procurement_credit_job_state(uuid)',null,false],
  ['public.procurement_connector_profile_create(uuid,uuid,jsonb,text,integer,text,jsonb,text[])','admin',true],
  ['public.procurement_connector_revision_add(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[])','admin',true],
  ['public.procurement_connector_review_record(uuid,uuid,text,text,text,jsonb,boolean,text)','admin',true],
  ['public.procurement_connector_binding_activate(uuid,uuid,uuid,text,text)','admin',true],
  ['public.procurement_connector_binding_revoke(uuid,uuid,text)','admin',true],
  ['public.procurement_connector_list(uuid)','admin',true],
  ['public.procurement_connector_detail(uuid,uuid)','admin',true],
  ['public.procurement_native_wallet_declare(uuid,uuid,text,integer)','admin',true],
  ['public.procurement_credit_topup(uuid,uuid,jsonb)','admin',true],
  ['public.procurement_credit_correction(uuid,uuid,uuid,bigint,bigint,text)','admin',true],
  ['public.procurement_credit_manual_debit(uuid,uuid,uuid,bigint)',null,false],
  ['public.procurement_credit_summary(uuid,uuid)','admin',true],
  ['public.procurement_job_connector(uuid)','worker',true],
  ['public.procurement_connector_read_test_record(uuid,text,boolean,jsonb)',null,false],
  ['public.procurement_credit_reserve(uuid,bigint)',null,false],
  ['public.procurement_credit_settle(uuid,bigint)',null,false],
  ['public.procurement_credit_release(uuid)',null,false],
  // Task 3.10 W6: wiring, coin valuation and connector tests.
  ['public.procurement_binding_block(uuid)',null,false],
  ['public.procurement_job_binding_block(public.procurement_jobs)',null,false],
  ['public.procurement_credit_low_alert(uuid,uuid,jsonb)',null,false],
  ['public.procurement_credit_job_release()',null,false],
  ['public.procurement_profile_charge(public.procurement_jobs,text,bigint,bigint)',null,false],
  ['public.procurement_supplier_read_pin(uuid)',null,false],
  ['public.procurement_connector_tests_expire()',null,false],
  ['public.procurement_connector_test_json(public.procurement_connector_tests)',null,false],
  ['public.procurement_credit_digest(date)',null,false],
  ['public.procurement_credit_low_set(uuid,bigint)','admin',true],
  ['public.procurement_catalog_pin(uuid,uuid)','admin',true],
  ['public.procurement_record_manual_coin_purchase(uuid,jsonb,uuid,bigint)','admin',true],
  ['public.procurement_connector_test_request(uuid,uuid,text,text,uuid,text)','admin',true],
  ['public.procurement_connector_test_get(uuid,uuid)','admin',true],
  ['public.procurement_record_native_balance(uuid,text,bigint,bigint,text,timestamptz)','worker',true],
  ['public.procurement_credit_value(uuid,bigint)','worker',true],
  ['public.procurement_credit_charge(uuid,text,bigint,bigint)',null,true],
  ['public.procurement_job_review(uuid,text,bigint,text)','worker',true],
  ['public.procurement_credential_rejected(uuid,text,bigint)','worker',true],
  ['public.procurement_credit_short(uuid,text,bigint,bigint)','worker',true],
  ['public.procurement_recheck_pin(text)','worker',true],
  ['public.procurement_connector_test_claim(text,integer)','worker',true],
  ['public.procurement_connector_test_finish(uuid,text,boolean,jsonb,jsonb)','worker',true],
  // Task 3.10 W6 follow-up.
  ['public.procurement_connector_request_limit(uuid)',null,false],
  ['public.procurement_connector_request_error(text)',null,false],
  ['public.procurement_resolution_coin(public.procurement_jobs,text,bigint,bigint)',null,false],
  ['public.procurement_connector_quote_request(uuid,uuid,uuid,integer)','admin',true],
  ['public.procurement_catalog_sync_request(uuid,uuid)','admin',true],
  ['public.procurement_credit_resolve(uuid,uuid,uuid,jsonb)','admin',true],
  ['public.procurement_resolution_credit(uuid,uuid)','admin',true],
  ['public.procurement_connector_request_finish(uuid,text,boolean,jsonb)','worker',true],
  ['public.procurement_connector_request_gate(uuid,text)','worker',true],
  // Task 3.10 W6c (W8 review).
  ['public.procurement_text_sensitive(text)',null,false],
  ['public.procurement_connector_approval_block(public.procurement_connector_revisions,text,text)',null,false],
  ['public.procurement_connector_eligibility(public.procurement_connector_revisions,text)',null,false],
  ['public.procurement_denomination_matches(uuid,public.procurement_connector_revisions)',null,false],
] as const;
const connectorTables = ['procurement_native_wallets','procurement_connector_profiles','procurement_connector_revisions','procurement_connector_reviews','procurement_account_bindings','procurement_credit_lots','procurement_credit_entries',
  'procurement_native_balances','procurement_connector_tests','procurement_credit_requests',
  'procurement_manual_debits'];

export function validateAdminPrivileges(pool: Queryable, requireTelegram = false, requirePayments = false, requireSelfService = false) {
  return validatePrivileges(pool,'admin',adminPolicy,requireTelegram,requirePayments,requireSelfService);
}
export async function validateGatewayPrivileges(pool: Queryable) {
  await validatePrivileges(pool,'gateway',gatewayPolicy);
}
// The procurement worker has no table access: only its fenced SECURITY DEFINER entry points.
export async function validateProcurementWorkerPrivileges(pool: Queryable) {
  await validatePrivileges(pool,'worker',{schema_migrations:{SELECT:['version','checksum']}},false,false,false,true);
}

async function validatePrivileges(pool: Queryable, role: 'admin' | 'gateway' | 'worker', policy: TablePolicy,
  requireTelegram = false, requirePayments = false, requireSelfService = false, requireProcurement = false) {
  const sourceMigrations=['015_source_identity_compatibility.sql','016_legacy_identity_review_safety.sql','017_dynamic_inventory_reservations.sql','018_expiration_worker_reliability.sql','019_dedicated_allocation_fulfillment.sql','020_fulfillment_safety.sql','021_subscription_execution_admission.sql','022_execution_admission_safety.sql','023_subscription_monitoring.sql','024_subscription_monitoring_safety.sql','025_operational_gateway.sql','026_internal_real_authorization.sql','027_simplified_source_onboarding.sql','028_source_driven_model_access.sql','029_source_inventory_discovery.sql','030_validated_source_import.sql','031_source_lifecycle.sql','032_commerce_dashboard_reads.sql','033_inherited_https_acceptance.sql','034_source_allocation_read.sql'];
  sourceMigrations.push('035_operations_monitoring.sql','036_complimentary_grants.sql','037_operator_timezone.sql','038_optional_catalog_codes.sql','039_grant_source_selection.sql','040_lifecycle_access.sql');
  const identityMigration='041_telegram_customer_identity.sql';
  const paymentMigration='042_telegram_stars_checkout.sql';
  const fulfillmentMigration='043_telegram_fulfillment.sql';
  const selfServiceMigration='044_telegram_self_service.sql';
  const sourceStatusMigration='045_telegram_package_source_status.sql';
  const pilotMigration='046_telegram_commercial_pilot.sql';
  const settlementMigration='047_telegram_settlement_safety.sql';
  const procurementMigration='048_procurement_core.sql';
  const sepayMigration='049_sepay_checkout.sql';
  const supplierCatalogMigration='050_supplier_catalog.sql';
  const hardeningMigration='051_procurement_hardening.sql';
  const connectorMigration='052_connector_profiles.sql';
  const requestsMigration='053_sepay_source_requests.sql';
  const autoImportMigration='054_procurement_auto_import.sql';
  const autoApproveMigration='055_procurement_auto_approve.sql';
  const sepayPricesMigration='056_sepay_plan_prices.sql';
  const autoBuyMigration='057_sepay_autobuy.sql';
  const migrations=await pool.query(`SELECT version,CASE WHEN version=ANY($1::text[]) OR version IN ($2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) THEN checksum END AS checksum,
    to_regclass('public.sepay_autobuy_rules') IS NOT NULL OR to_regclass('public.sepay_autobuy_orders') IS NOT NULL AS auto_buy_schema,
    to_regclass('public.sepay_plan_prices') IS NOT NULL OR to_regprocedure('public.sepay_plan_price_list()') IS NOT NULL
      OR to_regprocedure('public.sepay_plan_price_set(uuid,uuid,integer,boolean)') IS NOT NULL
      OR to_regprocedure('public.sepay_source_request_with_quote(text,jsonb)') IS NOT NULL AS sepay_prices_schema,
    to_regclass('public.procurement_auto_approve_rules') IS NOT NULL OR to_regclass('public.procurement_auto_approvals') IS NOT NULL AS auto_approve_schema,
    to_regclass('public.procurement_auto_imports') IS NOT NULL OR to_regprocedure('public.procurement_auto_import_claim()') IS NOT NULL AS auto_import_schema,
    to_regclass('public.sepay_source_requests') IS NOT NULL OR to_regprocedure('public.sepay_source_request(text,jsonb)') IS NOT NULL AS requests_schema,
    to_regclass('public.procurement_connector_profiles') IS NOT NULL AS connector_schema,
    to_regclass('public.procurement_alerts') IS NOT NULL AS hardening_schema,
    to_regclass('public.procurement_catalog_items') IS NOT NULL AS supplier_catalog_schema,
    to_regclass('public.sepay_orders') IS NOT NULL OR to_regprocedure('public.sepay_checkout(text,jsonb)') IS NOT NULL AS sepay_schema,
    to_regclass('public.procurement_jobs') IS NOT NULL OR to_regclass('public.telegram_live_rollouts') IS NOT NULL AS procurement_schema,
    current_database()='shop_tns_telegram_pilot' AS pilot_database,
    to_regclass('public.telegram_live_pilot') IS NOT NULL OR to_regclass('public.telegram_refunds') IS NOT NULL AS pilot_schema,
    to_regclass('public.telegram_history_progress') IS NOT NULL OR to_regclass('public.telegram_refund_observations') IS NOT NULL AS settlement_schema,
    to_regclass('public.telegram_customer_identities') IS NOT NULL AS identity_table,
    to_regclass('public.telegram_checkouts') IS NOT NULL OR to_regclass('public.telegram_payment_observations') IS NOT NULL
      OR to_regprocedure('public.telegram_commerce_read(text,integer,integer)') IS NOT NULL AS payment_schema,
    to_regclass('public.telegram_fulfillment_work') IS NOT NULL OR to_regclass('public.telegram_credential_deliveries') IS NOT NULL
      OR to_regprocedure('public.telegram_test_stock(uuid,text[])') IS NOT NULL AS fulfillment_schema,
    to_regclass('public.telegram_notifications') IS NOT NULL OR to_regclass('public.telegram_notification_preferences') IS NOT NULL
      OR to_regclass('public.telegram_reminder_policy') IS NOT NULL
      OR to_regprocedure('public.telegram_customer_orders(bigint,bigint,text,text,integer)') IS NOT NULL AS self_service_schema
    FROM public.schema_migrations
    WHERE version IN ('011_subscription_catalog.sql','012_subscription_commercial_eligibility.sql',
      '013_subscription_gateway_foundation.sql','014_legacy_fulfillment_deactivation.sql') OR version=ANY($1::text[]) OR version IN ($2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [sourceMigrations,identityMigration,paymentMigration,fulfillmentMigration,selfServiceMigration,sourceStatusMigration,pilotMigration,settlementMigration,procurementMigration,sepayMigration,supplierCatalogMigration,hardeningMigration,connectorMigration,requestsMigration,autoImportMigration,autoApproveMigration,sepayPricesMigration,autoBuyMigration]);
  const identityApplied=migrations.rows.some(row=>row.version===identityMigration);
  if (requireTelegram || identityApplied || migrations.rows.some(row=>row.identity_table)) {
    if (!identityApplied || !migrations.rows[0].identity_table) {
      throw new Error('Application privilege validation requires migration 041 and the Telegram identity table');
    }
    sourceMigrations.push(identityMigration);
  }
  const paymentApplied=migrations.rows.some(row=>row.version===paymentMigration);
  if (requirePayments || paymentApplied || migrations.rows.some(row=>row.payment_schema)) {
    if (!paymentApplied || !identityApplied) throw new Error('Telegram payment privilege validation requires migration 042');
    sourceMigrations.push(paymentMigration);
  }
  const fulfillmentApplied=migrations.rows.some(row=>row.version===fulfillmentMigration);
  if (requirePayments || fulfillmentApplied || migrations.rows.some(row=>row.fulfillment_schema)) {
    if (!fulfillmentApplied || !paymentApplied) throw new Error('Telegram fulfillment privilege validation requires migration 043');
    sourceMigrations.push(fulfillmentMigration);
  }
  const selfServiceApplied=migrations.rows.some(row=>row.version===selfServiceMigration);
  if (requireSelfService || selfServiceApplied || migrations.rows.some(row=>row.self_service_schema)) {
    if (!selfServiceApplied || !fulfillmentApplied) throw new Error('Telegram self-service requires migration 044');
    sourceMigrations.push(selfServiceMigration);
  }
  const sourceStatusApplied=migrations.rows.some(row=>row.version===sourceStatusMigration);
  if (requireSelfService || sourceStatusApplied) {
    if (!sourceStatusApplied || !selfServiceApplied) throw new Error('Telegram package Source status requires migration 045');
    sourceMigrations.push(sourceStatusMigration);
  }
  const pilotApplied=migrations.rows.some(row=>row.version===pilotMigration);
  const settlementApplied=migrations.rows.some(row=>row.version===settlementMigration);
  if (pilotApplied || migrations.rows.some(row=>row.pilot_database || row.pilot_schema)) {
    if (!pilotApplied || !sourceStatusApplied) throw new Error('Controlled Telegram pilot requires migration 046');
    sourceMigrations.push(pilotMigration);
  }
  if (settlementApplied || migrations.rows.some(row=>row.pilot_database || row.settlement_schema)) {
    if (!settlementApplied || !pilotApplied) throw new Error('Telegram settlement requires migration 047');
    sourceMigrations.push(settlementMigration);
  }
  const procurementApplied=migrations.rows.some(row=>row.version===procurementMigration);
  if (requireProcurement || procurementApplied || migrations.rows.some(row=>row.procurement_schema)) {
    if (!procurementApplied || !settlementApplied) throw new Error('Procurement requires migration 048');
    sourceMigrations.push(procurementMigration);
  }
  const sepayApplied=migrations.rows.some(row=>row.version===sepayMigration);
  if (sepayApplied || migrations.rows.some(row=>row.sepay_schema)) {
    if (!sepayApplied || !procurementApplied) throw new Error('SePay checkout requires migration 049');
    sourceMigrations.push(sepayMigration);
  }
  const supplierCatalogApplied=migrations.rows.some(row=>row.version===supplierCatalogMigration);
  if (supplierCatalogApplied || migrations.rows.some(row=>row.supplier_catalog_schema)) {
    if (!supplierCatalogApplied || !sepayApplied) throw new Error('Supplier catalog requires migration 050');
    sourceMigrations.push(supplierCatalogMigration);
  }
  const hardeningApplied=migrations.rows.some(row=>row.version===hardeningMigration);
  if (hardeningApplied || migrations.rows.some(row=>row.hardening_schema)) {
    if (!hardeningApplied || !supplierCatalogApplied) throw new Error('Procurement hardening requires migration 051');
    sourceMigrations.push(hardeningMigration);
  }
  const connectorApplied=migrations.rows.some(row=>row.version===connectorMigration);
  if (connectorApplied || migrations.rows.some(row=>row.connector_schema)) {
    if (!connectorApplied || !hardeningApplied) throw new Error('Connector profiles require migration 052');
    sourceMigrations.push(connectorMigration);
  }
  const requestsApplied=migrations.rows.some(row=>row.version===requestsMigration);
  if (requestsApplied || migrations.rows.some(row=>row.requests_schema)) {
    if (!requestsApplied || !sepayApplied) throw new Error('SePay source requests require migration 053');
    sourceMigrations.push(requestsMigration);
  }
  const autoImportApplied=migrations.rows.some(row=>row.version===autoImportMigration);
  if (autoImportApplied || migrations.rows.some(row=>row.auto_import_schema)) {
    if (!autoImportApplied || !hardeningApplied) throw new Error('Procurement auto import requires migration 054');
    sourceMigrations.push(autoImportMigration);
  }
  const autoApproveApplied=migrations.rows.some(row=>row.version===autoApproveMigration);
  if (autoApproveApplied || migrations.rows.some(row=>row.auto_approve_schema)) {
    if (!autoApproveApplied || !autoImportApplied) throw new Error('Procurement auto approval requires migration 055');
    sourceMigrations.push(autoApproveMigration);
  }
  const sepayPricesApplied=migrations.rows.some(row=>row.version===sepayPricesMigration);
  if (sepayPricesApplied || migrations.rows.some(row=>row.sepay_prices_schema)) {
    if (!sepayPricesApplied || !requestsApplied) throw new Error('SePay plan prices require migration 056');
    sourceMigrations.push(sepayPricesMigration);
  }
  const autoBuyApplied=migrations.rows.some(row=>row.version===autoBuyMigration);
  if (autoBuyApplied || migrations.rows.some(row=>row.auto_buy_schema)) {
    if (!autoBuyApplied || !autoApproveApplied || !requestsApplied) throw new Error('SePay auto-buy requires migration 057');
    sourceMigrations.push(autoBuyMigration);
  }
  if (migrations.rowCount!==4+sourceMigrations.length) throw new Error('Application privilege validation requires migrations 011 through 040');
  await Promise.all(sourceMigrations.map(async file=>{
    const bytes=await readFile(new URL('../../migrations/'+file,import.meta.url));
    if (migrations.rows.find(row=>row.version===file)?.checksum!==createHash('sha256').update(bytes).digest('hex'))
      throw new Error('Application privilege validation requires the recorded migration '+file.slice(0,3)+' checksum');
  }));
  const telegramTable='telegram_customer_identities';
  const tables=Object.keys(adminPolicy);
  const telegramProtectedTables = [
    ...(paymentApplied ? telegramPaymentTables : []), ...(fulfillmentApplied ? telegramFulfillmentTables : []),
    ...(selfServiceApplied ? telegramSelfServiceTables : []),
    ...(pilotApplied ? ['telegram_live_pilot','telegram_refunds'] : []),
    ...(settlementApplied ? ['telegram_history_progress','telegram_refund_observations'] : []),
    ...(procurementApplied ? procurementTables : []),
    ...(sepayApplied ? sepayTables : []), ...(requestsApplied ? ['sepay_source_requests'] : []),
    ...(supplierCatalogApplied ? supplierCatalogTables : []),
    ...(hardeningApplied ? hardeningTables : []),
    ...(connectorApplied ? connectorTables : []),
    ...(autoImportApplied ? ['procurement_auto_imports'] : []),
    ...(autoApproveApplied ? ['procurement_auto_approve_rules','procurement_auto_approvals'] : []),
    ...(sepayPricesApplied ? ['sepay_plan_prices'] : []),
    ...(autoBuyApplied ? ['sepay_autobuy_rules','sepay_autobuy_orders'] : []),
  ];
  tables.push(...telegramProtectedTables);
  if (identityApplied) {
    tables.push(telegramTable);
    const identityColumns=['telegram_user_id','customer_id'];
    if (role==='admin') policy={...policy,[telegramTable]:{SELECT:identityColumns,INSERT:identityColumns}};
  }
  const flags=await pool.query(`
    SELECT r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
      OR EXISTS (SELECT 1 FROM pg_class WHERE relowner=r.oid)
      OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner=r.oid)
      OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
      OR EXISTS (SELECT 1 FROM pg_database WHERE datdba=r.oid)
      OR has_database_privilege(current_user,current_database(),'CREATE,TEMP')
      OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
        AND has_schema_privilege(current_user,oid,'CREATE')) AS unsafe
    FROM pg_roles r WHERE rolname=current_user
  `);
  if (flags.rows[0]?.unsafe!==false) throw new Error('Application database role must be restricted; apply explicit grants');

  const rows=(await pool.query(`
    SELECT c.relname,a.attname,p.operation,
      has_column_privilege(current_user,c.oid,a.attnum,p.operation) AS allowed,
      has_column_privilege(current_user,c.oid,a.attnum,p.operation||' WITH GRANT OPTION') AS grantable,
      EXISTS (SELECT 1 FROM aclexplode(a.attacl) WHERE grantee=0) AS public_acl
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    WHERE n.nspname='public' AND c.relname=ANY($1) AND a.attnum>0 AND NOT a.attisdropped
  `,[tables])).rows;
  if (new Set(rows.map(row=>row.relname)).size!==tables.length) throw new Error('Application privilege validation requires the complete application schema');
  for (const row of rows) {
    const permitted=policy[row.relname]?.[row.operation];
    if (row.public_acl || row.grantable || row.allowed!==(permitted==='*' || (permitted?.includes(row.attname) ?? false))) {
      throw new Error('Application database role must be restricted; column privileges mismatch');
    }
  }

  const classes=await pool.query(`
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND CASE WHEN c.relkind='S'
      THEN has_sequence_privilege(current_user,c.oid,'SELECT,USAGE,UPDATE')
      ELSE c.relname=ANY($1) AND (
        (c.relname=ANY($2) AND c.relowner<>(SELECT relowner FROM pg_class WHERE oid='public.schema_migrations'::regclass))
        OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
        OR CASE WHEN current_setting('server_version_num')::integer>=170000
          THEN has_table_privilege(current_user,c.oid,'MAINTAIN') ELSE false END
        OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) WHERE grantee=0)
      )
    END LIMIT 1
  `,[tables,[...Object.keys(protectedTables),...(identityApplied ? [telegramTable] : []),
    ...telegramProtectedTables]]);
  if (classes.rowCount) throw new Error('Application database role must be restricted; excessive table or sequence privileges');

  const telegramFunctions: ReadonlyArray<readonly [string, boolean]> = [
    ...(paymentApplied ? telegramPaymentFunctions.map(signature=>[signature,true] as const) : []),
    ...(fulfillmentApplied ? telegramFulfillmentFunctions : []),
    ...(selfServiceApplied ? telegramSelfServiceFunctions : []),
    ...(pilotApplied ? telegramPilotFunctions : []),
    ...(settlementApplied ? telegramSettlementFunctions : []),
  ];
  const ownFunctions: ReadonlyArray<readonly [string, string|null, boolean]> = [
    ...functions, ...(procurementApplied ? procurementFunctions : []), ...(sepayApplied ? sepayFunctions : []),
    ...(supplierCatalogApplied ? supplierCatalogFunctions : []), ...(hardeningApplied ? hardeningFunctions : []),
    ...(connectorApplied ? connectorFunctions : []),
    ...(requestsApplied ? [['public.sepay_source_request(text,jsonb)', 'admin', true] as const] : []),
    ...(autoImportApplied ? [['public.procurement_auto_import_claim()', 'admin', true] as const,
      ['public.procurement_auto_import_finish(uuid,text,uuid,text[],text,text)', 'admin', true] as const] : []),
    ...(autoApproveApplied ? [['public.procurement_auto_approve_set(uuid,uuid,boolean,boolean,boolean)', 'admin', true] as const,
      ['public.procurement_auto_approve_view()', 'admin', true] as const,
      ['public.procurement_auto_approve_claim()', 'admin', true] as const,
      ['public.procurement_auto_approve_finish(uuid,text,uuid,text,text)', 'admin', true] as const] : []),
    ...(sepayPricesApplied ? [['public.sepay_plan_price_set(uuid,uuid,integer,boolean)', 'admin', true] as const,
      ['public.sepay_plan_price_list()', 'admin', true] as const,
      ['public.sepay_source_request_with_quote(text,jsonb)', 'admin', true] as const] : []),
    ...(autoBuyApplied ? [['public.sepay_autobuy(text,jsonb)', 'admin', true] as const] : [])];
  const result=await pool.query(`
    WITH expected AS (SELECT * FROM unnest($1::text[],$2::boolean[],$3::boolean[]) AS f(signature,allowed,definer))
    SELECT 1 FROM expected e LEFT JOIN pg_proc p ON p.oid=to_regprocedure(e.signature)
    WHERE p.oid IS NULL OR has_function_privilege(current_user,p.oid,'EXECUTE')<>e.allowed
      OR has_function_privilege(current_user,p.oid,'EXECUTE WITH GRANT OPTION')
      OR EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) WHERE grantee=0)
      OR p.prosecdef<>e.definer
      OR p.proowner<>(SELECT relowner FROM pg_class WHERE oid='public.schema_migrations'::regclass)
      OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) s WHERE replace(s,' ','')='search_path=pg_catalog,pg_temp')
    LIMIT 1
  `,[[...ownFunctions.map(([signature])=>signature),...telegramFunctions.map(([signature])=>signature)],
    [...ownFunctions.map(([,grant])=>grant===role),...telegramFunctions.map(([,definer])=>definer && role==='admin')],
    [...ownFunctions.map(([,,definer])=>definer),...telegramFunctions.map(([,definer])=>definer)]]);
  if (result.rowCount) throw new Error('Application database role must be restricted; function privileges mismatch');

  const triggers=await pool.query(`
    WITH expected(relation,trigger_name,signature) AS (VALUES
      ('public.checkout_policies','checkout_policy_lock','public.source_readiness_lock()'),
      ('public.checkout_policies','checkout_policy_immutable','public.catalog_forbid_history_change()'),
      ('public.source_identity_bindings','source_guard_internal_real_binding','public.source_guard_internal_real_binding()'),
      ('public.internal_real_grants','internal_real_grant_immutable','public.catalog_forbid_history_change()'),
      ('public.source_onboarding_remediations','source_onboarding_remediation_immutable','public.catalog_forbid_history_change()'),
      ('public.commerce_orders','commerce_order_guard','public.commerce_order_guard()'),
      ('public.commerce_order_events','commerce_event_immutable','public.catalog_forbid_history_change()'),
      ('public.commerce_payment_facts','commerce_payment_facts_immutable','public.catalog_forbid_history_change()'),
      ('public.commerce_payment_events','commerce_payment_events_immutable','public.catalog_forbid_history_change()'),
      ('public.commerce_fulfillments','commerce_fulfillments_immutable','public.catalog_forbid_history_change()'),
      ('public.commerce_orders','commerce_order_fulfillment','public.commerce_assert_fulfillment()'),
      ('public.commerce_fulfillments','commerce_receipt_fulfillment','public.commerce_assert_fulfillment()'),
      ('public.commerce_fulfillments','commerce_fulfillment_deadline','public.commerce_assert_fulfillment_deadline()'),
      ('public.subscription_executions','subscription_execution_guard','public.subscription_execution_guard()'),
      ('public.subscription_execution_outcomes','subscription_execution_outcome_immutable','public.catalog_forbid_history_change()'),
      ('public.subscription_execution_finalizations','subscription_execution_finalization_immutable','public.catalog_forbid_history_change()'),
      ('public.entitlements','commerce_entitlement_fulfillment','public.commerce_assert_fulfillment()'),
      ('public.commerce_delivery_keys','commerce_generation_fulfillment','public.commerce_assert_fulfillment()'),
      ('public.api_keys','commerce_delivery_key_scope','public.commerce_guard_delivery_key()'),
      ('public.commerce_delivery_keys','commerce_delivery_history','public.commerce_guard_delivery_history()'),
      ('public.sources','source_track_credentials','public.source_track_credentials()'),
      ('public.sources','source_credential_lock','public.source_readiness_lock()'),
      ('public.source_provider_policies','source_provider_policy_lock','public.source_readiness_lock()'),
      ('public.source_adapter_policies','source_adapter_policy_lock','public.source_readiness_lock()'),
      ('public.source_allowance_units','source_allowance_identity_immutable','public.source_guard_allowance_identity()'),
      ('public.source_upstream_accounts','source_account_immutable','public.catalog_forbid_history_change()'),
      ('public.source_identity_bindings','source_binding_immutable','public.catalog_forbid_history_change()'),
      ('public.source_credential_revisions','source_credential_revision_immutable','public.source_guard_credential_history()'),
      ('public.source_capability_profiles','source_profile_immutable','public.source_guard_profile_shape()'),
      ('public.source_profile_plans','source_profile_plan_at_declaration','public.source_guard_profile_shape()'),
      ('public.source_profile_plans','source_profile_plan_immutable','public.catalog_forbid_history_change()'),
      ('public.source_profile_models','source_profile_model_at_declaration','public.source_guard_profile_shape()'),
      ('public.source_profile_models','source_profile_model_immutable','public.catalog_forbid_history_change()'),
      ('public.source_profile_evidence','source_profile_evidence_immutable','public.catalog_forbid_history_change()'),
      ('public.source_profile_reviews','source_profile_review_immutable','public.catalog_forbid_history_change()')
      UNION ALL SELECT * FROM (VALUES
        ('public.source_intake','procurement_manual_source_intake_guard','public.procurement_guard_manual_source()'),
        ('public.sources','procurement_manual_source_origin_guard','public.procurement_guard_manual_source()')
      ) AS manual_guards WHERE $1
      UNION ALL SELECT * FROM (VALUES
        ('public.procurement_jobs','procurement_job_alert','public.procurement_job_alert()'),
        ('public.source_recheck_results','procurement_source_alert','public.procurement_source_alert()'),
        ('public.procurement_resolutions','procurement_resolution_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_jobs','procurement_job_window_guard','public.procurement_job_window_guard()'),
        ('public.procurement_job_sources','procurement_job_source_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_policies','procurement_policy_vnd','public.procurement_guard_policy_vnd()')
      ) AS hardening_guards WHERE $2
      UNION ALL SELECT * FROM (VALUES
        ('public.procurement_native_wallets','procurement_native_wallet_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_connector_profiles','procurement_connector_profile_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_connector_revisions','procurement_connector_revision_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_connector_reviews','procurement_connector_review_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_account_bindings','procurement_account_binding_immutable','public.procurement_guard_binding()'),
        ('public.procurement_jobs','procurement_job_connector_pin','public.procurement_job_pin_connector()'),
        ('public.procurement_credit_lots','procurement_credit_lot_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_credit_entries','procurement_credit_entry_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_credit_entries','procurement_credit_entry_guard','public.procurement_credit_entry_guard()'),
        ('public.procurement_native_balances','procurement_native_balance_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_jobs','procurement_credit_job_release','public.procurement_credit_job_release()'),
        ('public.procurement_credit_requests','procurement_credit_request_immutable','public.catalog_forbid_history_change()'),
        ('public.procurement_manual_debits','procurement_manual_debit_immutable','public.catalog_forbid_history_change()')
      ) AS connector_guards WHERE $3)
    SELECT 1 FROM expected e
    LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass(e.relation) AND t.tgname=e.trigger_name
    WHERE t.oid IS NULL OR t.tgenabled NOT IN ('O','A') OR t.tgfoid<>to_regprocedure(e.signature)
    LIMIT 1
  `,[supplierCatalogApplied,hardeningApplied,connectorApplied]);
  if (triggers.rowCount) throw new Error('Application privilege validation requires active Source identity and commerce guards');
  if (paymentApplied) {
    const evidenceGuard=await pool.query(`SELECT 1 FROM pg_trigger WHERE tgrelid='public.telegram_payment_observations'::regclass
      AND tgname='telegram_payment_evidence_immutable' AND tgenabled IN ('O','A') AND tgtype=27
      AND tgfoid='public.catalog_forbid_history_change()'::regprocedure`);
    if (!evidenceGuard.rowCount) throw new Error('Telegram payment privilege validation requires immutable evidence');
  }
  if (settlementApplied) {
    const immutable = await pool.query(`
      SELECT 1 FROM (VALUES
        ('public.telegram_live_pilot','telegram_pilot_scope_immutable'),
        ('public.telegram_refund_observations','telegram_refund_evidence_immutable')
      ) expected(relation,name)
      JOIN pg_trigger t ON t.tgrelid=to_regclass(expected.relation) AND t.tgname=expected.name
      WHERE t.tgenabled IN ('O','A') AND t.tgtype=27
        AND t.tgfoid='public.catalog_forbid_history_change()'::regprocedure
    `);
    if (immutable.rowCount!==2) throw new Error('Telegram pilot scope and refund evidence must be immutable');
  }
  if (sepayApplied) {
    const immutable = await pool.query(`SELECT count(*)::integer AS count FROM (VALUES
      ('public.sepay_transfers','sepay_transfer_immutable'),
      ('public.sepay_operator_events','sepay_operator_event_immutable'),
      ('public.sepay_refund_payouts','sepay_refund_payout_immutable')
    ) expected(relation,name)
    JOIN pg_trigger t ON t.tgrelid=to_regclass(expected.relation) AND t.tgname=expected.name
    WHERE t.tgenabled IN ('O','A') AND t.tgtype=27
      AND t.tgfoid='public.catalog_forbid_history_change()'::regprocedure`);
    if (immutable.rows[0].count!==3) throw new Error('SePay transfer evidence, refund payouts and operator history must be immutable');
  }
  if (procurementApplied) {
    const immutable = await pool.query(`
      SELECT 1 FROM (VALUES
        ('public.procurement_control_events','procurement_control_history_immutable'),
        ('public.procurement_quotes','procurement_quote_immutable'),
        ('public.procurement_deliveries','procurement_delivery_immutable'),
        ('public.procurement_observations','procurement_observation_immutable'),
        ('public.procurement_balances','procurement_balance_immutable'),
        ('public.telegram_live_rollouts','telegram_rollout_immutable'),
        ('public.procurement_attempts','procurement_attempt_immutable'),
        ('public.procurement_delivery_conflicts','procurement_conflict_immutable'),
        ('public.source_recheck_settings','source_recheck_settings_immutable'),
        ('public.source_recheck_attempts','source_recheck_attempt_immutable'),
        ('public.source_recheck_results','source_recheck_result_immutable'),
        ('public.source_evidence_renewals','source_evidence_renewal_immutable')
      ) expected(relation,name)
      JOIN pg_trigger t ON t.tgrelid=to_regclass(expected.relation) AND t.tgname=expected.name
      WHERE t.tgenabled IN ('O','A') AND t.tgtype=27
        AND t.tgfoid='public.catalog_forbid_history_change()'::regprocedure
      UNION ALL
      SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.procurement_policies'::regclass
        AND t.tgname='procurement_policy_immutable' AND t.tgenabled IN ('O','A')
        AND t.tgfoid='public.procurement_guard_policy()'::regprocedure
      UNION ALL
      SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.source_recheck_targets'::regclass
        AND t.tgname='source_recheck_target_guard' AND t.tgenabled IN ('O','A')
        AND t.tgfoid='public.source_recheck_guard_target()'::regprocedure      UNION ALL
      SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.procurement_offers'::regclass
        AND t.tgname='procurement_offer_environment' AND t.tgenabled IN ('O','A')
        AND t.tgfoid='public.procurement_guard_offer()'::regprocedure
    `);
    if (immutable.rowCount!==15) throw new Error('Procurement history, receipts and policy revisions must be immutable');
  }
  if (selfServiceApplied) {
    const missing = await pool.query(`
      WITH expected(relation,name,signature,kind) AS (VALUES
        ('public.telegram_checkouts','telegram_checkout_labels','public.telegram_checkout_labels()',7),
        ('public.telegram_payment_observations','telegram_notify_payment','public.telegram_record_notification()',5),
        ('public.telegram_fulfillment_work','telegram_notify_fulfillment','public.telegram_record_notification()',21),
        ('public.telegram_credential_deliveries','telegram_notify_delivery','public.telegram_record_notification()',21))
      SELECT e.name FROM expected e LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass(e.relation) AND t.tgname=e.name
      WHERE t.oid IS NULL OR t.tgenabled NOT IN ('O','A') OR t.tgfoid<>to_regprocedure(e.signature) OR t.tgtype<>e.kind
    `);
    if (missing.rowCount) throw new Error('Telegram self-service requires active checkout and notification triggers');
  }
}
