-- Task 3.7 procurement worker role. Apply as the database owner after migration 048.
-- Create the login separately (no password in this file):
--   CREATE ROLE procurement_worker LOGIN NOINHERIT PASSWORD '<from your secret store>';
BEGIN;

DO $migration$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='048_procurement_core.sql')
    THEN RAISE EXCEPTION 'Procurement migration 048 required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='procurement_worker')
    THEN RAISE EXCEPTION 'Role procurement_worker must exist'; END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='procurement_worker' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member='procurement_worker'::regrole)
    OR EXISTS(SELECT 1 FROM pg_class WHERE relowner='procurement_worker'::regrole)
    OR EXISTS(SELECT 1 FROM pg_proc WHERE proowner='procurement_worker'::regrole)
    OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner='procurement_worker'::regrole)
    OR EXISTS(SELECT 1 FROM pg_database WHERE datdba='procurement_worker'::regrole)
  THEN RAISE EXCEPTION 'Procurement worker role must have no elevated attributes, memberships or ownership'; END IF;
  EXECUTE format('REVOKE CREATE,TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM procurement_worker',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO procurement_worker',current_database());
END $migration$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM procurement_worker;
GRANT USAGE ON SCHEMA public TO procurement_worker;
ALTER ROLE procurement_worker SET search_path=public;
-- Startup validation reads the recorded migration checksums.
REVOKE ALL ON TABLE public.schema_migrations FROM procurement_worker;
GRANT SELECT (version,checksum) ON TABLE public.schema_migrations TO procurement_worker;
-- Task 3.7 procurement: no table access; only the listed SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_jobs') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_suppliers, public.procurement_wallets, public.procurement_accounts, public.procurement_offers, public.procurement_policies, public.procurement_controls, public.procurement_control_events, public.procurement_quotes, public.procurement_intents, public.procurement_jobs, public.procurement_job_items, public.procurement_deliveries, public.procurement_attempts, public.procurement_delivery_conflicts, public.procurement_observations, public.procurement_holds, public.procurement_balances, public.procurement_worker_heartbeats, public.procurement_outbox, public.telegram_live_rollouts, public.source_recheck_settings, public.source_recheck_targets, public.source_recheck_attempts, public.source_recheck_results, public.source_evidence_renewals FROM PUBLIC, procurement_worker;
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
    public.procurement_recheck_release(uuid,text,bigint,integer) FROM PUBLIC, procurement_worker;
    GRANT EXECUTE ON FUNCTION public.procurement_heartbeat(text,integer,text,text,text),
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
    public.procurement_recheck_claim(text,integer),
    public.procurement_recheck_gate(uuid,text,bigint),
    public.procurement_recheck_record(uuid,text,bigint,text,text,timestamptz,timestamptz),
    public.procurement_recheck_release(uuid,text,bigint,integer) TO procurement_worker;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.sepay_orders') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.sepay_orders, public.sepay_transfers, public.sepay_transfer_dispositions, public.sepay_operator_events, public.sepay_refund_payouts FROM PUBLIC, procurement_worker;
    REVOKE ALL ON SEQUENCE public.sepay_operator_events_id_seq FROM PUBLIC, procurement_worker;
    REVOKE ALL ON FUNCTION public.sepay_order_result(public.sepay_orders,boolean),
      public.sepay_transfer_result(public.sepay_transfers,public.sepay_transfer_dispositions),
      public.sepay_refund_progress(text),
      public.sepay_release(uuid,timestamptz,boolean),
      public.sepay_expire(timestamptz),
      public.sepay_source(uuid,text[],timestamptz,timestamptz,public.commerce_orders,uuid),
      public.sepay_reserve(public.plan_versions,text,bigint,jsonb,timestamptz,timestamptz),
      public.sepay_match_reason(public.sepay_orders,public.sepay_transfers),
      public.sepay_grant(public.sepay_orders,uuid,text,text,text[]),
      public.sepay_checkout(text,jsonb) FROM PUBLIC, procurement_worker;
  END IF;
END $$;

-- Task 3.8 supplier catalog and manual purchases: no table access; only SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_catalog_items') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_catalog_items, public.procurement_spend_settings, public.procurement_manual_purchases, public.procurement_manual_purchase_sources, public.procurement_catalog_events FROM PUBLIC, procurement_worker;
    REVOKE ALL ON SEQUENCE public.procurement_catalog_events_id_seq FROM PUBLIC, procurement_worker;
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
      public.procurement_guard_manual_source() FROM PUBLIC, procurement_worker;
  END IF;
END $$;

-- Task 3.9 alerts, pilot allow-list and purchase guards: no table access; only SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_alerts') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_pilot_buyers, public.procurement_alert_recipients, public.procurement_alerts, public.procurement_alert_schedule FROM PUBLIC, procurement_worker;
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
      public.procurement_job_window_guard() FROM PUBLIC, procurement_worker;
    REVOKE ALL ON TABLE public.procurement_resolutions, public.procurement_job_sources FROM PUBLIC, procurement_worker;
  END IF;
END $$;

-- Task 3.10 connector profiles, bindings and native credit lots: no table access; only SECURITY DEFINER entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_connector_profiles') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_native_wallets, public.procurement_connector_profiles, public.procurement_connector_revisions, public.procurement_connector_reviews, public.procurement_account_bindings, public.procurement_credit_lots, public.procurement_credit_entries FROM PUBLIC, procurement_worker;
    REVOKE ALL ON SEQUENCE public.procurement_connector_reviews_id_seq, public.procurement_credit_entries_id_seq FROM PUBLIC, procurement_worker;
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
      public.procurement_credit_release(uuid) FROM PUBLIC, procurement_worker;
    -- W8 #10: raw ledger and test-evidence functions stay private to definer chains.
    GRANT EXECUTE ON FUNCTION public.procurement_job_connector(uuid) TO procurement_worker;
  END IF;
END $$;

-- Task 3.10 W6: native balance evidence, connection tests and the wiring entry points.
DO $$ BEGIN
  IF to_regclass('public.procurement_connector_tests') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_native_balances, public.procurement_connector_tests FROM PUBLIC, procurement_worker;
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
      public.procurement_credit_value(uuid,bigint),
      public.procurement_credit_charge(uuid,text,bigint,bigint),
      public.procurement_job_review(uuid,text,bigint,text),
      public.procurement_credential_rejected(uuid,text,bigint),
      public.procurement_credit_short(uuid,text,bigint,bigint),
      public.procurement_recheck_pin(text),
      public.procurement_connector_test_claim(text,integer),
      public.procurement_connector_test_finish(uuid,text,boolean,jsonb,jsonb) FROM PUBLIC, procurement_worker;
    GRANT EXECUTE ON FUNCTION public.procurement_record_native_balance(uuid,text,bigint,bigint,text,timestamptz),
      public.procurement_credit_value(uuid,bigint),
      public.procurement_job_review(uuid,text,bigint,text),
      public.procurement_credential_rejected(uuid,text,bigint),
      public.procurement_credit_short(uuid,text,bigint,bigint),
      public.procurement_recheck_pin(text),
      public.procurement_connector_test_claim(text,integer),
      public.procurement_connector_test_finish(uuid,text,boolean,jsonb,jsonb) TO procurement_worker;
  END IF;
END $$;

-- Task 3.10 W6 follow-up: queued supplier quotes and catalog syncs, Admin credit actions on coin jobs.
DO $$ BEGIN
  IF to_regclass('public.procurement_credit_requests') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.procurement_credit_requests, public.procurement_manual_debits FROM PUBLIC, procurement_worker;
    REVOKE ALL ON FUNCTION public.procurement_connector_request_limit(uuid),
      public.procurement_connector_request_error(text),
      public.procurement_resolution_coin(public.procurement_jobs,text,bigint,bigint),
      public.procurement_connector_quote_request(uuid,uuid,uuid,integer),
      public.procurement_catalog_sync_request(uuid,uuid),
      public.procurement_credit_resolve(uuid,uuid,uuid,jsonb),
      public.procurement_resolution_credit(uuid,uuid),
      public.procurement_connector_request_finish(uuid,text,boolean,jsonb),
      public.procurement_connector_request_gate(uuid,text) FROM PUBLIC, procurement_worker;
    GRANT EXECUTE ON FUNCTION public.procurement_connector_request_finish(uuid,text,boolean,jsonb),
      public.procurement_connector_request_gate(uuid,text) TO procurement_worker;
  END IF;
END $$;

-- Task 3.10 W6c (W8 review): private helpers; fenced entry points only.
DO $$ BEGIN
  IF to_regprocedure('public.procurement_text_sensitive(text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.procurement_text_sensitive(text),
      public.procurement_connector_approval_block(public.procurement_connector_revisions,text,text),
      public.procurement_connector_eligibility(public.procurement_connector_revisions,text),
      public.procurement_denomination_matches(uuid,public.procurement_connector_revisions) FROM PUBLIC, procurement_worker;
  END IF;
END $$;

COMMIT;
