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
-- Defence in depth: profile documents and evidence never carry credentials.
CREATE FUNCTION public.procurement_connector_secret_free(body jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT body::text !~ 'sk_[A-Za-z0-9]{8,}'
    AND strpos(body::text,'Bearer ')=0
    AND body::text !~* '(^|[^\\])"secret"[[:space:]]*:';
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
DECLARE j public.procurement_jobs; b public.procurement_account_bindings; r public.procurement_connector_revisions;
BEGIN
  SELECT * INTO j FROM public.procurement_jobs WHERE id=job_key;
  IF j.id IS NULL THEN RAISE EXCEPTION 'Job not found' USING ERRCODE='P0002'; END IF;
  IF j.connector_binding_id IS NULL THEN RETURN jsonb_build_object('jobId',j.id,'pinned',false); END IF;
  SELECT * INTO STRICT b FROM public.procurement_account_bindings WHERE id=j.connector_binding_id;
  SELECT * INTO STRICT r FROM public.procurement_connector_revisions WHERE id=j.connector_revision_id;
  RETURN jsonb_build_object('jobId',j.id,'pinned',true,'bindingId',b.id,'revisionId',r.id,'profileId',r.profile_id,
    'revision',r.revision,'schemaVersion',r.schema_version,'interpreterVersion',r.interpreter_version,'digest',r.digest,
    'document',r.document,'capabilities',r.capabilities,'hosts',to_jsonb(r.hosts),'secretRef',b.secret_ref,
    'environment',b.environment,'scope',b.scope,'bindingState',CASE WHEN b.revoked_at IS NULL THEN 'ACTIVE' ELSE 'REVOKED' END,
    'revokedAt',b.revoked_at,
    'approved',jsonb_build_object('read',public.procurement_connector_approved(r.id,b.environment,'READ'),
      'create',public.procurement_connector_approved(r.id,b.environment,'CREATE')));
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

-- Core of a review record; the caller holds the revision row lock.
CREATE FUNCTION public.procurement_connector_review_insert(actor uuid, r public.procurement_connector_revisions, review_kind text,
  env text, review_scope text, body jsonb, confirm boolean, ref text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  created public.procurement_connector_reviews;
  latest_test public.procurement_connector_reviews;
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
  IF review_kind IN ('READ_TEST_PASSED','READ_TEST_FAILED') THEN
    IF review_scope IS NOT NULL THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  ELSIF review_kind IN ('APPROVED','REVOKED') THEN
    IF review_scope IS NULL OR review_scope NOT IN ('READ','CREATE') THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
  ELSE
    RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023';
  END IF;

  IF review_kind='APPROVED' THEN
    IF public.procurement_connector_approved(r.id,env,review_scope) THEN
      RETURN jsonb_build_object('revisionId',r.id,'kind',review_kind,'environment',env,'scope',review_scope,'replayed',true);
    END IF;
    IF review_scope='READ' THEN
      SELECT * INTO latest_test FROM public.procurement_connector_reviews
        WHERE revision_id=r.id AND environment=env AND kind IN ('READ_TEST_PASSED','READ_TEST_FAILED') ORDER BY id DESC LIMIT 1;
      IF latest_test.id IS NULL OR latest_test.kind<>'READ_TEST_PASSED' THEN
        RAISE EXCEPTION 'CONNECTOR_READ_TEST_REQUIRED' USING ERRCODE='55000';
      END IF;
      IF latest_test.created_at<clock_timestamp()-interval '7 days' THEN
        RAISE EXCEPTION 'CONNECTOR_READ_TEST_STALE' USING ERRCODE='55000';
      END IF;
    ELSE
      IF NOT public.procurement_connector_approved(r.id,env,'READ') THEN
        RAISE EXCEPTION 'CONNECTOR_READ_APPROVAL_REQUIRED' USING ERRCODE='55000';
      END IF;
      IF NOT (r.capabilities->>'create')::boolean THEN RAISE EXCEPTION 'CONNECTOR_CREATE_UNSUPPORTED' USING ERRCODE='55000'; END IF;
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
  RETURN public.procurement_connector_review_insert(actor,r,review_kind,env,review_scope,body,confirm,ref);
END $$;

-- Worker: result of a bounded read test it ran with the read-only executor.
CREATE FUNCTION public.procurement_connector_read_test_record(revision_key uuid, env text, passed boolean, body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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

CREATE FUNCTION public.procurement_connector_binding_activate(actor uuid, account_key uuid, revision_key uuid, ref text,
  binding_scope text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  a public.procurement_accounts; s public.procurement_suppliers; r public.procurement_connector_revisions;
  p public.procurement_connector_profiles; active_binding public.procurement_account_bindings; created public.procurement_account_bindings;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF ref IS NULL OR ref !~ '^[a-z][a-z0-9._-]{2,63}$' THEN RAISE EXCEPTION 'CONNECTOR_SECRET_REF_INVALID' USING ERRCODE='22023'; END IF;
  IF binding_scope IS NULL OR binding_scope NOT IN ('READ','CREATE') THEN RAISE EXCEPTION 'CONNECTOR_REVIEW_INVALID' USING ERRCODE='22023'; END IF;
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
    'revisions',coalesce((SELECT jsonb_agg(public.procurement_connector_revision_json(r,true) ORDER BY r.revision DESC)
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
  kind text NOT NULL CHECK (kind IN ('RESERVE','RELEASE','SETTLE','MANUAL_DEBIT','CORRECTION')),
  job_id uuid REFERENCES public.procurement_jobs,
  manual_purchase_id uuid REFERENCES public.procurement_manual_purchases,
  native_minor bigint NOT NULL,
  vnd_minor bigint NOT NULL,
  reason text CHECK (reason IS NULL OR (length(reason) BETWEEN 3 AND 300 AND reason !~ '[[:cntrl:]]')),
  actor uuid REFERENCES public.admin_users,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (CASE kind
    WHEN 'CORRECTION' THEN job_id IS NULL AND manual_purchase_id IS NULL AND actor IS NOT NULL AND reason IS NOT NULL
      AND (native_minor<>0 OR vnd_minor<>0)
    WHEN 'MANUAL_DEBIT' THEN job_id IS NULL AND manual_purchase_id IS NOT NULL AND actor IS NOT NULL AND native_minor<0 AND vnd_minor<=0
    WHEN 'RELEASE' THEN job_id IS NOT NULL AND manual_purchase_id IS NULL AND native_minor>0 AND vnd_minor>=0
    ELSE job_id IS NOT NULL AND manual_purchase_id IS NULL AND native_minor<0 AND vnd_minor<=0 END)
);
CREATE INDEX procurement_credit_entry_lot ON public.procurement_credit_entries(lot_id);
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
CREATE FUNCTION public.procurement_credit_job_state(job_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH per_lot AS (
    SELECT e.lot_id,l.credited_at,
      -sum(e.native_minor) FILTER (WHERE e.kind='RESERVE') AS reserved_native,
      -sum(e.vnd_minor) FILTER (WHERE e.kind='RESERVE') AS reserved_vnd,
      -sum(e.native_minor) FILTER (WHERE e.kind IN ('RESERVE','RELEASE')) AS open_native,
      -sum(e.vnd_minor) FILTER (WHERE e.kind IN ('RESERVE','RELEASE')) AS open_vnd,
      -sum(e.native_minor) FILTER (WHERE e.kind='SETTLE') AS settled_native,
      -sum(e.vnd_minor) FILTER (WHERE e.kind='SETTLE') AS settled_vnd
    FROM public.procurement_credit_entries e JOIN public.procurement_credit_lots l ON l.id=e.lot_id
    WHERE e.job_id=job_key GROUP BY e.lot_id,l.credited_at)
  SELECT CASE WHEN count(*)=0 THEN NULL ELSE jsonb_build_object(
    'jobId',job_key,
    'nativeMinor',coalesce(sum(reserved_native),0)::text,'vndMinor',coalesce(sum(reserved_vnd),0)::text,
    'openNativeMinor',coalesce(sum(open_native),0)::text,'openVndMinor',coalesce(sum(open_vnd),0)::text,
    'settledNativeMinor',coalesce(sum(settled_native),0)::text,'settledVndMinor',coalesce(sum(settled_vnd),0)::text,
    'state',CASE WHEN coalesce(sum(open_native),0)>0 THEN 'RESERVED'
      WHEN bool_or(settled_native IS NOT NULL) THEN 'SETTLED' ELSE 'RELEASED' END,
    'allocations',jsonb_agg(jsonb_build_object('lotId',lot_id,'nativeMinor',coalesce(reserved_native,0)::text,
      'vndMinor',coalesce(reserved_vnd,0)::text) ORDER BY credited_at,lot_id)) END
  FROM per_lot;
$$;

CREATE FUNCTION public.procurement_credit_reserve(job_key uuid, native_amount bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n public.procurement_native_wallets; existing jsonb; plan jsonb; slice jsonb; j public.procurement_jobs;
BEGIN
  IF native_amount IS NULL OR native_amount<=0 THEN RAISE EXCEPTION 'CREDIT_AMOUNT_INVALID' USING ERRCODE='22023'; END IF;
  n := public.procurement_credit_job_wallet(job_key);
  existing := public.procurement_credit_job_state(job_key);
  IF existing IS NOT NULL THEN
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

CREATE FUNCTION public.procurement_credit_settle(job_key uuid, charged bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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

CREATE FUNCTION public.procurement_credit_release(job_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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

CREATE FUNCTION public.procurement_credit_correction(actor uuid, lot_key uuid, native_delta bigint, vnd_delta bigint, reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE l public.procurement_credit_lots; b record; clean text := btrim(reason); created public.procurement_credit_entries;
BEGIN
  PERFORM public.procurement_admin_actor(actor);
  IF native_delta IS NULL OR vnd_delta IS NULL OR (native_delta=0 AND vnd_delta=0)
    OR clean IS NULL OR length(clean) NOT BETWEEN 3 AND 300 OR clean ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'CREDIT_CORRECTION_INVALID' USING ERRCODE='22023';
  END IF;
  SELECT * INTO l FROM public.procurement_credit_lots WHERE id=lot_key;
  IF l.id IS NULL THEN RAISE EXCEPTION 'Lot not found' USING ERRCODE='P0002'; END IF;
  PERFORM public.procurement_credit_lock(l.wallet_id);
  SELECT * INTO STRICT b FROM public.procurement_credit_lot_balances(l.wallet_id) x WHERE x.lot_id=l.id;
  -- Never negative; never VND left on a lot without native units to carry it.
  IF b.native_remaining+native_delta<0 OR b.vnd_remaining+vnd_delta<0
    OR (b.native_remaining+native_delta=0 AND b.vnd_remaining+vnd_delta>0) THEN
    RAISE EXCEPTION 'CREDIT_NEGATIVE' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.procurement_credit_entries(lot_id,kind,native_minor,vnd_minor,reason,actor)
  VALUES(l.id,'CORRECTION',native_delta,vnd_delta,clean,actor) RETURNING * INTO created;
  RETURN jsonb_build_object('id',created.id,'lotId',l.id,'nativeDeltaMinor',native_delta::text,'vndDelta',vnd_delta::text,
    'nativeRemainingMinor',(b.native_remaining+native_delta)::text,'vndRemaining',(b.vnd_remaining+vnd_delta)::text);
END $$;

CREATE FUNCTION public.procurement_credit_manual_debit(actor uuid, purchase_key uuid, wallet_key uuid, native_amount bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  m public.procurement_manual_purchases; w public.procurement_wallets; n public.procurement_native_wallets;
  plan jsonb; slice jsonb; prior record;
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
  SELECT -sum(e.native_minor)::bigint AS native_total,-sum(e.vnd_minor)::bigint AS vnd_total,
      jsonb_agg(jsonb_build_object('lotId',e.lot_id,'nativeMinor',(-e.native_minor)::text,'vndMinor',(-e.vnd_minor)::text) ORDER BY e.id) AS slices,
      bool_or(l.wallet_id<>n.wallet_id) AS other_wallet
    INTO prior FROM public.procurement_credit_entries e JOIN public.procurement_credit_lots l ON l.id=e.lot_id
    WHERE e.manual_purchase_id=m.id AND e.kind='MANUAL_DEBIT';
  IF prior.native_total IS NOT NULL THEN
    IF prior.native_total<>native_amount OR prior.other_wallet THEN RAISE EXCEPTION 'CREDIT_DEBIT_MISMATCH' USING ERRCODE='55000'; END IF;
    RETURN jsonb_build_object('ok',true,'replayed',true,'manualPurchaseId',m.id,'nativeMinor',native_amount::text,
      'vndMinor',prior.vnd_total::text,'allocations',prior.slices);
  END IF;
  plan := public.procurement_credit_allocate(n.wallet_id,native_amount);
  IF plan IS NULL THEN RAISE EXCEPTION 'CREDIT_INSUFFICIENT' USING ERRCODE='55000'; END IF;
  FOR slice IN SELECT * FROM jsonb_array_elements(plan->'allocations') LOOP
    INSERT INTO public.procurement_credit_entries(lot_id,kind,manual_purchase_id,native_minor,vnd_minor,actor)
    VALUES((slice->>'lotId')::uuid,'MANUAL_DEBIT',m.id,-(slice->>'nativeMinor')::bigint,-(slice->>'vndMinor')::bigint,actor);
  END LOOP;
  RETURN jsonb_build_object('ok',true,'replayed',false,'manualPurchaseId',m.id,'nativeMinor',native_amount::text)||plan;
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
      coalesce(-sum(e.native_minor) FILTER (WHERE e.kind='SETTLE'),0)::bigint AS settled_native,
      coalesce(-sum(e.vnd_minor) FILTER (WHERE e.kind='SETTLE'),0)::bigint AS settled_vnd,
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
  public.procurement_credit_topup(uuid,uuid,jsonb), public.procurement_credit_correction(uuid,uuid,bigint,bigint,text),
  public.procurement_credit_manual_debit(uuid,uuid,uuid,bigint), public.procurement_credit_summary(uuid,uuid) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_connector_profile_create(uuid,uuid,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_revision_add(uuid,uuid,integer,jsonb,text,integer,text,jsonb,text[]),
      public.procurement_connector_review_record(uuid,uuid,text,text,text,jsonb,boolean,text),
      public.procurement_connector_binding_activate(uuid,uuid,uuid,text,text),
      public.procurement_connector_binding_revoke(uuid,uuid,text),
      public.procurement_connector_list(uuid), public.procurement_connector_detail(uuid,uuid),
      public.procurement_native_wallet_declare(uuid,uuid,text,integer),
      public.procurement_credit_topup(uuid,uuid,jsonb), public.procurement_credit_correction(uuid,uuid,bigint,bigint,text),
      public.procurement_credit_manual_debit(uuid,uuid,uuid,bigint), public.procurement_credit_summary(uuid,uuid) TO source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='procurement_worker') THEN
    GRANT EXECUTE ON FUNCTION public.procurement_job_connector(uuid), public.procurement_connector_read_test_record(uuid,text,boolean,jsonb),
      public.procurement_credit_reserve(uuid,bigint), public.procurement_credit_settle(uuid,bigint),
      public.procurement_credit_release(uuid) TO procurement_worker;
  END IF;
END $$;
