-- Keep the original intake, credential uniqueness and commerce fences.
ALTER TABLE public.sources ADD COLUMN lifecycle_disabled_from text
  CHECK (lifecycle_disabled_from IN ('ACTIVE','EXHAUSTED','EXPIRED','INVALID'));

CREATE OR REPLACE FUNCTION public.source_disable(source_identity uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE source_status text;
BEGIN
  PERFORM pg_advisory_xact_lock(725190133);
  SELECT status INTO source_status FROM public.sources WHERE id=source_identity FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  IF source_status<>'DISABLED' THEN
    UPDATE public.sources SET status='DISABLED',lifecycle_disabled_from=source_status,updated_at=clock_timestamp()
      WHERE id=source_identity;
  END IF;
  RETURN source_identity;
END $$;

CREATE FUNCTION public.source_lifecycle_history(source_key uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN public.source_internal_real_resource(source_key) THEN 'INTERNAL_HISTORY'
    WHEN EXISTS (SELECT 1 FROM public.commerce_orders WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.commerce_fulfillments WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.source_assignments WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.api_requests WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.subscription_executions WHERE source_id=source_key)
      THEN 'BUSINESS_HISTORY'
    WHEN EXISTS (SELECT 1 FROM public.admin_audit_logs WHERE target_type='source' AND target_id=source_key
      AND action='source.health.confirm') THEN 'SECURITY_HISTORY'
    WHEN EXISTS (SELECT 1 FROM public.source_identity_bindings WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.source_capability_profiles WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.source_model_mappings WHERE source_id=source_key)
      OR EXISTS (SELECT 1 FROM public.source_readiness WHERE source_id=source_key AND legacy)
      THEN 'IDENTITY_HISTORY' END;
$$;

CREATE FUNCTION public.source_lifecycle_read(source_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('version',s.xmin::text||':'||r.credential_revision_id::text,'editBlocker',scope.blocker,
    'enableBlocker',coalesce(scope.blocker,CASE WHEN s.status<>'DISABLED' THEN 'DISABLED_REQUIRED'
      WHEN s.expires_at<=clock_timestamp() THEN 'VALIDITY_EXPIRED' END),
    'connectionBlocker',coalesce(scope.blocker,CASE WHEN s.expires_at<=clock_timestamp() THEN 'VALIDITY_EXPIRED' END),
    'deleteBlocker',coalesce(scope.blocker,CASE WHEN s.status<>'DISABLED' THEN 'DISABLED_REQUIRED'
      WHEN d.outcome IS NULL AND d.started_at>clock_timestamp()-interval '15 seconds' THEN 'DISCOVERY_RUNNING' END))
  FROM public.sources s
  JOIN public.source_readiness r ON r.source_id=s.id
  LEFT JOIN public.source_model_observations d ON d.source_id=s.id
  CROSS JOIN LATERAL (SELECT coalesce(public.source_lifecycle_history(s.id), CASE
    WHEN s.status NOT IN ('ACTIVE','DISABLED') OR (s.status='DISABLED' AND s.lifecycle_disabled_from IS DISTINCT FROM 'ACTIVE')
      THEN 'PROTECTED_STATE' END) AS blocker) scope
  WHERE s.id=source_key;
$$;

CREATE FUNCTION public.source_lifecycle_lock(source_key uuid, expected text, operation text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE facts jsonb;
BEGIN
  PERFORM public.commerce_lock();
  PERFORM 1 FROM public.sources WHERE id=source_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM 1 FROM public.source_readiness WHERE source_id=source_key FOR UPDATE;
  facts:=public.source_lifecycle_read(source_key);
  IF facts IS NULL OR facts->>'version' IS DISTINCT FROM expected OR (facts->>operation) IS NOT NULL
    THEN RAISE EXCEPTION 'Source lifecycle conflict' USING ERRCODE='23514'; END IF;
END $$;

CREATE FUNCTION public.source_edit_metadata(source_key uuid, expected text, fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE src public.sources%ROWTYPE;
  intake public.source_intake%ROWTYPE;
  corrected_product uuid;
  corrected_tier uuid;
  corrected_supplier text;
BEGIN
  IF jsonb_typeof(fields) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(fields) k
    WHERE k NOT IN ('name','productId','serviceTierId','sourceType','expiresAt','supplierReference'))
    THEN RAISE EXCEPTION 'Invalid Source metadata' USING ERRCODE='22023'; END IF;
  PERFORM public.source_lifecycle_lock(source_key,expected,CASE WHEN fields ?| ARRAY['productId','serviceTierId','sourceType','expiresAt']
    THEN 'editBlocker' END);
  SELECT * INTO STRICT src FROM public.sources WHERE id=source_key;
  SELECT * INTO intake FROM public.source_intake WHERE source_id=source_key;
  corrected_product:=CASE WHEN fields ? 'productId' THEN (fields->>'productId')::uuid ELSE intake.product_id END;
  corrected_tier:=CASE WHEN fields ? 'serviceTierId' THEN (fields->>'serviceTierId')::uuid ELSE intake.tier_id END;
  corrected_supplier:=CASE WHEN fields ? 'supplierReference' THEN fields->>'supplierReference' ELSE intake.supplier_reference END;
  IF (corrected_supplier IS NOT NULL AND (coalesce(fields->>'sourceType',src.source_type)<>'EXTERNAL_PURCHASED'
    OR length(corrected_supplier)>160 OR corrected_supplier ~ '[[:cntrl:]]')) OR
    (fields ? 'name' AND (nullif(btrim(fields->>'name'),'') IS NULL OR fields->>'name' ~ '[[:cntrl:]]')) OR
    (fields->>'expiresAt' IS NOT NULL AND (NOT isfinite((fields->>'expiresAt')::timestamptz)
      OR (fields->>'expiresAt')::timestamptz<=clock_timestamp()))
    THEN RAISE EXCEPTION 'Invalid Source metadata' USING ERRCODE='22023'; END IF;
  UPDATE public.sources SET name=coalesce(fields->>'name',name),source_type=coalesce(fields->>'sourceType',source_type),
    expires_at=CASE WHEN fields ? 'expiresAt' THEN (fields->>'expiresAt')::timestamptz ELSE expires_at END,
    updated_at=clock_timestamp() WHERE id=source_key;
  IF fields ?| ARRAY['productId','serviceTierId'] THEN
    DELETE FROM public.source_intake WHERE source_id=source_key;
    IF coalesce(corrected_product,corrected_tier) IS NOT NULL OR corrected_supplier IS NOT NULL THEN
      PERFORM public.source_record_intake(source_key,corrected_product,corrected_tier,corrected_supplier);
    END IF;
  ELSIF fields ? 'supplierReference' THEN
    INSERT INTO public.source_intake(source_id,supplier_reference) VALUES(source_key,corrected_supplier)
      ON CONFLICT(source_id) DO UPDATE SET supplier_reference=excluded.supplier_reference;
  END IF;
END $$;

CREATE FUNCTION public.source_lifecycle_connection(source_key uuid, expected text, session_key uuid, enabling boolean)
RETURNS TABLE(id uuid,base_url text,credential bytea,nonce bytea,auth_tag bytea,key_version text,tested_model text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_sessions a JOIN public.admin_users u ON u.id=a.admin_id
    WHERE a.id=session_key AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp() AND u.active AND u.role='ADMIN')
    THEN RAISE EXCEPTION 'Admin session unavailable' USING ERRCODE='22023'; END IF;
  PERFORM public.source_lifecycle_lock(source_key,expected,CASE WHEN enabling THEN 'enableBlocker' ELSE 'connectionBlocker' END);
  RETURN QUERY SELECT s.id,s.base_url,s.credential,s.nonce,s.auth_tag,s.key_version,d.tested_model
    FROM public.sources s JOIN public.source_readiness r ON r.source_id=s.id
    LEFT JOIN public.source_model_observations d ON d.source_id=s.id AND d.validated_revision=r.credential_revision_id
    WHERE s.id=source_key;
END $$;

CREATE FUNCTION public.source_finish_lifecycle_validation(source_key uuid, expected text, enabling boolean, fields jsonb,
  endpoint text, encrypted bytea, iv bytea, tag bytea, encryption_version text, credential_digest text,
  identifiers text[], tested text) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE revision_key uuid;
  checked timestamptz;
BEGIN
  PERFORM public.source_lifecycle_lock(source_key,expected,CASE WHEN enabling THEN 'enableBlocker' ELSE 'connectionBlocker' END);
  IF (cardinality(identifiers) BETWEEN 1 AND 500 AND array_ndims(identifiers)=1 AND tested COLLATE "C"=ANY(identifiers)
    AND cardinality(identifiers)=(SELECT count(DISTINCT m COLLATE "C") FROM unnest(identifiers) m)
    AND NOT EXISTS (SELECT 1 FROM unnest(identifiers) m WHERE m COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'))
    IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid model observation' USING ERRCODE='22023'; END IF;
  IF enabling THEN
    IF endpoint IS DISTINCT FROM (SELECT base_url FROM public.sources WHERE id=source_key)
      THEN RAISE EXCEPTION 'Source endpoint changed' USING ERRCODE='23514'; END IF;
    UPDATE public.sources SET status='ACTIVE',lifecycle_disabled_from=NULL,updated_at=clock_timestamp() WHERE id=source_key;
  ELSE
    IF (length(endpoint) BETWEEN 1 AND 2048 AND endpoint ~ '^https?://' AND octet_length(encrypted) BETWEEN 1 AND 32768
      AND octet_length(iv)=12 AND octet_length(tag)=16 AND encryption_version ~ '^[A-Za-z0-9_-]{1,40}$'
      AND credential_digest ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
      THEN RAISE EXCEPTION 'Invalid connection' USING ERRCODE='22023'; END IF;
    PERFORM public.source_edit_metadata(source_key,expected,fields);
    UPDATE public.sources SET base_url=endpoint,credential=encrypted,nonce=iv,auth_tag=tag,key_version=encryption_version,
      fingerprint=credential_digest WHERE id=source_key;
  END IF;
  SELECT credential_revision_id INTO STRICT revision_key FROM public.source_readiness WHERE source_id=source_key;
  checked:=clock_timestamp();
  INSERT INTO public.source_model_observations AS d (source_id,revision,attempt,started_at,observed_at,outcome,success_at,models,
    validated_revision,tested_model,validated_at)
    VALUES(source_key,revision_key,gen_random_uuid(),checked,checked,'SUCCESS',checked,identifiers,revision_key,tested,checked)
  ON CONFLICT(source_id) DO UPDATE SET revision=excluded.revision,attempt=excluded.attempt,started_at=excluded.started_at,
    observed_at=excluded.observed_at,outcome=excluded.outcome,success_at=excluded.success_at,models=excluded.models,
    validated_revision=excluded.validated_revision,tested_model=excluded.tested_model,validated_at=excluded.validated_at;
  RETURN checked;
END $$;

CREATE FUNCTION public.source_guard_credential_history() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- Only the owner-operated teardown can remove a revision after its readiness record is gone.
  IF TG_OP='DELETE' AND current_user=pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid=TG_RELID))
    AND EXISTS (SELECT 1 FROM public.sources WHERE id=OLD.source_id AND status='DISABLED' AND lifecycle_disabled_from='ACTIVE')
    AND NOT EXISTS (SELECT 1 FROM public.source_readiness WHERE source_id=OLD.source_id)
    AND public.source_lifecycle_history(OLD.source_id) IS NULL THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Immutable credential revision' USING ERRCODE='23514';
END $$;

DROP TRIGGER source_credential_revision_immutable ON public.source_credential_revisions;
CREATE TRIGGER source_credential_revision_immutable BEFORE UPDATE OR DELETE ON public.source_credential_revisions
FOR EACH ROW EXECUTE FUNCTION public.source_guard_credential_history();

CREATE FUNCTION public.source_delete_disposable(source_key uuid, expected text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.source_lifecycle_lock(source_key,expected,'deleteBlocker');
  DELETE FROM public.source_model_observations WHERE source_id=source_key;
  DELETE FROM public.source_intake WHERE source_id=source_key;
  DELETE FROM public.source_readiness WHERE source_id=source_key;
  DELETE FROM public.source_credential_revisions WHERE source_id=source_key;
  DELETE FROM public.sources WHERE id=source_key;
EXCEPTION WHEN foreign_key_violation THEN
  RAISE EXCEPTION 'Source has protected references' USING ERRCODE='23514';
END $$;

CREATE FUNCTION public.source_find_duplicate(credential_digest text, excluded uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('id',id,'name',name,'status',status,'canEnable',
    status='DISABLED' AND public.source_lifecycle_read(id)->>'enableBlocker' IS NULL)
  FROM public.sources WHERE fingerprint=credential_digest::char(64) AND id IS DISTINCT FROM excluded;
$$;

REVOKE ALL ON FUNCTION public.source_lifecycle_history(uuid),public.source_lifecycle_read(uuid),
  public.source_lifecycle_lock(uuid,text,text),public.source_edit_metadata(uuid,text,jsonb),
  public.source_lifecycle_connection(uuid,text,uuid,boolean),public.source_guard_credential_history(),
  public.source_finish_lifecycle_validation(uuid,text,boolean,jsonb,text,bytea,bytea,bytea,text,text,text[],text),
  public.source_delete_disposable(uuid,text),public.source_find_duplicate(text,uuid) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.source_lifecycle_read(uuid),public.source_edit_metadata(uuid,text,jsonb),
      public.source_finish_lifecycle_validation(uuid,text,boolean,jsonb,text,bytea,bytea,bytea,text,text,text[],text),
      public.source_delete_disposable(uuid,text),public.source_find_duplicate(text,uuid) TO source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.source_lifecycle_connection(uuid,text,uuid,boolean) TO gateway_runtime;
  END IF;
END $$;
