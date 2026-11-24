-- Short, owner-executed admission permits row locks without inventory UPDATE grants.
CREATE FUNCTION public.admit_request(
  request_id uuid, customer_id uuid, customer_key_id uuid, request_endpoint text,
  request_model text, selected_source_id uuid, selected_assignment_id uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM c.id FROM public.clients c JOIN public.api_keys k ON k.client_id=c.id
    WHERE c.id=customer_id AND k.id=customer_key_id AND c.active AND k.active
      AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>clock_timestamp())
    FOR SHARE OF c,k;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request admission denied'; END IF;

  PERFORM a.id FROM public.source_assignments a
    WHERE a.id=selected_assignment_id AND a.client_id=customer_id
      AND a.source_id=selected_source_id AND a.ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request admission denied'; END IF;

  PERFORM s.id FROM public.sources s WHERE s.id=selected_source_id
    AND s.status='ACTIVE' AND request_model=ANY(s.supported_models)
    AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request admission denied'; END IF;

  -- Recheck time-based eligibility after any lock wait.
  IF EXISTS(SELECT 1 FROM public.sources WHERE id=selected_source_id AND expires_at<=clock_timestamp())
    OR EXISTS(SELECT 1 FROM public.api_keys WHERE id=customer_key_id AND expires_at<=clock_timestamp())
  THEN RAISE EXCEPTION 'Request admission denied'; END IF;

  INSERT INTO public.api_requests(id,client_id,api_key_id,endpoint,requested_model,status,source_id,source_assignment_id)
    VALUES(request_id,customer_id,customer_key_id,request_endpoint,request_model,'started',selected_source_id,selected_assignment_id);
END;
$$;
REVOKE ALL ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) FROM PUBLIC;
