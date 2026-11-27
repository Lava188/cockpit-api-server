-- Deployment-owned trust policy. No provider, realm, adapter or freshness policy is seeded.
CREATE TABLE public.source_provider_policies (
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_-]{0,39}$'),
  realm text NOT NULL CHECK (realm ~ '^[a-z][a-z0-9_-]{0,39}$'),
  scope_type text NOT NULL CHECK (scope_type IN ('ACCOUNT','ORGANIZATION','PROJECT','RESOURCE')),
  max_evidence_age_seconds integer CHECK (max_evidence_age_seconds BETWEEN 1 AND 31536000),
  safety_margin_seconds integer CHECK (safety_margin_seconds BETWEEN 0 AND 31536000),
  synthetic boolean NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (provider,realm),
  UNIQUE (provider,realm,scope_type)
);

CREATE TABLE public.source_adapter_policies (
  provider text NOT NULL,
  realm text NOT NULL,
  adapter text NOT NULL CHECK (adapter ~ '^[a-z][a-z0-9_-]{0,39}$'),
  adapter_version integer NOT NULL CHECK (adapter_version BETWEEN 1 AND 1000000),
  base_url text NOT NULL CHECK (length(base_url) BETWEEN 1 AND 2048),
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (provider,realm,adapter,adapter_version,base_url),
  FOREIGN KEY (provider,realm) REFERENCES public.source_provider_policies
);

CREATE TABLE public.source_upstream_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  realm text NOT NULL,
  external_id text COLLATE "C" NOT NULL CHECK (external_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  UNIQUE (provider,realm,external_id),
  UNIQUE (id,provider,realm),
  FOREIGN KEY (provider,realm) REFERENCES public.source_provider_policies
);

CREATE TABLE public.source_allowance_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  realm text NOT NULL,
  scope_type text NOT NULL,
  resource_id text COLLATE "C" NOT NULL CHECK (resource_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  review_required boolean NOT NULL DEFAULT false,
  UNIQUE (provider,realm,scope_type,resource_id),
  UNIQUE (id,provider,realm),
  FOREIGN KEY (provider,realm,scope_type) REFERENCES public.source_provider_policies(provider,realm,scope_type)
);

-- Every binding is also an account-to-allowance association. An allowance can
-- have multiple such accounts and endpoints. Bindings cannot be rebound in B.
CREATE TABLE public.source_identity_bindings (
  source_id uuid PRIMARY KEY REFERENCES public.sources,
  account_id uuid NOT NULL,
  allowance_id uuid NOT NULL,
  provider text NOT NULL,
  realm text NOT NULL,
  adapter text NOT NULL,
  adapter_version integer NOT NULL,
  base_url text NOT NULL,
  declared_by uuid NOT NULL REFERENCES public.admin_users,
  declared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_id,account_id,allowance_id),
  FOREIGN KEY (account_id,provider,realm) REFERENCES public.source_upstream_accounts(id,provider,realm),
  FOREIGN KEY (allowance_id,provider,realm) REFERENCES public.source_allowance_units(id,provider,realm),
  FOREIGN KEY (provider,realm,adapter,adapter_version,base_url) REFERENCES public.source_adapter_policies
);
CREATE INDEX source_identity_aliases ON public.source_identity_bindings(allowance_id,source_id);
CREATE INDEX source_assignment_ownership ON public.source_assignments(source_id,client_id);

CREATE TABLE public.source_credential_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES public.sources,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_id,id)
);

CREATE TABLE public.source_capability_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL,
  account_id uuid NOT NULL,
  allowance_id uuid NOT NULL,
  credential_revision_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES public.products,
  capabilities text[] NOT NULL CHECK (cardinality(capabilities)<=32 AND array_position(capabilities,NULL) IS NULL),
  usage_allowance_ref text CHECK (length(usage_allowance_ref) BETWEEN 1 AND 160),
  reset_policy_ref text CHECK (length(reset_policy_ref) BETWEEN 1 AND 160),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  declared_by uuid NOT NULL REFERENCES public.admin_users,
  declared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sealed boolean NOT NULL DEFAULT false,
  UNIQUE (source_id,id),
  FOREIGN KEY (source_id,account_id,allowance_id) REFERENCES public.source_identity_bindings(source_id,account_id,allowance_id),
  FOREIGN KEY (source_id,credential_revision_id) REFERENCES public.source_credential_revisions(source_id,id)
);
CREATE INDEX source_profiles_history ON public.source_capability_profiles(source_id,declared_at DESC,id DESC);

CREATE TABLE public.source_readiness (
  source_id uuid PRIMARY KEY REFERENCES public.sources,
  credential_revision_id uuid NOT NULL,
  current_profile_id uuid,
  legacy boolean NOT NULL DEFAULT true,
  inventory_priority integer NOT NULL DEFAULT 100 CHECK (inventory_priority BETWEEN 0 AND 1000000),
  FOREIGN KEY (source_id,credential_revision_id) REFERENCES public.source_credential_revisions(source_id,id),
  FOREIGN KEY (source_id,current_profile_id) REFERENCES public.source_capability_profiles(source_id,id)
);
CREATE INDEX source_unreviewed_legacy ON public.source_readiness(source_id) WHERE legacy;

CREATE TABLE public.source_profile_plans (
  profile_id uuid NOT NULL REFERENCES public.source_capability_profiles,
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions,
  PRIMARY KEY (profile_id,plan_version_id)
);

CREATE TABLE public.source_profile_models (
  profile_id uuid NOT NULL REFERENCES public.source_capability_profiles,
  product_model_id uuid NOT NULL REFERENCES public.product_models,
  upstream_model_id text NOT NULL CHECK (upstream_model_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'),
  protocol text NOT NULL CHECK (protocol='OPENAI_RESPONSES'),
  PRIMARY KEY (profile_id,product_model_id)
);

CREATE TABLE public.source_profile_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL REFERENCES public.source_capability_profiles,
  kind text NOT NULL CHECK (kind IN ('IDENTITY','INDEPENDENCE','PRODUCT_TIER','MODEL_MAPPINGS',
    'AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION')),
  method text NOT NULL CHECK (method IN ('OWNER_REVIEW','SYNTHETIC_FIXTURE')),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  submitted_by uuid NOT NULL REFERENCES public.admin_users,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (isfinite(observed_at) AND isfinite(valid_until) AND observed_at<=submitted_at AND submitted_at<valid_until),
  UNIQUE (profile_id,kind)
);

CREATE TABLE public.source_profile_reviews (
  profile_id uuid NOT NULL REFERENCES public.source_capability_profiles,
  verdict text NOT NULL CHECK (verdict IN ('APPROVED','SCOPE_REVIEWED','REJECTED')),
  reason text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_by uuid NOT NULL REFERENCES public.admin_users,
  PRIMARY KEY (profile_id,verdict),
  CHECK ((verdict IN ('APPROVED','SCOPE_REVIEWED') AND reason='REVIEWED') OR
    (verdict='REJECTED' AND reason IN ('CONFLICT','INSUFFICIENT_EVIDENCE','INCORRECT_DECLARATION')))
);

CREATE TRIGGER source_account_immutable BEFORE UPDATE OR DELETE ON public.source_upstream_accounts
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER source_binding_immutable BEFORE UPDATE OR DELETE ON public.source_identity_bindings
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER source_credential_revision_immutable BEFORE UPDATE OR DELETE ON public.source_credential_revisions
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

CREATE FUNCTION public.source_guard_allowance_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'review_required')=(to_jsonb(OLD)-'review_required')
    AND NEW.review_required THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Immutable allowance identity' USING ERRCODE='23514';
END $$;
CREATE TRIGGER source_allowance_identity_immutable BEFORE UPDATE OR DELETE ON public.source_allowance_units
FOR EACH ROW EXECUTE FUNCTION public.source_guard_allowance_identity();

CREATE FUNCTION public.source_guard_profile_shape() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NOT OLD.sealed AND NEW.sealed AND (to_jsonb(NEW)-'sealed')=(to_jsonb(OLD)-'sealed') THEN RETURN NEW; END IF;
  ELSIF TG_OP='INSERT' THEN
    IF EXISTS (SELECT 1 FROM public.source_capability_profiles WHERE id=NEW.profile_id AND NOT sealed) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Immutable profile declaration' USING ERRCODE='23514';
END $$;
CREATE TRIGGER source_profile_immutable BEFORE UPDATE OR DELETE ON public.source_capability_profiles
FOR EACH ROW EXECUTE FUNCTION public.source_guard_profile_shape();
CREATE TRIGGER source_profile_plan_at_declaration BEFORE INSERT ON public.source_profile_plans
FOR EACH ROW EXECUTE FUNCTION public.source_guard_profile_shape();
CREATE TRIGGER source_profile_model_at_declaration BEFORE INSERT ON public.source_profile_models
FOR EACH ROW EXECUTE FUNCTION public.source_guard_profile_shape();
CREATE TRIGGER source_profile_plan_immutable BEFORE UPDATE OR DELETE ON public.source_profile_plans
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER source_profile_model_immutable BEFORE UPDATE OR DELETE ON public.source_profile_models
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER source_profile_evidence_immutable BEFORE UPDATE OR DELETE ON public.source_profile_evidence
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();
CREATE TRIGGER source_profile_review_immutable BEFORE UPDATE OR DELETE ON public.source_profile_reviews
FOR EACH ROW EXECUTE FUNCTION public.catalog_forbid_history_change();

INSERT INTO public.source_credential_revisions(source_id) SELECT id FROM public.sources;
INSERT INTO public.source_readiness(source_id,credential_revision_id)
  SELECT source_id,id FROM public.source_credential_revisions;

CREATE FUNCTION public.source_track_credentials() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE revision uuid;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.credential,NEW.nonce,NEW.auth_tag,NEW.key_version,NEW.fingerprint,NEW.base_url)
    IS NOT DISTINCT FROM (OLD.credential,OLD.nonce,OLD.auth_tag,OLD.key_version,OLD.fingerprint,OLD.base_url)
    THEN RETURN NEW; END IF;
  INSERT INTO public.source_credential_revisions(source_id) VALUES (NEW.id) RETURNING id INTO revision;
  INSERT INTO public.source_readiness(source_id,credential_revision_id) VALUES (NEW.id,revision)
    ON CONFLICT (source_id) DO UPDATE SET credential_revision_id=excluded.credential_revision_id;
  RETURN NEW;
END $$;

CREATE FUNCTION public.source_submit_profile(
  source_key uuid, product_key uuid, plans uuid[], capabilities text[], allowance_ref text, reset_ref text,
  validity timestamptz, model_keys uuid[], upstream_models text[], actor uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  binding public.source_identity_bindings%ROWTYPE;
  revision uuid;
  profile_key uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT credential_revision_id INTO revision FROM public.source_readiness WHERE source_id=source_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO binding FROM public.source_identity_bindings WHERE source_id=source_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source identity unavailable' USING ERRCODE='23514'; END IF;
  IF (cardinality(plans) BETWEEN 1 AND 32 AND cardinality(capabilities)<=32
    AND cardinality(model_keys) BETWEEN 0 AND 200 AND cardinality(model_keys)=cardinality(upstream_models)
    AND isfinite(validity)
    AND (allowance_ref IS NULL OR allowance_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$')
    AND (reset_ref IS NULL OR reset_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$')
    AND NOT EXISTS (SELECT 1 FROM unnest(capabilities) c WHERE c IS NULL OR c !~ '^[a-z][a-z0-9_.-]{0,63}$')
    AND cardinality(capabilities)=(SELECT count(DISTINCT c) FROM unnest(capabilities)c)
    AND cardinality(plans)=(SELECT count(*) FROM public.plan_versions p WHERE p.id=ANY(plans)
      AND p.product_id=product_key AND p.commercial_kind='SUBSCRIPTION' AND p.publication_status IN ('PUBLISHED','RETIRED'))
    AND cardinality(model_keys)=(SELECT count(*) FROM public.product_models m WHERE m.id=ANY(model_keys)
      AND m.product_id=product_key AND m.protocol='OPENAI_RESPONSES')
    AND NOT EXISTS (SELECT 1 FROM unnest(upstream_models) m WHERE m IS NULL OR m !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'))
    IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid profile declaration' USING ERRCODE='22023'; END IF;

  INSERT INTO public.source_capability_profiles(source_id,account_id,allowance_id,credential_revision_id,
    product_id,capabilities,usage_allowance_ref,reset_policy_ref,valid_until,declared_by)
    VALUES(source_key,binding.account_id,binding.allowance_id,revision,product_key,capabilities,allowance_ref,reset_ref,validity,actor)
    RETURNING id INTO profile_key;
  INSERT INTO public.source_profile_plans(profile_id,plan_version_id) SELECT profile_key,p FROM unnest(plans) p;
  INSERT INTO public.source_profile_models(profile_id,product_model_id,upstream_model_id,protocol)
    SELECT profile_key,m,u,'OPENAI_RESPONSES' FROM unnest(model_keys,upstream_models) AS mappings(m,u);
  UPDATE public.source_capability_profiles SET sealed=true WHERE id=profile_key;
  UPDATE public.source_readiness SET current_profile_id=profile_key WHERE source_id=source_key;
  RETURN profile_key;
END $$;

CREATE FUNCTION public.source_evidence_current(
  observed timestamptz, submitted timestamptz, expires timestamptz, reviewed timestamptz,
  checked timestamptz, max_age integer
) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(isfinite(observed) AND isfinite(expires)
    AND observed<=submitted AND submitted<=reviewed AND reviewed<=checked AND checked<expires
    AND expires<=observed+make_interval(secs=>max_age),false)
$$;

CREATE FUNCTION public.source_submit_evidence(
  source_key uuid, profile_key uuid, category text, method_name text, evidence_digest text,
  observed timestamptz, expires timestamptz, actor uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  realm_policy public.source_provider_policies%ROWTYPE;
  checked timestamptz;
  evidence_key uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  IF NOT EXISTS (SELECT 1 FROM public.source_capability_profiles WHERE source_id=source_key AND id=profile_key AND sealed)
    THEN RAISE EXCEPTION 'Profile unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.source_readiness WHERE source_id=source_key AND current_profile_id=profile_key)
    OR EXISTS (SELECT 1 FROM public.source_profile_reviews WHERE profile_id=profile_key AND verdict IN ('APPROVED','REJECTED'))
    THEN RAISE EXCEPTION 'Profile closed for evidence' USING ERRCODE='23514'; END IF;
  SELECT p.* INTO realm_policy FROM public.source_identity_bindings b JOIN public.source_provider_policies p USING(provider,realm)
    WHERE b.source_id=source_key AND p.enabled;
  checked := clock_timestamp();
  IF NOT FOUND OR method_name IS DISTINCT FROM (CASE WHEN realm_policy.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
    OR NOT public.source_evidence_current(observed,checked,expires,checked,checked,realm_policy.max_evidence_age_seconds)
    THEN RAISE EXCEPTION 'Evidence outside trust policy' USING ERRCODE='22023'; END IF;
  INSERT INTO public.source_profile_evidence(profile_id,kind,method,digest,observed_at,valid_until,submitted_by,submitted_at)
    VALUES(profile_key,category,method_name,evidence_digest,observed,expires,actor,checked) RETURNING id INTO evidence_key;
  RETURN evidence_key;
END $$;

CREATE FUNCTION public.source_review_profile(
  source_key uuid, profile_key uuid, decision text, reason_code text, actor uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  realm_policy public.source_provider_policies%ROWTYPE;
  checked timestamptz;
  current_evidence integer;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  IF current_setting('transaction_isolation')<>'read committed'
    THEN RAISE EXCEPTION 'Review requires a current database snapshot' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.source_capability_profiles WHERE source_id=source_key AND id=profile_key AND sealed)
    THEN RAISE EXCEPTION 'Profile unavailable' USING ERRCODE='P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.source_readiness WHERE source_id=source_key AND current_profile_id=profile_key)
    OR EXISTS (SELECT 1 FROM public.source_profile_reviews WHERE profile_id=profile_key AND verdict='REJECTED')
    THEN RAISE EXCEPTION 'Profile review unavailable' USING ERRCODE='23514'; END IF;
  checked := clock_timestamp();
  IF decision IN ('APPROVED','SCOPE_REVIEWED') THEN
    SELECT p.* INTO realm_policy
    FROM public.source_capability_profiles cp
    JOIN public.source_readiness r ON r.source_id=cp.source_id AND r.credential_revision_id=cp.credential_revision_id
    JOIN public.sources s ON s.id=cp.source_id
    JOIN public.source_identity_bindings b ON b.source_id=cp.source_id AND b.base_url=s.base_url
    JOIN public.source_allowance_units u ON u.id=b.allowance_id AND NOT u.review_required
    JOIN public.source_provider_policies p ON p.provider=b.provider AND p.realm=b.realm
    JOIN public.source_adapter_policies a
      ON (a.provider,a.realm,a.adapter,a.adapter_version,a.base_url)=(b.provider,b.realm,b.adapter,b.adapter_version,b.base_url)
    WHERE cp.id=profile_key AND p.enabled AND a.enabled AND (decision='SCOPE_REVIEWED' OR s.status='ACTIVE');
    IF NOT FOUND THEN RAISE EXCEPTION 'Source review unavailable' USING ERRCODE='23514'; END IF;
    SELECT count(*) INTO current_evidence FROM public.source_profile_evidence e
      WHERE e.profile_id=profile_key AND (decision='APPROVED' OR e.kind IN ('IDENTITY','INDEPENDENCE'))
      AND e.method=(CASE WHEN realm_policy.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
      AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,checked,checked,realm_policy.max_evidence_age_seconds);
    IF current_evidence<>(CASE WHEN decision='APPROVED' THEN 8 ELSE 2 END)
      THEN RAISE EXCEPTION 'Mandatory evidence unavailable' USING ERRCODE='23514'; END IF;
  END IF;
  INSERT INTO public.source_profile_reviews(profile_id,verdict,reason,verified_by,verified_at)
    VALUES(profile_key,decision,reason_code,actor,checked);
  IF decision='REJECTED' AND reason_code='CONFLICT' THEN
    UPDATE public.source_allowance_units SET review_required=true
      WHERE id=(SELECT allowance_id FROM public.source_capability_profiles WHERE id=profile_key);
  END IF;
  RETURN profile_key;
END $$;
CREATE TRIGGER source_track_credentials AFTER INSERT OR UPDATE OF credential,nonce,auth_tag,key_version,fingerprint,base_url
ON public.sources FOR EACH ROW EXECUTE FUNCTION public.source_track_credentials();

CREATE FUNCTION public.source_readiness_lock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  RETURN NULL;
END $$;
CREATE TRIGGER source_credential_lock BEFORE INSERT OR UPDATE OF credential,nonce,auth_tag,key_version,fingerprint,base_url
ON public.sources FOR EACH STATEMENT EXECUTE FUNCTION public.source_readiness_lock();
CREATE TRIGGER source_provider_policy_lock BEFORE INSERT OR UPDATE OR DELETE
ON public.source_provider_policies FOR EACH STATEMENT EXECUTE FUNCTION public.source_readiness_lock();
CREATE TRIGGER source_adapter_policy_lock BEFORE INSERT OR UPDATE OR DELETE
ON public.source_adapter_policies FOR EACH STATEMENT EXECUTE FUNCTION public.source_readiness_lock();

CREATE FUNCTION public.source_import_unverified(
  source_key uuid, display_name text, provider_label text, endpoint text, origin text,
  models text[], expires timestamptz, priority integer, encrypted bytea, iv bytea, tag bytea,
  encryption_version text, credential_digest text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  IF (length(display_name) BETWEEN 1 AND 200 AND display_name !~ '[[:cntrl:]]'
    AND provider_label ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
    AND length(endpoint) BETWEEN 1 AND 2048 AND endpoint ~ '^https?://'
    AND origin IN ('MANUAL','EXTERNAL_PURCHASED')
    AND cardinality(models) BETWEEN 1 AND 200 AND NOT EXISTS (
      SELECT 1 FROM unnest(models) m WHERE m IS NULL OR m !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$')
    AND (expires IS NULL OR (isfinite(expires) AND expires>clock_timestamp()))
    AND octet_length(encrypted) BETWEEN 1 AND 32768 AND octet_length(iv)=12 AND octet_length(tag)=16
    AND encryption_version ~ '^[A-Za-z0-9_-]{1,40}$' AND credential_digest ~ '^[a-f0-9]{64}$'
    AND priority BETWEEN 0 AND 1000000) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid Source import' USING ERRCODE='22023'; END IF;

  INSERT INTO public.sources(id,name,provider,base_url,source_type,supported_models,expires_at,
    credential,nonce,auth_tag,key_version,fingerprint)
    VALUES(source_key,display_name,provider_label,endpoint,origin,models,expires,encrypted,iv,tag,encryption_version,credential_digest);
  UPDATE public.source_readiness SET legacy=false,inventory_priority=priority WHERE source_id=source_key;
  RETURN source_key;
END $$;

CREATE FUNCTION public.source_associate_identity(
  source_key uuid, upstream_provider text, upstream_realm text, quota_type text, external_account text,
  quota_resource text, adapter_name text, version_number integer, actor uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  endpoint text;
  prior public.source_identity_bindings%ROWTYPE;
  scope text;
  account_key uuid;
  allowance_key uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT base_url INTO endpoint FROM public.sources WHERE id=source_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT scope_type INTO scope FROM public.source_provider_policies
    WHERE provider=upstream_provider AND realm=upstream_realm AND enabled;
  IF NOT FOUND OR (external_account ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
    AND quota_resource ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$') IS DISTINCT FROM true
    OR NOT EXISTS (SELECT 1 FROM public.source_adapter_policies
      WHERE (provider,realm,adapter,adapter_version,base_url)=(upstream_provider,upstream_realm,adapter_name,version_number,endpoint)
        AND enabled)
    THEN RAISE EXCEPTION 'Unknown identity scope' USING ERRCODE='23514'; END IF;

  SELECT * INTO prior FROM public.source_identity_bindings WHERE source_id=source_key;
  SELECT id INTO account_key FROM public.source_upstream_accounts
    WHERE (provider,realm,external_id)=(upstream_provider,upstream_realm,external_account);
  SELECT id INTO allowance_key FROM public.source_allowance_units
    WHERE (provider,realm,scope_type,resource_id)=(upstream_provider,upstream_realm,quota_type,quota_resource);

  IF prior.source_id IS NOT NULL THEN
    IF (prior.account_id,prior.allowance_id,prior.adapter,prior.adapter_version,prior.base_url)
      IS NOT DISTINCT FROM (account_key,allowance_key,adapter_name,version_number,endpoint) THEN
      RETURN jsonb_build_object('sourceId',source_key,'accountId',account_key,'allowanceId',allowance_key,'outcome','EXISTING');
    END IF;
    IF allowance_key IS NULL AND quota_type=scope AND (scope<>'ACCOUNT' OR external_account=quota_resource) THEN
      INSERT INTO public.source_allowance_units(provider,realm,scope_type,resource_id,review_required)
        VALUES(upstream_provider,upstream_realm,quota_type,quota_resource,true) RETURNING id INTO allowance_key;
    END IF;
    UPDATE public.source_allowance_units SET review_required=true WHERE id IN (prior.allowance_id,allowance_key);
    RETURN jsonb_build_object('sourceId',source_key,'allowanceId',prior.allowance_id,
      'disputedAllowanceId',allowance_key,'outcome','IDENTITY_CONFLICT');
  END IF;
  IF quota_type IS DISTINCT FROM scope OR (scope='ACCOUNT' AND external_account<>quota_resource)
    THEN RAISE EXCEPTION 'Conflicting quota scope' USING ERRCODE='23514'; END IF;

  IF account_key IS NULL THEN
    INSERT INTO public.source_upstream_accounts(provider,realm,external_id)
      VALUES(upstream_provider,upstream_realm,external_account) RETURNING id INTO account_key;
  END IF;
  IF allowance_key IS NULL THEN
    INSERT INTO public.source_allowance_units(provider,realm,scope_type,resource_id)
      VALUES(upstream_provider,upstream_realm,quota_type,quota_resource) RETURNING id INTO allowance_key;
  END IF;
  INSERT INTO public.source_identity_bindings(source_id,account_id,allowance_id,provider,realm,adapter,adapter_version,base_url,declared_by)
    VALUES(source_key,account_key,allowance_key,upstream_provider,upstream_realm,adapter_name,version_number,endpoint,actor);
  RETURN jsonb_build_object('sourceId',source_key,'accountId',account_key,'allowanceId',allowance_key,'outcome','DECLARED');
END $$;

-- The evaluator acquires the existing mutation lock. Future consumers must
-- keep the transaction open through their own protected state transition.
CREATE FUNCTION public.source_compatibility(source_key uuid, version_key uuid, approved_endpoints text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  source_status text;
  source_origin text;
  endpoint text;
  source_expiry timestamptz;
  state public.source_readiness%ROWTYPE;
  binding public.source_identity_bindings%ROWTYPE;
  unit public.source_allowance_units%ROWTYPE;
  version public.plan_versions%ROWTYPE;
  profile public.source_capability_profiles%ROWTYPE;
  policy public.source_provider_policies%ROWTYPE;
  reviewed timestamptz;
  checked timestamptz;
  sufficient_until timestamptz;
  required_until timestamptz;
  requirements jsonb;
  owners integer;
  rejected boolean;
  capability_reasons text[] := '{}';
  operation_reasons text[] := '{}';
  sale_reasons text[] := '{}';
  inventory_reasons text[] := '{}';
  fresh_kinds text[];
  candidate boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Compatibility requires a current database snapshot' USING ERRCODE='22023';
  END IF;
  IF approved_endpoints IS NOT NULL AND (cardinality(approved_endpoints)>1000 OR EXISTS
    (SELECT 1 FROM unnest(approved_endpoints) item WHERE item IS NULL OR length(item)>2048)) THEN
    RAISE EXCEPTION 'Endpoint policy exceeds bounds' USING ERRCODE='22023';
  END IF;

  -- Direct Catalog metadata edits can take row locks outside the Admin HTTP
  -- lock protocol. Fence them in the same order, then evaluate after waits.
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan Version unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM id FROM public.plans WHERE id=version.plan_id FOR SHARE;
  SELECT * INTO version FROM public.plan_versions WHERE id=version_key FOR SHARE;
  PERFORM p.id FROM public.products p WHERE p.id=version.product_id FOR SHARE;
  PERFORM c.id FROM public.products p JOIN public.categories c ON c.id=p.category_id WHERE p.id=version.product_id FOR SHARE OF c;
  PERFORM t.id FROM public.service_tiers t WHERE t.id=version.service_tier_id FOR SHARE;
  PERFORM m.id FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
    WHERE r.plan_version_id=version_key ORDER BY m.id FOR SHARE OF m;
  SELECT s.status,s.source_type,s.base_url,s.expires_at INTO source_status,source_origin,endpoint,source_expiry
    FROM public.sources s WHERE s.id=source_key FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO state FROM public.source_readiness WHERE source_id=source_key;
  SELECT * INTO binding FROM public.source_identity_bindings WHERE source_id=source_key;
  SELECT * INTO unit FROM public.source_allowance_units WHERE id=binding.allowance_id;
  SELECT * INTO policy FROM public.source_provider_policies WHERE (provider,realm)=(binding.provider,binding.realm);
  SELECT * INTO profile FROM public.source_capability_profiles WHERE id=state.current_profile_id AND sealed;
  rejected := EXISTS (SELECT 1 FROM public.source_profile_reviews WHERE profile_id=profile.id AND verdict='REJECTED');
  IF NOT rejected THEN
    SELECT verified_at INTO reviewed FROM public.source_profile_reviews WHERE profile_id=profile.id AND verdict='APPROVED';
  END IF;
  checked := clock_timestamp();

  SELECT coalesce(array_agg(e.kind),'{}') INTO fresh_kinds FROM public.source_profile_evidence e WHERE e.profile_id=profile.id
    AND e.method=(CASE WHEN policy.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
    AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,reviewed,checked,policy.max_evidence_age_seconds);

  IF version.commercial_kind<>'SUBSCRIPTION' THEN capability_reasons := array_append(capability_reasons,'SUBSCRIPTION_VERSION_REQUIRED'); END IF;
  IF profile.id IS NULL THEN
    capability_reasons := array_append(capability_reasons,'NO_CURRENT_PROFILE');
  ELSE
    IF rejected THEN capability_reasons := array_append(capability_reasons,'PROFILE_REJECTED');
    ELSIF reviewed IS NULL THEN capability_reasons := array_append(capability_reasons,'PROFILE_UNVERIFIED'); END IF;
    IF profile.credential_revision_id IS DISTINCT FROM state.credential_revision_id THEN
      capability_reasons := array_append(capability_reasons,'CREDENTIAL_REVISION_MISMATCH');
      operation_reasons := array_append(operation_reasons,'CREDENTIAL_REVISION_MISMATCH');
    END IF;
    IF profile.product_id IS DISTINCT FROM version.product_id
      THEN capability_reasons := array_append(capability_reasons,'PRODUCT_MISMATCH'); END IF;
    IF NOT EXISTS (SELECT 1 FROM public.source_profile_plans WHERE profile_id=profile.id AND plan_version_id=version_key)
      THEN capability_reasons := array_append(capability_reasons,'PLAN_VERSION_NOT_ATTESTED'); END IF;
    requirements := version.tier_snapshot->'requirements';
    IF jsonb_typeof(requirements) IS DISTINCT FROM 'object' OR NOT (
      to_jsonb(profile.capabilities) @> coalesce(requirements->'requiredCapabilities','[]'::jsonb))
      THEN capability_reasons := array_append(capability_reasons,'REQUIRED_CAPABILITY_MISSING'); END IF;
    IF (profile.usage_allowance_ref,profile.reset_policy_ref)
      IS DISTINCT FROM (requirements->>'usageAllowanceRef',requirements->>'resetPolicyRef')
      THEN capability_reasons := array_append(capability_reasons,'ALLOWANCE_RESET_MISMATCH'); END IF;
    IF NOT EXISTS (SELECT 1 FROM public.plan_version_models WHERE plan_version_id=version_key)
      OR EXISTS (SELECT 1 FROM public.plan_version_models r WHERE r.plan_version_id=version_key
        AND NOT EXISTS (SELECT 1 FROM public.source_profile_models m
          WHERE m.profile_id=profile.id AND m.product_model_id=r.product_model_id))
      THEN capability_reasons := array_append(capability_reasons,'MODEL_MAPPING_MISSING'); END IF;
    IF EXISTS (SELECT 1 FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
      WHERE r.plan_version_id=version_key AND m.protocol IS DISTINCT FROM 'OPENAI_RESPONSES')
      THEN capability_reasons := array_append(capability_reasons,'UNSUPPORTED_PROTOCOL'); END IF;
  END IF;
  IF NOT (fresh_kinds @> ARRAY['PRODUCT_TIER','MODEL_MAPPINGS','AGENT_CAPABILITY','ALLOWANCE_RESET'])
    THEN capability_reasons := array_append(capability_reasons,'CAPABILITY_EVIDENCE_MISSING_OR_STALE'); END IF;
  IF source_status IS DISTINCT FROM 'ACTIVE' THEN operation_reasons := array_append(operation_reasons,'SOURCE_INACTIVE'); END IF;
  IF unit.id IS NULL THEN operation_reasons := array_append(operation_reasons,'IDENTITY_UNRESOLVED'); END IF;
  IF unit.review_required THEN operation_reasons := array_append(operation_reasons,'ALLOWANCE_REVIEW_REQUIRED'); END IF;
  IF NOT (fresh_kinds @> ARRAY['IDENTITY','INDEPENDENCE']) OR reviewed IS NULL
    THEN operation_reasons := array_append(operation_reasons,'IDENTITY_EVIDENCE_MISSING_OR_STALE'); END IF;
  IF NOT ('COMMERCIAL_AUTHORIZATION'=ANY(fresh_kinds))
    THEN operation_reasons := array_append(operation_reasons,'COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE'); END IF;
  IF NOT ('SOURCE_VALIDITY'=ANY(fresh_kinds))
    THEN operation_reasons := array_append(operation_reasons,'VALIDITY_EVIDENCE_MISSING_OR_STALE'); END IF;
  IF (endpoint=ANY(approved_endpoints)) IS DISTINCT FROM true OR endpoint IS DISTINCT FROM binding.base_url
    OR NOT EXISTS (SELECT 1 FROM public.source_adapter_policies a
      WHERE (a.provider,a.realm,a.adapter,a.adapter_version,a.base_url)=(binding.provider,binding.realm,binding.adapter,binding.adapter_version,endpoint)
        AND a.enabled) THEN operation_reasons := array_append(operation_reasons,'ENDPOINT_NOT_APPROVED'); END IF;
  IF policy.enabled IS DISTINCT FROM true OR policy.max_evidence_age_seconds IS NULL OR policy.safety_margin_seconds IS NULL
    THEN operation_reasons := array_append(operation_reasons,'TRUST_POLICY_MISSING'); END IF;
  IF source_expiry IS NULL OR NOT isfinite(source_expiry) OR profile.valid_until IS NULL THEN
    operation_reasons := array_append(operation_reasons,'VALIDITY_UNKNOWN');
  ELSE
    sufficient_until := least(source_expiry,profile.valid_until);
    required_until := checked+make_interval(secs=>version.duration_seconds+600+policy.safety_margin_seconds);
    IF sufficient_until<=required_until THEN operation_reasons := array_append(operation_reasons,'VALIDITY_INSUFFICIENT'); END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.plans p JOIN public.products product ON product.id=p.product_id
    JOIN public.categories category ON category.id=product.category_id JOIN public.service_tiers tier ON tier.id=p.service_tier_id
    WHERE p.id=version.plan_id AND p.commercial_kind='SUBSCRIPTION' AND p.status='ACTIVE'
      AND product.status='ACTIVE' AND category.status='ACTIVE' AND tier.status='ACTIVE'
      AND version.publication_status='PUBLISHED' AND public.subscription_models_available(version_key,p.product_id))
    THEN sale_reasons := array_append(sale_reasons,'CATALOG_NOT_FOR_NEW_SALE'); END IF;

  SELECT count(DISTINCT h.client_id) INTO owners FROM public.source_identity_bindings b
    JOIN public.source_assignments h ON h.source_id=b.source_id WHERE b.allowance_id=unit.id;
  IF owners>1 THEN
    inventory_reasons := array_append(inventory_reasons,'HISTORICAL_OWNER_CONFLICT');
    operation_reasons := array_append(operation_reasons,'HISTORICAL_OWNER_CONFLICT');
  ELSIF owners=1 THEN inventory_reasons := array_append(inventory_reasons,'HISTORICAL_OWNER'); END IF;

  -- Legacy provider/endpoint labels cannot bound canonical alias risk. Until
  -- independently reviewed, even an unidentified disabled legacy Source
  -- blocks preliminary public inventory. Identity-only review is supported.
  IF EXISTS (SELECT 1 FROM public.source_readiness r WHERE r.legacy AND NOT EXISTS (
    SELECT 1 FROM public.source_identity_bindings b JOIN public.source_provider_policies p
      ON (p.provider,p.realm)=(b.provider,b.realm)
    JOIN public.source_capability_profiles cp ON cp.source_id=b.source_id AND cp.credential_revision_id=r.credential_revision_id AND cp.sealed
    JOIN public.source_profile_reviews d ON d.profile_id=cp.id AND d.verdict IN ('APPROVED','SCOPE_REVIEWED')
    WHERE b.source_id=r.source_id AND p.enabled
      AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews rejected WHERE rejected.profile_id=cp.id AND rejected.verdict='REJECTED')
      AND 2=(SELECT count(*) FROM public.source_profile_evidence e WHERE e.profile_id=cp.id
        AND e.kind IN ('IDENTITY','INDEPENDENCE')
        AND e.method=(CASE WHEN p.synthetic THEN 'SYNTHETIC_FIXTURE' ELSE 'OWNER_REVIEW' END)
        AND (p.synthetic IS FALSE OR policy.synthetic IS TRUE)
        AND public.source_evidence_current(e.observed_at,e.submitted_at,e.valid_until,d.verified_at,checked,p.max_evidence_age_seconds))))
    THEN inventory_reasons := array_append(inventory_reasons,'LEGACY_IDENTITY_REVIEW_REQUIRED'); END IF;

  candidate := cardinality(capability_reasons||operation_reasons||sale_reasons||inventory_reasons)=0;
  RETURN jsonb_build_object('sourceId',source_key,'allowanceId',unit.id,'profileId',profile.id,'planVersionId',version_key,
    'sourceType',source_origin,'inventoryPriority',state.inventory_priority,'verifiedValidUntil',
    CASE WHEN 'VALIDITY_EVIDENCE_MISSING_OR_STALE'<>ALL(operation_reasons) THEN sufficient_until END,
    'validityOrder',CASE WHEN 'VALIDITY_EVIDENCE_MISSING_OR_STALE'<>ALL(operation_reasons)
      THEN (extract(epoch FROM sufficient_until)*1000000)::numeric(30,0)::text END,
    'evaluatedAt',checked,'requiredValidUntil',required_until,
    'checkoutWindowSeconds',600,'safetyMarginSeconds',policy.safety_margin_seconds,
    'capabilityCompatible',cardinality(capability_reasons)=0,'operationallyEligible',cardinality(operation_reasons)=0,
    'newSaleCatalogEligible',cardinality(sale_reasons)=0,'preliminaryCandidate',candidate,
    'preliminaryPublicInventoryEligible',candidate AND policy.synthetic IS FALSE,'syntheticOnly',coalesce(policy.synthetic,false),
    'capabilityReasons',capability_reasons,'operationalReasons',operation_reasons,'newSaleReasons',sale_reasons,
    'inventoryReasons',inventory_reasons || CASE WHEN policy.synthetic THEN ARRAY['SYNTHETIC_ONLY'] ELSE '{}'::text[] END);
END $$;

CREATE FUNCTION public.source_profile_history(source_key uuid, page_limit integer, page_offset integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE summary jsonb; history jsonb;
BEGIN
  IF (page_limit BETWEEN 1 AND 100 AND page_offset BETWEEN 0 AND 100000) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('sourceId',r.source_id,'legacy',r.legacy,'currentProfileId',r.current_profile_id,
    'credentialRevisionId',r.credential_revision_id,'inventoryPriority',r.inventory_priority,'accountId',b.account_id,
    'allowanceId',b.allowance_id,'provider',b.provider,'realm',b.realm,'adapter',b.adapter,'adapterVersion',b.adapter_version,
    'identityDeclaredBy',b.declared_by,'identityDeclaredAt',b.declared_at,
    'reviewRequired',b.source_id IS NULL OR u.review_required OR 1<(SELECT count(DISTINCT h.client_id)
      FROM public.source_identity_bindings alias JOIN public.source_assignments h ON h.source_id=alias.source_id
      WHERE alias.allowance_id=b.allowance_id))
    INTO summary FROM public.source_readiness r LEFT JOIN public.source_identity_bindings b USING(source_id)
    LEFT JOIN public.source_allowance_units u ON u.id=b.allowance_id WHERE r.source_id=source_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'productId',p.product_id,'credentialRevisionId',p.credential_revision_id,
    'capabilities',p.capabilities,'usageAllowanceRef',p.usage_allowance_ref,'resetPolicyRef',p.reset_policy_ref,
    'validUntil',p.valid_until,'declaredBy',p.declared_by,'declaredAt',p.declared_at,
    'planVersionIds',ARRAY(SELECT plan_version_id FROM public.source_profile_plans WHERE profile_id=p.id ORDER BY plan_version_id),
    'mappings',coalesce((SELECT jsonb_agg(jsonb_build_object('product_model_id',m.product_model_id,
      'upstream_model_id',m.upstream_model_id,'protocol',m.protocol) ORDER BY m.product_model_id)
      FROM public.source_profile_models m WHERE m.profile_id=p.id),'[]'::jsonb),
    'evidence',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'method',e.method,
      'observed_at',e.observed_at,'valid_until',e.valid_until,'submitted_by',e.submitted_by,'submitted_at',e.submitted_at) ORDER BY e.kind)
      FROM public.source_profile_evidence e WHERE e.profile_id=p.id),'[]'::jsonb),
    'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('verdict',d.verdict,'reason',d.reason,
      'verified_at',d.verified_at,'verified_by',d.verified_by) ORDER BY d.verified_at,d.verdict)
      FROM public.source_profile_reviews d WHERE d.profile_id=p.id),'[]'::jsonb)
    ) ORDER BY p.declared_at DESC,p.id DESC),'[]'::jsonb) INTO history
    FROM (SELECT * FROM public.source_capability_profiles WHERE source_id=source_key
      ORDER BY declared_at DESC,id DESC LIMIT page_limit OFFSET page_offset) p;
  RETURN jsonb_build_object('identity',summary,'data',history,'limit',page_limit,'offset',page_offset);
END $$;

REVOKE ALL ON FUNCTION public.source_track_credentials(), public.source_readiness_lock(),
  public.source_guard_allowance_identity(),public.source_guard_profile_shape(),
  public.source_import_unverified(uuid,text,text,text,text,text[],timestamptz,integer,bytea,bytea,bytea,text,text),
  public.source_associate_identity(uuid,text,text,text,text,text,text,integer,uuid),
  public.source_submit_profile(uuid,uuid,uuid[],text[],text,text,timestamptz,uuid[],text[],uuid),
  public.source_evidence_current(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,integer),
  public.source_submit_evidence(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid),
  public.source_review_profile(uuid,uuid,text,text,uuid),
  public.source_compatibility(uuid,uuid,text[]),public.source_profile_history(uuid,integer,integer) FROM PUBLIC;

REVOKE ALL ON TABLE public.source_provider_policies,public.source_adapter_policies,public.source_upstream_accounts,
  public.source_allowance_units,public.source_identity_bindings,public.source_credential_revisions,
  public.source_capability_profiles,public.source_readiness,public.source_profile_plans,public.source_profile_models,
  public.source_profile_evidence,public.source_profile_reviews FROM PUBLIC;

-- A clean installation can precede role creation. On existing installations,
-- also clear explicit default ACLs and grant only this migration's contract.
DO $roles$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['gateway_runtime','source_admin'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=target) THEN CONTINUE; END IF;
    EXECUTE format('REVOKE ALL ON TABLE public.source_provider_policies,
      public.source_adapter_policies,
      public.source_upstream_accounts,
      public.source_allowance_units,
      public.source_identity_bindings,
      public.source_credential_revisions,
      public.source_capability_profiles,
      public.source_readiness,
      public.source_profile_plans,
      public.source_profile_models,
      public.source_profile_evidence,
      public.source_profile_reviews FROM %I',target);
    EXECUTE format('REVOKE ALL ON FUNCTION public.source_track_credentials(),
      public.source_readiness_lock(),
      public.source_guard_allowance_identity(),
      public.source_guard_profile_shape(),
      public.source_import_unverified(uuid,text,text,text,text,text[],timestamptz,integer,bytea,bytea,bytea,text,text),
      public.source_associate_identity(uuid,text,text,text,text,text,text,integer,uuid),
      public.source_submit_profile(uuid,uuid,uuid[],text[],text,text,timestamptz,uuid[],text[],uuid),
      public.source_evidence_current(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,integer),
      public.source_submit_evidence(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid),
      public.source_review_profile(uuid,uuid,text,text,uuid),
      public.source_compatibility(uuid,uuid,text[]),
      public.source_profile_history(uuid,integer,integer) FROM %I',target);
    EXECUTE format('GRANT SELECT(checksum) ON public.schema_migrations TO %I',target);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.source_import_unverified(uuid,text,text,text,text,text[],timestamptz,integer,bytea,bytea,bytea,text,text),
      public.source_associate_identity(uuid,text,text,text,text,text,text,integer,uuid),
      public.source_submit_profile(uuid,uuid,uuid[],text[],text,text,timestamptz,uuid[],text[],uuid),
      public.source_submit_evidence(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid),
      public.source_review_profile(uuid,uuid,text,text,uuid),
      public.source_compatibility(uuid,uuid,text[]),
      public.source_profile_history(uuid,integer,integer) TO source_admin;
  END IF;
END $roles$;
