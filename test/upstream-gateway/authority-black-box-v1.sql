-- Applied only to the fresh B.3 loopback fixture, after authority-v1.sql.
BEGIN;
DO $$ BEGIN
  IF current_database()<>'gateway_smoke_local' OR session_user<>'gateway_test'
    OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
    OR EXISTS (SELECT 1 FROM gateway_smoke.runs) THEN
    RAISE EXCEPTION 'Black-box execution requires a fresh disposable loopback database';
  END IF;
END $$;

GRANT SELECT ON public.entitlements,public.sources,public.source_readiness,public.source_identity_bindings TO b3_owner;
GRANT SELECT(policy_type,auto_switch,preferred_entitlement_id) ON public.api_keys TO b3_owner;
GRANT UPDATE(id) ON public.entitlements,public.sources TO b3_owner;
GRANT UPDATE(source_id) ON public.source_readiness TO b3_owner;
SET LOCAL ROLE b3_owner;
SET LOCAL search_path=pg_catalog,pg_temp;

-- These runs themselves are the exclusive technical allocation. The entitlement
-- in public remains pending and can never represent a paid fulfillment.
ALTER TABLE gateway_smoke.runs
  ADD allocation_id uuid NOT NULL UNIQUE,
  ADD entitlement_id uuid NOT NULL UNIQUE,
  ADD UNIQUE(source_id),
  ADD UNIQUE(api_key_id),
  ALTER cost_upper_bound DROP NOT NULL,
  ALTER currency DROP NOT NULL,
  ALTER cost_control_ref DROP NOT NULL,
  DROP CONSTRAINT runs_mode_check,
  DROP CONSTRAINT runs_adapter_id_check,
  DROP CONSTRAINT runs_scope_alias_check,
  DROP CONSTRAINT runs_base_url_check,
  DROP CONSTRAINT runs_output_cap_check,
  DROP CONSTRAINT runs_max_attempt_ms_check,
  ADD CHECK (mode='BLACK_BOX' AND adapter_id='supplier-responses' AND scope_alias='black-box'
    AND base_url ~ '^https://' AND cost_upper_bound IS NULL AND currency IS NULL AND cost_control_ref IS NULL
    AND output_cap=256 AND max_attempt_ms=45000);

ALTER FUNCTION gateway_smoke.claim(uuid,uuid,uuid,uuid,text,text) RENAME TO claim_bound_slot;
ALTER FUNCTION gateway_smoke.record(uuid,uuid,uuid,uuid,uuid,text,text,smallint,smallint,integer,text,bigint,bigint,bigint,text)
  RENAME TO record_bound_slot;
ALTER FUNCTION gateway_smoke.usage(uuid,uuid,uuid,integer) RENAME TO usage_bound;
REVOKE EXECUTE ON FUNCTION gateway_smoke.claim_bound_slot(uuid,uuid,uuid,uuid,text,text),
  gateway_smoke.record_bound_slot(uuid,uuid,uuid,uuid,uuid,text,text,smallint,smallint,integer,text,bigint,bigint,bigint,text),
  gateway_smoke.usage_bound(uuid,uuid,uuid,integer) FROM b3_runtime;

CREATE FUNCTION gateway_smoke.black_box_binding(run uuid, plan text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gateway_smoke.runs;
BEGIN
  SELECT * INTO r FROM gateway_smoke.runs WHERE run_id=run AND plan_sha256=plan FOR UPDATE;
  IF NOT FOUND OR r.revoked_at IS NOT NULL OR clock_timestamp() NOT BETWEEN r.valid_from AND r.valid_until
    OR gateway_smoke.identity_expiry(r.client_id,r.api_key_id,true)<=clock_timestamp() THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.api_keys k
    JOIN public.entitlements e ON (e.id,e.client_id)=(k.preferred_entitlement_id,k.client_id)
    JOIN public.sources s ON s.id=r.source_id
    JOIN public.source_readiness sr ON sr.source_id=s.id
    WHERE (k.id,k.client_id,e.id)=(r.api_key_id,r.client_id,r.entitlement_id)
      AND k.active AND k.revoked_at IS NULL AND k.expires_at>=r.valid_until
      AND k.policy_type='RESTRICTED' AND NOT k.auto_switch
      AND e.commercial_kind='SUBSCRIPTION' AND e.status='PENDING_ACTIVATION' AND e.grant_actor IS NOT NULL
      AND e.grant_reason='Isolated black-box technical entitlement' AND e.balance_units=0 AND e.reserved_units=0
      AND s.status='ACTIVE' AND (s.expires_at IS NULL OR s.expires_at>=r.valid_until)
      AND NOT sr.legacy AND sr.current_profile_id IS NULL AND sr.credential_revision_id=r.credential_revision_id
      AND r.upstream_model=ANY(s.supported_models)
      AND (s.base_url,s.credential,s.nonce,s.auth_tag,s.key_version)=(r.base_url,r.credential,r.nonce,r.auth_tag,r.key_version)
      AND NOT EXISTS (SELECT 1 FROM public.source_identity_bindings b WHERE b.source_id=s.id)
    FOR SHARE OF k,e,s,sr
  );
END $$;

CREATE OR REPLACE FUNCTION gateway_smoke.models(run uuid, who uuid, k uuid) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT r.public_model FROM gateway_smoke.runs r WHERE (r.run_id,r.client_id,r.api_key_id)=(run,who,k)
    AND gateway_smoke.black_box_binding(run,r.plan_sha256);
$$;

CREATE TABLE gateway_smoke.supplier_observations (
  execution_id uuid PRIMARY KEY REFERENCES gateway_smoke.executions(execution_id),
  reported_model text CHECK (reported_model ~ '^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,199}$'),
  request_flushed boolean NOT NULL,
  issue text CHECK (issue IN ('OUTPUT_CAP_REJECTED','OUTPUT_CAP_MISMATCH','OUTPUT_CAP_EXCEEDED',
    'RESPONSE_MODEL_MISMATCH','SSE_CONTENT_TYPE','JSON_CONTENT_TYPE','RESPONSE_SIZE_LIMIT',
    'JSON_BODY_INVALID','SSE_FRAMING','SSE_TERMINAL'))
);

CREATE OR REPLACE FUNCTION gateway_smoke.admit(run uuid, who uuid, k uuid, rid uuid, eid uuid, pid uuid,
  step smallint, digest text, plan text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gateway_smoke.runs; now_at timestamptz; expiry timestamptz;
BEGIN
  SELECT * INTO r FROM gateway_smoke.runs WHERE (run_id,client_id,api_key_id)=(run,who,k) FOR UPDATE;
  IF NOT FOUND OR NOT gateway_smoke.black_box_binding(run,plan)
    OR step IS NULL OR step NOT IN (1,2)
    OR digest IS DISTINCT FROM (CASE WHEN step=1 THEN r.json_sha256 ELSE r.sse_sha256 END) THEN RETURN false; END IF;
  IF step=2 AND NOT EXISTS (
    SELECT 1 FROM gateway_smoke.executions e JOIN gateway_smoke.supplier_observations o USING(execution_id)
    WHERE e.run_id=run AND e.slot=1 AND e.status='completed' AND e.usage_state IN ('valid','missing')
      AND o.reported_model=r.upstream_model AND o.issue IS NULL
  ) THEN RETURN false; END IF;
  expiry:=gateway_smoke.identity_expiry(who,k,true);
  now_at:=clock_timestamp();
  IF expiry IS NULL OR now_at<r.valid_from OR now_at>=least(r.valid_until,expiry) THEN RETURN false; END IF;
  INSERT INTO gateway_smoke.executions(execution_id,request_id,run_id,source_id,credential_revision_id,process_id,
    slot,body_sha256,admission_xid,admitted_at,deadline)
  VALUES(eid,rid,run,r.source_id,r.credential_revision_id,pid,step,digest,pg_current_xact_id(),now_at,
    least(r.valid_until,expiry,now_at+make_interval(secs=>r.max_attempt_ms/1000.0)))
  ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;

CREATE FUNCTION gateway_smoke.claim(run uuid, rid uuid, eid uuid, pid uuid, digest text, plan text)
RETURNS TABLE(dispatch_id uuid, deadline timestamptz, id uuid, credential_revision_id uuid, base_url text,
  public_model text, upstream_model text, adapter_id text, adapter_version text,
  credential bytea, nonce bytea, auth_tag bytea, key_version text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT gateway_smoke.black_box_binding(run,plan) THEN RETURN; END IF;
  RETURN QUERY SELECT * FROM gateway_smoke.claim_bound_slot(run,rid,eid,pid,digest,plan);
END $$;

CREATE FUNCTION gateway_smoke.record_black_box(run uuid,rid uuid,eid uuid,pid uuid,did uuid,
  s text,why text,http smallint,upstream smallint,ms integer,quality text,tin bigint,tout bigint,
  ttotal bigint,alias text,model text,problem text,flushed boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT gateway_smoke.record_bound_slot(run,rid,eid,pid,did,s,why,http,upstream,ms,quality,tin,tout,ttotal,alias)
    THEN RETURN false; END IF;
  INSERT INTO gateway_smoke.supplier_observations(execution_id,reported_model,issue,request_flushed)
    VALUES(eid,model,problem,flushed) ON CONFLICT DO NOTHING;
  RETURN EXISTS (SELECT 1 FROM gateway_smoke.supplier_observations o WHERE o.execution_id=eid
    AND (o.reported_model,o.issue,o.request_flushed) IS NOT DISTINCT FROM (model,problem,flushed));
END $$;

CREATE FUNCTION gateway_smoke.usage(run uuid, who uuid, k uuid, max_rows integer) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT entry || jsonb_build_object('customer_id',r.client_id,'key_id',r.api_key_id,'entitlement_id',r.entitlement_id,
    'allocation_id',r.allocation_id,'requested_model',r.upstream_model,'reported_model',o.reported_model,
    'protocol',CASE WHEN entry->>'slot'='1' THEN 'JSON' ELSE 'SSE' END,'protocol_issue',o.issue,'request_flushed',o.request_flushed)
  FROM gateway_smoke.usage_bound(run,who,k,max_rows) AS entry
  JOIN gateway_smoke.runs r ON r.run_id=run
  LEFT JOIN gateway_smoke.supplier_observations o ON o.execution_id=(entry->>'execution_id')::uuid
  ORDER BY entry->>'slot';
$$;

CREATE FUNCTION gateway_smoke.black_box_snapshot(run uuid) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('slot',e.slot,'request_id',e.request_id,'execution_id',e.execution_id,
    'customer_id',r.client_id,'key_id',r.api_key_id,'entitlement_id',r.entitlement_id,
    'allocation_id',r.allocation_id,'source_id',e.source_id,'credential_revision_id',e.credential_revision_id,
    'requested_model',r.upstream_model,'reported_model',o.reported_model,'protocol_issue',o.issue,'request_flushed',o.request_flushed,
    'protocol',CASE WHEN e.slot=1 THEN 'JSON' ELSE 'SSE' END,
    'admitted_at',e.admitted_at,'intent_at',e.intent_at,'finalized_at',e.finalized_at,
    'duration_ms',e.duration_ms,'status',e.status,'reason',e.reason,'http_status',e.http_status,
    'upstream_http_status',e.upstream_http_status,'usage_state',e.usage_state,
    'input_tokens',e.input_tokens::text,'output_tokens',e.output_tokens::text,'total_tokens',e.total_tokens::text)
  FROM gateway_smoke.executions e JOIN gateway_smoke.runs r USING(run_id)
  LEFT JOIN gateway_smoke.supplier_observations o USING(execution_id)
  WHERE r.run_id=run AND r.revoked_at IS NOT NULL ORDER BY e.slot;
$$;

GRANT EXECUTE ON FUNCTION gateway_smoke.claim(uuid,uuid,uuid,uuid,text,text),
  gateway_smoke.record_black_box(uuid,uuid,uuid,uuid,uuid,text,text,smallint,smallint,integer,text,bigint,bigint,bigint,text,text,text,boolean),
  gateway_smoke.usage(uuid,uuid,uuid,integer) TO b3_runtime;
GRANT EXECUTE ON FUNCTION gateway_smoke.black_box_snapshot(uuid) TO b3_operator;
COMMIT;
