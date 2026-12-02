-- Apply only to the disposable B.3 cluster initialized by the local launcher.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'gateway_smoke_local' OR session_user <> 'gateway_test'
      OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1' THEN
    RAISE EXCEPTION 'B.3 requires a disposable loopback database';
  END IF;
END $$;
REVOKE CONNECT, TEMPORARY ON DATABASE gateway_smoke_local FROM PUBLIC;
REVOKE CREATE, USAGE ON SCHEMA public FROM PUBLIC;
CREATE ROLE b3_owner NOLOGIN NOINHERIT;
CREATE ROLE b3_runtime NOLOGIN NOINHERIT;
CREATE ROLE b3_operator NOLOGIN NOINHERIT;
GRANT CONNECT ON DATABASE gateway_smoke_local TO b3_runtime, b3_operator;
GRANT USAGE ON SCHEMA public TO b3_owner;
GRANT REFERENCES(id,client_id), SELECT(id,client_id,active,expires_at,revoked_at), UPDATE(id) ON public.api_keys TO b3_owner;
GRANT REFERENCES(id), SELECT(id,active), UPDATE(id) ON public.clients TO b3_owner;
CREATE SCHEMA gateway_smoke AUTHORIZATION b3_owner;
SET LOCAL ROLE b3_owner;
SET LOCAL search_path = pg_catalog, pg_temp;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE gateway_smoke.runs (
  run_id uuid PRIMARY KEY,
  approval_ref text NOT NULL UNIQUE,
  plan_sha256 text NOT NULL CHECK (plan_sha256 ~ '^[a-f0-9]{64}$'),
  mode text NOT NULL CHECK (mode='MOCK'),
  client_id uuid NOT NULL REFERENCES public.clients(id),
  api_key_id uuid NOT NULL,
  source_id uuid NOT NULL,
  credential_revision_id uuid NOT NULL,
  adapter_id text NOT NULL CHECK (adapter_id='loopback-responses'),
  adapter_version text NOT NULL CHECK (adapter_version='1'),
  scope_alias text NOT NULL CHECK (scope_alias='local-mock'),
  base_url text NOT NULL CHECK (base_url ~ '^http://127[.]0[.]0[.]1:[1-9][0-9]{0,4}/v1$'),
  public_model text NOT NULL,
  upstream_model text NOT NULL,
  credential bytea NOT NULL CHECK (octet_length(credential)>0),
  nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag)=16),
  key_version text NOT NULL,
  json_sha256 text NOT NULL CHECK (json_sha256 ~ '^[a-f0-9]{64}$'),
  sse_sha256 text NOT NULL CHECK (sse_sha256 ~ '^[a-f0-9]{64}$' AND sse_sha256<>json_sha256),
  output_cap smallint NOT NULL CHECK (output_cap BETWEEN 1 AND 32),
  max_attempt_ms integer NOT NULL CHECK (max_attempt_ms BETWEEN 1 AND 10000),
  cost_upper_bound numeric(12,6) NOT NULL CHECK (cost_upper_bound=0),
  currency text NOT NULL CHECK (currency='USD'),
  cost_control_ref text NOT NULL CHECK (cost_control_ref='loopback-only'),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL CHECK (valid_until>valid_from),
  revoked_at timestamptz,
  FOREIGN KEY (api_key_id,client_id) REFERENCES public.api_keys(id,client_id),
  UNIQUE(run_id,source_id,credential_revision_id)
);

CREATE TABLE gateway_smoke.executions (
  execution_id uuid PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  run_id uuid NOT NULL,
  source_id uuid NOT NULL,
  credential_revision_id uuid NOT NULL,
  process_id uuid NOT NULL,
  slot smallint NOT NULL CHECK (slot IN (1,2)),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[a-f0-9]{64}$'),
  admission_xid xid8 NOT NULL,
  admitted_at timestamptz NOT NULL,
  deadline timestamptz NOT NULL CHECK (deadline>admitted_at),
  dispatch_id uuid UNIQUE,
  intent_at timestamptz,
  finalized_at timestamptz,
  status text,
  reason text,
  http_status smallint CHECK (http_status BETWEEN 100 AND 599),
  upstream_http_status smallint CHECK (upstream_http_status BETWEEN 100 AND 599),
  duration_ms integer CHECK (duration_ms BETWEEN 0 AND 3600000),
  usage_state text CHECK (usage_state IN ('valid','missing','invalid','conflicting','incomplete')),
  input_tokens bigint,
  output_tokens bigint,
  total_tokens bigint,
  provider_request_alias text CHECK (provider_request_alias ~ '^[a-f0-9]{32}$'),
  FOREIGN KEY (run_id,source_id,credential_revision_id)
    REFERENCES gateway_smoke.runs(run_id,source_id,credential_revision_id),
  UNIQUE(run_id,slot),
  CHECK ((dispatch_id IS NULL)=(intent_at IS NULL)),
  CHECK (intent_at IS NULL OR (intent_at>=admitted_at AND intent_at<deadline)),
  CHECK ((CASE WHEN usage_state='valid' THEN input_tokens BETWEEN 0 AND 9007199254740991
    AND output_tokens BETWEEN 0 AND 9007199254740991 AND total_tokens::numeric=input_tokens::numeric+output_tokens::numeric
    ELSE input_tokens IS NULL AND output_tokens IS NULL AND total_tokens IS NULL END) IS TRUE),
  CHECK ((CASE WHEN finalized_at IS NULL THEN num_nonnulls(status,reason,http_status,upstream_http_status,
    duration_ms,usage_state,provider_request_alias)=0
    ELSE usage_state IS NOT NULL AND CASE reason
      WHEN 'TERMINAL_COMPLETED' THEN status='completed' AND dispatch_id IS NOT NULL
        AND http_status BETWEEN 200 AND 299 AND upstream_http_status BETWEEN 200 AND 299 AND usage_state<>'incomplete'
      WHEN 'UPSTREAM_FAILED' THEN status='failed' AND dispatch_id IS NOT NULL AND upstream_http_status IS NOT NULL
      WHEN 'UPSTREAM_INCOMPLETE' THEN status='incomplete' AND dispatch_id IS NOT NULL
      WHEN 'STREAM_INCOMPLETE' THEN status='incomplete' AND dispatch_id IS NOT NULL AND usage_state<>'valid'
      WHEN 'CLIENT_CANCELLED' THEN status='cancelled' AND dispatch_id IS NOT NULL AND usage_state<>'valid'
      WHEN 'DEADLINE_EXCEEDED' THEN status='timeout' AND dispatch_id IS NOT NULL AND usage_state<>'valid'
      WHEN 'TRANSPORT_FAILED' THEN status IN ('failed','incomplete') AND dispatch_id IS NOT NULL AND usage_state<>'valid'
      WHEN 'CANCELLED_BEFORE_DISPATCH' THEN status='cancelled' AND dispatch_id IS NULL AND usage_state='incomplete'
      WHEN 'DISPATCH_DENIED' THEN status='failed' AND dispatch_id IS NULL AND usage_state='incomplete'
      WHEN 'DEADLINE_EXCEEDED_BEFORE_DISPATCH' THEN status='timeout' AND dispatch_id IS NULL AND usage_state='incomplete'
      WHEN 'EXECUTION_OUTCOME_UNKNOWN' THEN status='incomplete' AND dispatch_id IS NOT NULL AND usage_state='incomplete'
      ELSE false END END) IS TRUE)
);

CREATE FUNCTION gateway_smoke.guard_run() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR to_jsonb(NEW)-'revoked_at' IS DISTINCT FROM to_jsonb(OLD)-'revoked_at'
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
  THEN RAISE EXCEPTION 'Immutable smoke run' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER immutable_run BEFORE UPDATE OR DELETE ON gateway_smoke.runs
  FOR EACH ROW EXECUTE FUNCTION gateway_smoke.guard_run();

CREATE FUNCTION gateway_smoke.guard_execution() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.finalized_at IS NOT NULL
    OR ROW(NEW.execution_id,NEW.request_id,NEW.run_id,NEW.source_id,NEW.credential_revision_id,
      NEW.process_id,NEW.slot,NEW.body_sha256,NEW.admission_xid,NEW.admitted_at,NEW.deadline)
      IS DISTINCT FROM ROW(OLD.execution_id,OLD.request_id,OLD.run_id,OLD.source_id,OLD.credential_revision_id,
        OLD.process_id,OLD.slot,OLD.body_sha256,OLD.admission_xid,OLD.admitted_at,OLD.deadline)
    OR (OLD.dispatch_id IS NOT NULL AND ROW(NEW.dispatch_id,NEW.intent_at) IS DISTINCT FROM ROW(OLD.dispatch_id,OLD.intent_at))
  THEN RAISE EXCEPTION 'Immutable smoke execution' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER immutable_execution BEFORE UPDATE OR DELETE ON gateway_smoke.executions
  FOR EACH ROW EXECUTE FUNCTION gateway_smoke.guard_execution();

-- Require the normal run -> client -> key lock order before a write involving identity.
CREATE FUNCTION gateway_smoke.identity_expiry(who uuid, k uuid, lock_rows boolean) RETURNS timestamptz
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz;
BEGIN
  IF lock_rows THEN
    PERFORM 1 FROM public.clients c WHERE c.id=who AND c.active FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT coalesce(a.expires_at,'infinity') INTO expiry FROM public.api_keys a
      WHERE a.id=k AND a.client_id=who AND a.active AND a.revoked_at IS NULL FOR SHARE;
  ELSE
    SELECT coalesce(a.expires_at,'infinity') INTO expiry FROM public.api_keys a JOIN public.clients c ON c.id=a.client_id
      WHERE c.id=who AND c.active AND a.id=k AND a.active AND a.revoked_at IS NULL;
  END IF;
  RETURN expiry;
END $$;

CREATE FUNCTION gateway_smoke.models(run uuid, who uuid, k uuid) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT r.public_model FROM gateway_smoke.runs r
    WHERE (r.run_id,r.client_id,r.api_key_id)=(run,who,k) AND r.revoked_at IS NULL
      AND clock_timestamp()>=r.valid_from AND clock_timestamp()<r.valid_until
      AND gateway_smoke.identity_expiry(who,k,false)>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM gateway_smoke.executions e
        WHERE e.run_id=run AND (e.slot=2 OR e.status IS DISTINCT FROM 'completed'
          OR e.usage_state IS DISTINCT FROM 'valid' OR clock_timestamp()>=e.admitted_at+interval '30 seconds'));
$$;

CREATE FUNCTION gateway_smoke.admit(run uuid, who uuid, k uuid, rid uuid, eid uuid, pid uuid, step smallint, digest text, plan text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gateway_smoke.runs; expiry timestamptz; now_at timestamptz; first_at timestamptz;
BEGIN
  SELECT * INTO r FROM gateway_smoke.runs WHERE (run_id,client_id,api_key_id)=(run,who,k) FOR UPDATE;
  IF NOT FOUND OR r.revoked_at IS NOT NULL OR r.plan_sha256 IS DISTINCT FROM plan
    OR step IS NULL OR step NOT IN (1,2)
    OR digest IS DISTINCT FROM (CASE WHEN step=1 THEN r.json_sha256 ELSE r.sse_sha256 END)
  THEN RETURN false; END IF;
  expiry:=gateway_smoke.identity_expiry(who,k,true);
  IF expiry IS NULL THEN RETURN false; END IF;
  IF step=2 THEN
    SELECT admitted_at INTO first_at FROM gateway_smoke.executions
      WHERE run_id=run AND slot=1 AND status='completed' AND usage_state='valid';
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  now_at:=clock_timestamp();
  first_at:=coalesce(first_at,now_at);
  IF now_at<r.valid_from OR now_at>=least(r.valid_until,expiry,first_at+interval '30 seconds') THEN RETURN false; END IF;
  INSERT INTO gateway_smoke.executions(execution_id,request_id,run_id,source_id,credential_revision_id,process_id,
    slot,body_sha256,admission_xid,admitted_at,deadline)
  VALUES(eid,rid,run,r.source_id,r.credential_revision_id,pid,step,digest,pg_current_xact_id(),now_at,
    least(r.valid_until,expiry,first_at+interval '30 seconds',now_at+make_interval(secs=>r.max_attempt_ms/1000.0)))
  ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;

CREATE FUNCTION gateway_smoke.claim(run uuid, rid uuid, eid uuid, pid uuid, digest text, plan text)
RETURNS TABLE(dispatch_id uuid, deadline timestamptz, id uuid, credential_revision_id uuid, base_url text,
  public_model text, upstream_model text, adapter_id text, adapter_version text,
  credential bytea, nonce bytea, auth_tag bytea, key_version text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gateway_smoke.runs; e gateway_smoke.executions; expiry timestamptz; now_at timestamptz; intent uuid;
BEGIN
  SELECT * INTO r FROM gateway_smoke.runs WHERE run_id=run FOR UPDATE;
  IF NOT FOUND OR r.revoked_at IS NOT NULL OR r.plan_sha256 IS DISTINCT FROM plan THEN RETURN; END IF;
  expiry:=gateway_smoke.identity_expiry(r.client_id,r.api_key_id,true);
  IF expiry IS NULL THEN RETURN; END IF;
  SELECT x.* INTO e FROM gateway_smoke.executions x
    WHERE (x.run_id,x.request_id,x.execution_id,x.process_id,x.body_sha256)=(run,rid,eid,pid,digest) FOR UPDATE;
  IF NOT FOUND OR e.finalized_at IS NOT NULL OR e.dispatch_id IS NOT NULL
    OR e.admission_xid=pg_current_xact_id() THEN RETURN; END IF;
  now_at:=clock_timestamp();
  IF now_at<r.valid_from OR now_at>=least(r.valid_until,expiry,e.deadline) THEN RETURN; END IF;
  intent:=gen_random_uuid();
  UPDATE gateway_smoke.executions x SET dispatch_id=intent,intent_at=now_at WHERE x.execution_id=eid;
  RETURN QUERY SELECT intent,least(e.deadline,expiry),r.source_id,r.credential_revision_id,r.base_url,
    r.public_model,r.upstream_model,r.adapter_id,r.adapter_version,r.credential,r.nonce,r.auth_tag,r.key_version;
END $$;

CREATE FUNCTION gateway_smoke.record(run uuid, rid uuid, eid uuid, pid uuid, did uuid,
  s text, why text, http smallint, upstream smallint, ms integer, quality text, tin bigint, tout bigint,
  ttotal bigint, alias text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e gateway_smoke.executions;
BEGIN
  SELECT * INTO e FROM gateway_smoke.executions WHERE (run_id,request_id,execution_id,process_id)=(run,rid,eid,pid) FOR UPDATE;
  IF NOT FOUND OR e.dispatch_id IS DISTINCT FROM did
    OR why IN ('DEADLINE_EXCEEDED_BEFORE_DISPATCH','EXECUTION_OUTCOME_UNKNOWN') THEN RETURN false; END IF;
  IF e.finalized_at IS NOT NULL THEN
    RETURN ROW(e.status,e.reason,e.http_status,e.upstream_http_status,e.duration_ms,e.usage_state,
      e.input_tokens,e.output_tokens,e.total_tokens,e.provider_request_alias)
      IS NOT DISTINCT FROM ROW(s,why,http,upstream,ms,quality,tin,tout,ttotal,alias);
  END IF;
  UPDATE gateway_smoke.executions SET finalized_at=clock_timestamp(),status=s,reason=why,http_status=http,
    upstream_http_status=upstream,duration_ms=ms,usage_state=quality,input_tokens=tin,output_tokens=tout,
    total_tokens=ttotal,provider_request_alias=alias WHERE execution_id=eid;
  RETURN true;
END $$;

CREATE FUNCTION gateway_smoke.evidence(run uuid) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('slot',e.slot,'request_id',e.request_id,'execution_id',e.execution_id,
    'source_id',e.source_id,'credential_revision_id',e.credential_revision_id,'public_model',r.public_model,
    'status',e.status,'reason',e.reason,'http_status',e.http_status,'upstream_http_status',e.upstream_http_status,
    'duration_ms',e.duration_ms,'admitted_at',e.admitted_at,'intent_at',e.intent_at,'finalized_at',e.finalized_at,
    'usage_state',e.usage_state,'input_tokens',e.input_tokens::text,'output_tokens',e.output_tokens::text,
    'total_tokens',e.total_tokens::text,'provider_request_alias',e.provider_request_alias)
  FROM gateway_smoke.executions e JOIN gateway_smoke.runs r USING(run_id)
  WHERE e.run_id=run AND e.finalized_at IS NOT NULL AND r.revoked_at IS NOT NULL ORDER BY e.slot;
$$;

CREATE FUNCTION gateway_smoke.usage(run uuid, who uuid, k uuid, max_rows integer) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('slot',e.slot,'request_id',e.request_id,'execution_id',e.execution_id,
    'source_id',e.source_id,'credential_revision_id',e.credential_revision_id,'public_model',r.public_model,
    'status',e.status,'reason',e.reason,'http_status',e.http_status,'upstream_http_status',e.upstream_http_status,
    'duration_ms',e.duration_ms,'admitted_at',e.admitted_at,'intent_at',e.intent_at,'finalized_at',e.finalized_at,
    'usage_state',e.usage_state,'input_tokens',e.input_tokens::text,'output_tokens',e.output_tokens::text,
    'total_tokens',e.total_tokens::text)
  FROM gateway_smoke.executions e JOIN gateway_smoke.runs r USING(run_id)
  WHERE (r.run_id,r.client_id,r.api_key_id)=(run,who,k) AND e.finalized_at IS NOT NULL
    AND gateway_smoke.identity_expiry(who,k,false)>clock_timestamp()
  ORDER BY e.slot LIMIT greatest(0,least(max_rows,2));
$$;

CREATE FUNCTION gateway_smoke.revoke(run uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH changed AS (UPDATE gateway_smoke.runs SET revoked_at=coalesce(revoked_at,clock_timestamp())
    WHERE run_id=run RETURNING 1) SELECT EXISTS(SELECT 1 FROM changed);
$$;

CREATE FUNCTION gateway_smoke.close_expired(run uuid) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH closed AS (UPDATE gateway_smoke.executions e SET finalized_at=clock_timestamp(),usage_state='incomplete',
    status=CASE WHEN dispatch_id IS NULL THEN 'timeout' ELSE 'incomplete' END,
    reason=CASE WHEN dispatch_id IS NULL THEN 'DEADLINE_EXCEEDED_BEFORE_DISPATCH' ELSE 'EXECUTION_OUTCOME_UNKNOWN' END
    WHERE e.run_id=run AND e.finalized_at IS NULL AND e.deadline<=clock_timestamp()
      AND EXISTS(SELECT 1 FROM gateway_smoke.runs r WHERE r.run_id=run AND r.revoked_at IS NOT NULL)
    RETURNING 1) SELECT count(*)::integer FROM closed;
$$;

REVOKE ALL ON SCHEMA gateway_smoke FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA gateway_smoke FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA gateway_smoke FROM PUBLIC;
GRANT USAGE ON SCHEMA gateway_smoke TO b3_runtime,b3_operator;
GRANT EXECUTE ON FUNCTION gateway_smoke.models(uuid,uuid,uuid),
  gateway_smoke.admit(uuid,uuid,uuid,uuid,uuid,uuid,smallint,text,text),
  gateway_smoke.claim(uuid,uuid,uuid,uuid,text,text),
  gateway_smoke.record(uuid,uuid,uuid,uuid,uuid,text,text,smallint,smallint,integer,text,bigint,bigint,bigint,text),
  gateway_smoke.usage(uuid,uuid,uuid,integer) TO b3_runtime;
GRANT EXECUTE ON FUNCTION gateway_smoke.revoke(uuid),gateway_smoke.close_expired(uuid),
  gateway_smoke.evidence(uuid) TO b3_operator;
COMMIT;
