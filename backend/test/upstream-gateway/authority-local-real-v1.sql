-- B.4 overlay, after authority-v1.sql, only on the same disposable cluster.
-- Never a production migration or a grant to ordinary application roles.
BEGIN;
DO $$ BEGIN
  IF current_database()<>'gateway_smoke_local' OR session_user<>'gateway_test'
    OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1' THEN
    RAISE EXCEPTION 'B.4 requires the disposable loopback database';
  END IF;
END $$;
SET LOCAL ROLE b3_owner;
ALTER TABLE gateway_smoke.runs
  ADD COLUMN runtime_version text,
  ADD COLUMN model_digest text,
  ADD COLUMN run_purpose text,
  DROP CONSTRAINT runs_mode_check,
  DROP CONSTRAINT runs_adapter_id_check,
  DROP CONSTRAINT runs_scope_alias_check,
  DROP CONSTRAINT runs_max_attempt_ms_check,
  ADD CHECK (mode IN ('MOCK','LOCAL_REAL')),
  ADD CHECK (adapter_id IN ('loopback-responses','ollama-local-responses')),
  ADD CHECK (scope_alias IN ('local-mock','local-real')),
  ADD CHECK (max_attempt_ms BETWEEN 1 AND CASE WHEN mode='MOCK' THEN 10000 ELSE 30000 END),
  ADD CONSTRAINT local_real_profile CHECK ((CASE WHEN mode='MOCK' THEN
    adapter_id='loopback-responses' AND scope_alias='local-mock'
    AND runtime_version IS NULL AND model_digest IS NULL AND run_purpose IS NULL
  ELSE
    adapter_id='ollama-local-responses' AND scope_alias='local-real'
    AND base_url='http://127.0.0.1:11434/v1'
    AND public_model='shop-tns-local-qwen3' AND upstream_model='qwen3:1.7b-q4_K_M'
    AND runtime_version='0.24.0'
    AND model_digest='8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7'
    AND run_purpose='shop-tns-b4-local-real-v1' AND output_cap=32
  END) IS TRUE);
CREATE FUNCTION gateway_smoke.local_real_binding(run uuid, plan text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM gateway_smoke.runs r
    WHERE r.run_id=run AND r.plan_sha256=plan AND r.mode='LOCAL_REAL');
$$;
REVOKE ALL ON FUNCTION gateway_smoke.local_real_binding(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gateway_smoke.local_real_binding(uuid,text) TO b3_runtime;
CREATE FUNCTION gateway_smoke.local_real_snapshot(run uuid) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('request_id',e.request_id,'execution_id',e.execution_id,'slot',e.slot,
    'source_id',e.source_id,'credential_revision_id',e.credential_revision_id,'status',e.status,
    'reason',e.reason,'intent_at',e.intent_at,'finalized_at',e.finalized_at,'usage_state',e.usage_state,
    'input_tokens',e.input_tokens::text,'output_tokens',e.output_tokens::text,'total_tokens',e.total_tokens::text)
  FROM gateway_smoke.executions e JOIN gateway_smoke.runs r USING(run_id)
  WHERE r.run_id=run AND r.mode='LOCAL_REAL' AND r.revoked_at IS NOT NULL ORDER BY e.slot;
$$;
REVOKE ALL ON FUNCTION gateway_smoke.local_real_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gateway_smoke.local_real_snapshot(uuid) TO b3_operator;
COMMIT;
