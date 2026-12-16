-- Task 3.10: declarative connector profiles, account bindings, job pin and VND-funded native credit lots.
--  * A profile belongs to one API supplier and has numbered, immutable revisions. The Admin layer passes in the
--    digest, capabilities and hosts computed by the profile engine; SQL only checks formats, sizes and shape.
--  * Reviews are append-only: read tests, approvals (READ or CREATE scope) and revocations, per environment.
--    No revision approves itself; CREATE needs a READ approval, the create capability, confirm and evidence.
--  * An account has at most one active binding (revision, environment, secret reference, scope). Jobs pin the
--    binding and revision at creation and keep them forever. Accounts without a binding behave as before.
--  * Coin-style wallets stay VND accounting wallets. procurement_native_wallets declares the native unit the
--    supplier debits; native spending is backed only by VND-funded lots, valued FIFO with exact arithmetic.
-- 001–051 are deployed and immutable; everything here is additive.
SELECT pg_advisory_xact_lock(725190133);

-- ---------------------------------------------------------------------------
-- Shape checks (immutable, used by CHECK constraints).
-- ---------------------------------------------------------------------------
-- Defence in depth: profile documents and evidence never carry credentials. Only string values are inspected:
-- an sk_ key, a "Bearer <token>" value, or any string value under a key named secret, apiKey, token or password
-- (any case). Mapping objects keyed "secret" (for example the delivered-resource mapping) are allowed.
CREATE FUNCTION public.procurement_connector_secret_free(body jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM jsonb_path_query(body,'lax $.**') v
      WHERE jsonb_typeof(v)='string' AND ((v#>>'{}') ~ 'sk_[A-Za-z0-9]{8,}' OR (v#>>'{}') ~* 'bearer[[:space:]]+[^[:space:]]'))
    AND NOT EXISTS (SELECT 1 FROM jsonb_path_query(body,'lax $.**') o CROSS JOIN LATERAL jsonb_each(o) e
      WHERE jsonb_typeof(o)='object' AND lower(e.key) IN ('secret','apikey','token','password') AND jsonb_typeof(e.value)='string');
$$;

-- W8 #16: free text the Admin stores next to connectors and coin (evidence references, secret references, notes)
-- must not look like a credential: an sk_/sk- key, a Bearer token, or a run of 32 or more key characters
-- [A-Za-z0-9_-] that mixes letters and digits or uses a varied alphabet. Canonical UUIDs are permitted.
CREATE FUNCTION public.procurement_text_sensitive(t text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT t IS NOT NULL AND (t ~* '(^|[^A-Za-z0-9])sk[_-]' OR t ~* 'bearer'
    OR EXISTS (SELECT 1 FROM regexp_matches(t,'[A-Za-z0-9_-]{32,}','g') m(x)
      WHERE x[1] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND ((x[1] ~ '[0-9]' AND x[1] ~ '[A-Za-z]')
          OR (SELECT count(DISTINCT ch) FROM regexp_split_to_table(x[1],'') ch)>=16)));
$$;

CREATE FUNCTION public.procurement_connector_capabilities_valid(c jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF c IS NULL OR jsonb_typeof(c)<>'object' THEN RETURN false; END IF;
  IF NOT (c ?& ARRAY['catalog','balance','quote','create','lookup','deliveries','verify','createDeduplicates',
      'idempotencyWindowSeconds','currency','minorScale'])
    OR (SELECT count(*) FROM jsonb_object_keys(c))<>11 THEN RETURN false; END IF;
  IF jsonb_typeof(c->'catalog')<>'boolean' OR jsonb_typeof(c->'balance')<>'boolean' OR jsonb_typeof(c->'create')<>'boolean'
    OR jsonb_typeof(c->'deliveries')<>'boolean' OR jsonb_typeof(c->'verify')<>'boolean'
    OR jsonb_typeof(c->'createDeduplicates')<>'boolean' THEN RETURN false; END IF;
  IF NOT (c->'quote'='null'::jsonb OR c->>'quote' IN ('NATIVE','CATALOG_CEILING')) THEN RETURN false; END IF;
  IF NOT (c->'lookup'='null'::jsonb OR c->>'lookup' IN ('REFERENCE','ORDER_ID')) THEN RETURN false; END IF;
  IF jsonb_typeof(c->'idempotencyWindowSeconds')<>'number' OR (c->>'idempotencyWindowSeconds') !~ '^(0|[1-9][0-9]{0,7})$'
    OR (c->>'idempotencyWindowSeconds')::integer>31536000 THEN RETURN false; END IF;
  IF (c->>'createDeduplicates')::boolean=false AND (c->>'idempotencyWindowSeconds')::integer<>0 THEN RETURN false; END IF;
  IF jsonb_typeof(c->'currency')<>'string' OR (c->>'currency') !~ '^[A-Z][A-Z0-9]{2,7}$' THEN RETURN false; END IF;
  IF jsonb_typeof(c->'minorScale')<>'number' OR (c->>'minorScale') !~ '^[0-8]$' THEN RETURN false; END IF;
  -- Create without a quote contract is impossible.
  IF (c->>'create')::boolean AND c->'quote'='null'::jsonb THEN RETURN false; END IF;
  RETURN true;
END $$;

-- Canonical exact hosts: lower-case DNS names with at least one dot and an alphabetic top label (no IP literals).
CREATE FUNCTION public.procurement_connector_hosts_valid(hosts text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT hosts IS NOT NULL AND cardinality(hosts) BETWEEN 1 AND 16 AND array_position(hosts,NULL) IS NULL
    AND (SELECT count(DISTINCT h)=count(*) AND bool_and(length(h)<=253
      AND h ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$') FROM unnest(hosts) h);
$$;

-- ---------------------------------------------------------------------------
-- Native wallets: the supplier debits native units; Shop TNS accounts in VND.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_native_wallets (
  wallet_id uuid PRIMARY KEY REFERENCES public.procurement_wallets,
  native_currency text NOT NULL CHECK (native_currency ~ '^[A-Z][A-Z0-9]{2,7}$' AND native_currency<>'VND'),
  native_scale smallint NOT NULL CHECK (native_scale BETWEEN 0 AND 8),
  created_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER procurement_native_wallet_immutable BEFORE UPDATE OR DELETE ON public.procurement_native_wallets
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- ---------------------------------------------------------------------------
-- Connector profiles, revisions and reviews.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_connector_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL UNIQUE REFERENCES public.procurement_suppliers,
  created_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER procurement_connector_profile_immutable BEFORE UPDATE OR DELETE ON public.procurement_connector_profiles
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.procurement_connector_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL REFERENCES public.procurement_connector_profiles,
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 100000),
  schema_version integer NOT NULL CHECK (schema_version BETWEEN 1 AND 1000),
  interpreter_version text NOT NULL CHECK (interpreter_version ~ '^[a-z][a-z0-9.-]{0,39}$'),
  digest char(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  document jsonb NOT NULL CHECK (jsonb_typeof(document)='object' AND octet_length(document::text)<=65536
    AND public.procurement_connector_secret_free(document)),
  capabilities jsonb NOT NULL CHECK (public.procurement_connector_capabilities_valid(capabilities)),
  hosts text[] NOT NULL CHECK (public.procurement_connector_hosts_valid(hosts)),
  created_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (profile_id,revision),
  UNIQUE (profile_id,digest)
);
CREATE TRIGGER procurement_connector_revision_immutable BEFORE UPDATE OR DELETE ON public.procurement_connector_revisions
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.procurement_connector_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  revision_id uuid NOT NULL REFERENCES public.procurement_connector_revisions,
  kind text NOT NULL CHECK (kind IN ('READ_TEST_PASSED','READ_TEST_FAILED','APPROVED','REVOKED')),
  environment text NOT NULL CHECK (environment IN ('FIXTURE','SANDBOX','LIVE')),
  scope text CHECK (scope IN ('READ','CREATE')),
  evidence jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(evidence)='object' AND octet_length(evidence::text)<=16384
    AND public.procurement_connector_secret_free(evidence)),
  evidence_ref text CHECK (evidence_ref IS NULL OR (length(evidence_ref) BETWEEN 1 AND 300 AND evidence_ref !~ '[[:cntrl:]]')),
  confirmed boolean NOT NULL DEFAULT false,
  -- NULL actor: recorded by the procurement worker (live or sandbox read test).
  actor uuid REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind IN ('APPROVED','REVOKED'))=(scope IS NOT NULL)),
  CHECK (kind IN ('READ_TEST_PASSED','READ_TEST_FAILED') OR actor IS NOT NULL),
  CHECK (NOT (kind='APPROVED' AND scope='CREATE') OR (confirmed AND evidence_ref IS NOT NULL))
);
CREATE INDEX procurement_connector_review_revision ON public.procurement_connector_reviews(revision_id,environment,id);
CREATE TRIGGER procurement_connector_review_immutable BEFORE UPDATE OR DELETE ON public.procurement_connector_reviews
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Effective approval: an APPROVED of the scope not revoked later. Revoking READ also revokes CREATE.
CREATE FUNCTION public.procurement_connector_approved(rev uuid, env text, want text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.procurement_connector_reviews a
      WHERE a.revision_id=rev AND a.environment=env AND a.kind='APPROVED' AND a.scope=want
        AND NOT EXISTS (SELECT 1 FROM public.procurement_connector_reviews r
          WHERE r.revision_id=rev AND r.environment=env AND r.kind='REVOKED' AND r.id>a.id AND (r.scope=want OR r.scope='READ')))
    AND (want='READ' OR EXISTS (SELECT 1 FROM public.procurement_connector_reviews a
      WHERE a.revision_id=rev AND a.environment=env AND a.kind='APPROVED' AND a.scope='READ'
        AND NOT EXISTS (SELECT 1 FROM public.procurement_connector_reviews r
          WHERE r.revision_id=rev AND r.environment=env AND r.kind='REVOKED' AND r.id>a.id AND r.scope='READ')));
$$;

-- ---------------------------------------------------------------------------
-- Account bindings. Revocation is final; rows are immutable except for setting the revoke columns once.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_account_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.procurement_accounts,
  environment text NOT NULL CHECK (environment IN ('FIXTURE','SANDBOX','LIVE')),
  revision_id uuid NOT NULL REFERENCES public.procurement_connector_revisions,
  secret_ref text COLLATE "C" NOT NULL CHECK (secret_ref ~ '^[a-z][a-z0-9._-]{2,63}$'),
  scope text NOT NULL CHECK (scope IN ('READ','CREATE')),
  activated_by uuid NOT NULL REFERENCES public.admin_users,
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_by uuid REFERENCES public.admin_users,
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IS NULL OR (length(revoke_reason) BETWEEN 3 AND 300 AND revoke_reason !~ '[[:cntrl:]]')),
  CHECK ((revoked_at IS NULL)=(revoked_by IS NULL) AND (revoked_at IS NULL)=(revoke_reason IS NULL))
);
CREATE UNIQUE INDEX procurement_account_binding_active ON public.procurement_account_bindings(account_id) WHERE revoked_at IS NULL;
CREATE INDEX procurement_account_binding_revision ON public.procurement_account_bindings(revision_id,environment) WHERE revoked_at IS NULL;

CREATE FUNCTION public.procurement_guard_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
    OR (to_jsonb(NEW)-ARRAY['revoked_at','revoked_by','revoke_reason']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revoked_at','revoked_by','revoke_reason'])
    THEN RAISE EXCEPTION 'Connector bindings are immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_account_binding_immutable BEFORE UPDATE OR DELETE ON public.procurement_account_bindings
FOR EACH ROW EXECUTE FUNCTION public.procurement_guard_binding();

-- ---------------------------------------------------------------------------
-- Job pin: binding and revision copied at creation, never changed afterwards.
-- ---------------------------------------------------------------------------
ALTER TABLE public.procurement_jobs
  ADD COLUMN connector_binding_id uuid REFERENCES public.procurement_account_bindings,
  ADD COLUMN connector_revision_id uuid REFERENCES public.procurement_connector_revisions,
  ADD COLUMN dispatch_credential_version text CHECK (dispatch_credential_version ~ '^[a-f0-9]{32}$'),
  ADD COLUMN supplier_order_evidence jsonb,
  ADD CONSTRAINT procurement_job_connector_pin CHECK ((connector_binding_id IS NULL)=(connector_revision_id IS NULL));

CREATE FUNCTION public.procurement_job_pin_connector() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.procurement_account_bindings;
BEGIN
  IF TG_OP='INSERT' THEN
    -- The row lock orders job creation against a concurrent revocation of the binding.
    SELECT * INTO b FROM public.procurement_account_bindings WHERE account_id=NEW.account_id AND revoked_at IS NULL FOR SHARE;
    IF b.id IS NULL THEN
      -- An account managed by a profile never falls back to the legacy connector path.
      IF EXISTS (SELECT 1 FROM public.procurement_account_bindings WHERE account_id=NEW.account_id) THEN
        RAISE EXCEPTION 'CONNECTOR_BINDING_REVOKED' USING ERRCODE='55000';
      END IF;
      NEW.connector_binding_id := NULL;
      NEW.connector_revision_id := NULL;
    ELSIF b.scope<>'CREATE' THEN
      RAISE EXCEPTION 'CONNECTOR_BINDING_READ_ONLY' USING ERRCODE='55000';
    ELSE
      NEW.connector_binding_id := b.id;
      NEW.connector_revision_id := b.revision_id;
    END IF;
  ELSIF NEW.connector_binding_id IS DISTINCT FROM OLD.connector_binding_id
    OR NEW.connector_revision_id IS DISTINCT FROM OLD.connector_revision_id THEN
    RAISE EXCEPTION 'Job connector pin is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_job_connector_pin BEFORE INSERT OR UPDATE ON public.procurement_jobs
FOR EACH ROW EXECUTE FUNCTION public.procurement_job_pin_connector();

-- Worker read: the pinned contract of a job and the live state of its binding and approval.
CREATE FUNCTION public.procurement_job_connector(job_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; b public.procurement_account_bindings; r public.procurement_connector_revisions; native jsonb;
BEGIN
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key;
  IF j.id IS NULL THEN RAISE EXCEPTION 'Job not found' USING ERRCODE='P0002'; END IF;
  native := (SELECT jsonb_build_object('currency',n.native_currency,'scale',n.native_scale)
    FROM public.procurement_native_wallets n WHERE n.wallet_id=j.wallet_id);
  IF j.connector_binding_id IS NULL THEN RETURN jsonb_build_object('jobId',j.id,'pinned',false,'walletId',j.wallet_id,'native',native); END IF;
  SELECT * INTO STRICT b FROM public.procurement_account_bindings WHERE id=j.connector_binding_id;
  SELECT * INTO STRICT r FROM public.procurement_connector_revisions WHERE id=j.connector_revision_id;
  RETURN jsonb_build_object('jobId',j.id,'pinned',true,'bindingId',b.id,'revisionId',r.id,'profileId',r.profile_id,
    'revision',r.revision,'schemaVersion',r.schema_version,'interpreterVersion',r.interpreter_version,'digest',r.digest,
    'document',r.document,'capabilities',r.capabilities,'hosts',to_jsonb(r.hosts),'secretRef',b.secret_ref,
    'environment',b.environment,'scope',b.scope,'bindingState',CASE WHEN b.revoked_at IS NULL THEN 'ACTIVE' ELSE 'REVOKED' END,
    'revokedAt',b.revoked_at,'credentialVersion',j.dispatch_credential_version,
    'approved',jsonb_build_object('read',public.procurement_connector_approved(r.id,b.environment,'READ'),
      'create',public.procurement_connector_approved(r.id,b.environment,'CREATE')),
    'walletId',j.wallet_id,'native',native);
END $$;

-- ---------------------------------------------------------------------------
-- Admin: profiles, revisions, reviews, bindings.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_connector_revision_json(r public.procurement_connector_revisions, with_document boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('id',r.id,'profileId',r.profile_id,'revision',r.revision,'schemaVersion',r.schema_version,
    'interpreterVersion',r.interpreter_version,'digest',r.digest,'capabilities',r.capabilities,'hosts',to_jsonb(r.hosts),
    'createdBy',r.created_by,'createdAt',r.created_at,
    'approvals',(SELECT jsonb_object_agg(e,jsonb_build_object('read',public.procurement_connector_approved(r.id,e,'READ'),
        'create',public.procurement_connector_approved(r.id,e,'CREATE')))
      FROM unnest(ARRAY['FIXTURE','SANDBOX','LIVE']) e))
    ||CASE WHEN with_document THEN jsonb_build_object('document',r.document) ELSE '{}'::jsonb END;
$$;

CREATE FUNCTION public.procurement_connector_insert_revision(actor uuid, profile_key uuid, next_revision integer, doc jsonb,
  doc_digest text, schema_v integer, interpreter_v text, caps jsonb, host_list text[]) RETURNS public.procurement_connector_revisions
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE created public.procurement_connector_revisions;
BEGIN
  IF doc IS NULL OR jsonb_typeof(doc)<>'object' OR octet_length(doc::text)>65536 THEN
    RAISE EXCEPTION 'CONNECTOR_DOCUMENT_INVALID' USING ERRCODE='22023';
  END IF;
  IF NOT public.procurement_connector_secret_free(doc) THEN RAISE EXCEPTION 'CONNECTOR_DOCUMENT_SECRET' USING ERRCODE='22023'; END IF;
  IF doc_digest IS NULL OR doc_digest !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'CONNECTOR_DIGEST_INVALID' USING ERRCODE='22023'; END IF;
  IF NOT coalesce(public.procurement_connector_capabilities_valid(caps),false) THEN
    RAISE EXCEPTION 'CONNECTOR_CAPABILITIES_INVALID' USING ERRCODE='22023';
  END IF;
  IF NOT coalesce(public.procurement_connector_hosts_valid(host_list),false) THEN
    RAISE EXCEPTION 'CONNECTOR_HOSTS_INVALID' USING ERRCODE='22023';
  END IF;
  IF schema_v IS NULL OR schema_v NOT BETWEEN 1 AND 1000 OR interpreter_v IS NULL OR interpreter_v !~ '^[a-z][a-z0-9.-]{0,39}$' THEN
    RAISE EXCEPTION 'CONNECTOR_DOCUMENT_INVALID' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.procurement_connector_revisions(profile_id,revision,schema_version,interpreter_version,digest,document,
    capabilities,hosts,created_by)
  VALUES(profile_key,next_revision,schema_v,interpreter_v,doc_digest,doc,caps,host_list,actor) RETURNING * INTO created;
  RETURN created;
END $$;

CREATE FUNCTION public.procurement_connector_profile_create(actor uuid, supplier_key uuid, doc jsonb, doc_digest text,
  schema_v integer, interpreter_v text, caps jsonb, host_list text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s public.procurement_suppliers; p public.procurement_connector_profiles; r public.procurement_connector_revisions;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO s FROM public.procurement_suppliers WHERE id=supplier_key FOR UPDATE;
  IF s.id IS NULL THEN RAISE EXCEPTION 'Supplier not found' USING ERRCODE='P0002'; END IF;
  IF s.purchase_mode<>'API' THEN RAISE EXCEPTION 'CONNECTOR_SUPPLIER_MANUAL' USING ERRCODE='55000'; END IF;
  SELECT * INTO p FROM public.procurement_connector_profiles WHERE supplier_id=s.id;
  IF p.id IS NOT NULL THEN
    -- A double submit of the same document replays; anything else must add a revision.
    SELECT * INTO r FROM public.procurement_connector_revisions WHERE profile_id=p.id AND revision=1;
    IF r.digest=doc_digest AND (SELECT max(revision) FROM public.procurement_connector_revisions WHERE profile_id=p.id)=1 THEN
      RETURN jsonb_build_object('profileId',p.id,'revision',public.procurement_connector_revision_json(r,false),'replayed',true);
    END IF;
    RAISE EXCEPTION 'CONNECTOR_PROFILE_EXISTS' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.procurement_connector_profiles(supplier_id,created_by) VALUES(s.id,actor) RETURNING * INTO p;
  r := public.procurement_connector_insert_revision(actor,p.id,1,doc,doc_digest,schema_v,interpreter_v,caps,host_list);
  RETURN jsonb_build_object('profileId',p.id,'revision',public.procurement_connector_revision_json(r,false),'replayed',false);
END $$;

CREATE FUNCTION public.procurement_connector_revision_add(actor uuid, profile_key uuid, expected_latest integer, doc jsonb,
  doc_digest text, schema_v integer, interpreter_v text, caps jsonb, host_list text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p public.procurement_connector_profiles; r public.procurement_connector_revisions; latest integer;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO p FROM public.procurement_connector_profiles WHERE id=profile_key FOR UPDATE;
  IF p.id IS NULL THEN RAISE EXCEPTION 'Profile not found' USING ERRCODE='P0002'; END IF;
  IF expected_latest IS NULL THEN RAISE EXCEPTION 'CONNECTOR_REVISION_CONFLICT' USING ERRCODE='55000'; END IF;
  SELECT max(revision) INTO STRICT latest FROM public.procurement_connector_revisions WHERE profile_id=p.id;
  SELECT * INTO r FROM public.procurement_connector_revisions WHERE profile_id=p.id AND digest=doc_digest;
  IF r.id IS NOT NULL THEN
    -- Replay of the call that created the latest revision.
    IF r.revision=latest AND expected_latest=latest-1 THEN
      RETURN jsonb_build_object('profileId',p.id,'revision',public.procurement_connector_revision_json(r,false),'replayed',true);
    END IF;
    RAISE EXCEPTION 'CONNECTOR_DIGEST_EXISTS' USING ERRCODE='55000';
  END IF;
  IF expected_latest<>latest THEN RAISE EXCEPTION 'CONNECTOR_REVISION_CONFLICT' USING ERRCODE='55000'; END IF;
  r := public.procurement_connector_insert_revision(actor,p.id,latest+1,doc,doc_digest,schema_v,interpreter_v,caps,host_list);
  RETURN jsonb_build_object('profileId',p.id,'revision',public.procurement_connector_revision_json(r,false),'replayed',false);
END $$;

-- W8 #17: why an approval of this revision, environment and scope cannot be recorded now; NULL when it can.
-- READ and CREATE both need a passing read test within 7 days (latest test wins); CREATE also needs READ and a
-- create-capable profile. Confirmation and evidence are request fields, checked by the caller.
CREATE FUNCTION public.procurement_connector_approval_block(r public.procurement_connector_revisions, env text, review_scope text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE latest_test public.procurement_connector_reviews;
BEGIN
  IF EXISTS (SELECT 1 FROM public.procurement_connector_reviews
      WHERE revision_id=r.id AND environment=env AND kind='REVOKED' AND scope='READ') THEN
    RETURN 'CONNECTOR_REVISION_REVOKED';
  END IF;
  IF public.procurement_connector_approved(r.id,env,review_scope) THEN RETURN 'CONNECTOR_ALREADY_APPROVED'; END IF;
  IF review_scope='CREATE' THEN
    IF NOT public.procurement_connector_approved(r.id,env,'READ') THEN RETURN 'CONNECTOR_READ_APPROVAL_REQUIRED'; END IF;
    IF NOT (r.capabilities->>'create')::boolean THEN RETURN 'CONNECTOR_CREATE_UNSUPPORTED'; END IF;
  END IF;
  SELECT * INTO latest_test FROM public.procurement_connector_reviews
    WHERE revision_id=r.id AND environment=env AND kind IN ('READ_TEST_PASSED','READ_TEST_FAILED') ORDER BY id DESC LIMIT 1;
  IF latest_test.id IS NULL OR latest_test.kind<>'READ_TEST_PASSED' THEN RETURN 'CONNECTOR_READ_TEST_REQUIRED'; END IF;
  IF latest_test.created_at<clock_timestamp()-interval '7 days' THEN RETURN 'CONNECTOR_READ_TEST_STALE'; END IF;
  RETURN NULL;
END $$;

-- Server-computed approval eligibility for one revision in one environment (the dashboard applies this rule).
CREATE FUNCTION public.procurement_connector_eligibility(r public.procurement_connector_revisions, env text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('environment',env,
    'approveRead',jsonb_build_object('ok',x.read IS NULL,'reason',x.read),
    'approveCreate',jsonb_build_object('ok',x.cr IS NULL,'reason',x.cr))
  FROM (SELECT public.procurement_connector_approval_block(r,env,'READ') AS read,
    public.procurement_connector_approval_block(r,env,'CREATE') AS cr) x;
$$;

-- Core of a review record; the caller holds the revision row lock.
CREATE FUNCTION public.procurement_connector_review_insert(actor uuid, r public.procurement_connector_revisions, review_kind text,
  env text, review_scope text, body jsonb, confirm boolean, ref text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  created public.procurement_connector_reviews;
  block text;
  revoked integer := 0;
  clean_ref text := nullif(btrim(ref),'');
BEGIN
  IF env IS NULL OR env NOT IN ('FIXTURE','SANDBOX','LIVE') THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  body := coalesce(body,'{}'::jsonb);
  IF jsonb_typeof(body)<>'object' OR octet_length(body::text)>16384 THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  IF NOT public.procurement_connector_secret_free(body) THEN RAISE EXCEPTION 'CONNECTOR_DOCUMENT_SECRET' USING ERRCODE='22023'; END IF;
  IF clean_ref IS NOT NULL AND (length(clean_ref)>300 OR clean_ref ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(clean_ref) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  IF review_kind IN ('READ_TEST_PASSED','READ_TEST_FAILED') THEN
    IF review_scope IS NOT NULL THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  ELSIF review_kind IN ('APPROVED','REVOKED') THEN
    IF review_scope IS NULL OR review_scope NOT IN ('READ','CREATE') THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  ELSE
    RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023';
  END IF;

  IF review_kind='APPROVED' THEN
    block := public.procurement_connector_approval_block(r,env,review_scope);
    IF block='CONNECTOR_ALREADY_APPROVED' THEN
      RETURN jsonb_build_object('revisionId',r.id,'kind',review_kind,'environment',env,'scope',review_scope,'replayed',true);
    END IF;
    IF block IS NOT NULL THEN RAISE EXCEPTION '%',block USING ERRCODE='55000'; END IF;
    IF review_scope='CREATE' THEN
      IF confirm IS DISTINCT FROM true THEN RAISE EXCEPTION 'CONNECTOR_CONFIRM_REQUIRED' USING ERRCODE='22023'; END IF;
      IF clean_ref IS NULL THEN RAISE EXCEPTION 'CONNECTOR_EVIDENCE_REQUIRED' USING ERRCODE='22023'; END IF;
    END IF;
  ELSIF review_kind='REVOKED' THEN
    IF NOT public.procurement_connector_approved(r.id,env,review_scope) THEN
      RAISE EXCEPTION 'CONNECTOR_NOT_APPROVED' USING ERRCODE='55000';
    END IF;
  END IF;

  INSERT INTO public.procurement_connector_reviews(revision_id,kind,environment,scope,evidence,evidence_ref,confirmed,actor)
  VALUES(r.id,review_kind,env,review_scope,body,clean_ref,coalesce(confirm,false) AND review_kind='APPROVED',actor)
  RETURNING * INTO created;

  -- Revoking an approval revokes the bindings that relied on it (READ revocation covers CREATE as well).
  IF review_kind='REVOKED' THEN
    UPDATE public.procurement_account_bindings SET revoked_by=actor,revoked_at=clock_timestamp(),revoke_reason='APPROVAL_REVOKED'
      WHERE revision_id=r.id AND environment=env AND revoked_at IS NULL AND (review_scope='READ' OR scope=review_scope);
    GET DIAGNOSTICS revoked = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('id',created.id,'revisionId',r.id,'kind',created.kind,'environment',created.environment,
    'scope',created.scope,'createdAt',created.created_at,'revokedBindings',revoked,'replayed',false);
END $$;

CREATE FUNCTION public.procurement_connector_review_record(actor uuid, revision_key uuid, review_kind text, env text,
  review_scope text, body jsonb, confirm boolean, ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.procurement_connector_revisions;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO r FROM public.procurement_connector_revisions WHERE id=revision_key FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Revision not found' USING ERRCODE='P0002'; END IF;
  -- The Admin records read tests only against the fixture; sandbox and live tests come from the worker.
  IF review_kind IN ('READ_TEST_PASSED','READ_TEST_FAILED') AND env IS DISTINCT FROM 'FIXTURE' THEN
    RAISE EXCEPTION 'CONNECTOR_READ_TEST_WORKER_ONLY' USING ERRCODE='55000';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_path_query(body,'lax $.**') v
      WHERE jsonb_typeof(v)='string' AND public.procurement_text_sensitive(v#>>'{}')) THEN
    RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023';
  END IF;
  RETURN public.procurement_connector_review_insert(actor,r,review_kind,env,review_scope,body,confirm,ref);
END $$;

-- Worker: result of a bounded read test it ran with the read-only executor.
-- W8 #10/#11: private to definer call chains (no runtime grant, invoker rights).
CREATE FUNCTION public.procurement_connector_read_test_record(revision_key uuid, env text, passed boolean, body jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.procurement_connector_revisions;
BEGIN
  IF passed IS NULL THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO r FROM public.procurement_connector_revisions WHERE id=revision_key FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Revision not found' USING ERRCODE='P0002'; END IF;
  RETURN public.procurement_connector_review_insert(NULL,r,CASE WHEN passed THEN 'READ_TEST_PASSED' ELSE 'READ_TEST_FAILED' END,
    env,NULL,body,false,NULL);
END $$;

CREATE FUNCTION public.procurement_connector_binding_json(b public.procurement_account_bindings) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('id',b.id,'accountId',b.account_id,'environment',b.environment,'revisionId',b.revision_id,
    'revision',(SELECT revision FROM public.procurement_connector_revisions WHERE id=b.revision_id),
    'secretRef',b.secret_ref,'scope',b.scope,'state',CASE WHEN b.revoked_at IS NULL THEN 'ACTIVE' ELSE 'REVOKED' END,
    'activatedBy',b.activated_by,'activatedAt',b.activated_at,'revokedBy',b.revoked_by,'revokedAt',b.revoked_at,
    'revokeReason',b.revoke_reason);
$$;

-- W8 blocker 2: a profile's money is (capabilities.currency, capabilities.minorScale). It must equal the wallet's
-- native denomination for a coin wallet, or the accounting wallet's currency and scale otherwise.
CREATE FUNCTION public.procurement_denomination_matches(wallet_key uuid, r public.procurement_connector_revisions) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT (n.native_currency,n.native_scale::integer)=(r.capabilities->>'currency',(r.capabilities->>'minorScale')::integer)
      FROM public.procurement_native_wallets n WHERE n.wallet_id=wallet_key),
    (SELECT (w.currency,w.minor_scale::integer)=(r.capabilities->>'currency',(r.capabilities->>'minorScale')::integer)
      FROM public.procurement_wallets w WHERE w.id=wallet_key), false);
$$;

CREATE FUNCTION public.procurement_connector_binding_activate(actor uuid, account_key uuid, revision_key uuid, ref text,
  binding_scope text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  a public.procurement_accounts; s public.procurement_suppliers; r public.procurement_connector_revisions;
  p public.procurement_connector_profiles; active_binding public.procurement_account_bindings; created public.procurement_account_bindings;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF ref IS NULL OR ref !~ '^[a-z][a-z0-9._-]{2,63}$' THEN RAISE EXCEPTION 'CONNECTOR_SECRET_REF_INVALID' USING ERRCODE='22023'; END IF;
  IF public.procurement_text_sensitive(ref) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  IF binding_scope IS NULL OR binding_scope NOT IN ('READ','CREATE') THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO a FROM public.procurement_accounts WHERE id=account_key;
  PERFORM 1 FROM public.procurement_suppliers WHERE id=a.supplier_id FOR NO KEY UPDATE;
  SELECT * INTO a FROM public.procurement_accounts WHERE id=account_key FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION 'Account not found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO r FROM public.procurement_connector_revisions WHERE id=revision_key FOR SHARE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Revision not found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO STRICT p FROM public.procurement_connector_profiles WHERE id=r.profile_id;
  SELECT * INTO STRICT s FROM public.procurement_suppliers WHERE id=a.supplier_id;
  IF p.supplier_id<>a.supplier_id THEN RAISE EXCEPTION 'CONNECTOR_ACCOUNT_MISMATCH' USING ERRCODE='55000'; END IF;
  IF s.purchase_mode<>'API' THEN RAISE EXCEPTION 'CONNECTOR_SUPPLIER_MANUAL' USING ERRCODE='55000'; END IF;
  SELECT * INTO active_binding FROM public.procurement_account_bindings WHERE account_id=a.id AND revoked_at IS NULL;
  IF active_binding.id IS NOT NULL THEN
    IF (active_binding.revision_id,active_binding.secret_ref,active_binding.scope)=(r.id,ref,binding_scope) THEN
      RETURN public.procurement_connector_binding_json(active_binding)||jsonb_build_object('replayed',true);
    END IF;
    RAISE EXCEPTION 'CONNECTOR_BINDING_ACTIVE' USING ERRCODE='55000';
  END IF;
  IF NOT public.procurement_connector_approved(r.id,s.environment,binding_scope) THEN
    RAISE EXCEPTION 'CONNECTOR_NOT_APPROVED' USING ERRCODE='55000';
  END IF;
  -- Serialize the denomination check against a concurrent native wallet declaration.
  PERFORM 1 FROM public.procurement_wallets WHERE id=a.wallet_id FOR SHARE;
  IF NOT public.procurement_denomination_matches(a.wallet_id,r) THEN
    RAISE EXCEPTION 'CONNECTOR_DENOMINATION_MISMATCH' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.procurement_account_bindings(account_id,environment,revision_id,secret_ref,scope,activated_by)
  VALUES(a.id,s.environment,r.id,ref,binding_scope,actor) RETURNING * INTO created;
  RETURN public.procurement_connector_binding_json(created)||jsonb_build_object('replayed',false);
END $$;

CREATE FUNCTION public.procurement_connector_binding_revoke(actor uuid, binding_key uuid, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.procurement_account_bindings; clean text := btrim(reason);
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF clean IS NULL OR length(clean) NOT BETWEEN 3 AND 300 OR clean ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(clean) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  SELECT * INTO b FROM public.procurement_account_bindings WHERE id=binding_key;
  IF b.id IS NULL THEN RAISE EXCEPTION 'Binding not found' USING ERRCODE='P0002'; END IF;
  PERFORM 1 FROM public.procurement_accounts WHERE id=b.account_id FOR UPDATE;
  SELECT * INTO STRICT b FROM public.procurement_account_bindings WHERE id=binding_key FOR UPDATE;
  IF b.revoked_at IS NOT NULL THEN
    RETURN public.procurement_connector_binding_json(b)||jsonb_build_object('replayed',true);
  END IF;
  UPDATE public.procurement_account_bindings SET revoked_by=actor,revoked_at=clock_timestamp(),revoke_reason=clean
    WHERE id=b.id RETURNING * INTO b;
  RETURN public.procurement_connector_binding_json(b)||jsonb_build_object('replayed',false);
END $$;

CREATE FUNCTION public.procurement_connector_list(actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,
      'supplier',jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'environment',s.environment,'purchaseMode',s.purchase_mode),
      'createdAt',p.created_at,
      'latest',(SELECT public.procurement_connector_revision_json(r,false) FROM public.procurement_connector_revisions r
        WHERE r.profile_id=p.id ORDER BY r.revision DESC LIMIT 1),
      'revisionCount',(SELECT count(*) FROM public.procurement_connector_revisions r WHERE r.profile_id=p.id),
      'activeBindings',(SELECT count(*) FROM public.procurement_account_bindings b JOIN public.procurement_accounts a ON a.id=b.account_id
        WHERE a.supplier_id=s.id AND b.revoked_at IS NULL)) ORDER BY s.name,p.id)
    FROM public.procurement_connector_profiles p JOIN public.procurement_suppliers s ON s.id=p.supplier_id),'[]'),
    'suppliersWithoutProfile',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,
      'environment',s.environment) ORDER BY s.name,s.id) FROM public.procurement_suppliers s
      WHERE s.purchase_mode='API' AND NOT EXISTS (SELECT 1 FROM public.procurement_connector_profiles p WHERE p.supplier_id=s.id)),'[]'));
END $$;

CREATE FUNCTION public.procurement_connector_detail(actor uuid, profile_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p public.procurement_connector_profiles; s public.procurement_suppliers;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO p FROM public.procurement_connector_profiles WHERE id=profile_key;
  IF p.id IS NULL THEN RAISE EXCEPTION 'Profile not found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO STRICT s FROM public.procurement_suppliers WHERE id=p.supplier_id;
  RETURN jsonb_build_object('id',p.id,'createdAt',p.created_at,'createdBy',p.created_by,
    'supplier',jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'environment',s.environment,'purchaseMode',s.purchase_mode),
    'revisions',coalesce((SELECT jsonb_agg(public.procurement_connector_revision_json(r,true)
        ||jsonb_build_object('eligibility',public.procurement_connector_eligibility(r,s.environment)) ORDER BY r.revision DESC)
      FROM public.procurement_connector_revisions r WHERE r.profile_id=p.id),'[]'),
    'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'revisionId',v.revision_id,'revision',r.revision,
        'kind',v.kind,'environment',v.environment,'scope',v.scope,'evidence',v.evidence,'evidenceRef',v.evidence_ref,
        'confirmed',v.confirmed,'actor',v.actor,'createdAt',v.created_at) ORDER BY v.id DESC)
      FROM public.procurement_connector_reviews v JOIN public.procurement_connector_revisions r ON r.id=v.revision_id
      WHERE r.profile_id=p.id),'[]'),
    'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'label',a.label,'externalRef',a.external_ref,
        'walletId',a.wallet_id) ORDER BY a.label,a.id) FROM public.procurement_accounts a WHERE a.supplier_id=s.id),'[]'),
    'bindings',coalesce((SELECT jsonb_agg(public.procurement_connector_binding_json(b) ORDER BY b.activated_at DESC,b.id)
      FROM public.procurement_account_bindings b JOIN public.procurement_accounts a ON a.id=b.account_id
      WHERE a.supplier_id=s.id),'[]'));
END $$;

CREATE FUNCTION public.procurement_native_wallet_declare(actor uuid, wallet_key uuid, currency_code text, scale integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w public.procurement_wallets; n public.procurement_native_wallets;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF currency_code IS NULL OR currency_code !~ '^[A-Z][A-Z0-9]{2,7}$' OR currency_code='VND' OR scale IS NULL OR scale NOT BETWEEN 0 AND 8 THEN
    RAISE EXCEPTION 'CREDIT_NATIVE_INVALID' USING ERRCODE='22023';
  END IF;
  SELECT * INTO w FROM public.procurement_wallets WHERE id=wallet_key FOR UPDATE;
  IF w.id IS NULL THEN RAISE EXCEPTION 'Wallet not found' USING ERRCODE='P0002'; END IF;
  -- The accounting wallet stays VND: holds, caps and settlement keep working unchanged.
  IF w.currency<>'VND' OR w.minor_scale<>0 THEN RAISE EXCEPTION 'AUTO_WALLET_NOT_VND' USING ERRCODE='55000'; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=w.id;
  IF n.wallet_id IS NOT NULL THEN
    IF (n.native_currency,n.native_scale)=(currency_code,scale) THEN
      RETURN jsonb_build_object('walletId',n.wallet_id,'nativeCurrency',n.native_currency,'nativeScale',n.native_scale,'replayed',true);
    END IF;
    RAISE EXCEPTION 'CREDIT_NATIVE_FIXED' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.procurement_native_wallets(wallet_id,native_currency,native_scale,created_by)
  VALUES(w.id,currency_code,scale,actor) RETURNING * INTO n;
  RETURN jsonb_build_object('walletId',n.wallet_id,'nativeCurrency',n.native_currency,'nativeScale',n.native_scale,'replayed',false);
END $$;

-- ---------------------------------------------------------------------------
-- VND-funded native credit lots and their FIFO ledger.
-- Entry amounts are signed by their effect on the lot's remaining balance:
--   RESERVE, SETTLE, MANUAL_DEBIT < 0; RELEASE > 0; CORRECTION either sign.
-- Settling releases the whole reserved slice and records the charged part as SETTLE, so
--   remaining = credited - reserved - settled - manual + released ± corrections.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_credit_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.procurement_native_wallets,
  topup_ref text COLLATE "C" NOT NULL CHECK (topup_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  vnd_paid bigint NOT NULL CHECK (vnd_paid>0),
  native_credited_minor bigint NOT NULL CHECK (native_credited_minor>0),
  credited_at timestamptz NOT NULL CHECK (isfinite(credited_at)),
  evidence_ref text NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 300 AND evidence_ref !~ '[[:cntrl:]]'),
  note text CHECK (note IS NULL OR (length(note) BETWEEN 1 AND 500 AND note !~ '[[:cntrl:]]')),
  actor uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (wallet_id,topup_ref)
);
CREATE INDEX procurement_credit_lot_fifo ON public.procurement_credit_lots(wallet_id,credited_at,id);
CREATE TRIGGER procurement_credit_lot_immutable BEFORE UPDATE OR DELETE ON public.procurement_credit_lots
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE TABLE public.procurement_credit_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_id uuid NOT NULL REFERENCES public.procurement_credit_lots,
  kind text NOT NULL CHECK (kind IN ('RESERVE','RELEASE','SETTLE','MANUAL_DEBIT','CORRECTION','REFUND')),
  job_id uuid REFERENCES public.procurement_jobs,
  manual_purchase_id uuid REFERENCES public.procurement_manual_purchases,
  native_minor bigint NOT NULL,
  vnd_minor bigint NOT NULL,
  reason text CHECK (reason IS NULL OR (length(reason) BETWEEN 3 AND 300 AND reason !~ '[[:cntrl:]]')),
  actor uuid REFERENCES public.admin_users,
  -- W6 follow-up: the Admin request that wrote a CORRECTION or REFUND entry (idempotency key).
  request_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((request_id IS NOT NULL)=(kind IN ('CORRECTION','REFUND'))),
  CHECK (CASE kind
    WHEN 'CORRECTION' THEN job_id IS NULL AND manual_purchase_id IS NULL AND actor IS NOT NULL AND reason IS NOT NULL
      AND (native_minor<>0 OR vnd_minor<>0)
    WHEN 'REFUND' THEN job_id IS NOT NULL AND manual_purchase_id IS NULL AND actor IS NOT NULL AND reason IS NOT NULL
      AND native_minor>0 AND vnd_minor>=0
    WHEN 'MANUAL_DEBIT' THEN job_id IS NULL AND manual_purchase_id IS NOT NULL AND actor IS NOT NULL AND native_minor<0 AND vnd_minor<=0
    WHEN 'RELEASE' THEN job_id IS NOT NULL AND manual_purchase_id IS NULL AND native_minor>0 AND vnd_minor>=0
    ELSE job_id IS NOT NULL AND manual_purchase_id IS NULL AND native_minor<0 AND vnd_minor<=0 END)
);
CREATE INDEX procurement_credit_entry_lot ON public.procurement_credit_entries(lot_id);
CREATE UNIQUE INDEX procurement_credit_entry_request ON public.procurement_credit_entries(request_id,lot_id) WHERE request_id IS NOT NULL;
CREATE INDEX procurement_credit_entry_job ON public.procurement_credit_entries(job_id) WHERE job_id IS NOT NULL;
CREATE INDEX procurement_credit_entry_manual ON public.procurement_credit_entries(manual_purchase_id) WHERE manual_purchase_id IS NOT NULL;
CREATE TRIGGER procurement_credit_entry_immutable BEFORE UPDATE OR DELETE ON public.procurement_credit_entries
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- Backstop: no entry may leave a lot negative in native units or VND.
CREATE FUNCTION public.procurement_credit_entry_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.procurement_credit_lots l
      WHERE l.id=NEW.lot_id AND (l.native_credited_minor+(SELECT coalesce(sum(native_minor),0) FROM public.procurement_credit_entries WHERE lot_id=l.id)<0
        OR l.vnd_paid+(SELECT coalesce(sum(vnd_minor),0) FROM public.procurement_credit_entries WHERE lot_id=l.id)<0)) THEN
    RAISE EXCEPTION 'CREDIT_NEGATIVE' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER procurement_credit_entry_guard AFTER INSERT ON public.procurement_credit_entries
FOR EACH ROW EXECUTE FUNCTION public.procurement_credit_entry_guard();

-- Per-wallet serialization for every lot movement.
CREATE FUNCTION public.procurement_credit_lock(wallet_key uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  SELECT pg_advisory_xact_lock(52052,hashtext(wallet_key::text));
$$;

CREATE FUNCTION public.procurement_credit_lot_balances(wallet_key uuid)
RETURNS TABLE(lot_id uuid, credited_at timestamptz, native_remaining bigint, vnd_remaining bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT l.id,l.credited_at,(l.native_credited_minor+coalesce(sum(e.native_minor),0))::bigint,
    (l.vnd_paid+coalesce(sum(e.vnd_minor),0))::bigint
  FROM public.procurement_credit_lots l LEFT JOIN public.procurement_credit_entries e ON e.lot_id=l.id
  WHERE l.wallet_id=wallet_key GROUP BY l.id ORDER BY l.credited_at,l.id;
$$;

-- FIFO allocation of need native units across lots. Each slice costs its exact share of the lot's remaining
-- VND rounded up; the slice that empties a lot takes all of the lot's remaining VND, so exhausting a lot
-- allocates exactly what was paid for it. NULL when the lots cannot cover the amount.
CREATE FUNCTION public.procurement_credit_allocate(wallet_key uuid, need bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE l record; left_native bigint := need; take bigint; cost bigint; slices jsonb := '[]'; total bigint := 0;
BEGIN
  FOR l IN SELECT * FROM public.procurement_credit_lot_balances(wallet_key) b WHERE b.native_remaining>0 LOOP
    EXIT WHEN left_native=0;
    take := least(left_native,l.native_remaining);
    cost := CASE WHEN take=l.native_remaining THEN l.vnd_remaining
      ELSE ceil(l.vnd_remaining::numeric*take/l.native_remaining)::bigint END;
    slices := slices||jsonb_build_object('lotId',l.lot_id,'nativeMinor',take::text,'vndMinor',cost::text);
    total := total+cost;
    left_native := left_native-take;
  END LOOP;
  IF left_native>0 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('vndMinor',total::text,'allocations',slices);
END $$;

CREATE FUNCTION public.procurement_credit_job_wallet(job_key uuid) RETURNS public.procurement_native_wallets
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; n public.procurement_native_wallets;
BEGIN
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key;
  IF j.id IS NULL THEN RAISE EXCEPTION 'Job not found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=j.wallet_id;
  IF n.wallet_id IS NULL THEN RAISE EXCEPTION 'CREDIT_WALLET_NOT_NATIVE' USING ERRCODE='55000'; END IF;
  PERFORM public.procurement_credit_lock(n.wallet_id);
  RETURN n;
END $$;

-- A job's reservation as first made, its state and what is still outstanding.
-- Task 3.10 W6: a job reserves again after a full release without any settlement (for example an unsent dispatch
-- returned to BUDGET_HELD). Each run of consecutive RESERVE entries starts a round; the state describes the latest one.
CREATE FUNCTION public.procurement_credit_job_state(job_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH ordered AS (
    SELECT e.id,e.kind,lag(e.kind) OVER (ORDER BY e.id) AS previous FROM public.procurement_credit_entries e WHERE e.job_id=job_key),
  round_start AS (
    SELECT coalesce(max(id),0) AS id FROM ordered WHERE kind='RESERVE' AND previous IS DISTINCT FROM 'RESERVE'),
  per_lot AS (
    SELECT e.lot_id,l.credited_at,
      -sum(e.native_minor) FILTER (WHERE e.kind='RESERVE') AS reserved_native,
      -sum(e.vnd_minor) FILTER (WHERE e.kind='RESERVE') AS reserved_vnd,
      -sum(e.native_minor) FILTER (WHERE e.kind IN ('RESERVE','RELEASE')) AS open_native,
      -sum(e.vnd_minor) FILTER (WHERE e.kind IN ('RESERVE','RELEASE')) AS open_vnd,
      -sum(e.native_minor) FILTER (WHERE e.kind='SETTLE') AS settled_native,
      -sum(e.vnd_minor) FILTER (WHERE e.kind='SETTLE') AS settled_vnd,
      sum(e.native_minor) FILTER (WHERE e.kind='REFUND') AS refunded_native,
      sum(e.vnd_minor) FILTER (WHERE e.kind='REFUND') AS refunded_vnd
    FROM public.procurement_credit_entries e JOIN public.procurement_credit_lots l ON l.id=e.lot_id
    WHERE e.job_id=job_key AND e.id>=(SELECT id FROM round_start) GROUP BY e.lot_id,l.credited_at)
  SELECT CASE WHEN count(*)=0 THEN NULL ELSE jsonb_build_object(
    'jobId',job_key,
    'nativeMinor',coalesce(sum(reserved_native),0)::text,'vndMinor',coalesce(sum(reserved_vnd),0)::text,
    'openNativeMinor',coalesce(sum(open_native),0)::text,'openVndMinor',coalesce(sum(open_vnd),0)::text,
    'settledNativeMinor',coalesce(sum(settled_native),0)::text,'settledVndMinor',coalesce(sum(settled_vnd),0)::text,
    'refundedNativeMinor',coalesce(sum(refunded_native),0)::text,'refundedVndMinor',coalesce(sum(refunded_vnd),0)::text,
    'state',CASE WHEN coalesce(sum(open_native),0)>0 THEN 'RESERVED'
      WHEN bool_or(settled_native IS NOT NULL) THEN 'SETTLED' ELSE 'RELEASED' END,
    'allocations',jsonb_agg(jsonb_build_object('lotId',lot_id,'nativeMinor',coalesce(reserved_native,0)::text,
      'vndMinor',coalesce(reserved_vnd,0)::text) ORDER BY credited_at,lot_id)) END
  FROM per_lot;
$$;

-- W8 #10/#11: private to definer call chains (no runtime grant, invoker rights).
CREATE FUNCTION public.procurement_credit_reserve(job_key uuid, native_amount bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n public.procurement_native_wallets; existing jsonb; plan jsonb; slice jsonb; j public.procurement_jobs;
BEGIN
  IF native_amount IS NULL OR native_amount<=0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  n := public.procurement_credit_job_wallet(job_key);
  existing := public.procurement_credit_job_state(job_key);
  -- A fully released round without any settlement may be followed by a new reservation (W6).
  IF existing IS NOT NULL AND NOT (existing->>'state'='RELEASED' AND (existing->>'settledNativeMinor')::bigint=0) THEN
    IF (existing->>'nativeMinor')::bigint<>native_amount THEN RAISE EXCEPTION 'CREDIT_RESERVATION_MISMATCH' USING ERRCODE='55000'; END IF;
    RETURN existing||jsonb_build_object('ok',true,'replayed',true);
  END IF;
  SELECT * INTO STRICT j FROM public.procurement_jobs WHERE id=job_key;
  IF j.state IN ('CLOSED','CANCELLED','REJECTED_FINAL','ELIGIBLE','QUARANTINED') THEN
    RAISE EXCEPTION 'CREDIT_JOB_CLOSED' USING ERRCODE='55000';
  END IF;
  plan := public.procurement_credit_allocate(n.wallet_id,native_amount);
  IF plan IS NULL THEN
    -- Nothing is reserved when the lots cannot cover the whole amount.
    RETURN jsonb_build_object('ok',false,'block','CREDIT_INSUFFICIENT','jobId',job_key,'nativeMinor',native_amount::text,
      'availableNativeMinor',(SELECT coalesce(sum(native_remaining),0) FROM public.procurement_credit_lot_balances(n.wallet_id))::text);
  END IF;
  FOR slice IN SELECT * FROM jsonb_array_elements(plan->'allocations') LOOP
    INSERT INTO public.procurement_credit_entries(lot_id,kind,job_id,native_minor,vnd_minor)
    VALUES((slice->>'lotId')::uuid,'RESERVE',job_key,-(slice->>'nativeMinor')::bigint,-(slice->>'vndMinor')::bigint);
  END LOOP;
  RETURN public.procurement_credit_job_state(job_key)||jsonb_build_object('ok',true,'replayed',false);
END $$;

-- W8 #10/#11: private to definer call chains (no runtime grant, invoker rights).
CREATE FUNCTION public.procurement_credit_settle(job_key uuid, charged bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n public.procurement_native_wallets; st jsonb; s record; left_native bigint; c bigint; cost bigint; total bigint := 0;
BEGIN
  IF charged IS NULL OR charged<0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  n := public.procurement_credit_job_wallet(job_key);
  st := public.procurement_credit_job_state(job_key);
  IF st IS NULL THEN RAISE EXCEPTION 'CREDIT_NOT_RESERVED' USING ERRCODE='55000'; END IF;
  IF st->>'state'<>'RESERVED' THEN
    IF (st->>'state'='SETTLED' OR (st->>'state'='RELEASED' AND charged=0)) AND (st->>'settledNativeMinor')::bigint=charged THEN
      RETURN jsonb_build_object('ok',true,'replayed',true,'jobId',job_key,'nativeChargedMinor',charged::text,
        'vndMinor',st->>'settledVndMinor','state',st->'state');
    END IF;
    RAISE EXCEPTION 'CREDIT_SETTLEMENT_MISMATCH' USING ERRCODE='55000';
  END IF;
  IF charged>(st->>'openNativeMinor')::bigint THEN
    -- The reservation stays in place for review.
    RETURN jsonb_build_object('ok',false,'block','CREDIT_OVERRUN','jobId',job_key,'nativeChargedMinor',charged::text,
      'reservedNativeMinor',st->>'openNativeMinor');
  END IF;
  left_native := charged;
  FOR s IN SELECT e.lot_id,-sum(e.native_minor)::bigint AS native_open,-sum(e.vnd_minor)::bigint AS vnd_open
      FROM public.procurement_credit_entries e JOIN public.procurement_credit_lots l ON l.id=e.lot_id
      WHERE e.job_id=job_key AND e.kind IN ('RESERVE','RELEASE')
      GROUP BY e.lot_id,l.credited_at HAVING sum(e.native_minor)<>0 OR sum(e.vnd_minor)<>0 ORDER BY l.credited_at,e.lot_id LOOP
    c := least(left_native,s.native_open);
    cost := CASE WHEN c=s.native_open THEN s.vnd_open WHEN c=0 THEN 0
      ELSE ceil(s.vnd_open::numeric*c/s.native_open)::bigint END;
    INSERT INTO public.procurement_credit_entries(lot_id,kind,job_id,native_minor,vnd_minor)
    VALUES(s.lot_id,'RELEASE',job_key,s.native_open,s.vnd_open);
    IF c>0 THEN
      INSERT INTO public.procurement_credit_entries(lot_id,kind,job_id,native_minor,vnd_minor)
      VALUES(s.lot_id,'SETTLE',job_key,-c,-cost);
    END IF;
    total := total+cost;
    left_native := left_native-c;
  END LOOP;
  st := public.procurement_credit_job_state(job_key);
  RETURN jsonb_build_object('ok',true,'replayed',false,'jobId',job_key,'nativeChargedMinor',charged::text,'vndMinor',total::text,
    'releasedNativeMinor',((st->>'nativeMinor')::bigint-charged)::text,'state',st->'state');
END $$;

-- W8 #10/#11: private to definer call chains (no runtime grant, invoker rights).
CREATE FUNCTION public.procurement_credit_release(job_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n public.procurement_native_wallets; s record; native_total bigint := 0; vnd_total bigint := 0;
BEGIN
  n := public.procurement_credit_job_wallet(job_key);
  FOR s IN SELECT e.lot_id,-sum(e.native_minor)::bigint AS native_open,-sum(e.vnd_minor)::bigint AS vnd_open
      FROM public.procurement_credit_entries e WHERE e.job_id=job_key AND e.kind IN ('RESERVE','RELEASE')
      GROUP BY e.lot_id HAVING sum(e.native_minor)<>0 OR sum(e.vnd_minor)<>0 LOOP
    INSERT INTO public.procurement_credit_entries(lot_id,kind,job_id,native_minor,vnd_minor)
    VALUES(s.lot_id,'RELEASE',job_key,s.native_open,s.vnd_open);
    native_total := native_total+s.native_open;
    vnd_total := vnd_total+s.vnd_open;
  END LOOP;
  RETURN jsonb_build_object('ok',true,'jobId',job_key,'releasedNativeMinor',native_total::text,'releasedVndMinor',vnd_total::text,
    'replayed',native_total=0 AND vnd_total=0,'state',public.procurement_credit_job_state(job_key)->'state');
END $$;

CREATE FUNCTION public.procurement_credit_topup(actor uuid, wallet_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  n public.procurement_native_wallets; existing public.procurement_credit_lots; created public.procurement_credit_lots;
  ref text; vnd bigint; native_amount bigint; credited timestamptz; evidence text; memo text;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF fields IS NULL OR jsonb_typeof(fields)<>'object' THEN RAISE EXCEPTION 'CREDIT_TOPUP_INVALID' USING ERRCODE='22023'; END IF;
  ref := fields->>'topupRef';
  evidence := btrim(fields->>'evidenceRef');
  memo := nullif(btrim(fields->>'note'),'');
  IF ref IS NULL OR ref !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
    OR coalesce(fields->>'vndPaid','') !~ '^[1-9][0-9]{0,17}$' OR coalesce(fields->>'nativeCreditedMinor','') !~ '^[1-9][0-9]{0,17}$'
    OR evidence IS NULL OR length(evidence) NOT BETWEEN 1 AND 300 OR evidence ~ '[[:cntrl:]]'
    OR (memo IS NOT NULL AND (length(memo)>500 OR memo ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'CREDIT_TOPUP_INVALID' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(coalesce(evidence,'')||' '||coalesce(memo,'')) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  vnd := (fields->>'vndPaid')::bigint;
  native_amount := (fields->>'nativeCreditedMinor')::bigint;
  BEGIN credited := (fields->>'creditedAt')::timestamptz;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'CREDIT_TOPUP_INVALID' USING ERRCODE='22023'; END;
  IF credited IS NULL OR NOT isfinite(credited) OR credited>clock_timestamp()+interval '5 minutes' OR credited<'2020-01-01'::timestamptz THEN
    RAISE EXCEPTION 'CREDIT_TOPUP_INVALID' USING ERRCODE='22023';
  END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=wallet_key;
  IF n.wallet_id IS NULL THEN RAISE EXCEPTION 'CREDIT_WALLET_NOT_NATIVE' USING ERRCODE='55000'; END IF;
  PERFORM public.procurement_credit_lock(n.wallet_id);
  SELECT * INTO existing FROM public.procurement_credit_lots WHERE wallet_id=n.wallet_id AND topup_ref=ref;
  IF existing.id IS NOT NULL THEN
    IF (existing.vnd_paid,existing.native_credited_minor,existing.credited_at,existing.evidence_ref)<>(vnd,native_amount,credited,evidence)
      OR existing.note IS DISTINCT FROM memo THEN
      RAISE EXCEPTION 'CREDIT_TOPUP_CONFLICT' USING ERRCODE='55000';
    END IF;
    created := existing;
  ELSE
    INSERT INTO public.procurement_credit_lots(wallet_id,topup_ref,vnd_paid,native_credited_minor,credited_at,evidence_ref,note,actor)
    VALUES(n.wallet_id,ref,vnd,native_amount,credited,evidence,memo,actor) RETURNING * INTO created;
  END IF;
  RETURN jsonb_build_object('id',created.id,'walletId',created.wallet_id,'topupRef',created.topup_ref,
    'vndPaid',created.vnd_paid::text,'nativeCreditedMinor',created.native_credited_minor::text,'creditedAt',created.credited_at,
    'nativeCurrency',n.native_currency,'nativeScale',n.native_scale,'replayed',existing.id IS NOT NULL);
END $$;

-- W6 follow-up: request_key is a required idempotency key. The same request with the same body returns the same
-- entry; any other body (or a key already used by another credit request) is refused.
CREATE FUNCTION public.procurement_credit_correction(actor uuid, lot_key uuid, request_key uuid, native_delta bigint,
  vnd_delta bigint, reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE l public.procurement_credit_lots; b record; clean text := btrim(reason); created public.procurement_credit_entries;
  prior public.procurement_credit_entries;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF request_key IS NULL OR native_delta IS NULL OR vnd_delta IS NULL OR (native_delta=0 AND vnd_delta=0)
    OR clean IS NULL OR length(clean) NOT BETWEEN 3 AND 300 OR clean ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'CREDIT_CORRECTION_INVALID' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(clean) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  SELECT * INTO l FROM public.procurement_credit_lots WHERE id=lot_key;
  IF l.id IS NULL THEN RAISE EXCEPTION 'Lot not found' USING ERRCODE='P0002'; END IF;
  PERFORM public.procurement_credit_lock(l.wallet_id);
  SELECT * INTO prior FROM public.procurement_credit_entries WHERE request_id=request_key ORDER BY id LIMIT 1;
  IF prior.id IS NOT NULL OR EXISTS (SELECT 1 FROM public.procurement_credit_requests r WHERE r.request_id=request_key) THEN
    IF prior.kind IS DISTINCT FROM 'CORRECTION' OR prior.lot_id<>l.id OR prior.native_minor<>native_delta
      OR prior.vnd_minor<>vnd_delta OR prior.reason IS DISTINCT FROM clean THEN
      RAISE EXCEPTION 'CREDIT_REQUEST_CONFLICT' USING ERRCODE='55000';
    END IF;
    SELECT * INTO STRICT b FROM public.procurement_credit_lot_balances(l.wallet_id) x WHERE x.lot_id=l.id;
    RETURN jsonb_build_object('id',prior.id,'lotId',l.id,'requestId',request_key,'nativeDeltaMinor',native_delta::text,
      'vndDelta',vnd_delta::text,'nativeRemainingMinor',b.native_remaining::text,'vndRemaining',b.vnd_remaining::text,'replayed',true);
  END IF;
  SELECT * INTO STRICT b FROM public.procurement_credit_lot_balances(l.wallet_id) x WHERE x.lot_id=l.id;
  -- Never negative; never VND left on a lot without native units to carry it.
  IF b.native_remaining+native_delta<0 OR b.vnd_remaining+vnd_delta<0
    OR (b.native_remaining+native_delta=0 AND b.vnd_remaining+vnd_delta>0) THEN
    RAISE EXCEPTION 'CREDIT_NEGATIVE' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.procurement_credit_entries(lot_id,kind,native_minor,vnd_minor,reason,actor,request_id)
  VALUES(l.id,'CORRECTION',native_delta,vnd_delta,clean,actor,request_key) RETURNING * INTO created;
  RETURN jsonb_build_object('id',created.id,'lotId',l.id,'requestId',request_key,'nativeDeltaMinor',native_delta::text,
    'vndDelta',vnd_delta::text,'nativeRemainingMinor',(b.native_remaining+native_delta)::text,
    'vndRemaining',(b.vnd_remaining+vnd_delta)::text,'replayed',false);
END $$;

-- W8 #11: one debit header per manual purchase (unique), naming the wallet, the native debit and its VND value.
-- The header is written before any entry, so two concurrent debits of one purchase can never both commit.
CREATE TABLE public.procurement_manual_debits (
  manual_purchase_id uuid PRIMARY KEY REFERENCES public.procurement_manual_purchases,
  wallet_id uuid NOT NULL REFERENCES public.procurement_wallets,
  native_currency text NOT NULL,
  native_scale smallint NOT NULL,
  native_minor bigint NOT NULL CHECK (native_minor>0),
  vnd_minor bigint NOT NULL CHECK (vnd_minor>=0),
  actor uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER procurement_manual_debit_immutable BEFORE UPDATE OR DELETE ON public.procurement_manual_debits
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

-- W8 #10/#11: private to the combined Admin entry point (procurement_record_manual_coin_purchase), invoker rights,
-- no runtime grant. The caller holds the purchase identity lock and then the wallet lock.
CREATE FUNCTION public.procurement_credit_manual_debit(actor uuid, purchase_key uuid, wallet_key uuid, native_amount bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  m public.procurement_manual_purchases; w public.procurement_wallets; n public.procurement_native_wallets;
  h public.procurement_manual_debits; plan jsonb; slice jsonb;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF native_amount IS NULL OR native_amount<=0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO m FROM public.procurement_manual_purchases WHERE id=purchase_key;
  IF m.id IS NULL THEN RAISE EXCEPTION 'Manual purchase not found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO w FROM public.procurement_wallets WHERE id=wallet_key;
  IF w.id IS NULL THEN RAISE EXCEPTION 'Wallet not found' USING ERRCODE='P0002'; END IF;
  IF w.supplier_id<>m.supplier_id THEN RAISE EXCEPTION 'CREDIT_WALLET_MISMATCH' USING ERRCODE='55000'; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=w.id;
  IF n.wallet_id IS NULL THEN RAISE EXCEPTION 'CREDIT_WALLET_NOT_NATIVE' USING ERRCODE='55000'; END IF;
  PERFORM public.procurement_credit_lock(n.wallet_id);
  SELECT * INTO h FROM public.procurement_manual_debits WHERE manual_purchase_id=m.id;
  IF h.manual_purchase_id IS NOT NULL THEN
    IF h.native_minor<>native_amount OR h.wallet_id<>n.wallet_id THEN RAISE EXCEPTION 'CREDIT_DEBIT_MISMATCH' USING ERRCODE='55000'; END IF;
    RETURN jsonb_build_object('ok',true,'replayed',true,'manualPurchaseId',m.id,'walletId',h.wallet_id,
      'nativeMinor',h.native_minor::text,'vndMinor',h.vnd_minor::text,
      'allocations',(SELECT jsonb_agg(jsonb_build_object('lotId',e.lot_id,'nativeMinor',(-e.native_minor)::text,
        'vndMinor',(-e.vnd_minor)::text) ORDER BY e.id) FROM public.procurement_credit_entries e
        WHERE e.manual_purchase_id=m.id AND e.kind='MANUAL_DEBIT'));
  END IF;
  plan := public.procurement_credit_allocate(n.wallet_id,native_amount);
  IF plan IS NULL THEN RAISE EXCEPTION 'CREDIT_INSUFFICIENT' USING ERRCODE='55000'; END IF;
  -- The valued VND must be the VND the purchase records (currency VND, the recorded amount).
  IF m.currency<>'VND' OR m.minor_scale<>0 OR (plan->>'vndMinor')::bigint<>m.paid_minor THEN
    RAISE EXCEPTION 'CREDIT_VALUATION_CHANGED' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.procurement_manual_debits(manual_purchase_id,wallet_id,native_currency,native_scale,native_minor,vnd_minor,actor)
  VALUES(m.id,n.wallet_id,n.native_currency,n.native_scale,native_amount,(plan->>'vndMinor')::bigint,actor);
  FOR slice IN SELECT * FROM jsonb_array_elements(plan->'allocations') LOOP
    INSERT INTO public.procurement_credit_entries(lot_id,kind,manual_purchase_id,native_minor,vnd_minor,actor)
    VALUES((slice->>'lotId')::uuid,'MANUAL_DEBIT',m.id,-(slice->>'nativeMinor')::bigint,-(slice->>'vndMinor')::bigint,actor);
  END LOOP;
  RETURN jsonb_build_object('ok',true,'replayed',false,'manualPurchaseId',m.id,'walletId',n.wallet_id,
    'nativeMinor',native_amount::text)||plan;
END $$;

-- Admin report. Top-up cash (funding) and consumed cost (purchases) are reported apart, never added together.
CREATE FUNCTION public.procurement_credit_summary(actor uuid, wallet_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n public.procurement_native_wallets; w public.procurement_wallets; lots jsonb;
  f1 bigint; f2 bigint; f3 bigint; f4 bigint; f5 bigint; f6 bigint; f7 bigint; f8 bigint; f9 bigint; f10 bigint;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO w FROM public.procurement_wallets WHERE id=wallet_key;
  IF w.id IS NULL THEN RAISE EXCEPTION 'Wallet not found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=w.id;
  IF n.wallet_id IS NULL THEN
    RETURN jsonb_build_object('walletId',w.id,'currency',w.currency,'native',null,'lots','[]'::jsonb);
  END IF;
  WITH per_lot AS (
    SELECT l.*,
      coalesce(sum(e.native_minor) FILTER (WHERE e.kind='CORRECTION'),0)::bigint AS corr_native,
      coalesce(sum(e.vnd_minor) FILTER (WHERE e.kind='CORRECTION'),0)::bigint AS corr_vnd,
      coalesce(-sum(e.native_minor) FILTER (WHERE e.kind IN ('RESERVE','RELEASE')),0)::bigint AS open_native,
      coalesce(-sum(e.vnd_minor) FILTER (WHERE e.kind IN ('RESERVE','RELEASE')),0)::bigint AS open_vnd,
      -- W6 follow-up: an Admin CREDIT_REFUND (REFUND, > 0) reduces the consumed cost of its lot.
      coalesce(-sum(e.native_minor) FILTER (WHERE e.kind IN ('SETTLE','REFUND')),0)::bigint AS settled_native,
      coalesce(-sum(e.vnd_minor) FILTER (WHERE e.kind IN ('SETTLE','REFUND')),0)::bigint AS settled_vnd,
      coalesce(sum(e.native_minor) FILTER (WHERE e.kind='REFUND'),0)::bigint AS refunded_native,
      coalesce(sum(e.vnd_minor) FILTER (WHERE e.kind='REFUND'),0)::bigint AS refunded_vnd,
      coalesce(-sum(e.native_minor) FILTER (WHERE e.kind='MANUAL_DEBIT'),0)::bigint AS manual_native,
      coalesce(-sum(e.vnd_minor) FILTER (WHERE e.kind='MANUAL_DEBIT'),0)::bigint AS manual_vnd,
      (l.native_credited_minor+coalesce(sum(e.native_minor),0))::bigint AS remaining_native,
      (l.vnd_paid+coalesce(sum(e.vnd_minor),0))::bigint AS remaining_vnd
    FROM public.procurement_credit_lots l LEFT JOIN public.procurement_credit_entries e ON e.lot_id=l.id
    WHERE l.wallet_id=n.wallet_id GROUP BY l.id)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'topupRef',p.topup_ref,'creditedAt',p.credited_at,
      'evidenceRef',p.evidence_ref,'note',p.note,'actor',p.actor,'createdAt',p.created_at,
      'vndPaid',p.vnd_paid::text,'nativeCreditedMinor',p.native_credited_minor::text,
      -- VND per one whole native unit, as an exact decimal string with 6 fractional digits.
      'vndPerUnit',round(p.vnd_paid::numeric*power(10::numeric,n.native_scale)/p.native_credited_minor,6)::text,
      'correctionNativeMinor',p.corr_native::text,'correctionVnd',p.corr_vnd::text,
      'reservedNativeMinor',p.open_native::text,'reservedVnd',p.open_vnd::text,
      'settledNativeMinor',p.settled_native::text,'settledVnd',p.settled_vnd::text,
      'refundedNativeMinor',p.refunded_native::text,'refundedVnd',p.refunded_vnd::text,
      'manualNativeMinor',p.manual_native::text,'manualVnd',p.manual_vnd::text,
      'remainingNativeMinor',p.remaining_native::text,'remainingVnd',p.remaining_vnd::text) ORDER BY p.credited_at,p.id),'[]'),
    coalesce(sum(p.vnd_paid),0)::bigint, coalesce(sum(p.native_credited_minor),0)::bigint,
    coalesce(sum(p.corr_vnd),0)::bigint, coalesce(sum(p.corr_native),0)::bigint,
    coalesce(sum(p.settled_vnd+p.manual_vnd),0)::bigint, coalesce(sum(p.settled_native+p.manual_native),0)::bigint,
    coalesce(sum(p.open_vnd),0)::bigint, coalesce(sum(p.open_native),0)::bigint,
    coalesce(sum(p.remaining_vnd),0)::bigint, coalesce(sum(p.remaining_native),0)::bigint
  INTO lots,f1,f2,f3,f4,f5,f6,f7,f8,f9,f10 FROM per_lot p;
  RETURN jsonb_build_object('walletId',w.id,'currency',w.currency,
    'native',jsonb_build_object('currency',n.native_currency,'scale',n.native_scale,'declaredAt',n.created_at),
    'lots',lots,
    'totals',jsonb_build_object(
      'topupCashVnd',f1::text,'nativeCreditedMinor',f2::text,
      'correctionVnd',f3::text,'correctionNativeMinor',f4::text,
      'consumedCostVnd',f5::text,'consumedNativeMinor',f6::text,
      'reservedVnd',f7::text,'reservedNativeMinor',f8::text,
      'remainingVnd',f9::text,'remainingNativeMinor',f10::text),
    'reconciliation',jsonb_build_object(
      -- Funding + corrections = consumed + reserved + remaining, in VND and in native units.
      'vndBalanced',f1+f3=f5+f7+f9,
      'nativeBalanced',f2+f4=f6+f8+f10,
      'openReservations',(SELECT count(DISTINCT x.job_id) FROM (SELECT e.job_id FROM public.procurement_credit_entries e
        JOIN public.procurement_credit_lots l ON l.id=e.lot_id WHERE l.wallet_id=n.wallet_id AND e.kind IN ('RESERVE','RELEASE')
        GROUP BY e.job_id HAVING sum(e.native_minor)<>0) x)));
END $$;

-- ---------------------------------------------------------------------------
-- Task 3.10 W6: worker wiring. Pinned connector send gates, VND valuation of native quotes, coin reservation at
-- dispatch, native settlement, native balance evidence, low-coin alerts, Admin-requested connection tests and
-- the coin lines of the daily digest. Entry points from 048-051 keep their signatures (CREATE OR REPLACE).
-- ---------------------------------------------------------------------------

-- Why an account cannot open a new automatic purchase because of its connector binding; NULL when it can.
-- Accounts without any binding keep the legacy path. The binding row lock orders this against a revocation.
CREATE FUNCTION public.procurement_binding_block(account_key uuid) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.procurement_account_bindings;
BEGIN
  SELECT * INTO b FROM public.procurement_account_bindings WHERE account_id=account_key AND revoked_at IS NULL FOR SHARE;
  IF b.id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.procurement_account_bindings WHERE account_id=account_key) THEN RETURN 'CONNECTOR_BINDING_REVOKED'; END IF;
    RETURN NULL;
  END IF;
  IF b.scope<>'CREATE' THEN RETURN 'CONNECTOR_BINDING_READ_ONLY'; END IF;
  IF NOT public.procurement_connector_approved(b.revision_id,b.environment,'CREATE') THEN RETURN 'CONNECTOR_NOT_APPROVED'; END IF;
  RETURN NULL;
END $$;

-- Why a pinned job may not send a create now; NULL for unpinned jobs and for a live CREATE binding.
CREATE FUNCTION public.procurement_job_binding_block(j public.procurement_jobs) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.procurement_account_bindings;
BEGIN
  IF j.connector_binding_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT b FROM public.procurement_account_bindings WHERE id=j.connector_binding_id;
  IF b.revoked_at IS NOT NULL THEN RETURN 'CONNECTOR_BINDING_REVOKED'; END IF;
  IF b.scope<>'CREATE' THEN RETURN 'CONNECTOR_BINDING_READ_ONLY'; END IF;
  IF NOT public.procurement_connector_approved(j.connector_revision_id,b.environment,'CREATE') THEN RETURN 'CONNECTOR_NOT_APPROVED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.procurement_connector_revisions r WHERE r.id=j.connector_revision_id
      AND public.procurement_denomination_matches(j.wallet_id,r)) THEN
    RETURN 'CONNECTOR_DENOMINATION_MISMATCH';
  END IF;
  RETURN NULL;
END $$;

-- Every job-creating path (Buyer demand, Admin batch) goes through procurement_open: a binding refusal is a clean
-- UNAVAILABLE with its reason instead of the pin trigger's exception. The trigger stays as the backstop.
CREATE OR REPLACE FUNCTION public.procurement_open(i public.procurement_intents, p public.procurement_policies) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  wallet_key uuid;
  block text;
  job public.procurement_jobs;
  controls public.procurement_controls;
  spendable bigint;
BEGIN
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton FOR SHARE;
  IF controls.stop_new_purchases OR controls.emergency_connection_stop THEN
    RETURN jsonb_build_object('state','UNAVAILABLE','reason','PURCHASES_STOPPED');
  END IF;
  block := public.procurement_policy_block(p,i.offer_id);
  IF block IS NOT NULL THEN RETURN jsonb_build_object('state','UNAVAILABLE','reason',block); END IF;
  block := public.procurement_binding_block(i.account_id);
  IF block IS NOT NULL THEN RETURN jsonb_build_object('state','UNAVAILABLE','reason',block); END IF;
  SELECT w.id INTO STRICT wallet_key FROM public.procurement_accounts a JOIN public.procurement_wallets w ON w.id=a.wallet_id
    WHERE a.id=i.account_id FOR UPDATE OF w;
  block := public.procurement_cap_block(p,wallet_key,i.quantity,i.max_total_minor,i.buyer_id,NULL);
  IF block IS NOT NULL THEN RETURN jsonb_build_object('state','UNAVAILABLE','reason',block); END IF;
  -- A coin wallet has no VND supplier balance: its funding is the VND-paid lots, checked at dispatch.
  IF NOT EXISTS (SELECT 1 FROM public.procurement_native_wallets WHERE wallet_id=wallet_key) THEN
    spendable := public.procurement_spendable(wallet_key,p.balance_max_age_seconds,NULL);
    IF spendable IS NOT NULL AND spendable<i.max_total_minor THEN
      RETURN jsonb_build_object('state','UNAVAILABLE','reason','INSUFFICIENT_BALANCE');
    END IF;
  END IF;
  INSERT INTO public.procurement_intents SELECT i.*;
  INSERT INTO public.procurement_jobs(intent_id,account_id,wallet_id,offer_id,policy_id,reference,quantity,
    max_total_minor,currency,state,deadline_at)
  VALUES(i.id,i.account_id,wallet_key,i.offer_id,p.id,public.procurement_new_reference(),i.quantity,
    i.max_total_minor,i.currency,'REQUESTED',i.expires_at) RETURNING * INTO job;
  INSERT INTO public.procurement_job_items(job_id,ordinal) SELECT job.id,n FROM generate_series(1,i.quantity) n;
  INSERT INTO public.procurement_holds(job_id,wallet_id,amount_minor,state) VALUES(job.id,wallet_key,i.max_total_minor,'HELD');
  UPDATE public.procurement_jobs SET state='BUDGET_HELD',updated_at=clock_timestamp() WHERE id=job.id;
  RETURN jsonb_build_object('state','PREPARING','jobState','BUDGET_HELD','intentId',i.id,'jobId',job.id,'reference',job.reference);
END $$;

-- The final send gate also rechecks a pinned binding: a revocation between claim and send blocks the create.
CREATE OR REPLACE FUNCTION public.procurement_send_block(j public.procurement_jobs, send_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  i public.procurement_intents;
  p public.procurement_policies;
  controls public.procurement_controls;
  block text;
BEGIN
  IF send_kind IS NULL OR send_kind NOT IN ('create','replay') THEN RETURN 'STATE'; END IF;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton;
  IF controls.emergency_connection_stop THEN RETURN 'EMERGENCY_STOP'; END IF;
  IF controls.stop_new_purchases THEN RETURN 'PURCHASES_STOPPED'; END IF;
  IF j.state IS DISTINCT FROM 'DISPATCH_PREPARED' OR j.dispatch_quote IS NULL OR j.dispatch_policy_id IS NULL THEN RETURN 'STATE'; END IF;
  IF send_kind='replay' THEN
    IF j.last_reason IS DISTINCT FROM 'REPLAY_SAME_REFERENCE' THEN RETURN 'STATE'; END IF;
    IF j.dispatch_idempotency_until IS NULL OR j.dispatch_idempotency_until<=clock_timestamp() THEN
      RETURN 'IDEMPOTENCY_WINDOW_CLOSED';
    END IF;
  ELSIF j.last_reason IS NOT DISTINCT FROM 'REPLAY_SAME_REFERENCE' OR j.dispatched_at IS NOT NULL OR j.supplier_order_id IS NOT NULL THEN
    RETURN 'STATE';
  END IF;
  block := public.procurement_job_binding_block(j);
  IF block IS NOT NULL THEN RETURN block; END IF;
  IF j.deadline_at<=clock_timestamp() THEN RETURN 'DEADLINE_PASSED'; END IF;
  IF coalesce(j.dispatch_quote->>'expiresAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
    OR (j.dispatch_quote->>'expiresAt')::timestamptz<=clock_timestamp() THEN RETURN 'QUOTE_EXPIRED'; END IF;
  SELECT * INTO STRICT i FROM public.procurement_intents WHERE id=j.intent_id;
  IF i.state<>'OPEN' THEN RETURN 'INTENT_CLOSED'; END IF;
  p := public.procurement_current_policy(j.account_id);
  IF p.id IS DISTINCT FROM j.dispatch_policy_id THEN
    RETURN coalesce(public.procurement_policy_block(p,j.offer_id),'POLICY_CHANGED');
  END IF;
  block := public.procurement_policy_block(p,j.offer_id);
  IF block IS NULL AND i.kind='BUYER_DEMAND' AND NOT p.buyer_demand_enabled THEN block := 'BUYER_DEMAND_DISABLED'; END IF;
  IF block IS NULL THEN block := public.procurement_buyer_block(i); END IF;
  IF block IS NULL AND i.kind='BUYER_DEMAND' AND NOT public.procurement_pilot_allowed(i.bot_id,i.buyer_id) THEN
    block := 'PILOT_NOT_ALLOWED';
  END IF;
  IF block IS NULL THEN block := public.procurement_quote_price_block(j,j.dispatch_quote); END IF;
  IF block IS NULL THEN block := public.procurement_cap_block(p,j.wallet_id,j.quantity,j.max_total_minor,i.buyer_id,j.id); END IF;
  -- A coin dispatch always carries its open reservation of the pinned native total.
  IF block IS NULL AND j.dispatch_quote ? 'native' AND coalesce((public.procurement_credit_job_state(j.id)->>'openNativeMinor')::bigint,0)
      <>(j.dispatch_quote#>>'{native,totalMinor}')::bigint THEN
    block := 'CREDIT_NOT_RESERVED';
  END IF;
  RETURN block;
END $$;

CREATE OR REPLACE FUNCTION public.procurement_gate(job_key uuid, worker text, generation bigint, call_kind text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  controls public.procurement_controls;
  i public.procurement_intents;
  block text;
BEGIN
  IF call_kind IS NULL OR call_kind NOT IN ('quote','balance','create','replay','lookup','deliveries') THEN
    RAISE EXCEPTION 'Invalid connector call' USING ERRCODE='22023';
  END IF;
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN 'LEASE_LOST'; END IF;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton FOR SHARE;
  IF controls.emergency_connection_stop THEN RETURN 'EMERGENCY_STOP'; END IF;
  -- Task 3.9: an Admin relookup window is enforced at every connector read, not only at claim.
  IF j.relookup_until IS NOT NULL AND j.relookup_until<=clock_timestamp() THEN RETURN 'RELOOKUP_EXPIRED'; END IF;
  IF j.connector_binding_id IS NOT NULL AND call_kind IN ('quote','balance','create','replay') THEN
    PERFORM 1 FROM public.procurement_account_bindings WHERE id=j.connector_binding_id FOR SHARE;
    IF call_kind IN ('quote','balance') THEN
      IF controls.stop_new_purchases THEN RETURN 'PURCHASES_STOPPED'; END IF;
      block := public.procurement_job_binding_block(j);
      IF block IS NOT NULL THEN RETURN block; END IF;
      SELECT * INTO STRICT i FROM public.procurement_intents WHERE id=j.intent_id;
      IF i.kind='BUYER_DEMAND' AND NOT public.procurement_pilot_allowed(i.bot_id,i.buyer_id) THEN
        RETURN 'PILOT_NOT_ALLOWED';
      END IF;
    END IF;
  END IF;
  IF call_kind IN ('create','replay') THEN RETURN public.procurement_send_block(j,call_kind); END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Native balance evidence. A coin wallet's supplier balance is native; it is recorded for audit and gates the
-- dispatch in native units. The VND balance and spendable logic is never used for a coin wallet, so nothing is
-- counted twice: VND exposure is bounded by holds and caps, coin funding by the lots and the native balance.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_native_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.procurement_native_wallets,
  job_id uuid REFERENCES public.procurement_jobs,
  native_currency text NOT NULL CHECK (native_currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  available_native_minor bigint NOT NULL,
  observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX procurement_native_balance_latest ON public.procurement_native_balances(wallet_id,observed_at DESC);
CREATE TRIGGER procurement_native_balance_immutable BEFORE UPDATE OR DELETE ON public.procurement_native_balances
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.procurement_record_native_balance(job_key uuid, worker text, generation bigint, available bigint,
  balance_currency text, observed timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; n public.procurement_native_wallets; created uuid;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL OR available IS NULL OR observed IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=j.wallet_id;
  IF n.wallet_id IS NULL OR n.native_currency IS DISTINCT FROM balance_currency OR observed>clock_timestamp()+interval '5 seconds' THEN
    RAISE EXCEPTION 'Balance outside wallet semantics' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.procurement_native_balances(wallet_id,job_id,native_currency,available_native_minor,observed_at)
  VALUES(n.wallet_id,j.id,n.native_currency,available,least(observed,clock_timestamp())) RETURNING id INTO created;
  RETURN created;
END $$;

-- Low coin threshold in native minor units of the coin wallet (0 = off).
ALTER TABLE public.procurement_spend_settings
  ADD COLUMN credit_low_native_minor bigint NOT NULL DEFAULT 0 CHECK (credit_low_native_minor BETWEEN 0 AND 999999999999999999);

CREATE FUNCTION public.procurement_credit_low_set(actor uuid, threshold bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF threshold IS NULL OR threshold<0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  UPDATE public.procurement_spend_settings SET credit_low_native_minor=threshold,updated_by=actor,updated_at=clock_timestamp() WHERE singleton;
  RETURN jsonb_build_object('creditLowNativeMinor',threshold::text);
END $$;

-- One CREDIT_LOW alert per coin wallet and hour.
CREATE FUNCTION public.procurement_credit_low_alert(wallet_key uuid, job_key uuid, body jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_alert_enqueue('JOB','CREDIT_LOW','credit-low:'||wallet_key||':'||
      to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24'),job_key,
    coalesce(public.procurement_alert_job_payload(job_key),'{}')||coalesce(body,'{}'));
END $$;

-- Read-only FIFO valuation: what native_minor would cost in VND over the currently available lots, rounded up
-- exactly as a reservation would. No writes and no lock; the dispatch revalues under the lock.
CREATE FUNCTION public.procurement_credit_value(wallet_key uuid, native_minor bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n public.procurement_native_wallets; plan jsonb;
BEGIN
  IF native_minor IS NULL OR native_minor<=0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=wallet_key;
  IF n.wallet_id IS NULL THEN RAISE EXCEPTION 'CREDIT_WALLET_NOT_NATIVE' USING ERRCODE='55000'; END IF;
  plan := public.procurement_credit_allocate(n.wallet_id,native_minor);
  IF plan IS NULL THEN
    RETURN jsonb_build_object('ok',false,'block','CREDIT_INSUFFICIENT','nativeMinor',native_minor::text,
      'availableNativeMinor',(SELECT coalesce(sum(native_remaining),0) FROM public.procurement_credit_lot_balances(n.wallet_id))::text);
  END IF;
  RETURN jsonb_build_object('ok',true,'nativeMinor',native_minor::text,'nativeCurrency',n.native_currency,
    'nativeScale',n.native_scale)||plan;
END $$;

-- Release a coin reservation when its job leaves the possibly-sent path without a charge: an unsent dispatch back
-- to BUDGET_HELD, a cancellation, a definitive rejection, or an Admin NOT_CHARGED resolution. Settled or
-- ambiguous jobs keep their reservation.
CREATE FUNCTION public.procurement_credit_job_release() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (NEW.state IN ('BUDGET_HELD','CANCELLED','REJECTED_FINAL') OR (NEW.state='CLOSED' AND NEW.resolution_outcome='NOT_CHARGED'))
    AND EXISTS (SELECT 1 FROM public.procurement_native_wallets WHERE wallet_id=NEW.wallet_id)
    AND EXISTS (SELECT 1 FROM public.procurement_credit_entries WHERE job_id=NEW.id AND kind IN ('RESERVE','RELEASE')
      GROUP BY lot_id HAVING sum(native_minor)<>0) THEN
    PERFORM public.procurement_credit_release(NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER procurement_credit_job_release AFTER UPDATE OF state ON public.procurement_jobs
FOR EACH ROW WHEN (NEW.state IS DISTINCT FROM OLD.state) EXECUTE FUNCTION public.procurement_credit_job_release();

-- Worker: the supplier reported a native charge for a coin job. Settles the reservation FIFO and returns the exact
-- VND cost, which then feeds the existing charge, settlement and overrun logic. A charge above the reservation
-- stops new purchases and keeps both holds; a charge different from an earlier settled one goes to review.
CREATE FUNCTION public.procurement_credit_charge(job_key uuid, worker text, generation bigint, native_charged bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; result jsonb;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"ok":false,"reason":"LEASE_LOST"}'; END IF;
  IF native_charged IS NULL THEN RETURN '{"ok":true,"vndMinor":null}'; END IF;
  IF native_charged<0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.procurement_native_wallets WHERE wallet_id=j.wallet_id) THEN
    RAISE EXCEPTION 'CREDIT_WALLET_NOT_NATIVE' USING ERRCODE='55000';
  END IF;
  IF native_charged>(j.dispatch_quote#>>'{native,totalMinor}')::bigint THEN
    result := '{"ok":false}';
  ELSE
    BEGIN
      result := public.procurement_credit_settle(j.id,native_charged);
    EXCEPTION WHEN sqlstate '55000' THEN
      -- CREDIT_SETTLEMENT_MISMATCH or CREDIT_NOT_RESERVED: never settle twice; keep every hold for review.
      RETURN '{"ok":false,"reason":"CHARGE_CONFLICT"}';
    END;
  END IF;
  IF NOT (result->>'ok')::boolean THEN
    IF NOT (SELECT stop_new_purchases FROM public.procurement_controls WHERE singleton) THEN
      UPDATE public.procurement_controls SET stop_new_purchases=true,reason='CREDIT_OVERRUN',updated_by=NULL,updated_at=clock_timestamp()
        WHERE singleton;
      INSERT INTO public.procurement_control_events(stop_new_purchases,emergency_connection_stop,reason)
        SELECT true,emergency_connection_stop,'CREDIT_OVERRUN '||j.reference FROM public.procurement_controls WHERE singleton;
    END IF;
    RETURN jsonb_build_object('ok',false,'reason','CREDIT_OVERRUN','nativeChargedMinor',native_charged::text);
  END IF;
  RETURN jsonb_build_object('ok',true,'vndMinor',result->>'vndMinor','nativeChargedMinor',native_charged::text,
    'replayed',result->'replayed');
END $$;

-- Worker: hand a possibly-sent job to review with its holds (review-required outcome, overrun, no lookup mode).
CREATE FUNCTION public.procurement_job_review(job_key uuid, worker text, generation bigint, why text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs;
BEGIN
  IF why IS NULL OR why !~ '^[A-Z0-9_]{1,80}$' THEN RAISE EXCEPTION 'Invalid review reason' USING ERRCODE='22023'; END IF;
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL OR j.state NOT IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED') THEN RETURN false; END IF;
  UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,relookup_until=NULL,relookup_left=NULL,
    last_reason=why,lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=j.id;
  RETURN true;
END $$;

-- Profile results reach the ledger only inside an accepted, fenced recorder transaction.
CREATE FUNCTION public.procurement_profile_charge(j public.procurement_jobs, worker text, generation bigint, charged bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.procurement_connector_revisions;
BEGIN
  IF charged IS NULL OR j.connector_revision_id IS NULL THEN
    RETURN jsonb_build_object('ok',true,'vndMinor',charged::text);
  END IF;
  SELECT * INTO STRICT r FROM public.procurement_connector_revisions WHERE id=j.connector_revision_id;
  IF j.supplier_order_id IS NULL OR j.supplier_order_evidence IS NULL
    OR NOT public.procurement_denomination_matches(j.wallet_id,r) THEN
    RETURN '{"ok":false,"reason":"CHARGE_CONFLICT"}';
  END IF;
  IF j.dispatch_quote ? 'native' THEN
    RETURN public.procurement_credit_charge(j.id,worker,generation,charged);
  END IF;
  IF charged>(j.dispatch_quote->>'totalMinor')::bigint THEN
    UPDATE public.procurement_jobs SET overrun=true WHERE id=j.id;
    IF NOT (SELECT stop_new_purchases FROM public.procurement_controls WHERE singleton) THEN
      UPDATE public.procurement_controls SET stop_new_purchases=true,reason='SUPPLIER_OVERRUN',
        updated_by=NULL,updated_at=clock_timestamp() WHERE singleton;
      INSERT INTO public.procurement_control_events(stop_new_purchases,emergency_connection_stop,reason)
        SELECT true,emergency_connection_stop,'SUPPLIER_OVERRUN '||j.reference FROM public.procurement_controls WHERE singleton;
    END IF;
    RETURN '{"ok":false,"reason":"SUPPLIER_OVERRUN"}';
  END IF;
  RETURN jsonb_build_object('ok',true,'vndMinor',charged::text);
END $$;

CREATE OR REPLACE FUNCTION public.procurement_record_dispatch(job_key uuid, worker text, generation bigint, outcome text,
  order_ref text, status text, charged bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; converted jsonb;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"ok":false,"reason":"LEASE_LOST"}'; END IF;
  IF j.state<>'DISPATCH_PREPARED' OR outcome IS NULL OR outcome NOT IN ('ACCEPTED','REJECTED_FINAL','UNKNOWN','NOT_SENT') THEN
    RETURN '{"ok":false,"reason":"STATE"}';
  END IF;
  IF j.connector_revision_id IS NOT NULL THEN
    IF outcome='REJECTED_FINAL' AND (j.last_reason='REPLAY_SAME_REFERENCE' OR j.dispatched_at IS NOT NULL) THEN
      outcome := 'UNKNOWN';
    END IF;
    IF outcome='ACCEPTED' AND (nullif(order_ref,'') IS NULL
        OR (j.supplier_order_id IS NOT NULL AND j.supplier_order_id IS DISTINCT FROM order_ref)) THEN
      PERFORM public.procurement_job_review(j.id,worker,generation,'ORDER_ID_CONFLICT');
      RETURN '{"ok":false,"reason":"ORDER_ID_CONFLICT"}';
    END IF;
  END IF;
  IF outcome='NOT_SENT' THEN
    IF j.dispatched_at IS NOT NULL OR j.supplier_order_id IS NOT NULL OR j.last_reason='REPLAY_SAME_REFERENCE' THEN
      RETURN '{"ok":false,"reason":"STATE"}';
    END IF;
    UPDATE public.procurement_jobs SET state='BUDGET_HELD',dispatch_prepared_at=NULL,dispatch_connector=NULL,
      dispatch_connector_revision=NULL,dispatch_endpoint=NULL,dispatch_idempotency_until=NULL,dispatch_quote=NULL,
      dispatch_policy_id=NULL,dispatch_credential_version=NULL,last_reason='NOT_SENT',updated_at=clock_timestamp() WHERE id=j.id;
    RETURN '{"ok":true,"state":"BUDGET_HELD"}';
  END IF;
  IF outcome='REJECTED_FINAL' THEN
    -- The connector contract: a definitive rejection is a refusal without any charge.
    PERFORM public.procurement_close_rejected(j);
    RETURN '{"ok":true,"state":"REJECTED_FINAL"}';
  END IF;
  UPDATE public.procurement_jobs SET state=CASE outcome WHEN 'ACCEPTED' THEN 'DISPATCHED' ELSE 'UNKNOWN' END,
    dispatched_at=clock_timestamp(),supplier_order_id=coalesce(order_ref,supplier_order_id),supplier_status=status,
    supplier_order_evidence=CASE WHEN j.connector_revision_id IS NOT NULL AND outcome='ACCEPTED' THEN jsonb_build_object('reference',j.reference,'sku',(SELECT sku FROM public.procurement_offers WHERE id=j.offer_id),
        'quantity',j.quantity,'orderId',order_ref,'status',status,'credentialVersion',j.dispatch_credential_version,
        'chargedMinor',charged::text)
      ELSE supplier_order_evidence END,
    last_reason=CASE outcome WHEN 'UNKNOWN' THEN 'CREATE_OUTCOME_UNKNOWN' END,updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
  converted := public.procurement_profile_charge(j,worker,generation,charged);
  IF NOT (converted->>'ok')::boolean THEN
    PERFORM public.procurement_job_review(j.id,worker,generation,converted->>'reason');
    RETURN jsonb_build_object('ok',true,'state','RECONCILE_REVIEW');
  END IF;
  PERFORM public.procurement_note_charge(j,(converted->>'vndMinor')::bigint);
  RETURN jsonb_build_object('ok',true,'state',CASE outcome WHEN 'ACCEPTED' THEN 'DISPATCHED' ELSE 'UNKNOWN' END);
END $$;

CREATE OR REPLACE FUNCTION public.procurement_record_lookup(job_key uuid, worker text, generation bigint, is_found boolean,
  order_ref text, status text, charged bigint, connector_revision text, max_lookups integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  i public.procurement_intents;
  controls public.procurement_controls;
  why text;
  converted jsonb;
BEGIN
  IF is_found IS NULL OR max_lookups IS NULL OR max_lookups<1 THEN RAISE EXCEPTION 'Invalid lookup' USING ERRCODE='22023'; END IF;
  why := NULL;
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"action":"STOP","reason":"LEASE_LOST"}'; END IF;
  IF j.state NOT IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED') THEN
    RETURN '{"action":"STOP","reason":"STATE"}';
  END IF;
  UPDATE public.procurement_jobs SET lookup_attempts=lookup_attempts+1,updated_at=clock_timestamp() WHERE id=j.id
    RETURNING * INTO j;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton;
  IF is_found AND j.connector_revision_id IS NOT NULL AND (j.supplier_order_id IS NULL OR j.supplier_order_id=order_ref) THEN
    IF nullif(order_ref,'') IS NULL THEN
      PERFORM public.procurement_job_review(j.id,worker,generation,'ORDER_ID_CONFLICT');
      RETURN '{"action":"STOP","reason":"ORDER_ID_CONFLICT"}';
    END IF;
    UPDATE public.procurement_jobs SET supplier_order_id=order_ref,supplier_order_evidence=jsonb_build_object('reference',j.reference,'sku',(SELECT sku FROM public.procurement_offers WHERE id=j.offer_id),
        'quantity',j.quantity,'orderId',order_ref,'status',status,'credentialVersion',j.dispatch_credential_version,
        'chargedMinor',charged::text)
      WHERE id=j.id RETURNING * INTO j;
    converted := public.procurement_profile_charge(j,worker,generation,charged);
    IF NOT (converted->>'ok')::boolean THEN
      PERFORM public.procurement_job_review(j.id,worker,generation,converted->>'reason');
      RETURN jsonb_build_object('action','STOP','reason',converted->>'reason');
    END IF;
    charged := (converted->>'vndMinor')::bigint;
  END IF;
  IF NOT is_found THEN
    IF j.state IN ('DISPATCHED','PENDING','RECEIVED') THEN
      -- The supplier previously acknowledged this order. Absence now is a conflict, not a failure.
      UPDATE public.procurement_jobs SET state='UNKNOWN',review_required=true,last_reason='LOOKUP_CONFLICT' WHERE id=j.id;
      why := 'LOOKUP_CONFLICT';
    ELSE
      -- R2-02: a replay is itself bounded by max_lookups: at the bound the job goes to review instead.
      -- R2-06: the replay must meet every send condition now (procurement_send_block); the gate rechecks them
      -- right before the create. Otherwise the marker stays and the job only looks up.
      IF j.relookup_until IS NULL AND j.lookup_attempts<max_lookups AND j.dispatch_connector_revision IS NOT DISTINCT FROM connector_revision
        AND connector_revision IS NOT NULL AND j.supplier_order_id IS NULL THEN
        UPDATE public.procurement_jobs SET state='DISPATCH_PREPARED',last_reason='REPLAY_SAME_REFERENCE',
          dispatched_at=CASE WHEN connector_revision_id IS NOT NULL THEN coalesce(dispatched_at,dispatch_prepared_at)
            ELSE dispatched_at END WHERE id=j.id
          RETURNING * INTO j;
        why := public.procurement_send_block(j,'replay');
        IF why IS NULL THEN RETURN '{"action":"REPLAY"}'; END IF;
      END IF;
      UPDATE public.procurement_jobs SET state='UNKNOWN',last_reason='NOT_FOUND_UNPROVEN' WHERE id=j.id;
      why := 'NOT_FOUND_UNPROVEN';
    END IF;
  ELSIF j.supplier_order_id IS NOT NULL AND order_ref IS DISTINCT FROM j.supplier_order_id THEN
    UPDATE public.procurement_jobs SET review_required=true,last_reason='ORDER_ID_CONFLICT' WHERE id=j.id;
    why := 'ORDER_ID_CONFLICT';
  ELSIF status='REJECTED' THEN
    PERFORM public.procurement_note_charge(j,charged);
    UPDATE public.procurement_jobs SET supplier_order_id=order_ref,supplier_status=status,
      dispatched_at=coalesce(dispatched_at,clock_timestamp()) WHERE id=j.id RETURNING * INTO j;
    IF charged=0 AND j.charged_minor IS NOT DISTINCT FROM 0 THEN
      PERFORM public.procurement_close_rejected(j);
      RETURN '{"action":"STOP","reason":"SUPPLIER_REJECTED"}';
    END IF;
    -- Rejected with an unknown or non-zero charge: the hold stays, settlement waits for evidence.
    UPDATE public.procurement_jobs SET state='UNKNOWN',review_required=true,
      last_reason=CASE WHEN charged IS NULL THEN 'REJECTED_CHARGE_UNPROVEN' ELSE 'REJECTED_AFTER_CHARGE' END WHERE id=j.id;
    why := CASE WHEN charged IS NULL THEN 'REJECTED_CHARGE_UNPROVEN' ELSE 'REJECTED_AFTER_CHARGE' END;
  ELSE
    -- Found and progressing: bounded by the job deadline rather than the unproven-lookup budget.
    IF coalesce(j.relookup_until,j.deadline_at)<=clock_timestamp() THEN why := 'DELIVERY_OVERDUE'; END IF;
    UPDATE public.procurement_jobs SET supplier_order_id=order_ref,supplier_status=status,
      dispatched_at=coalesce(dispatched_at,clock_timestamp()),
      state=CASE WHEN j.state IN ('DISPATCH_PREPARED','DISPATCHED','UNKNOWN') THEN 'PENDING' ELSE j.state END,
      last_reason=CASE WHEN why IS NULL THEN NULL ELSE last_reason END WHERE id=j.id RETURNING * INTO j;
    PERFORM public.procurement_note_charge(j,charged);
    IF why IS NULL THEN RETURN '{"action":"FETCH"}'; END IF;
  END IF;
  -- Waiting outcome. Bound the automatic reconciliation by attempts and deadline; the hold stays.
  -- Task 3.9: inside an Admin relookup window the bound is the window, not the original budget/deadline.
  IF (CASE WHEN j.relookup_until IS NOT NULL THEN j.relookup_left<=0 OR j.relookup_until<=clock_timestamp()
      ELSE j.lookup_attempts>=max_lookups OR j.deadline_at<=clock_timestamp() END) THEN
    UPDATE public.procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,relookup_until=NULL,relookup_left=NULL,
      last_reason=left(why||'_REVIEW',80),lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=j.id;
    RETURN jsonb_build_object('action','STOP','reason','RECONCILE_REVIEW');
  END IF;
  RETURN jsonb_build_object('action','WAIT','reason',why);
END $$;

-- Worker: the supplier refused the account credential. Emergency alert and stop of new purchases (the 051 global
-- stop; the Admin clears it after replacing the key). A job that never reached the supplier is cancelled.
CREATE FUNCTION public.procurement_credential_rejected(job_key uuid, worker text, generation bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; supplier text;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN false; END IF;
  SELECT s.code INTO supplier FROM public.procurement_accounts a JOIN public.procurement_suppliers s ON s.id=a.supplier_id WHERE a.id=j.account_id;
  IF NOT (SELECT stop_new_purchases FROM public.procurement_controls WHERE singleton) THEN
    UPDATE public.procurement_controls SET stop_new_purchases=true,reason='CREDENTIAL_REJECTED',updated_by=NULL,updated_at=clock_timestamp()
      WHERE singleton;
    INSERT INTO public.procurement_control_events(stop_new_purchases,emergency_connection_stop,reason)
      SELECT true,emergency_connection_stop,'CREDENTIAL_REJECTED '||coalesce(supplier,'?') FROM public.procurement_controls WHERE singleton;
  END IF;
  IF j.state IN ('REQUESTED','BUDGET_HELD') AND j.dispatch_prepared_at IS NULL THEN
    -- The job alert trigger sends the CREDENTIAL_REJECTED alert for the cancellation.
    PERFORM public.procurement_finish_unsent(j,'CANCELLED','CREDENTIAL_REJECTED');
  ELSE
    PERFORM public.procurement_alert_enqueue('JOB','CREDENTIAL_REJECTED','credential:'||coalesce(supplier,'?')||':'||
        to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24'),j.id,public.procurement_alert_job_payload(j.id));
  END IF;
  RETURN true;
END $$;

-- Worker: the coin lots cannot cover the native quote at valuation time. Nothing was sent: CREDIT_LOW alert and the
-- job is cancelled with CREDIT_INSUFFICIENT (the job alert trigger reports it). prepare_dispatch does the same
-- under the credit lock when the lots run out between valuation and reservation.
CREATE FUNCTION public.procurement_credit_short(job_key uuid, worker text, generation bigint, native_need bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; n public.procurement_native_wallets;
BEGIN
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL OR j.state<>'BUDGET_HELD' OR j.dispatch_prepared_at IS NOT NULL THEN RETURN false; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=j.wallet_id;
  IF n.wallet_id IS NULL OR native_need IS NULL OR native_need<=0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM public.procurement_credit_low_alert(n.wallet_id,j.id,jsonb_build_object('nativeCurrency',n.native_currency,
    'nativeScale',n.native_scale,'neededNativeMinor',native_need::text,
    'lotsNativeMinor',(SELECT coalesce(sum(native_remaining),0) FROM public.procurement_credit_lot_balances(n.wallet_id))::text));
  PERFORM public.procurement_finish_unsent(j,'CANCELLED','CREDIT_INSUFFICIENT');
  RETURN true;
END $$;

-- Reasons that are routine waits: no Telegram alert. 3.10 adds the transient coin revaluation race.
CREATE OR REPLACE FUNCTION public.procurement_alert_routine(why text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT why IS NULL OR why LIKE 'STATE\_%' OR why = ANY(ARRAY['LEASE_LOST','REPLAY_SAME_REFERENCE','STOCK_AVAILABLE',
    'AWAITING_DELIVERY','AWAITING_CHARGE','WORKER_STOPPING','INTENT_CLOSED','ADMIN_CANCELLED','NOT_FOUND_UNPROVEN',
    'CONCURRENCY_CAP','BALANCE_STALE','PURCHASES_STOPPED','EMERGENCY_STOP','PRE_DISPATCH_EMERGENCY_STOP',
    'TERMS_CHANGED','BUYER_INACTIVE','SCOPE_CHANGED','PILOT_NOT_ALLOWED','STATE','RELOOKUP_ONLY',
    'RELOOKUP_REQUESTED','RELOOKUP_EXPIRED','GOODS_RECEIVED','SUPPLIER_DISPUTE','NOT_CHARGED','CREDIT_VALUATION_CHANGED']);
$$;

-- Supplier-native terms and VND approvals use independent columns.
ALTER TABLE public.procurement_catalog_items
  ADD COLUMN native_currency text CHECK (native_currency ~ '^[A-Z][A-Z0-9]{2,7}$'),
  ADD COLUMN native_scale smallint CHECK (native_scale BETWEEN 0 AND 8),
  ADD COLUMN native_unit_minor bigint CHECK (native_unit_minor>=0),
  ADD CHECK (num_nonnulls(native_currency,native_scale,native_unit_minor) IN (0,3));

ALTER TABLE public.procurement_offers
  ADD COLUMN approved_native_currency text,
  ADD COLUMN approved_native_scale smallint,
  ADD COLUMN approved_native_unit_minor bigint,
  ADD CHECK (num_nonnulls(approved_native_currency,approved_native_scale,approved_native_unit_minor) IN (0,3));



CREATE OR REPLACE FUNCTION public.procurement_sync_catalog(actor uuid, supplier_key uuid, items jsonb, started timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  native boolean;
  price_changed boolean;
  accounting_unit bigint;
  s public.procurement_suppliers;
  x jsonb;
  seen text[] := '{}';
  changed integer := 0;
  added integer := 0;
  removed integer := 0;
  withdrawn integer := 0;
  before public.procurement_catalog_items;
  observed timestamptz;
  stopped boolean;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT emergency_connection_stop INTO STRICT stopped FROM public.procurement_controls WHERE singleton FOR SHARE;
  IF stopped THEN RAISE EXCEPTION 'Emergency connection stop' USING ERRCODE='23514'; END IF;
  SELECT * INTO s FROM public.procurement_suppliers WHERE id=supplier_key FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
  IF s.purchase_mode<>'API' THEN RAISE EXCEPTION 'Manual suppliers are not synchronized' USING ERRCODE='23514'; END IF;
  IF jsonb_typeof(items)<>'array' OR jsonb_array_length(items)>2000 OR started IS NULL OR NOT isfinite(started) OR started>clock_timestamp() THEN
    RAISE EXCEPTION 'Invalid catalog' USING ERRCODE='22023';
  END IF;
  IF started<=s.catalog_snapshot_started_at THEN
    RAISE EXCEPTION 'Stale catalog snapshot' USING ERRCODE='40001';
  END IF;
  observed := clock_timestamp();
  FOR x IN SELECT value FROM jsonb_array_elements(items) LOOP
    IF x->>'code'=ANY(seen) THEN RAISE EXCEPTION 'Duplicate catalog code' USING ERRCODE='22023'; END IF;
    seen := seen||(x->>'code');
    SELECT * INTO before FROM public.procurement_catalog_items WHERE supplier_id=s.id AND code=x->>'code' FOR UPDATE;
    native := (x->>'currency',x->>'minorScale') IS DISTINCT FROM ('VND'::text,'0'::text);
    accounting_unit := CASE WHEN native THEN coalesce(before.unit_minor,0) ELSE (x->>'unitMinor')::bigint END;
    IF before.id IS NULL THEN
      INSERT INTO public.procurement_catalog_items(supplier_id,category,code,title,unit_minor,currency,minor_scale,
        min_quantity,max_quantity,available,origin,last_seen_at,native_currency,native_scale,native_unit_minor)
      VALUES (s.id,public.procurement_clean_text(x->>'category',80),x->>'code',public.procurement_clean_text(x->>'title',160),
        accounting_unit,'VND',0,coalesce((x->>'minQuantity')::integer,1),
        coalesce((x->>'maxQuantity')::integer,1000),coalesce((x->>'available')::boolean,true),'CONNECTOR_SYNC',observed,CASE WHEN native THEN x->>'currency' END,
        CASE WHEN native THEN (x->>'minorScale')::smallint END,CASE WHEN native THEN (x->>'unitMinor')::bigint END);
      added := added+1;
    ELSE
      price_changed := before.unit_minor IS DISTINCT FROM accounting_unit OR
        (before.native_currency,before.native_scale,before.native_unit_minor) IS DISTINCT FROM
        (CASE WHEN native THEN x->>'currency' END,CASE WHEN native THEN (x->>'minorScale')::smallint END,
          CASE WHEN native THEN (x->>'unitMinor')::bigint END);
      UPDATE public.procurement_catalog_items c SET category=public.procurement_clean_text(x->>'category',80),
        title=public.procurement_clean_text(x->>'title',160),unit_minor=accounting_unit,
        native_currency=CASE WHEN native THEN x->>'currency' END,
        native_scale=CASE WHEN native THEN (x->>'minorScale')::smallint END,
        native_unit_minor=CASE WHEN native THEN (x->>'unitMinor')::bigint END,min_quantity=coalesce((x->>'minQuantity')::integer,1),
        max_quantity=coalesce((x->>'maxQuantity')::integer,1000),available=coalesce((x->>'available')::boolean,true),
        origin='CONNECTOR_SYNC',last_seen_at=observed,updated_at=clock_timestamp(),updated_by=NULL,
        price_revision=c.price_revision+CASE WHEN price_changed THEN 1 ELSE 0 END,
        revision=c.revision+CASE WHEN price_changed OR (c.category,c.title,c.min_quantity,c.max_quantity,c.available)
          IS DISTINCT FROM (public.procurement_clean_text(x->>'category',80),public.procurement_clean_text(x->>'title',160),
            coalesce((x->>'minQuantity')::integer,1),
            coalesce((x->>'maxQuantity')::integer,1000),coalesce((x->>'available')::boolean,true)) THEN 1 ELSE 0 END
      WHERE c.id=before.id;
      IF price_changed THEN changed := changed+1; END IF;
      IF FOUND AND before.available AND NOT coalesce((x->>'available')::boolean,true) THEN withdrawn := withdrawn+1; END IF;
    END IF;
  END LOOP;
  UPDATE public.procurement_catalog_items SET available=false,revision=revision+1,updated_at=clock_timestamp(),updated_by=NULL
  WHERE supplier_id=s.id AND available AND NOT (code=ANY(seen));
  GET DIAGNOSTICS removed = ROW_COUNT;
  removed := removed+withdrawn;
  UPDATE public.procurement_suppliers SET catalog_snapshot_started_at=started WHERE id=s.id;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('CATALOG_SYNCED',s.id,s.id,jsonb_build_object('items',cardinality(seen),'added',added,'priceChanged',changed,
    'unavailable',removed,'observedAt',observed),actor);
  RETURN jsonb_build_object('items',cardinality(seen),'added',added,'priceChanged',changed,'unavailable',removed);
END $$;

CREATE OR REPLACE FUNCTION public.procurement_admin_create_offer(actor uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  item public.procurement_catalog_items;
  versions uuid[];
  created public.procurement_offers;
  models text[];
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO item FROM public.procurement_catalog_items WHERE id=(fields->>'catalogItemId')::uuid FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Catalog item unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT item.available THEN RAISE EXCEPTION 'Catalog item is not available' USING ERRCODE='23514'; END IF;
  -- Review M2: the Admin approves the price they saw; a sync that changed it meanwhile is refused.
  IF fields ? 'expectedUnitMinor' AND item.unit_minor IS DISTINCT FROM (fields->>'expectedUnitMinor')::bigint THEN
    RAISE EXCEPTION 'Catalog price changed again' USING ERRCODE='40001';
  END IF;
    IF item.native_currency IS NOT NULL AND (
      coalesce(fields->>'approvedVndUnitMinor','') !~ '^[1-9][0-9]{0,17}$'
      OR (fields->>'expectedNativePriceRevision')::integer IS DISTINCT FROM item.price_revision) THEN
      RAISE EXCEPTION 'Catalog price changed again' USING ERRCODE='40001';
    END IF;
  IF jsonb_typeof(fields->'planVersionIds')<>'array' THEN RAISE EXCEPTION 'Invalid plan versions' USING ERRCODE='22023'; END IF;
  versions := ARRAY(SELECT DISTINCT jsonb_array_elements_text(fields->'planVersionIds')::uuid);
  IF cardinality(versions) NOT BETWEEN 1 AND 32 OR EXISTS (SELECT 1 FROM unnest(versions) v
    WHERE NOT EXISTS (SELECT 1 FROM public.plan_versions pv WHERE pv.id=v AND pv.product_id=(fields->>'productId')::uuid)) THEN
    RAISE EXCEPTION 'Plan versions must belong to the product' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.source_adapter_policies ap WHERE (ap.provider,ap.realm,ap.adapter,ap.adapter_version,ap.base_url)
    =(fields->>'provider',fields->>'realm',fields->>'adapter',(fields->>'adapterVersion')::integer,fields->>'baseUrl') AND ap.enabled) THEN
    RAISE EXCEPTION 'Adapter policy unavailable' USING ERRCODE='23514';
  END IF;
  IF fields ? 'models' THEN
    IF jsonb_typeof(fields->'models')<>'array' THEN RAISE EXCEPTION 'Invalid models' USING ERRCODE='22023'; END IF;
    models := ARRAY(SELECT jsonb_array_elements_text(fields->'models'));
  ELSE models := '{}'; END IF;
  INSERT INTO public.procurement_offers(supplier_id,sku,title,currency,minor_scale,product_id,plan_version_ids,provider,realm,
    adapter,adapter_version,base_url,models,catalog_item_id,approved_unit_minor,approved_price_revision,priority,created_by,
    price_approved_at,price_approved_by,approved_native_currency,approved_native_scale,approved_native_unit_minor)
  VALUES (item.supplier_id,item.code,coalesce(public.procurement_clean_text(fields->>'title',160,true),item.title),
    CASE WHEN item.native_currency IS NULL THEN item.currency ELSE 'VND' END,
    CASE WHEN item.native_currency IS NULL THEN item.minor_scale ELSE 0 END,(fields->>'productId')::uuid,versions,fields->>'provider',fields->>'realm',fields->>'adapter',
    (fields->>'adapterVersion')::integer,fields->>'baseUrl',models,item.id,CASE WHEN item.native_currency IS NULL THEN item.unit_minor ELSE (fields->>'approvedVndUnitMinor')::bigint END,item.price_revision,
    coalesce((fields->>'priority')::integer,100),actor,clock_timestamp(),actor,item.native_currency,item.native_scale,item.native_unit_minor)
  ON CONFLICT DO NOTHING RETURNING * INTO created;
  IF created.id IS NULL THEN RAISE EXCEPTION 'An offer already exists for this catalog item' USING ERRCODE='23505'; END IF;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('OFFER_CREATED',created.supplier_id,created.id,jsonb_build_object('sku',created.sku,'catalogItemId',item.id,
    'approvedUnitMinor',created.approved_unit_minor::text,'priority',created.priority,'planVersionIds',to_jsonb(versions)),actor);
  RETURN jsonb_build_object('id',created.id);
END $$;

CREATE OR REPLACE FUNCTION public.procurement_admin_update_offer(actor uuid, offer_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  o public.procurement_offers;
  item public.procurement_catalog_items;
  reapprove boolean := coalesce((fields->>'approveCurrentPrice')::boolean,false);
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF fields - ARRAY['priority','approveCurrentPrice','expectedUnitMinor','approvedVndUnitMinor','expectedNativePriceRevision'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Offer template is immutable' USING ERRCODE='23514';
  END IF;
  SELECT * INTO o FROM public.procurement_offers WHERE id=offer_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Offer unavailable' USING ERRCODE='P0002'; END IF;
  IF reapprove THEN
    SELECT * INTO item FROM public.procurement_catalog_items WHERE id=o.catalog_item_id FOR SHARE;
    IF item.id IS NULL OR NOT item.available OR (item.native_currency IS NULL AND (item.currency,item.minor_scale) IS DISTINCT FROM (o.currency,o.minor_scale)) THEN
      RAISE EXCEPTION 'Catalog item cannot be approved' USING ERRCODE='23514';
    END IF;
    -- The Admin approves the price they saw; a price that moved again since then is refused.
    IF item.native_currency IS NOT NULL AND (
      coalesce(fields->>'approvedVndUnitMinor','') !~ '^[1-9][0-9]{0,17}$'
      OR (fields->>'expectedNativePriceRevision')::integer IS DISTINCT FROM item.price_revision) THEN
      RAISE EXCEPTION 'Catalog price changed again' USING ERRCODE='40001';
    END IF;
    IF item.native_currency IS NULL AND (fields->>'expectedUnitMinor')::bigint IS DISTINCT FROM item.unit_minor THEN
      RAISE EXCEPTION 'Catalog price changed again' USING ERRCODE='40001';
    END IF;
  END IF;
  UPDATE public.procurement_offers SET priority=coalesce((fields->>'priority')::integer,priority),
    approved_unit_minor=CASE WHEN NOT reapprove THEN approved_unit_minor WHEN item.native_currency IS NULL THEN item.unit_minor
      ELSE (fields->>'approvedVndUnitMinor')::bigint END,
    approved_native_currency=CASE WHEN reapprove THEN item.native_currency ELSE approved_native_currency END,
    approved_native_scale=CASE WHEN reapprove THEN item.native_scale ELSE approved_native_scale END,
    approved_native_unit_minor=CASE WHEN reapprove THEN item.native_unit_minor ELSE approved_native_unit_minor END,
    approved_price_revision=CASE WHEN reapprove THEN item.price_revision ELSE approved_price_revision END,
    price_approved_at=CASE WHEN reapprove THEN clock_timestamp() ELSE price_approved_at END,
    price_approved_by=CASE WHEN reapprove THEN actor ELSE price_approved_by END
  WHERE id=o.id RETURNING * INTO o;
  INSERT INTO public.procurement_catalog_events(kind,supplier_id,subject_id,detail,actor_id)
  VALUES ('OFFER_UPDATED',o.supplier_id,o.id,jsonb_build_object('priority',o.priority,'priceApproved',reapprove,
    'approvedUnitMinor',o.approved_unit_minor::text),actor);
  RETURN jsonb_build_object('id',o.id,'priority',o.priority,'approvedUnitMinor',o.approved_unit_minor::text);
END $$;

CREATE OR REPLACE FUNCTION public.procurement_offer_drift(offer_key uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN o.catalog_item_id IS NULL THEN NULL
    WHEN NOT c.available THEN 'CATALOG_UNAVAILABLE'
    WHEN c.code<>o.sku OR (c.native_currency IS NULL AND (c.currency,c.minor_scale) IS DISTINCT FROM (o.currency,o.minor_scale)) THEN 'CATALOG_TERMS_CHANGED'
    WHEN (c.native_currency,c.native_scale) IS DISTINCT FROM (o.approved_native_currency,o.approved_native_scale)
      THEN 'CATALOG_TERMS_CHANGED'
    WHEN c.native_unit_minor IS DISTINCT FROM o.approved_native_unit_minor OR c.price_revision<>o.approved_price_revision
      OR (c.native_currency IS NULL AND c.unit_minor<>o.approved_unit_minor) THEN 'CATALOG_PRICE_CHANGED'
  END
  FROM public.procurement_offers o LEFT JOIN public.procurement_catalog_items c ON c.id=o.catalog_item_id
  WHERE o.id=offer_key;
$$;

CREATE OR REPLACE FUNCTION public.procurement_catalog_view(page_limit integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE st public.procurement_spend_settings;
  day date;
BEGIN
  IF (page_limit BETWEEN 1 AND 200) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT st FROM public.procurement_spend_settings WHERE singleton;
  day := (statement_timestamp() AT TIME ZONE st.period_timezone)::date;
  RETURN jsonb_build_object(
    'suppliers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'websiteUrl',s.website_url,
      'purchaseMode',s.purchase_mode,'connector',s.connector,'environment',s.environment,
      'accounts',(SELECT count(*) FROM public.procurement_accounts a WHERE a.supplier_id=s.id),
      'lastSyncAt',(SELECT max(e.recorded_at) FROM public.procurement_catalog_events e WHERE e.supplier_id=s.id AND e.kind='CATALOG_SYNCED'),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'category',c.category,'code',c.code,'title',c.title,
          'unitMinor',CASE WHEN c.native_currency IS NULL OR c.unit_minor<>0 THEN c.unit_minor::text END,
          'currency',c.currency,'minorScale',c.minor_scale,'native',CASE WHEN c.native_currency IS NOT NULL THEN
            jsonb_build_object('currency',c.native_currency,'minorScale',c.native_scale,'unitMinor',c.native_unit_minor::text,
              'priceRevision',c.price_revision) END,'minQuantity',c.min_quantity,
          'maxQuantity',c.max_quantity,'available',c.available,'origin',c.origin,'revision',c.revision,'lastSeenAt',c.last_seen_at)
        ORDER BY c.category,c.code) FROM public.procurement_catalog_items c WHERE c.supplier_id=s.id),'[]'))
      ORDER BY s.code) FROM public.procurement_suppliers s),'[]'),
    'offers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'supplierId',o.supplier_id,'sku',o.sku,'title',o.title,
      'currency',o.currency,'minorScale',o.minor_scale,'productId',o.product_id,'planVersionIds',to_jsonb(o.plan_version_ids),
      'catalogItemId',o.catalog_item_id,'approvedUnitMinor',o.approved_unit_minor::text,'priority',o.priority,'approvedNative',CASE WHEN o.approved_native_currency IS NOT NULL THEN
        jsonb_build_object('currency',o.approved_native_currency,'minorScale',o.approved_native_scale,
          'unitMinor',o.approved_native_unit_minor::text,'priceRevision',o.approved_price_revision) END,
      'provider',o.provider,'realm',o.realm,'adapter',o.adapter,'adapterVersion',o.adapter_version,'baseUrl',o.base_url,
      'drift',public.procurement_offer_drift(o.id),
      'currentUnitMinor',(SELECT c.unit_minor::text FROM public.procurement_catalog_items c WHERE c.id=o.catalog_item_id
        AND (c.native_currency IS NULL OR c.unit_minor<>0)))
      ORDER BY o.priority,o.sku,o.id) FROM public.procurement_offers o),'[]'),
    'adapterPolicies',coalesce((SELECT jsonb_agg(jsonb_build_object('provider',ap.provider,'realm',ap.realm,'adapter',ap.adapter,
      'adapterVersion',ap.adapter_version,'baseUrl',ap.base_url) ORDER BY ap.provider,ap.realm,ap.adapter,ap.adapter_version)
      FROM public.source_adapter_policies ap WHERE ap.enabled),'[]'),
    'products',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'versions',
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',pv.id,'planName',pl.name,'version',pv.version,'status',pv.publication_status)
        ORDER BY pl.name,pv.version) FROM public.plan_versions pv JOIN public.plans pl ON pl.id=pv.plan_id
        WHERE pv.product_id=p.id AND pv.publication_status<>'RETIRED'),'[]')) ORDER BY p.name)
      FROM public.products p WHERE p.status='ACTIVE'),'[]'),
    'spend',public.procurement_spend_day(day,'LIVE'),
    'spendByScope',jsonb_build_object('LIVE',public.procurement_spend_day(day,'LIVE'),'TEST',public.procurement_spend_day(day,'TEST')),
    'manualPurchases',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.id,'reference',m.reference,'supplierId',m.supplier_id,
      'offerId',m.offer_id,'quantity',m.quantity,'paidMinor',m.paid_minor::text,'currency',m.currency,'minorScale',m.minor_scale,
      'unitCostMinor',(m.paid_minor/m.quantity)::text,'paymentRef',m.payment_ref,'purchasedAt',m.purchased_at,'note',m.note,
      'recordedAt',m.recorded_at,'periodDay',m.period_day,'periodTimezone',m.period_timezone,
      'supplierReferencePrefix',(SELECT s.code FROM public.procurement_suppliers s WHERE s.id=m.supplier_id)||':'||m.reference||':',
      'sources',coalesce((SELECT jsonb_agg(jsonb_build_object('ordinal',l.ordinal,'sourceId',l.source_id,'status',src.status,
          'name',src.name) ORDER BY l.ordinal) FROM public.procurement_manual_purchase_sources l
        JOIN public.sources src ON src.id=l.source_id WHERE l.purchase_id=m.id),'[]'))
      ORDER BY m.purchased_at DESC,m.id) FROM (SELECT * FROM public.procurement_manual_purchases
        ORDER BY purchased_at DESC,id LIMIT page_limit) m),'[]'));
END $$;

CREATE OR REPLACE FUNCTION public.procurement_quote_price_block(j public.procurement_jobs, quote jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.procurement_offers; native jsonb;
BEGIN
  SELECT * INTO o FROM public.procurement_offers WHERE id=j.offer_id;
  IF o.approved_unit_minor IS NULL THEN RETURN NULL; END IF;
  native := quote->'native';
  IF o.approved_native_currency IS NOT NULL
    AND (o.approved_native_currency,o.approved_native_scale::text,o.approved_native_unit_minor::text)
      IS DISTINCT FROM (native->>'currency',native->>'scale',native->>'unitMinor') THEN
    RETURN 'CATALOG_PRICE_CHANGED';
  END IF;
  IF jsonb_typeof(quote) IS DISTINCT FROM 'object' OR coalesce(quote->>'unitMinor','') !~ '^[0-9]{1,18}$'
    OR coalesce(quote->>'totalMinor','') !~ '^[0-9]{1,18}$' THEN RETURN 'QUOTE_AMOUNT_MISSING'; END IF;
  IF (quote->>'unitMinor')::numeric>o.approved_unit_minor OR (quote->>'totalMinor')::numeric>o.approved_unit_minor::numeric*j.quantity THEN
    RETURN 'QUOTE_ABOVE_APPROVED_PRICE';
  END IF;
  -- Review fix: the parts must add up (unit × quantity + fee − discount = total), so a total cannot hide a fee.
  IF coalesce(quote->>'feeMinor','0') !~ '^[0-9]{1,18}$' OR coalesce(quote->>'discountMinor','0') !~ '^[0-9]{1,18}$'
    OR (quote->>'unitMinor')::numeric*j.quantity+coalesce(quote->>'feeMinor','0')::numeric
      -coalesce(quote->>'discountMinor','0')::numeric<>(quote->>'totalMinor')::numeric THEN
    RETURN 'QUOTE_ARITHMETIC_MISMATCH';
  END IF;
  RETURN NULL;
END $$;

-- Recheck everything immediately before the side effect (051 rules unchanged), plus for 3.10:
--  * a pinned job needs a live CREATE binding and approval, otherwise it is cancelled unsent;
--  * a coin wallet needs the native evidence in the quote, a fresh native supplier balance covering the native
--    total, and lots covering it at a VND cost within the VND quote and the hold. The reservation is made here,
--    under the same locks, and the create carries the pinned native total as its maximum.
CREATE OR REPLACE FUNCTION public.procurement_prepare_dispatch(job_key uuid, worker text, generation bigint, approved text[],
  quote_info jsonb, connector_info jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  r public.procurement_connector_revisions;
  i public.procurement_intents;
  p public.procurement_policies;
  v public.plan_versions;
  controls public.procurement_controls;
  n public.procurement_native_wallets;
  nb public.procurement_native_balances;
  block text;
  spendable bigint;
  in_flight integer;
  quote_total bigint;
  reserved jsonb;
  window_seconds integer;
  native jsonb;
  native_total bigint;
  pending_native bigint;
  plan jsonb;
  remaining_native bigint;
  low_threshold bigint;
BEGIN
  PERFORM public.commerce_lock();
  j := public.procurement_leased(job_key,worker,generation);
  IF j.id IS NULL THEN RETURN '{"ok":false,"reason":"LEASE_LOST"}'; END IF;
  IF j.state<>'BUDGET_HELD' THEN RETURN jsonb_build_object('ok',false,'reason','STATE_'||j.state); END IF;
  SELECT * INTO STRICT i FROM public.procurement_intents WHERE id=j.intent_id FOR UPDATE;
  SELECT * INTO STRICT controls FROM public.procurement_controls WHERE singleton FOR SHARE;
  IF controls.emergency_connection_stop THEN RETURN '{"ok":false,"reason":"PRE_DISPATCH_EMERGENCY_STOP"}'; END IF;
  IF controls.stop_new_purchases THEN RETURN '{"ok":false,"reason":"PURCHASES_STOPPED"}'; END IF;
  IF i.state<>'OPEN' OR j.deadline_at<=clock_timestamp() THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED','INTENT_CLOSED');
    RETURN '{"ok":false,"reason":"INTENT_CLOSED","final":true}';
  END IF;
  -- Task 3.10: a pinned job whose binding was revoked, narrowed or unapproved never reaches the supplier.
  PERFORM 1 FROM public.procurement_account_bindings WHERE id=j.connector_binding_id FOR SHARE;
  block := public.procurement_job_binding_block(j);
  IF block IS NOT NULL THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED',block);
    RETURN jsonb_build_object('ok',false,'reason',block,'final',true);
  END IF;
  IF j.connector_revision_id IS NOT NULL THEN
    SELECT * INTO STRICT r FROM public.procurement_connector_revisions WHERE id=j.connector_revision_id;
  END IF;
  IF i.kind='BUYER_DEMAND' THEN
    SELECT * INTO v FROM public.plan_versions WHERE id=i.plan_version_id;
    block := public.procurement_buyer_block(i);
    IF block IS NOT NULL THEN
      UPDATE public.procurement_intents SET state='UNFULFILLED',reason=block,updated_at=clock_timestamp() WHERE id=i.id;
      INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id) VALUES(i.id,'TERMS_CHANGED',i.bot_id,i.buyer_id)
        ON CONFLICT DO NOTHING;
      PERFORM public.procurement_finish_unsent(j,'CANCELLED',block);
      RETURN jsonb_build_object('ok',false,'reason',block,'final',true);
    END IF;
    reserved := public.telegram_reserve_core(i.bot_id,i.buyer_id,v.id,i.action_key,approved,i.realm,i.gateway_url,
      i.rollout,true,i.id);
    IF reserved IS NOT NULL THEN
      UPDATE public.procurement_intents SET state='READY',checkout_id=(reserved->>'id')::uuid,updated_at=clock_timestamp()
        WHERE id=i.id;
      INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id,checkout_id)
        VALUES(i.id,'SOURCE_READY',i.bot_id,i.buyer_id,(reserved->>'id')::uuid) ON CONFLICT DO NOTHING;
      PERFORM public.procurement_finish_unsent(j,'CANCELLED','STOCK_AVAILABLE');
      RETURN '{"ok":false,"reason":"STOCK_AVAILABLE","final":true}';
    END IF;
    IF NOT public.procurement_pilot_allowed(i.bot_id,i.buyer_id) THEN
      PERFORM public.procurement_finish_unsent(j,'CANCELLED','PILOT_NOT_ALLOWED');
      RETURN '{"ok":false,"reason":"PILOT_NOT_ALLOWED","final":true}';
    END IF;
  END IF;
  IF quote_info IS NULL THEN RETURN '{"ok":true,"precheck":true}'; END IF;
  p := public.procurement_current_policy(j.account_id);
  block := public.procurement_policy_block(p,j.offer_id);
  IF block IS NULL AND p.currency<>j.currency THEN block := 'SCOPE_MISMATCH'; END IF;
  IF block IS NULL AND i.kind='BUYER_DEMAND' AND NOT p.buyer_demand_enabled THEN block := 'BUYER_DEMAND_DISABLED'; END IF;
  IF block IS NOT NULL THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED',block);
    RETURN jsonb_build_object('ok',false,'reason',block,'final',true);
  END IF;
  IF jsonb_typeof(quote_info) IS DISTINCT FROM 'object'
    OR coalesce(quote_info->>'ref','') !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
    OR coalesce(quote_info->>'totalMinor','') !~ '^[0-9]{1,18}$' OR coalesce(quote_info->>'unitMinor','') !~ '^[0-9]{1,18}$'
    OR coalesce(quote_info->>'feeMinor','') !~ '^[0-9]{1,18}$' OR coalesce(quote_info->>'discountMinor','') !~ '^[0-9]{1,18}$'
    OR quote_info->>'currency' IS DISTINCT FROM j.currency
    OR coalesce(quote_info->>'expiresAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' THEN
    RETURN '{"ok":false,"reason":"QUOTE_UNUSABLE"}';
  END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=j.wallet_id;
  native := quote_info->'native';
  -- The native evidence is present exactly for a coin wallet, in its declared unit and scale.
  IF (n.wallet_id IS NULL)<>(native IS NULL) OR (native IS NOT NULL AND (jsonb_typeof(native)<>'object'
      OR native->>'currency' IS DISTINCT FROM n.native_currency OR native->>'scale' IS DISTINCT FROM n.native_scale::text
      OR coalesce(native->>'totalMinor','') !~ '^[1-9][0-9]{0,17}$' OR coalesce(native->>'unitMinor','') !~ '^[0-9]{1,18}$'
      OR coalesce(native->>'feeMinor','') !~ '^[0-9]{1,18}$' OR coalesce(native->>'discountMinor','') !~ '^[0-9]{1,18}$'
      OR (native->>'unitMinor')::numeric*j.quantity+(native->>'feeMinor')::numeric-(native->>'discountMinor')::numeric
        <>(native->>'totalMinor')::numeric)) THEN
    RETURN '{"ok":false,"reason":"QUOTE_UNUSABLE"}';
  END IF;
  IF (quote_info->>'expiresAt')::timestamptz<=clock_timestamp() THEN RETURN '{"ok":false,"reason":"QUOTE_EXPIRED"}'; END IF;
  block := public.procurement_quote_price_block(j,quote_info);
  IF block IS NOT NULL THEN
    PERFORM public.procurement_finish_unsent(j,'CANCELLED',block);
    RETURN jsonb_build_object('ok',false,'reason',block,'final',true);
  END IF;
  quote_total := (quote_info->>'totalMinor')::bigint;
  IF quote_total<=0 OR quote_total>j.max_total_minor THEN RETURN '{"ok":false,"reason":"QUOTE_ABOVE_LIMIT"}'; END IF;
  IF jsonb_typeof(connector_info) IS DISTINCT FROM 'object'
    OR coalesce(connector_info->>'revision','') !~ '^[a-f0-9]{64}$'
    OR coalesce(connector_info->>'name','') !~ '^[a-z][a-z0-9_-]{0,39}$'
    OR length(coalesce(connector_info->>'endpoint','')) NOT BETWEEN 1 AND 300
    OR jsonb_typeof(connector_info->'idempotent') IS DISTINCT FROM 'boolean'
    OR coalesce(connector_info->>'windowSeconds','') !~ '^[0-9]{1,6}$' THEN
    RETURN '{"ok":false,"reason":"CONNECTOR_CONTRACT_INVALID"}';
  END IF;
  IF (connector_info->>'name') IS DISTINCT FROM (SELECT s.connector FROM public.procurement_accounts a
      JOIN public.procurement_suppliers s ON s.id=a.supplier_id WHERE a.id=j.account_id) THEN
    RETURN '{"ok":false,"reason":"CONNECTOR_MISMATCH"}';
  END IF;
  -- A pinned job dispatches only with its pinned revision.
  IF j.connector_revision_id IS NOT NULL AND (connector_info->>'revision') IS DISTINCT FROM
      (SELECT digest FROM public.procurement_connector_revisions WHERE id=j.connector_revision_id) THEN
    RETURN '{"ok":false,"reason":"CONNECTOR_MISMATCH"}';
  END IF;
  IF r.id IS NOT NULL AND (coalesce(connector_info->>'credentialVersion','') !~ '^[a-f0-9]{32}$'
    OR quote_info->>'scale' IS DISTINCT FROM r.capabilities->>'minorScale') THEN
    RETURN '{"ok":false,"reason":"CONNECTOR_CONTRACT_INVALID"}';
  END IF;
  window_seconds := (connector_info->>'windowSeconds')::integer;
  PERFORM 1 FROM public.procurement_wallets WHERE id=j.wallet_id FOR UPDATE;
  block := public.procurement_cap_block(p,j.wallet_id,j.quantity,j.max_total_minor,i.buyer_id,j.id);
  IF block IS NOT NULL THEN RETURN jsonb_build_object('ok',false,'reason',block); END IF;
  SELECT count(*) INTO in_flight FROM public.procurement_jobs WHERE account_id=j.account_id AND id<>j.id
    AND state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN');
  IF in_flight>=p.max_concurrency THEN RETURN '{"ok":false,"reason":"CONCURRENCY_CAP"}'; END IF;
  IF n.wallet_id IS NULL THEN
    spendable := public.procurement_spendable(j.wallet_id,p.balance_max_age_seconds,j.id);
    IF spendable IS NULL THEN RETURN '{"ok":false,"reason":"BALANCE_STALE"}'; END IF;
    IF spendable<j.max_total_minor THEN RETURN '{"ok":false,"reason":"INSUFFICIENT_BALANCE"}'; END IF;
  ELSE
    native_total := (native->>'totalMinor')::bigint;
    SELECT * INTO nb FROM public.procurement_native_balances WHERE wallet_id=n.wallet_id
      AND observed_at>clock_timestamp()-make_interval(secs=>p.balance_max_age_seconds)
      ORDER BY observed_at DESC,recorded_at DESC LIMIT 1;
    IF nb.id IS NULL THEN RETURN '{"ok":false,"reason":"BALANCE_STALE"}'; END IF;
    -- Other coin jobs reserved but not yet answered by the supplier are not in its balance yet.
    SELECT coalesce(sum(x.open_native),0) INTO pending_native FROM (
      SELECT -sum(e.native_minor) AS open_native FROM public.procurement_credit_entries e
      JOIN public.procurement_jobs o ON o.id=e.job_id
      WHERE o.wallet_id=n.wallet_id AND o.id<>j.id AND o.state='DISPATCH_PREPARED' AND e.kind IN ('RESERVE','RELEASE')
      GROUP BY e.job_id) x;
    SELECT credit_low_native_minor INTO STRICT low_threshold FROM public.procurement_spend_settings WHERE singleton;
    IF nb.available_native_minor-pending_native<native_total THEN
      PERFORM public.procurement_credit_low_alert(n.wallet_id,j.id,jsonb_build_object('nativeCurrency',n.native_currency,
        'nativeScale',n.native_scale,'supplierNativeMinor',nb.available_native_minor::text,'neededNativeMinor',native_total::text));
      RETURN '{"ok":false,"reason":"INSUFFICIENT_BALANCE"}';
    END IF;
    PERFORM public.procurement_credit_lock(n.wallet_id);
    plan := public.procurement_credit_allocate(n.wallet_id,native_total);
    IF plan IS NULL THEN
      PERFORM public.procurement_credit_low_alert(n.wallet_id,j.id,jsonb_build_object('nativeCurrency',n.native_currency,
        'nativeScale',n.native_scale,'neededNativeMinor',native_total::text,
        'lotsNativeMinor',(SELECT coalesce(sum(native_remaining),0) FROM public.procurement_credit_lot_balances(n.wallet_id))::text));
      PERFORM public.procurement_finish_unsent(j,'CANCELLED','CREDIT_INSUFFICIENT');
      RETURN '{"ok":false,"reason":"CREDIT_INSUFFICIENT","final":true}';
    END IF;
    -- The coin about to be spent must still cost at most what the VND quote and the hold say.
    IF (plan->>'vndMinor')::bigint>quote_total OR (plan->>'vndMinor')::bigint>j.max_total_minor THEN
      RETURN jsonb_build_object('ok',false,'reason','CREDIT_VALUATION_CHANGED','vndMinor',plan->>'vndMinor');
    END IF;
    reserved := public.procurement_credit_reserve(j.id,native_total);
    IF NOT (reserved->>'ok')::boolean THEN
      PERFORM public.procurement_finish_unsent(j,'CANCELLED','CREDIT_INSUFFICIENT');
      RETURN '{"ok":false,"reason":"CREDIT_INSUFFICIENT","final":true}';
    END IF;
    IF (reserved->>'vndMinor')::bigint>quote_total THEN RAISE EXCEPTION 'CREDIT_VALUATION_CHANGED' USING ERRCODE='55000'; END IF;
    -- Low coin: below the Admin threshold, or not enough for one more purchase of this size.
    SELECT coalesce(sum(native_remaining),0) INTO remaining_native FROM public.procurement_credit_lot_balances(n.wallet_id);
    IF remaining_native<native_total OR (low_threshold>0 AND remaining_native<low_threshold)
      OR nb.available_native_minor-pending_native-native_total<native_total
      OR (low_threshold>0 AND nb.available_native_minor-pending_native-native_total<low_threshold) THEN
      PERFORM public.procurement_credit_low_alert(n.wallet_id,j.id,jsonb_build_object('nativeCurrency',n.native_currency,
        'nativeScale',n.native_scale,'lotsNativeMinor',remaining_native::text,
        'supplierNativeMinor',(nb.available_native_minor-pending_native-native_total)::text));
    END IF;
  END IF;
  UPDATE public.procurement_jobs SET state='DISPATCH_PREPARED',dispatch_prepared_at=clock_timestamp(),attempt=attempt+1,
    dispatch_credential_version=CASE WHEN r.id IS NOT NULL THEN connector_info->>'credentialVersion' END,
    dispatch_policy_id=p.id,dispatch_connector=connector_info->>'name',
    dispatch_connector_revision=connector_info->>'revision',dispatch_endpoint=connector_info->>'endpoint',
    dispatch_idempotency_until=CASE WHEN (connector_info->>'idempotent')::boolean AND window_seconds>0
      THEN clock_timestamp()+make_interval(secs=>window_seconds) END,
    dispatch_quote=jsonb_build_object('ref',quote_info->>'ref','totalMinor',quote_info->>'totalMinor',
      'unitMinor',quote_info->>'unitMinor','feeMinor',quote_info->>'feeMinor','discountMinor',quote_info->>'discountMinor',
      'currency',quote_info->>'currency','expiresAt',quote_info->>'expiresAt','scale',quote_info->'scale')
      ||CASE WHEN native IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
        'native',jsonb_build_object('currency',native->>'currency','scale',(native->>'scale')::integer,
          'unitMinor',native->>'unitMinor','feeMinor',native->>'feeMinor','discountMinor',native->>'discountMinor',
          'totalMinor',native->>'totalMinor'),
        'valuation',jsonb_build_object('method','FIFO_LOTS','quotedVndMinor',quote_info->>'totalMinor',
          'reservedVndMinor',reserved->>'vndMinor','allocations',reserved->'allocations'),
        'supplierBalance',jsonb_build_object('nativeMinor',nb.available_native_minor::text,'observedAt',nb.observed_at)) END,
    updated_at=clock_timestamp() WHERE id=j.id;
  RETURN jsonb_build_object('ok',true,'policyRevision',p.revision)
    ||CASE WHEN native IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reservedVndMinor',reserved->>'vndMinor') END;
END $$;

-- ---------------------------------------------------------------------------
-- Read pins for catalog sync and Source rechecks of a profiled supplier: its newest active binding whose revision
-- holds an effective READ approval (READ and CREATE bindings both allow reads). NULL pin when none exists.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_supplier_read_pin(supplier_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.procurement_connector_profiles p WHERE p.supplier_id=supplier_key)
    THEN jsonb_build_object('pinned',false)
    ELSE jsonb_build_object('pinned',true,'pin',(SELECT jsonb_build_object('bindingId',b.id,'revisionId',r.id,'digest',r.digest,
        'document',r.document,'secretRef',b.secret_ref,'environment',b.environment,'scope',b.scope,'accountId',a.id,
        'account',a.external_ref,'wallet',w.external_ref)
      FROM public.procurement_account_bindings b JOIN public.procurement_accounts a ON a.id=b.account_id
      JOIN public.procurement_wallets w ON w.id=a.wallet_id
      JOIN public.procurement_connector_revisions r ON r.id=b.revision_id
      WHERE a.supplier_id=supplier_key AND b.revoked_at IS NULL AND public.procurement_connector_approved(r.id,b.environment,'READ')
      ORDER BY b.activated_at DESC,b.id LIMIT 1)) END;
$$;

CREATE FUNCTION public.procurement_recheck_pin(supplier_code text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT public.procurement_supplier_read_pin(s.id) FROM public.procurement_suppliers s WHERE s.code=supplier_code),
    '{"pinned":false}'::jsonb);
$$;

CREATE FUNCTION public.procurement_catalog_pin(actor uuid, supplier_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  RETURN public.procurement_supplier_read_pin(supplier_key);
END $$;

-- ---------------------------------------------------------------------------
-- Manual coin purchase (W3 open point 3). The manual purchase is recorded first, at the FIFO VND value of the coin
-- spent, then the coin is debited in the same transaction under the wallet's credit lock. A replay by payment
-- reference repeats both steps idempotently. A valuation that moved in between rolls everything back.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_record_manual_coin_purchase(actor uuid, fields jsonb, wallet_key uuid, native_amount bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  n public.procurement_native_wallets; o public.procurement_offers; existing public.procurement_manual_purchases;
  plan jsonb; recorded jsonb; debit jsonb; paid bigint;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF native_amount IS NULL OR native_amount<=0 OR fields IS NULL OR jsonb_typeof(fields)<>'object' THEN
    RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(fields->>'note') THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  SELECT * INTO o FROM public.procurement_offers WHERE id=(fields->>'offerId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Offer unavailable' USING ERRCODE='P0002'; END IF;
  IF (o.currency,o.minor_scale) IS DISTINCT FROM ('VND'::text,0::smallint) THEN
    RAISE EXCEPTION 'CREDIT_WALLET_MISMATCH' USING ERRCODE='55000';
  END IF;
  -- W8 #11: serialize on the purchase identity (supplier, payment reference) before choosing or locking a wallet,
  -- so concurrent submissions against different wallets see each other's debit header.
  PERFORM pg_advisory_xact_lock(52053,hashtext(o.supplier_id::text||':'||coalesce(public.procurement_clean_text(fields->>'paymentRef',120),'')));
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=wallet_key;
  IF n.wallet_id IS NULL THEN RAISE EXCEPTION 'CREDIT_WALLET_NOT_NATIVE' USING ERRCODE='55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.procurement_wallets w WHERE w.id=n.wallet_id AND w.supplier_id=o.supplier_id) THEN
    RAISE EXCEPTION 'CREDIT_WALLET_MISMATCH' USING ERRCODE='55000';
  END IF;
  IF o.approved_native_currency IS NOT NULL AND (o.approved_native_currency,o.approved_native_scale)
      IS DISTINCT FROM (n.native_currency,n.native_scale) THEN
    RAISE EXCEPTION 'CONNECTOR_DENOMINATION_MISMATCH' USING ERRCODE='55000';
  END IF;
  PERFORM public.procurement_credit_lock(n.wallet_id);
  SELECT * INTO existing FROM public.procurement_manual_purchases
    WHERE supplier_id=o.supplier_id AND payment_ref=public.procurement_clean_text(fields->>'paymentRef',120);
  IF existing.id IS NOT NULL THEN
    -- A purchase recorded without coin, or debited from another wallet or amount, is never re-debited.
    IF NOT EXISTS (SELECT 1 FROM public.procurement_manual_debits h WHERE h.manual_purchase_id=existing.id
        AND h.wallet_id=n.wallet_id AND h.native_minor=native_amount) THEN
      RAISE EXCEPTION 'CREDIT_DEBIT_MISMATCH' USING ERRCODE='55000';
    END IF;
    paid := existing.paid_minor;
  ELSE
    plan := public.procurement_credit_allocate(n.wallet_id,native_amount);
    IF plan IS NULL THEN RAISE EXCEPTION 'CREDIT_INSUFFICIENT' USING ERRCODE='55000'; END IF;
    paid := (plan->>'vndMinor')::bigint;
  END IF;
  recorded := public.procurement_record_manual_purchase(actor,fields||jsonb_build_object('paidMinor',paid::text));
  debit := public.procurement_credit_manual_debit(actor,(recorded->>'id')::uuid,n.wallet_id,native_amount);
  IF (debit->>'vndMinor')::bigint<>paid THEN RAISE EXCEPTION 'CREDIT_VALUATION_CHANGED' USING ERRCODE='55000'; END IF;
  RETURN recorded||jsonb_build_object('paidMinor',paid::text,'credit',debit||jsonb_build_object(
    'nativeCurrency',n.native_currency,'nativeScale',n.native_scale));
END $$;

-- ---------------------------------------------------------------------------
-- Admin-requested connection tests and catalog previews. The worker is the only egress: the Admin queues a
-- request, the worker runs it with the read-only executor and records a sanitized result. Unfinished requests
-- expire after 2 minutes; each revision accepts at most 10 requests per hour.
-- ---------------------------------------------------------------------------
CREATE TABLE public.procurement_connector_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES public.procurement_connector_revisions,
  environment text NOT NULL CHECK (environment IN ('FIXTURE','SANDBOX','LIVE')),
  account_id uuid REFERENCES public.procurement_accounts,
  binding_id uuid REFERENCES public.procurement_account_bindings,
  secret_ref text COLLATE "C" NOT NULL CHECK (secret_ref ~ '^[a-z][a-z0-9._-]{2,63}$'),
  -- W6 follow-up: QUOTE and CATALOG_SYNC are Admin quotes and catalog syncs of profiled suppliers. The Admin only
  -- queues them; the worker (the only supplier egress) reads the supplier and records the result.
  kind text NOT NULL CHECK (kind IN ('CONNECTION','CATALOG_PREVIEW','QUOTE','CATALOG_SYNC')),
  offer_id uuid REFERENCES public.procurement_offers,
  quantity integer CHECK (quantity IS NULL OR quantity BETWEEN 1 AND 1000),
  result jsonb CHECK (result IS NULL OR (jsonb_typeof(result)='object' AND octet_length(result::text)<=16384
    AND public.procurement_connector_secret_free(result))),
  state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN ('QUEUED','RUNNING','PASSED','FAILED','EXPIRED')),
  summary jsonb CHECK (summary IS NULL OR (jsonb_typeof(summary)='object' AND octet_length(summary::text)<=16384
    AND public.procurement_connector_secret_free(summary))),
  preview jsonb CHECK (preview IS NULL OR (jsonb_typeof(preview)='object' AND octet_length(preview::text)<=65536
    AND public.procurement_connector_secret_free(preview))),
  requested_by uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  finished_at timestamptz,
  lease_owner text CHECK (lease_owner IS NULL OR length(lease_owner) BETWEEN 1 AND 160),
  lease_until timestamptz,
  CHECK ((state IN ('PASSED','FAILED','EXPIRED'))=(finished_at IS NOT NULL)),
  CHECK ((lease_owner IS NULL)=(lease_until IS NULL)),
  CHECK (state='RUNNING' OR lease_owner IS NULL),
  CHECK ((kind='QUOTE')=(offer_id IS NOT NULL AND quantity IS NOT NULL AND account_id IS NOT NULL))
);
CREATE INDEX procurement_connector_test_queue ON public.procurement_connector_tests(created_at,id) WHERE state IN ('QUEUED','RUNNING');
CREATE INDEX procurement_connector_test_revision ON public.procurement_connector_tests(revision_id,created_at);

CREATE FUNCTION public.procurement_connector_tests_expire() RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  UPDATE public.procurement_connector_tests SET state='EXPIRED',finished_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL
  WHERE state IN ('QUEUED','RUNNING') AND created_at<=clock_timestamp()-interval '2 minutes';
$$;

CREATE FUNCTION public.procurement_connector_test_json(t public.procurement_connector_tests) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('testId',t.id,'kind',t.kind,'state',t.state,'environment',t.environment,
    'summary',t.summary,'preview',t.preview,'result',t.result,'createdAt',t.created_at,'finishedAt',t.finished_at);
$$;

CREATE FUNCTION public.procurement_connector_test_request(actor uuid, revision_key uuid, test_kind text, env text,
  account_key uuid, ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.procurement_connector_revisions; s public.procurement_suppliers; a public.procurement_accounts;
  chosen text; b public.procurement_account_bindings; created public.procurement_connector_tests;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF test_kind IS NULL OR test_kind NOT IN ('CONNECTION','CATALOG_PREVIEW') OR env IS NULL OR env NOT IN ('FIXTURE','SANDBOX','LIVE')
    OR (ref IS NOT NULL AND ref !~ '^[a-z][a-z0-9._-]{2,63}$') THEN
    RAISE EXCEPTION 'CONNECTOR_TEST_INVALID' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(ref) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  -- The revision row lock serializes the rate limit.
  SELECT * INTO r FROM public.procurement_connector_revisions WHERE id=revision_key FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Revision not found' USING ERRCODE='P0002'; END IF;
  SELECT s2.* INTO STRICT s FROM public.procurement_suppliers s2 JOIN public.procurement_connector_profiles p ON p.supplier_id=s2.id
    WHERE p.id=r.profile_id;
  -- A supplier is registered in one environment; the worker reads only there.
  IF s.environment<>env THEN RAISE EXCEPTION 'CONNECTOR_TEST_ENVIRONMENT' USING ERRCODE='55000'; END IF;
  IF (test_kind='CONNECTION' AND NOT (r.capabilities->>'balance')::boolean AND NOT (r.capabilities->>'catalog')::boolean)
    OR (test_kind='CATALOG_PREVIEW' AND NOT (r.capabilities->>'catalog')::boolean) THEN
    RAISE EXCEPTION 'CONNECTOR_TEST_UNSUPPORTED' USING ERRCODE='55000';
  END IF;
  chosen := ref;
  IF account_key IS NOT NULL THEN
    SELECT * INTO a FROM public.procurement_accounts WHERE id=account_key;
    IF a.id IS NULL THEN RAISE EXCEPTION 'Account not found' USING ERRCODE='P0002'; END IF;
    IF a.supplier_id<>s.id THEN RAISE EXCEPTION 'CONNECTOR_ACCOUNT_MISMATCH' USING ERRCODE='55000'; END IF;
    SELECT * INTO b FROM public.procurement_account_bindings WHERE account_id=a.id AND revoked_at IS NULL FOR SHARE;
    IF b.id IS NULL THEN RAISE EXCEPTION 'CONNECTOR_BINDING_REVOKED' USING ERRCODE='55000'; END IF;
    chosen := b.secret_ref;
  END IF;
  IF chosen IS NULL THEN RAISE EXCEPTION 'CONNECTOR_SECRET_REF_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM public.procurement_connector_tests_expire();
  IF (SELECT count(*) FROM public.procurement_connector_tests WHERE revision_id=r.id AND kind IN ('CONNECTION','CATALOG_PREVIEW')
      AND created_at>clock_timestamp()-interval '1 hour')>=10 THEN
    RAISE EXCEPTION 'CONNECTOR_TEST_RATE_LIMITED' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.procurement_connector_tests(revision_id,environment,account_id,binding_id,secret_ref,kind,requested_by)
  VALUES(r.id,env,account_key,b.id,chosen,test_kind,actor) RETURNING * INTO created;
  RETURN jsonb_build_object('testId',created.id,'state',created.state);
END $$;

CREATE FUNCTION public.procurement_connector_test_get(actor uuid, test_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.procurement_connector_tests;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  PERFORM public.procurement_connector_tests_expire();
  SELECT * INTO t FROM public.procurement_connector_tests WHERE id=test_key;
  IF t.id IS NULL THEN RAISE EXCEPTION 'Connector test not found' USING ERRCODE='P0002'; END IF;
  RETURN public.procurement_connector_test_json(t);
END $$;

-- Worker: oldest queued request, with the pinned document and the credential name to resolve. None while the
-- emergency connection stop is set.
CREATE FUNCTION public.procurement_connector_test_claim(worker text, lease_seconds integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.procurement_connector_tests; r public.procurement_connector_revisions; s public.procurement_suppliers;
BEGIN
  IF (length(worker) BETWEEN 1 AND 160 AND lease_seconds BETWEEN 2 AND 600) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid worker lease' USING ERRCODE='22023';
  END IF;
  PERFORM public.procurement_connector_tests_expire();
  IF (SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton) THEN RETURN NULL; END IF;
  SELECT * INTO t FROM public.procurement_connector_tests WHERE state='QUEUED' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF t.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.procurement_connector_tests SET state='RUNNING',started_at=clock_timestamp(),lease_owner=worker,
    lease_until=clock_timestamp()+make_interval(secs=>lease_seconds) WHERE id=t.id RETURNING * INTO t;
  SELECT * INTO STRICT r FROM public.procurement_connector_revisions WHERE id=t.revision_id;
  SELECT s2.* INTO STRICT s FROM public.procurement_suppliers s2 JOIN public.procurement_connector_profiles p ON p.supplier_id=s2.id
    WHERE p.id=r.profile_id;
  RETURN jsonb_build_object('testId',t.id,'kind',t.kind,'environment',t.environment,'revisionId',r.id,'digest',r.digest,
    'document',r.document,'secretRef',t.secret_ref,'quantity',t.quantity,
    'sku',(SELECT o.sku FROM public.procurement_offers o WHERE o.id=t.offer_id),
    'offerCurrency',(SELECT o.currency FROM public.procurement_offers o WHERE o.id=t.offer_id),
    'walletId',(SELECT a.wallet_id FROM public.procurement_accounts a WHERE a.id=t.account_id),
    'native',(SELECT jsonb_build_object('currency',n.native_currency,'scale',n.native_scale) FROM public.procurement_accounts a
      JOIN public.procurement_native_wallets n ON n.wallet_id=a.wallet_id WHERE a.id=t.account_id),
    'target',jsonb_build_object('supplier',s.code,'connector',s.connector,'environment',s.environment,
      'account',coalesce((SELECT a.external_ref FROM public.procurement_accounts a WHERE a.id=t.account_id),''),
      'wallet',coalesce((SELECT w.external_ref FROM public.procurement_accounts a JOIN public.procurement_wallets w ON w.id=a.wallet_id
        WHERE a.id=t.account_id),''),
      'currency',r.capabilities->>'currency'));
END $$;

-- Worker: the sanitized result. A connection test also records READ_TEST_PASSED or READ_TEST_FAILED for its
-- revision and environment. A result after the 2-minute expiry is dropped.
CREATE FUNCTION public.procurement_connector_test_finish(test_key uuid, worker text, passed boolean, result_summary jsonb,
  result_preview jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.procurement_connector_tests;
BEGIN
  IF passed IS NULL THEN RAISE EXCEPTION 'CONNECTOR_TEST_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM public.procurement_connector_tests_expire();
  SELECT * INTO t FROM public.procurement_connector_tests WHERE id=test_key FOR UPDATE;
  IF t.id IS NULL OR t.state<>'RUNNING' OR t.lease_owner IS DISTINCT FROM worker OR t.lease_until<=clock_timestamp() OR t.kind NOT IN ('CONNECTION','CATALOG_PREVIEW') THEN
    RETURN false;
  END IF;
  UPDATE public.procurement_connector_tests SET state=CASE WHEN passed THEN 'PASSED' ELSE 'FAILED' END,summary=result_summary,
    preview=CASE WHEN t.kind='CATALOG_PREVIEW' THEN result_preview END,finished_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL
  WHERE id=t.id;
  IF t.kind='CONNECTION' THEN
    PERFORM public.procurement_connector_read_test_record(t.revision_id,t.environment,passed,
      jsonb_build_object('testId',t.id)||coalesce(result_summary,'{}'));
  END IF;
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------
-- Daily digest: when coin wallets exist, each gets a line with today's top-up cash and today's consumed cost,
-- reported apart (funding is never a purchase cost), plus what remains.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.procurement_credit_digest(day date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(jsonb_agg(x.item ORDER BY x.supplier,x.wallet_id),'[]') FROM (
    SELECT n.wallet_id,sp.name AS supplier,jsonb_build_object('supplier',left(sp.name,80),'wallet',left(w.external_ref,40),
      'nativeCurrency',n.native_currency,'nativeScale',n.native_scale,
      'topupCashVnd',coalesce((SELECT sum(l.vnd_paid) FROM public.procurement_credit_lots l WHERE l.wallet_id=n.wallet_id
        AND (l.credited_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=day),0)::text,
      'consumedCostVnd',coalesce((SELECT -sum(e.vnd_minor) FROM public.procurement_credit_entries e
        JOIN public.procurement_credit_lots l ON l.id=e.lot_id WHERE l.wallet_id=n.wallet_id AND e.kind IN ('SETTLE','MANUAL_DEBIT','REFUND')
        AND (e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=day),0)::text,
      'remainingNativeMinor',(SELECT coalesce(sum(b.native_remaining),0) FROM public.procurement_credit_lot_balances(n.wallet_id) b)::text,
      'remainingVnd',(SELECT coalesce(sum(b.vnd_remaining),0) FROM public.procurement_credit_lot_balances(n.wallet_id) b)::text) AS item
    FROM public.procurement_native_wallets n JOIN public.procurement_wallets w ON w.id=n.wallet_id
    JOIN public.procurement_suppliers sp ON sp.id=w.supplier_id
    ORDER BY sp.name,n.wallet_id LIMIT 20) x;
$$;

CREATE OR REPLACE FUNCTION public.procurement_alert_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s public.procurement_alert_schedule;
  local_now timestamp;
  n integer := 0;
  r record;
  items jsonb;
  totals jsonb;
  held_count integer;
  credit jsonb;
BEGIN
  SELECT * INTO STRICT s FROM public.procurement_alert_schedule WHERE singleton FOR UPDATE;
  IF s.next_scan_at>clock_timestamp() THEN RETURN 0; END IF;
  local_now := clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh';
  FOR r IN SELECT j.id FROM public.procurement_holds h JOIN public.procurement_jobs j ON j.id=h.job_id
    WHERE h.state='HELD' AND h.created_at<=clock_timestamp()-make_interval(mins=>s.ageing_minutes)
      AND j.state IN ('DISPATCH_PREPARED','DISPATCHED','PENDING','UNKNOWN','RECEIVED','RECONCILE_REVIEW')
  LOOP
    n := n+public.procurement_alert_enqueue('AGEING','HOLD_AGEING','age:'||r.id,r.id,public.procurement_alert_job_payload(r.id));
  END LOOP;
  IF local_now::time>=s.digest_local_time AND (s.digest_day IS NULL OR s.digest_day<local_now::date) THEN
    SELECT count(*)::integer INTO held_count FROM public.procurement_holds WHERE state='HELD';
    credit := public.procurement_credit_digest(local_now::date);
    IF held_count>0 OR jsonb_array_length(credit)>0 THEN
      SELECT jsonb_agg(x.item ORDER BY x.created_at) INTO items FROM (
        SELECT h.created_at,jsonb_build_object('reference',j.reference,'supplier',sp.name,'state',j.state,
          'heldMinor',h.amount_minor::text,'currency',j.currency,'minorScale',w.minor_scale,
          'ageMinutes',floor(extract(epoch FROM clock_timestamp()-h.created_at)/60)::integer) AS item
        FROM public.procurement_holds h JOIN public.procurement_jobs j ON j.id=h.job_id
        JOIN public.procurement_wallets w ON w.id=h.wallet_id JOIN public.procurement_suppliers sp ON sp.id=w.supplier_id
        WHERE h.state='HELD' ORDER BY h.created_at LIMIT 40) x;
      SELECT jsonb_agg(jsonb_build_object('currency',t.currency,'minorScale',t.minor_scale,'heldMinor',t.total::text)
          ORDER BY t.currency) INTO totals
      FROM (SELECT w.currency,w.minor_scale,sum(h.amount_minor) AS total FROM public.procurement_holds h
        JOIN public.procurement_wallets w ON w.id=h.wallet_id WHERE h.state='HELD' GROUP BY w.currency,w.minor_scale) t;
      n := n+public.procurement_alert_enqueue('DIGEST','DAILY_DIGEST','digest:'||local_now::date,NULL,
        jsonb_build_object('day',local_now::date,'count',held_count,'items',coalesce(items,'[]'),'totals',coalesce(totals,'[]'))
          ||CASE WHEN jsonb_array_length(credit)>0 THEN jsonb_build_object('credit',credit) ELSE '{}'::jsonb END);
    END IF;
    UPDATE public.procurement_alert_schedule SET digest_day=local_now::date WHERE singleton;
  END IF;
  UPDATE public.procurement_alert_schedule SET next_scan_at=clock_timestamp()+interval '60 seconds' WHERE singleton;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- Task 3.10 W6 follow-up.
-- 1/2. Admin quotes and catalog syncs of profiled suppliers run through the worker queue (QUOTE, CATALOG_SYNC):
--      the Admin process never contacts a profiled supplier.
-- 3.   Admin closes of coin jobs settle, release or (dispute with unknown native charge) visibly keep the coin
--      reservation; later explicit Admin credit actions settle or release it.
-- 4.   Credit corrections are idempotent by request id (above).
-- 5.   CREDIT_REFUND re-credits a lot after a settlement at the settled rate of the job's slices.
-- ---------------------------------------------------------------------------

-- The Admin quote path needs to know whether the account is profiled (any binding, active or revoked).
CREATE OR REPLACE FUNCTION public.procurement_quote_target(account_key uuid, offer_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.procurement_connection_target(a.id)||jsonb_build_object('sku',o.sku,'offerCurrency',o.currency,
    'purchaseMode',s.purchase_mode,'minQuantity',c.min_quantity,'maxQuantity',c.max_quantity,
    'pinned',EXISTS (SELECT 1 FROM public.procurement_account_bindings b WHERE b.account_id=a.id))
  FROM public.procurement_accounts a JOIN public.procurement_offers o ON o.supplier_id=a.supplier_id
  JOIN public.procurement_suppliers s ON s.id=o.supplier_id
  LEFT JOIN public.procurement_catalog_items c ON c.id=o.catalog_item_id
  WHERE a.id=account_key AND o.id=offer_key;
$$;

-- Supplier reads queued by the Admin: at most 60 quotes and syncs per revision and hour.
CREATE FUNCTION public.procurement_connector_request_limit(revision_key uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.procurement_connector_revisions WHERE id=revision_key FOR UPDATE;
  PERFORM public.procurement_connector_tests_expire();
  IF (SELECT count(*) FROM public.procurement_connector_tests WHERE revision_id=revision_key AND kind IN ('QUOTE','CATALOG_SYNC')
      AND created_at>clock_timestamp()-interval '1 hour')>=60 THEN
    RAISE EXCEPTION 'CONNECTOR_TEST_RATE_LIMITED' USING ERRCODE='55000';
  END IF;
END $$;

-- Admin: queue a quote for a profiled account. It is read with the account's own active binding (READ approval
-- required); the worker values a native quote in VND and records it as an ordinary procurement quote.
CREATE FUNCTION public.procurement_connector_quote_request(actor uuid, account_key uuid, offer_key uuid, qty integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a public.procurement_accounts; o public.procurement_offers; s public.procurement_suppliers;
  b public.procurement_account_bindings; created public.procurement_connector_tests;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO a FROM public.procurement_accounts WHERE id=account_key;
  SELECT * INTO o FROM public.procurement_offers WHERE id=offer_key;
  IF a.id IS NULL OR o.id IS NULL OR a.supplier_id<>o.supplier_id THEN RAISE EXCEPTION 'Quote unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO STRICT s FROM public.procurement_suppliers WHERE id=a.supplier_id;
  IF s.purchase_mode='MANUAL' THEN RAISE EXCEPTION 'MANUAL_SUPPLIER' USING ERRCODE='23514'; END IF;
  IF qty IS NULL OR NOT public.procurement_offer_quantity_allowed(o.id,qty) THEN
    RAISE EXCEPTION 'QUANTITY_OUT_OF_RANGE' USING ERRCODE='23514';
  END IF;
  IF (SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton) THEN
    RAISE EXCEPTION 'EMERGENCY_CONNECTION_STOP' USING ERRCODE='55000';
  END IF;
  SELECT * INTO b FROM public.procurement_account_bindings WHERE account_id=a.id AND revoked_at IS NULL;
  IF b.id IS NULL THEN
    RAISE EXCEPTION '%',CASE WHEN EXISTS (SELECT 1 FROM public.procurement_account_bindings x WHERE x.account_id=a.id)
      THEN 'CONNECTOR_BINDING_REVOKED' ELSE 'CONNECTOR_NOT_APPROVED' END USING ERRCODE='55000';
  END IF;
  IF NOT public.procurement_connector_approved(b.revision_id,b.environment,'READ') THEN
    RAISE EXCEPTION 'CONNECTOR_NOT_APPROVED' USING ERRCODE='55000';
  END IF;
  PERFORM public.procurement_connector_request_limit(b.revision_id);
  INSERT INTO public.procurement_connector_tests(revision_id,environment,account_id,binding_id,secret_ref,kind,offer_id,quantity,requested_by)
  VALUES(b.revision_id,b.environment,a.id,b.id,b.secret_ref,'QUOTE',o.id,qty,actor) RETURNING * INTO created;
  RETURN jsonb_build_object('requestId',created.id,'kind','QUOTE','state',created.state);
END $$;

-- Admin: queue a catalog sync of a profiled supplier through its READ-capable binding.
CREATE FUNCTION public.procurement_catalog_sync_request(actor uuid, supplier_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s public.procurement_suppliers; read jsonb; created public.procurement_connector_tests;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO s FROM public.procurement_suppliers WHERE id=supplier_key;
  IF s.id IS NULL THEN RAISE EXCEPTION 'Supplier unavailable' USING ERRCODE='P0002'; END IF;
  IF s.purchase_mode<>'API' THEN RAISE EXCEPTION 'Manual suppliers are not synchronized' USING ERRCODE='23514'; END IF;
  IF (SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton) THEN
    RAISE EXCEPTION 'EMERGENCY_CONNECTION_STOP' USING ERRCODE='55000';
  END IF;
  read := public.procurement_supplier_read_pin(s.id);
  IF NOT (read->>'pinned')::boolean OR jsonb_typeof(read->'pin') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'CONNECTOR_NOT_APPROVED' USING ERRCODE='55000';
  END IF;
  PERFORM public.procurement_connector_request_limit((read#>>'{pin,revisionId}')::uuid);
  INSERT INTO public.procurement_connector_tests(revision_id,environment,account_id,binding_id,secret_ref,kind,requested_by)
  VALUES((read#>>'{pin,revisionId}')::uuid,read#>>'{pin,environment}',(read#>>'{pin,accountId}')::uuid,
    (read#>>'{pin,bindingId}')::uuid,read#>>'{pin,secretRef}',
    'CATALOG_SYNC',actor) RETURNING * INTO created;
  RETURN jsonb_build_object('requestId',created.id,'kind','CATALOG_SYNC','state',created.state);
END $$;

-- Worker: the gate every supplier attempt of a QUOTE or CATALOG_SYNC request passes (beforeAttempt). NULL when the
-- attempt may go out; otherwise the reason: lease lost, emergency stop, or the binding it was queued with is no
-- longer active and READ-approved.
CREATE FUNCTION public.procurement_connector_request_gate(test_key uuid, worker text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.procurement_connector_tests; b public.procurement_account_bindings;
BEGIN
  SELECT * INTO t FROM public.procurement_connector_tests WHERE id=test_key;
  IF t.id IS NULL OR t.state<>'RUNNING' OR t.lease_owner IS DISTINCT FROM worker OR t.lease_until<=clock_timestamp() THEN
    RETURN 'LEASE_LOST';
  END IF;
  IF (SELECT emergency_connection_stop FROM public.procurement_controls WHERE singleton FOR SHARE) THEN
    RETURN 'EMERGENCY_CONNECTION_STOP';
  END IF;
  IF t.binding_id IS NOT NULL THEN
    SELECT * INTO b FROM public.procurement_account_bindings WHERE id=t.binding_id FOR SHARE;
    IF b.id IS NULL OR b.revoked_at IS NOT NULL OR b.account_id IS DISTINCT FROM t.account_id
      OR b.environment IS DISTINCT FROM t.environment OR b.secret_ref IS DISTINCT FROM t.secret_ref
      OR (t.kind IN ('QUOTE','CATALOG_SYNC') AND b.revision_id IS DISTINCT FROM t.revision_id)
      OR NOT public.procurement_connector_approved(b.revision_id,b.environment,'READ') THEN
      RETURN 'CONNECTOR_BINDING_REVOKED';
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- Fixed code and short Vietnamese text for a refused QUOTE or CATALOG_SYNC result.
CREATE FUNCTION public.procurement_connector_request_error(code text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_array(jsonb_build_object('code',code,'message',CASE code
    WHEN 'QUANTITY_OUT_OF_RANGE' THEN 'Số lượng ngoài khoảng nhà cung cấp cho phép'
    WHEN 'MANUAL_SUPPLIER' THEN 'Nhà cung cấp chỉ mua thủ công'
    WHEN 'CURRENCY_MISMATCH' THEN 'Tiền tệ báo giá không khớp gói nguồn'
    WHEN 'CATALOG_SNAPSHOT_STALE' THEN 'Đã có lần đồng bộ mới hơn'
    WHEN 'CATALOG_DUPLICATE_CODE' THEN 'Danh mục có mã trùng'
    WHEN 'EMERGENCY_CONNECTION_STOP' THEN 'Đang dừng khẩn mọi kết nối'
    WHEN 'CONNECTOR_BINDING_REVOKED' THEN 'Kết nối của tài khoản đã bị thu hồi'
    WHEN 'CREDIT_INSUFFICIENT' THEN 'Không đủ coin đã nạp để định giá'
    ELSE 'Không thực hiện được yêu cầu với nhà cung cấp' END));
$$;

-- Worker: the outcome of a QUOTE or CATALOG_SYNC request. A quote is recorded as the requesting Admin's
-- procurement quote (VND, with the native evidence kept in the result); a sync replaces the supplier catalog with
-- the snapshot started at the claim. Refusals are stored as fixed codes; the request then shows FAILED.
CREATE FUNCTION public.procurement_connector_request_finish(test_key uuid, worker text, ok boolean, payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.procurement_connector_tests; q jsonb; res jsonb; passed boolean := false; quote_key uuid; synced jsonb;
  supplier_key uuid; code text;
BEGIN
  IF ok IS NULL OR (payload IS NOT NULL AND jsonb_typeof(payload)<>'object') THEN
    RAISE EXCEPTION 'CONNECTOR_TEST_INVALID' USING ERRCODE='22023';
  END IF;
  PERFORM public.procurement_connector_tests_expire();
  SELECT * INTO t FROM public.procurement_connector_tests WHERE id=test_key FOR UPDATE;
  IF t.id IS NULL OR t.state<>'RUNNING' OR t.lease_owner IS DISTINCT FROM worker OR t.lease_until<=clock_timestamp() OR t.kind NOT IN ('QUOTE','CATALOG_SYNC') THEN
    RETURN false;
  END IF;
  IF NOT ok THEN
    code := coalesce(payload#>>'{errors,0,code}','REQUEST_FAILED');
    IF code !~ '^[A-Z][A-Z0-9_]{1,79}$' THEN code := 'REQUEST_FAILED'; END IF;
    res := jsonb_build_object('errors',jsonb_build_array(jsonb_build_object('code',code,
      'message',coalesce(left(payload#>>'{errors,0,message}',200),public.procurement_connector_request_error(code)#>>'{0,message}'))));
  ELSIF t.kind='QUOTE' THEN
    q := payload->'quote';
    BEGIN
      IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR coalesce(q->>'totalMinor','') !~ '^[0-9]{1,18}$'
        OR coalesce(q->>'unitMinor','') !~ '^[0-9]{1,18}$' OR coalesce(q->>'feeMinor','') !~ '^[0-9]{1,18}$'
        OR coalesce(q->>'discountMinor','') !~ '^[0-9]{1,18}$'
        OR (q->>'unitMinor')::numeric*t.quantity+(q->>'feeMinor')::numeric-(q->>'discountMinor')::numeric<>(q->>'totalMinor')::numeric THEN
        RAISE EXCEPTION 'QUOTE_ARITHMETIC_MISMATCH' USING ERRCODE='22023';
      END IF;
      quote_key := public.procurement_record_quote(t.requested_by,t.offer_id,t.account_id,t.quantity,(q->>'unitMinor')::bigint,
        (q->>'feeMinor')::bigint,(q->>'discountMinor')::bigint,(q->>'totalMinor')::bigint,q->>'currency',q->>'ref',
        (q->>'observedAt')::timestamptz,(q->>'expiresAt')::timestamptz);
      res := jsonb_build_object('quote',jsonb_build_object('id',quote_key,'offerId',t.offer_id,'accountId',t.account_id,
        'quantity',t.quantity,'unitMinor',q->>'unitMinor','feeMinor',q->>'feeMinor','discountMinor',q->>'discountMinor',
        'totalMinor',q->>'totalMinor','currency',q->>'currency','supplierQuoteRef',q->>'ref','observedAt',q->'observedAt',
        'expiresAt',q->'expiresAt','validitySeconds',q->'validitySeconds','native',q->'native'));
      passed := true;
    EXCEPTION WHEN others THEN
      code := CASE WHEN SQLERRM IN ('QUANTITY_OUT_OF_RANGE','MANUAL_SUPPLIER','QUOTE_ARITHMETIC_MISMATCH') THEN SQLERRM
        WHEN SQLERRM='Quote outside supplier scope' THEN 'CURRENCY_MISMATCH' ELSE 'REQUEST_FAILED' END;
      res := jsonb_build_object('errors',public.procurement_connector_request_error(code));
    END;
  ELSE
    SELECT p.supplier_id INTO STRICT supplier_key FROM public.procurement_connector_revisions r
      JOIN public.procurement_connector_profiles p ON p.id=r.profile_id WHERE r.id=t.revision_id;
    BEGIN
      PERFORM 1 FROM public.procurement_controls WHERE singleton FOR SHARE;
      PERFORM 1 FROM public.procurement_suppliers WHERE id=supplier_key FOR NO KEY UPDATE;
      code := public.procurement_connector_request_gate(t.id,worker);
      IF code IS NOT NULL THEN RAISE EXCEPTION '%',code USING ERRCODE='55000'; END IF;
      IF public.procurement_supplier_read_pin(supplier_key)#>>'{pin,bindingId}' IS DISTINCT FROM t.binding_id::text THEN
        RAISE EXCEPTION 'CONNECTOR_BINDING_REVOKED' USING ERRCODE='55000';
      END IF;
      synced := public.procurement_sync_catalog(t.requested_by,supplier_key,coalesce(payload->'items','[]'),t.started_at);
      res := jsonb_build_object('sync',synced);
      passed := true;
    EXCEPTION WHEN others THEN
      code := CASE SQLERRM WHEN 'Stale catalog snapshot' THEN 'CATALOG_SNAPSHOT_STALE'
        WHEN 'Duplicate catalog code' THEN 'CATALOG_DUPLICATE_CODE'
        WHEN 'Emergency connection stop' THEN 'EMERGENCY_CONNECTION_STOP'
        WHEN 'EMERGENCY_CONNECTION_STOP' THEN 'EMERGENCY_CONNECTION_STOP'
        WHEN 'CONNECTOR_BINDING_REVOKED' THEN 'CONNECTOR_BINDING_REVOKED'
        ELSE 'REQUEST_FAILED' END;
      res := jsonb_build_object('errors',public.procurement_connector_request_error(code));
    END;
  END IF;
  UPDATE public.procurement_connector_tests SET state=CASE WHEN passed THEN 'PASSED' ELSE 'FAILED' END,result=res,
    finished_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL WHERE id=t.id;
  RETURN true;
END $$;

-- Explicit Admin credit actions on one coin job, idempotent by request id:
--   CREDIT_SETTLE / CREDIT_RELEASE: a closed job (goods received or supplier dispute) whose coin is still held;
--   CREDIT_REFUND: re-credit refunded native units after a settlement, at the settled rate of the job's slices.
CREATE TABLE public.procurement_credit_requests (
  request_id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES public.procurement_jobs,
  action text NOT NULL CHECK (action IN ('CREDIT_SETTLE','CREDIT_RELEASE','CREDIT_REFUND')),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  note text NOT NULL CHECK (length(note) BETWEEN 3 AND 300 AND note !~ '[[:cntrl:]]'),
  result jsonb NOT NULL,
  actor uuid NOT NULL REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX procurement_credit_request_job ON public.procurement_credit_requests(job_id,created_at);
CREATE TRIGGER procurement_credit_request_immutable BEFORE UPDATE OR DELETE ON public.procurement_credit_requests
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.procurement_credit_resolve(actor uuid, job_key uuid, request_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs; n public.procurement_native_wallets; prior public.procurement_credit_requests;
  act text := fields->>'action'; memo text := btrim(fields->>'note'); native bigint; dig text; st jsonb; r jsonb;
  refundable bigint; left_native bigint; s record; take bigint; v bigint; total_vnd bigint := 0; slices jsonb := '[]';
  result jsonb;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF request_key IS NULL OR jsonb_typeof(fields) IS DISTINCT FROM 'object' OR act IS NULL
    OR act NOT IN ('CREDIT_SETTLE','CREDIT_RELEASE','CREDIT_REFUND')
    OR memo IS NULL OR length(memo) NOT BETWEEN 3 AND 300 OR memo ~ '[[:cntrl:]]'
    OR (fields->>'nativeMinor' IS NOT NULL AND fields->>'nativeMinor' !~ '^[1-9][0-9]{0,17}$') THEN
    RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(memo) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  native := (fields->>'nativeMinor')::bigint;
  IF (act='CREDIT_RELEASE')<>(native IS NULL) THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM public.commerce_lock();
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  IF j.id IS NULL THEN RAISE EXCEPTION 'Procurement job not found' USING ERRCODE='P0002'; END IF;
  n := public.procurement_credit_job_wallet(j.id);
  dig := encode(sha256(convert_to(jsonb_build_object('job',j.id,'action',act,'native',native,'note',memo)::text,'UTF8')),'hex');
  SELECT * INTO prior FROM public.procurement_credit_requests WHERE request_id=request_key;
  IF prior.request_id IS NOT NULL THEN
    IF prior.digest<>dig THEN RAISE EXCEPTION 'CREDIT_REQUEST_CONFLICT' USING ERRCODE='55000'; END IF;
    RETURN prior.result||jsonb_build_object('replayed',true);
  END IF;
  IF EXISTS (SELECT 1 FROM public.procurement_credit_entries WHERE request_id=request_key) THEN
    RAISE EXCEPTION 'CREDIT_REQUEST_CONFLICT' USING ERRCODE='55000';
  END IF;
  st := public.procurement_credit_job_state(j.id);
  IF act IN ('CREDIT_SETTLE','CREDIT_RELEASE') THEN
    IF j.state<>'CLOSED' OR j.resolution_outcome NOT IN ('GOODS_RECEIVED','SUPPLIER_DISPUTE') OR st->>'state' IS DISTINCT FROM 'RESERVED' THEN
      RAISE EXCEPTION 'CREDIT_NOT_HELD' USING ERRCODE='55000';
    END IF;
    IF act='CREDIT_SETTLE' THEN
      r := public.procurement_credit_settle(j.id,native);
      IF NOT (r->>'ok')::boolean THEN RAISE EXCEPTION 'CREDIT_OVERRUN' USING ERRCODE='55000'; END IF;
    ELSE
      r := public.procurement_credit_release(j.id);
    END IF;
  ELSE
    refundable := coalesce((st->>'settledNativeMinor')::bigint,0)-coalesce((st->>'refundedNativeMinor')::bigint,0);
    IF native>refundable THEN RAISE EXCEPTION 'CREDIT_REFUND_EXCEEDS' USING ERRCODE='55000'; END IF;
    left_native := native;
    -- The most recently credited slices are returned first, each at its own settled VND rate (rounded down).
    FOR s IN SELECT e.lot_id,
        (-sum(e.native_minor) FILTER (WHERE e.kind='SETTLE')-coalesce(sum(e.native_minor) FILTER (WHERE e.kind='REFUND'),0))::bigint AS nat,
        (-sum(e.vnd_minor) FILTER (WHERE e.kind='SETTLE')-coalesce(sum(e.vnd_minor) FILTER (WHERE e.kind='REFUND'),0))::bigint AS vnd
      FROM public.procurement_credit_entries e JOIN public.procurement_credit_lots l ON l.id=e.lot_id
      WHERE e.job_id=j.id AND e.kind IN ('SETTLE','REFUND') GROUP BY e.lot_id,l.credited_at
      HAVING -sum(e.native_minor) FILTER (WHERE e.kind='SETTLE')-coalesce(sum(e.native_minor) FILTER (WHERE e.kind='REFUND'),0)>0
      ORDER BY l.credited_at DESC,e.lot_id DESC LOOP
      EXIT WHEN left_native=0;
      take := least(left_native,s.nat);
      v := CASE WHEN take=s.nat THEN s.vnd ELSE floor(s.vnd::numeric*take/s.nat)::bigint END;
      INSERT INTO public.procurement_credit_entries(lot_id,kind,job_id,native_minor,vnd_minor,reason,actor,request_id)
      VALUES(s.lot_id,'REFUND',j.id,take,v,memo,actor,request_key);
      slices := slices||jsonb_build_object('lotId',s.lot_id,'nativeMinor',take::text,'vndMinor',v::text);
      total_vnd := total_vnd+v;
      left_native := left_native-take;
    END LOOP;
    IF left_native<>0 THEN RAISE EXCEPTION 'CREDIT_REFUND_EXCEEDS' USING ERRCODE='55000'; END IF;
    r := jsonb_build_object('ok',true,'nativeMinor',native::text,'vndMinor',total_vnd::text,'allocations',slices);
  END IF;
  result := jsonb_build_object('requestId',request_key,'jobId',j.id,'action',act,'credit',r,
    'state',public.procurement_credit_job_state(j.id));
  INSERT INTO public.procurement_credit_requests(request_id,job_id,action,digest,note,result,actor)
  VALUES(request_key,j.id,act,dig,memo,result,actor);
  RETURN result||jsonb_build_object('replayed',false);
END $$;

-- Coin view of a job for the resolution screen: what is held ("coin đang giữ"), settled and refunded, and which
-- explicit credit actions apply. NULL for a VND job.
CREATE FUNCTION public.procurement_resolution_credit(actor uuid, job_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.procurement_jobs; n public.procurement_native_wallets; st jsonb; held boolean; refundable bigint;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key;
  IF j.id IS NULL THEN RAISE EXCEPTION 'Procurement job not found' USING ERRCODE='P0002'; END IF;
  SELECT * INTO n FROM public.procurement_native_wallets WHERE wallet_id=j.wallet_id;
  IF n.wallet_id IS NULL THEN RETURN NULL; END IF;
  st := public.procurement_credit_job_state(j.id);
  held := st->>'state'='RESERVED';
  refundable := coalesce((st->>'settledNativeMinor')::bigint,0)-coalesce((st->>'refundedNativeMinor')::bigint,0);
  RETURN jsonb_build_object('nativeCurrency',n.native_currency,'nativeScale',n.native_scale,'state',st->>'state',
    'held',held,'label',CASE WHEN held THEN 'coin đang giữ' END,
    'openNativeMinor',coalesce(st->>'openNativeMinor','0'),'openVndMinor',coalesce(st->>'openVndMinor','0'),
    'settledNativeMinor',coalesce(st->>'settledNativeMinor','0'),'settledVndMinor',coalesce(st->>'settledVndMinor','0'),
    'refundedNativeMinor',coalesce(st->>'refundedNativeMinor','0'),'refundedVndMinor',coalesce(st->>'refundedVndMinor','0'),
    'eligibleActions',(SELECT coalesce(jsonb_agg(a),'[]') FROM unnest(ARRAY[
        CASE WHEN held AND j.state='CLOSED' AND j.resolution_outcome IN ('GOODS_RECEIVED','SUPPLIER_DISPUTE') THEN 'CREDIT_SETTLE' END,
        CASE WHEN held AND j.state='CLOSED' AND j.resolution_outcome IN ('GOODS_RECEIVED','SUPPLIER_DISPUTE') THEN 'CREDIT_RELEASE' END,
        CASE WHEN refundable>0 THEN 'CREDIT_REFUND' END]) a WHERE a IS NOT NULL),
    'requests',coalesce((SELECT jsonb_agg(jsonb_build_object('requestId',r.request_id,'action',r.action,'note',r.note,
        'credit',r.result->'credit','actorId',r.actor,'createdAt',r.created_at) ORDER BY r.created_at)
      FROM public.procurement_credit_requests r WHERE r.job_id=j.id),'[]'));
END $$;

-- Coin side of an Admin settling resolution. Returns the VND charge the hold settles at.
--   reservation open + native charge known -> settle FIFO, the exact VND cost is the charge;
--   reservation open + GOODS_RECEIVED without native charge -> CHARGE_REQUIRED;
--   reservation open + dispute without native charge -> the reservation stays open (alerted, shown as
--     "coin đang giữ"); the Admin VND charge settles the hold; CREDIT_SETTLE / CREDIT_RELEASE decide the coin later;
--   already settled by the worker -> must match; never reserved -> no native charge allowed.
CREATE FUNCTION public.procurement_resolution_coin(j public.procurement_jobs, act text, native_charge bigint, charge bigint)
RETURNS bigint LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE st jsonb; r jsonb;
BEGIN
  PERFORM public.procurement_credit_job_wallet(j.id);
  st := public.procurement_credit_job_state(j.id);
  IF st IS NULL OR (st->>'state'='RELEASED' AND (st->>'settledNativeMinor')::bigint=0) THEN
    IF coalesce(native_charge,0)<>0 THEN RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000'; END IF;
    RETURN charge;
  END IF;
  IF st->>'state'<>'RESERVED' THEN
    IF (native_charge IS NOT NULL AND native_charge<>(st->>'settledNativeMinor')::bigint)
      OR (charge IS NOT NULL AND charge<>(st->>'settledVndMinor')::bigint) THEN
      RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000';
    END IF;
    RETURN (st->>'settledVndMinor')::bigint;
  END IF;
  IF native_charge IS NULL THEN
    IF act='GOODS_RECEIVED' THEN RAISE EXCEPTION 'CHARGE_REQUIRED' USING ERRCODE='22023'; END IF;
    RETURN charge;
  END IF;
  r := public.procurement_credit_settle(j.id,native_charge);
  IF NOT (r->>'ok')::boolean THEN RAISE EXCEPTION 'CREDIT_OVERRUN' USING ERRCODE='55000'; END IF;
  IF charge IS NOT NULL AND charge<>(r->>'vndMinor')::bigint THEN RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000'; END IF;
  RETURN (r->>'vndMinor')::bigint;
END $$;

-- Admin resolution, replaced from 051 with the same signature. W6 follow-up: fields may carry nativeChargeMinor for a
-- coin job; the coin reservation is settled, released (NOT_CHARGED, by trigger) or kept open and shown.
CREATE OR REPLACE FUNCTION public.procurement_resolve(actor uuid, job_key uuid, request_key uuid, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  j public.procurement_jobs;
  prior public.procurement_resolutions;
  act text := fields->>'action';
  note_text text := btrim(fields->>'note');
  ev_kind text := fields#>>'{evidence,kind}';
  ev_ref text := btrim(fields#>>'{evidence,ref}');
  before_amt bigint;
  after_amt bigint;
  charge bigint;
  sum_digest text;
  block text;
  linked integer;
  received integer;
  result jsonb;
  resolution_key uuid := gen_random_uuid();
  prev_state text;
  prev_reason text;
  native_charge bigint;
  coin boolean;
  coin_state jsonb;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF request_key IS NULL OR act IS NULL OR act NOT IN ('RELOOKUP','GOODS_RECEIVED','CHARGED_NO_GOODS','NOT_CHARGED')
    OR note_text IS NULL OR length(note_text) NOT BETWEEN 3 AND 1000
    OR ev_kind IS NULL OR ev_kind NOT IN ('SUPPLIER_ORDER','TRANSACTION','BALANCE','OTHER')
    OR ev_ref IS NULL OR length(ev_ref) NOT BETWEEN 1 AND 300 OR ev_ref ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023';
  END IF;
  IF public.procurement_text_sensitive(note_text||' '||ev_ref) THEN RAISE EXCEPTION 'SENSITIVE_TEXT' USING ERRCODE='22023'; END IF;
  BEGIN
    before_amt := (fields#>>'{evidence,beforeMinor}')::bigint;
    after_amt := (fields#>>'{evidence,afterMinor}')::bigint;
    charge := (fields->>'chargeMinor')::bigint;
    native_charge := (fields->>'nativeChargeMinor')::bigint;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023';
  END;
  IF charge<0 OR native_charge<0 THEN RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023'; END IF;
  PERFORM public.commerce_lock();
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procurement job not found' USING ERRCODE='P0002'; END IF;
  coin := EXISTS (SELECT 1 FROM public.procurement_native_wallets n WHERE n.wallet_id=j.wallet_id);
  -- W6 follow-up: a native charge only exists for a coin job; it is part of the request digest when given.
  IF native_charge IS NOT NULL AND NOT coin THEN RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023'; END IF;
  -- The digest binds the request to the goods linked to the job (immutable once settled).
  sum_digest := encode(sha256(convert_to((jsonb_build_object('actor',actor,'job',job_key,'action',act,'note',note_text,
    'kind',ev_kind,'ref',ev_ref,'before',before_amt,'after',after_amt,'charge',charge,
    'confirm',coalesce((fields->>'confirmNoCharge')::boolean,false),
    'goods',CASE WHEN act='GOODS_RECEIVED' THEN (SELECT jsonb_agg(l.source_id ORDER BY l.ordinal)
      FROM public.procurement_job_sources l WHERE l.job_id=job_key) END)
    ||CASE WHEN native_charge IS NOT NULL THEN jsonb_build_object('native',native_charge) ELSE '{}'::jsonb END)::text,'UTF8')),'hex');
  -- Replay first: an identical retry returns the recorded result even though the job has moved on.
  SELECT * INTO prior FROM public.procurement_resolutions WHERE request_id=request_key;
  IF FOUND THEN
    IF prior.job_id<>job_key OR prior.digest<>sum_digest THEN RAISE EXCEPTION 'RESOLUTION_REPLAY_MISMATCH' USING ERRCODE='55000'; END IF;
    RETURN prior.result||jsonb_build_object('replayed',true);
  END IF;
  prev_state := j.state;
  prev_reason := j.last_reason;
  -- A worker whose lease expired is fenced out by the action below.
  block := public.procurement_resolution_block(j);
  IF block IS NOT NULL THEN RAISE EXCEPTION '%',block USING ERRCODE='55000'; END IF;

  -- W6 follow-up: a coin job settles or keeps its coin reservation consistently with the recorded charge.
  IF coin AND act IN ('GOODS_RECEIVED','CHARGED_NO_GOODS') THEN
    charge := public.procurement_resolution_coin(j,act,native_charge,charge);
  ELSIF coin AND act='NOT_CHARGED' THEN
    coin_state := public.procurement_credit_job_state(j.id);
    IF coalesce(native_charge,0)<>0 OR coalesce((coin_state->>'settledNativeMinor')::bigint,0)>0 THEN
      RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000';
    END IF;
  ELSIF native_charge IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023';
  END IF;

  SELECT count(*) INTO linked FROM public.procurement_job_sources WHERE job_id=j.id;
  SELECT count(*) INTO received FROM public.procurement_job_items WHERE job_id=j.id AND source_id IS NOT NULL;

  IF act='RELOOKUP' THEN
    IF charge IS NOT NULL OR before_amt IS NOT NULL OR after_amt IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023';
    END IF;
    -- Goods the Admin already imported for this job must be settled, not raced by automatic delivery import.
    IF linked>0 THEN RAISE EXCEPTION 'GOODS_ALREADY_LINKED' USING ERRCODE='55000'; END IF;
    UPDATE public.procurement_jobs SET state='UNKNOWN',review_required=true,last_reason='RELOOKUP_REQUESTED',
      next_attempt_at=clock_timestamp(),relookup_until=clock_timestamp()+interval '15 minutes',relookup_left=3,
      lease_owner=NULL,lease_expires_at=NULL,fencing=fencing+1,relookup_fence=fencing+1,updated_at=clock_timestamp()
      WHERE id=j.id RETURNING * INTO j;
    -- No Buyer deadline extension: a Buyer still waiting gets the standard notice; found goods go to stock.
    WITH failed AS (UPDATE public.procurement_intents SET state='FAILED',reason='RECONCILE_REVIEW',updated_at=clock_timestamp()
      WHERE id=j.intent_id AND state='OPEN' RETURNING *)
    INSERT INTO public.procurement_outbox(intent_id,kind,bot_id,buyer_id)
      SELECT id,'PREPARATION_FAILED',bot_id,buyer_id FROM failed WHERE kind='BUYER_DEMAND' ON CONFLICT DO NOTHING;
  ELSIF act='GOODS_RECEIVED' THEN
    IF charge IS NULL THEN RAISE EXCEPTION 'CHARGE_REQUIRED' USING ERRCODE='22023'; END IF;
    IF linked+received=0 THEN RAISE EXCEPTION 'GOODS_NOT_LINKED' USING ERRCODE='55000'; END IF;
    IF charge=0 AND ev_kind='OTHER' THEN RAISE EXCEPTION 'CHARGE_REQUIRED' USING ERRCODE='22023'; END IF;
    -- Every linked Source must still be usable at settlement.
    IF EXISTS (SELECT 1 FROM public.procurement_job_sources l JOIN public.sources src ON src.id=l.source_id
      WHERE l.job_id=j.id AND src.status<>'ACTIVE') THEN RAISE EXCEPTION 'SOURCE_VALIDATION_FAILED' USING ERRCODE='55000'; END IF;
    IF j.charged_minor IS NOT NULL AND j.charged_minor<>charge THEN RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000'; END IF;
    -- Received items are linked to the job; they stay QUARANTINED here and sell through normal inventory.
    INSERT INTO public.procurement_job_items(job_id,ordinal,state,supplier_item_id,source_id,reason)
    SELECT j.id,l.ordinal,'QUARANTINED','admin:'||resolution_key||':'||l.ordinal,l.source_id,'ADMIN_RECEIVED'
    FROM public.procurement_job_sources l WHERE l.job_id=j.id
    ON CONFLICT (job_id,ordinal) DO UPDATE SET state='QUARANTINED',supplier_item_id=EXCLUDED.supplier_item_id,
      source_id=EXCLUDED.source_id,reason='ADMIN_RECEIVED',updated_at=clock_timestamp()
      WHERE public.procurement_job_items.state IN ('PENDING','MISSING','FAILED') AND public.procurement_job_items.source_id IS NULL;
    PERFORM public.procurement_resolution_close(j,'GOODS_RECEIVED',charge,false);
  ELSIF act='CHARGED_NO_GOODS' THEN
    IF charge IS NULL OR charge<=0 THEN RAISE EXCEPTION 'CHARGE_REQUIRED' USING ERRCODE='22023'; END IF;
    IF ev_kind='OTHER' THEN RAISE EXCEPTION 'BALANCE_EVIDENCE_REQUIRED' USING ERRCODE='22023'; END IF;
    IF linked+received>0 OR EXISTS (SELECT 1 FROM public.procurement_deliveries WHERE job_id=j.id)
      OR (j.charged_minor IS NOT NULL AND j.charged_minor<>charge) THEN
      RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000';
    END IF;
    PERFORM public.procurement_resolution_close(j,'SUPPLIER_DISPUTE',charge,false);
  ELSE
    IF coalesce((fields->>'confirmNoCharge')::boolean,false) IS NOT TRUE OR ev_kind<>'BALANCE'
      OR before_amt IS NULL OR after_amt IS NULL OR before_amt<>after_amt THEN
      RAISE EXCEPTION 'BALANCE_EVIDENCE_REQUIRED' USING ERRCODE='22023';
    END IF;
    IF charge IS NOT NULL AND charge<>0 THEN RAISE EXCEPTION 'Invalid resolution' USING ERRCODE='22023'; END IF;
    IF coalesce(j.charged_minor,0)>0 OR linked+received>0 OR EXISTS (SELECT 1 FROM public.procurement_deliveries WHERE job_id=j.id)
      OR EXISTS (SELECT 1 FROM public.procurement_observations o WHERE o.job_id=j.id AND o.kind IN ('CREATE','LOOKUP')
        AND coalesce(o.payload->>'chargedMinor','') ~ '^[1-9][0-9]*$')
      OR EXISTS (SELECT 1 FROM public.procurement_balances b WHERE b.wallet_id=j.wallet_id
        AND b.observed_at>j.dispatch_prepared_at AND j.reference=ANY(b.reflected_references)) THEN
      RAISE EXCEPTION 'CHARGE_EVIDENCE_CONFLICT' USING ERRCODE='55000';
    END IF;
    PERFORM public.procurement_resolution_close(j,'NOT_CHARGED',NULL,true);
  END IF;

  SELECT * INTO STRICT j FROM public.procurement_jobs WHERE id=job_key;
  IF coin THEN
    coin_state := public.procurement_credit_job_state(j.id);
    -- A dispute without a known native charge keeps the coin reservation open, visibly and with an alert.
    IF j.state='CLOSED' AND coin_state->>'state'='RESERVED' THEN
      PERFORM public.procurement_alert_enqueue('JOB','CREDIT_HELD','credit-held:'||j.id,j.id,
        public.procurement_alert_job_payload(j.id)||jsonb_build_object('openNativeMinor',coin_state->>'openNativeMinor'));
    END IF;
  END IF;
  result := jsonb_build_object('id',resolution_key,'jobId',j.id,'action',act,'state',j.state,'outcome',j.resolution_outcome,
    'hold',(SELECT jsonb_build_object('state',h.state,'actualMinor',h.actual_minor::text) FROM public.procurement_holds h WHERE h.job_id=j.id),
    'relookupUntil',j.relookup_until,
    'coin',CASE WHEN coin THEN public.procurement_credit_job_state(j.id) END);
  INSERT INTO public.procurement_resolutions(id,job_id,request_id,digest,action,note,evidence_kind,evidence_ref,before_minor,
    after_minor,charge_minor,previous_state,previous_reason,result,actor_id)
  VALUES (resolution_key,j.id,request_key,sum_digest,act,note_text,ev_kind,ev_ref,before_amt,after_amt,charge,
    prev_state,prev_reason,result,actor);
  RETURN result||jsonb_build_object('replayed',false);
END $$;

-- Privileges. Tables have no direct grants; every entry point is a definer function.
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.procurement_native_wallets, public.procurement_connector_profiles, public.procurement_connector_revisions,
  public.procurement_connector_reviews, public.procurement_account_bindings, public.procurement_credit_lots,
  public.procurement_credit_entries FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.procurement_connector_reviews_id_seq, public.procurement_credit_entries_id_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_connector_secret_free(jsonb), public.procurement_connector_capabilities_valid(jsonb),
  public.procurement_connector_hosts_valid(text[]), public.procurement_connector_approved(uuid,text,text),
  public.procurement_guard_binding(), public.procurement_job_pin_connector(), public.procurement_job_connector(uuid),
  public.procurement_connector_revision_json(public.procurement_connector_revisions,boolean),
  public.procurement_connector_insert_revision(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[]),
  public.procurement_connector_profile_create(uuid,uuid,jsonb,text,integer,text,jsonb,text[]),
  public.procurement_connector_revision_add(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[]),
  public.procurement_connector_review_insert(uuid,public.procurement_connector_revisions,text,text,text,jsonb,boolean,text),
  public.procurement_connector_review_record(uuid,uuid,text,text,text,jsonb,boolean,text),
  public.procurement_connector_read_test_record(uuid,text,boolean,jsonb),
  public.procurement_connector_binding_json(public.procurement_account_bindings),
  public.procurement_connector_binding_activate(uuid,uuid,uuid,text,text),
  public.procurement_connector_binding_revoke(uuid,uuid,text),
  public.procurement_connector_list(uuid), public.procurement_connector_detail(uuid,uuid),
  public.procurement_native_wallet_declare(uuid,uuid,text,integer),
  public.procurement_credit_entry_guard(), public.procurement_credit_lock(uuid), public.procurement_credit_lot_balances(uuid),
  public.procurement_credit_allocate(uuid,bigint), public.procurement_credit_job_wallet(uuid), public.procurement_credit_job_state(uuid),
  public.procurement_credit_reserve(uuid,bigint), public.procurement_credit_settle(uuid,bigint), public.procurement_credit_release(uuid),
  public.procurement_credit_topup(uuid,uuid,jsonb), public.procurement_credit_correction(uuid,uuid,uuid,bigint,bigint,text),
  public.procurement_credit_manual_debit(uuid,uuid,uuid,bigint), public.procurement_credit_summary(uuid,uuid) FROM PUBLIC;
-- Task 3.10 W6.
REVOKE ALL ON TABLE public.procurement_native_balances, public.procurement_connector_tests FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_binding_block(uuid), public.procurement_job_binding_block(public.procurement_jobs),
  public.procurement_record_native_balance(uuid,text,bigint,bigint,text,timestamptz), public.procurement_credit_low_set(uuid,bigint),
  public.procurement_credit_low_alert(uuid,uuid,jsonb), public.procurement_credit_value(uuid,bigint),
  public.procurement_credit_job_release(), public.procurement_credit_charge(uuid,text,bigint,bigint),
  public.procurement_profile_charge(public.procurement_jobs,text,bigint,bigint),
  public.procurement_job_review(uuid,text,bigint,text), public.procurement_credential_rejected(uuid,text,bigint), public.procurement_credit_short(uuid,text,bigint,bigint),
  public.procurement_supplier_read_pin(uuid), public.procurement_recheck_pin(text), public.procurement_catalog_pin(uuid,uuid),
  public.procurement_record_manual_coin_purchase(uuid,jsonb,uuid,bigint), public.procurement_connector_tests_expire(),
  public.procurement_connector_test_json(public.procurement_connector_tests),
  public.procurement_connector_test_request(uuid,uuid,text,text,uuid,text), public.procurement_connector_test_get(uuid,uuid),
  public.procurement_connector_test_claim(text,integer), public.procurement_connector_test_finish(uuid,text,boolean,jsonb,jsonb),
  public.procurement_credit_digest(date) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_connector_profile_create(uuid,uuid,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_revision_add(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_review_record(uuid,uuid,text,text,text,jsonb,boolean,text),
      public.procurement_connector_binding_activate(uuid,uuid,uuid,text,text),
      public.procurement_connector_binding_revoke(uuid,uuid,text),
      public.procurement_connector_list(uuid), public.procurement_connector_detail(uuid,uuid),
      public.procurement_native_wallet_declare(uuid,uuid,text,integer),
      public.procurement_credit_topup(uuid,uuid,jsonb), public.procurement_credit_correction(uuid,uuid,uuid,bigint,bigint,text),
      public.procurement_credit_summary(uuid,uuid),
      public.procurement_credit_low_set(uuid,bigint), public.procurement_catalog_pin(uuid,uuid),
      public.procurement_record_manual_coin_purchase(uuid,jsonb,uuid,bigint),
      public.procurement_connector_test_request(uuid,uuid,text,text,uuid,text), public.procurement_connector_test_get(uuid,uuid) TO source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='procurement_worker') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_job_connector(uuid), public.procurement_record_native_balance(uuid,text,bigint,bigint,text,timestamptz),
      public.procurement_credit_value(uuid,bigint),
      public.procurement_job_review(uuid,text,bigint,text), public.procurement_credential_rejected(uuid,text,bigint), public.procurement_credit_short(uuid,text,bigint,bigint),
      public.procurement_recheck_pin(text), public.procurement_connector_test_claim(text,integer),
      public.procurement_connector_test_finish(uuid,text,boolean,jsonb,jsonb) TO procurement_worker;
  END IF;
END $$;

-- Task 3.10 W6 follow-up.
REVOKE ALL ON TABLE public.procurement_credit_requests, public.procurement_manual_debits FROM PUBLIC;
REVOKE ALL ON FUNCTION public.procurement_quote_target(uuid,uuid), public.procurement_connector_request_limit(uuid),
  public.procurement_connector_quote_request(uuid,uuid,uuid,integer), public.procurement_catalog_sync_request(uuid,uuid),
  public.procurement_connector_request_error(text), public.procurement_connector_request_finish(uuid,text,boolean,jsonb),
  public.procurement_connector_request_gate(uuid,text), public.procurement_credit_resolve(uuid,uuid,uuid,jsonb), public.procurement_resolution_credit(uuid,uuid),
  public.procurement_resolution_coin(public.procurement_jobs,text,bigint,bigint),
  public.procurement_resolve(uuid,uuid,uuid,jsonb) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_quote_target(uuid,uuid),
      public.procurement_connector_quote_request(uuid,uuid,uuid,integer), public.procurement_catalog_sync_request(uuid,uuid),
      public.procurement_credit_resolve(uuid,uuid,uuid,jsonb), public.procurement_resolution_credit(uuid,uuid),
      public.procurement_resolve(uuid,uuid,uuid,jsonb) TO source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='procurement_worker') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_connector_request_finish(uuid,text,boolean,jsonb),
      public.procurement_connector_request_gate(uuid,text) TO procurement_worker;
  END IF;
END $$;

-- Task 3.10 W6c (W8 review): private helpers.
REVOKE ALL ON FUNCTION public.procurement_text_sensitive(text),
  public.procurement_connector_approval_block(public.procurement_connector_revisions,text,text),
  public.procurement_connector_eligibility(public.procurement_connector_revisions,text),
  public.procurement_denomination_matches(uuid,public.procurement_connector_revisions) FROM PUBLIC;
