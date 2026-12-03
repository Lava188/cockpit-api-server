ALTER TABLE public.source_model_observations
  ADD COLUMN validated_revision uuid,
  ADD COLUMN tested_model text,
  ADD COLUMN validated_at timestamptz,
  ADD FOREIGN KEY (source_id,validated_revision) REFERENCES public.source_credential_revisions(source_id,id),
  ADD CHECK ((validated_revision IS NULL AND tested_model IS NULL AND validated_at IS NULL)
    OR (validated_revision IS NOT NULL AND tested_model IS NOT NULL AND validated_at IS NOT NULL
      AND tested_model COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'));

CREATE FUNCTION public.source_import_credential_exists(credential_digest text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.sources WHERE fingerprint=credential_digest::char(64));
$$;

CREATE FUNCTION public.source_import_validated(
  source_key uuid, display_name text, provider_label text, endpoint text, origin text,
  expires timestamptz, priority integer, encrypted bytea, iv bytea, tag bytea,
  encryption_version text, credential_digest text, product_key uuid, tier_key uuid, supplier text,
  identifiers text[], tested text
) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_revision uuid;
  checked timestamptz;
BEGIN
  IF (cardinality(identifiers) BETWEEN 1 AND 500 AND coalesce(array_ndims(identifiers),0)=1
      AND tested COLLATE "C"=ANY(identifiers)
      AND cardinality(identifiers)=(SELECT count(DISTINCT m COLLATE "C") FROM unnest(identifiers) m)
      AND NOT EXISTS (SELECT 1 FROM unnest(identifiers) m WHERE m COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'))
      IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid import observation' USING ERRCODE='22023'; END IF;
  PERFORM public.source_import_unverified(source_key,display_name,provider_label,endpoint,origin,'{}',expires,
    priority,encrypted,iv,tag,encryption_version,credential_digest);
  IF product_key IS NOT NULL OR tier_key IS NOT NULL OR supplier IS NOT NULL THEN
    PERFORM public.source_record_intake(source_key,product_key,tier_key,supplier);
  END IF;
  SELECT credential_revision_id INTO STRICT current_revision FROM public.source_readiness WHERE source_id=source_key;
  checked:=clock_timestamp();
  INSERT INTO public.source_model_observations (source_id,revision,attempt,started_at,observed_at,outcome,success_at,models,
    validated_revision,tested_model,validated_at)
    VALUES (source_key,current_revision,gen_random_uuid(),checked,checked,'SUCCESS',checked,identifiers,current_revision,tested,checked);
  RETURN checked;
END $$;

CREATE FUNCTION public.source_read_import_validation(source_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('testedModel',d.tested_model,'validatedAt',d.validated_at)
  FROM public.source_model_observations d JOIN public.source_readiness r ON r.source_id=d.source_id
    AND r.credential_revision_id=d.validated_revision WHERE d.source_id=source_key;
$$;

CREATE FUNCTION public.source_begin_import_model_observation(source_key uuid, attempt_key uuid, session_key uuid, approved text[])
RETURNS TABLE(id uuid,base_url text,credential bytea,nonce bytea,auth_tag bytea,key_version text,revision uuid,validation_only boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE saved_endpoint text;
BEGIN
  PERFORM public.commerce_lock();
  SELECT s.base_url INTO saved_endpoint FROM public.sources s
    JOIN public.source_readiness r ON r.source_id=s.id
    JOIN public.source_model_observations d ON d.source_id=s.id AND d.validated_revision=r.credential_revision_id
    WHERE s.id=source_key AND s.base_url LIKE 'https://%' AND (s.base_url=ANY(approved)) IS DISTINCT FROM true
    FOR SHARE OF s,r;
  RETURN QUERY SELECT claim.*,saved_endpoint IS NOT NULL
    FROM public.source_begin_model_observation(source_key,attempt_key,session_key,
      CASE WHEN saved_endpoint IS NULL THEN approved ELSE array_append(approved,saved_endpoint) END) claim;
END $$;

REVOKE ALL ON FUNCTION public.source_import_credential_exists(text),public.source_read_import_validation(uuid),
  public.source_import_validated(uuid,text,text,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,uuid,uuid,text,text[],text),
  public.source_begin_import_model_observation(uuid,uuid,uuid,text[]) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='source_admin') THEN
    GRANT EXECUTE ON FUNCTION public.source_import_credential_exists(text),public.source_read_import_validation(uuid),
      public.source_import_validated(uuid,text,text,text,text,timestamptz,integer,bytea,bytea,bytea,text,text,uuid,uuid,text,text[],text) TO source_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='gateway_runtime') THEN
    REVOKE EXECUTE ON FUNCTION public.source_begin_model_observation(uuid,uuid,uuid,text[]) FROM gateway_runtime;
    GRANT EXECUTE ON FUNCTION public.source_begin_import_model_observation(uuid,uuid,uuid,text[]) TO gateway_runtime;
  END IF;
END $$;
