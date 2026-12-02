-- Disable/re-enable must never revive an old session or an in-progress login.
ALTER TABLE public.admin_users ADD COLUMN session_version bigint NOT NULL DEFAULT 0 CHECK (session_version>=0);
CREATE FUNCTION public.revoke_admin_sessions_on_disable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
BEGIN
  NEW.session_version := OLD.session_version+1;
  UPDATE public.admin_sessions SET revoked_at=GREATEST(clock_timestamp(),created_at)
    WHERE admin_id=OLD.id AND revoked_at IS NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_admin_sessions_on_disable() FROM PUBLIC;
CREATE TRIGGER admin_disable_sessions BEFORE UPDATE OF active ON public.admin_users
  FOR EACH ROW WHEN (OLD.active AND NOT NEW.active)
  EXECUTE FUNCTION public.revoke_admin_sessions_on_disable();
-- Repair pre-existing disabled accounts; do not alter already revoked timestamps.
UPDATE public.admin_sessions s SET revoked_at=GREATEST(clock_timestamp(),s.created_at)
  FROM public.admin_users u WHERE u.id=s.admin_id AND NOT u.active AND s.revoked_at IS NULL;

CREATE FUNCTION public.issue_admin_session(
  session_id uuid, user_id uuid, session_hash text, expiration timestamptz,
  verified_password_hash text, verified_version bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
BEGIN
  -- Argon2id runs before this function. Only the short issuance holds the row lock.
  PERFORM u.id FROM public.admin_users u WHERE u.id=user_id AND u.active AND u.role='ADMIN'
    AND u.password_hash=verified_password_hash AND u.session_version=verified_version FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF session_hash !~ '^[0-9a-f]{64}$' OR expiration<=clock_timestamp()
    OR expiration>clock_timestamp()+interval '7 days' THEN RETURN false; END IF;
  INSERT INTO public.admin_sessions(id,admin_id,token_hash,expires_at)
    VALUES(session_id,user_id,session_hash,expiration);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint) FROM PUBLIC;
CREATE INDEX source_assignments_history ON public.source_assignments(source_id,client_id);

-- Legacy multi-Customer history fails closed for new admission as well as selection.
-- Short, owner-executed admission permits row locks without inventory UPDATE grants.
CREATE OR REPLACE FUNCTION public.admit_request(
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
    OR EXISTS(SELECT 1 FROM public.source_assignments h WHERE h.source_id=selected_source_id AND h.client_id<>customer_id)
  THEN RAISE EXCEPTION 'Request admission denied'; END IF;

  INSERT INTO public.api_requests(id,client_id,api_key_id,endpoint,requested_model,status,source_id,source_assignment_id)
    VALUES(request_id,customer_id,customer_key_id,request_endpoint,request_model,'started',selected_source_id,selected_assignment_id);
END;
$$;
REVOKE ALL ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) FROM PUBLIC;
