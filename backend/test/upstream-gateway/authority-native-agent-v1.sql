-- Installed exclusively by the Native Agent runner in a fresh disposable black-box database.
BEGIN;
DO $$ BEGIN
  IF current_database()<>'gateway_smoke_local' OR session_user<>'gateway_test'
    OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
    OR EXISTS (SELECT 1 FROM gateway_smoke.runs) THEN
    RAISE EXCEPTION 'Native Agent requires a fresh disposable loopback database';
  END IF;
END $$;
SET LOCAL ROLE b3_owner;
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$
DECLARE constraint_name text;
BEGIN
  SELECT conname INTO STRICT constraint_name FROM pg_constraint
    WHERE conrelid='gateway_smoke.runs'::regclass AND contype='c'
    AND pg_get_constraintdef(oid) LIKE '%BLACK_BOX%';
  EXECUTE format('ALTER TABLE gateway_smoke.runs DROP CONSTRAINT %I',constraint_name);
END $$;
ALTER TABLE gateway_smoke.runs
  ALTER COLUMN json_sha256 DROP NOT NULL,
  ALTER COLUMN sse_sha256 DROP NOT NULL,
  ADD CHECK (mode='NATIVE_AGENT' AND adapter_id='supplier-responses' AND scope_alias='native-agent'
    AND base_url ~ '^https://' AND cost_upper_bound IS NULL AND currency IS NULL AND cost_control_ref IS NULL
    AND output_cap=4096 AND max_attempt_ms=120000 AND valid_until<=valid_from+interval '15 minutes'
    AND json_sha256 IS NULL AND sse_sha256 IS NULL);
ALTER TABLE gateway_smoke.executions DROP CONSTRAINT executions_slot_check,
  ADD CHECK (slot BETWEEN 1 AND 16), ADD UNIQUE(run_id,body_sha256);

REVOKE EXECUTE ON FUNCTION gateway_smoke.admit(uuid,uuid,uuid,uuid,uuid,uuid,smallint,text,text),
  gateway_smoke.models(uuid,uuid,uuid) FROM b3_runtime;

CREATE FUNCTION gateway_smoke.native_admit(run uuid, who uuid, k uuid, rid uuid, eid uuid, pid uuid,
  digest text, plan text, request_bytes integer, requested_output integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gateway_smoke.runs; now_at timestamptz; expiry timestamptz; next_slot smallint;
  replay boolean; in_progress boolean;
BEGIN
  SELECT * INTO r FROM gateway_smoke.runs WHERE (run_id,client_id,api_key_id)=(run,who,k) FOR UPDATE;
  IF NOT FOUND OR r.mode<>'NATIVE_AGENT' OR request_bytes IS NULL OR request_bytes NOT BETWEEN 1 AND 262144
    OR requested_output IS NULL OR requested_output NOT BETWEEN 1 AND r.output_cap
    OR NOT gateway_smoke.black_box_binding(run,plan) THEN RETURN 'DENIED'; END IF;
  SELECT coalesce(max(slot),0)+1, bool_or(body_sha256=digest), bool_or(finalized_at IS NULL)
    INTO next_slot,replay,in_progress FROM gateway_smoke.executions WHERE run_id=run;
  expiry:=gateway_smoke.identity_expiry(who,k,true);
  now_at:=clock_timestamp();
  IF expiry IS NULL OR now_at<r.valid_from OR now_at>=least(r.valid_until,expiry) THEN RETURN 'DENIED'; END IF;
  IF next_slot>16 THEN RETURN 'SESSION_LIMIT'; END IF;
  IF replay THEN RETURN 'DENIED'; END IF;
  IF in_progress THEN RETURN 'CONCURRENCY_LIMIT'; END IF;
  INSERT INTO gateway_smoke.executions(execution_id,request_id,run_id,source_id,credential_revision_id,process_id,
    slot,body_sha256,admission_xid,admitted_at,deadline)
  VALUES(eid,rid,run,r.source_id,r.credential_revision_id,pid,next_slot,digest,pg_current_xact_id(),now_at,
    least(r.valid_until,expiry,now_at+make_interval(secs=>r.max_attempt_ms/1000.0)))
  ON CONFLICT DO NOTHING;
  RETURN CASE WHEN FOUND THEN 'ADMITTED' ELSE 'DENIED' END;
END $$;

CREATE VIEW gateway_smoke.native_usage AS
  SELECT r.run_id,r.client_id,r.api_key_id,r.revoked_at,e.slot,e.finalized_at,
    jsonb_build_object('run_id',r.run_id,'slot',e.slot,'request_id',e.request_id,'execution_id',e.execution_id,
    'customer_id',r.client_id,'key_id',r.api_key_id,'entitlement_id',r.entitlement_id,
    'allocation_id',r.allocation_id,'source_id',e.source_id,'credential_revision_id',e.credential_revision_id,
    'public_model',r.public_model,'requested_model',r.upstream_model,'reported_model',o.reported_model,
    'protocol_issue',o.issue,'request_flushed',o.request_flushed,'protocol','SSE',
    'admitted_at',e.admitted_at,'intent_at',e.intent_at,'finalized_at',e.finalized_at,
    'duration_ms',e.duration_ms,'status',e.status,'reason',e.reason,'http_status',e.http_status,
    'upstream_http_status',e.upstream_http_status,'usage_state',e.usage_state,
    'input_tokens',e.input_tokens::text,'output_tokens',e.output_tokens::text,'total_tokens',e.total_tokens::text) AS entry
  FROM gateway_smoke.executions e JOIN gateway_smoke.runs r USING(run_id)
  LEFT JOIN gateway_smoke.supplier_observations o USING(execution_id);

CREATE OR REPLACE FUNCTION gateway_smoke.usage(run uuid, who uuid, k uuid, max_rows integer) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT u.entry FROM gateway_smoke.native_usage u WHERE (u.run_id,u.client_id,u.api_key_id)=(run,who,k)
    AND u.finalized_at IS NOT NULL AND u.revoked_at IS NULL
    AND gateway_smoke.identity_expiry(who,k,false)>clock_timestamp()
  ORDER BY u.slot LIMIT greatest(0,least(max_rows,16));
$$;
CREATE OR REPLACE FUNCTION gateway_smoke.black_box_snapshot(run uuid) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT u.entry FROM gateway_smoke.native_usage u WHERE u.run_id=run AND u.revoked_at IS NOT NULL ORDER BY u.slot;
$$;
GRANT EXECUTE ON FUNCTION gateway_smoke.native_admit(uuid,uuid,uuid,uuid,uuid,uuid,text,text,integer,integer) TO b3_runtime;
COMMIT;

