-- Commercial discovery only. No Source access, admission, activation or writes.
-- Reusable temporal predicate permits future-rule tests without ACTIVE rows.
CREATE FUNCTION public.subscription_interval_eligible(kind text, state text,
  activated timestamptz, starts timestamptz, expires timestamptz,
  revoked timestamptz, checked timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(kind='SUBSCRIPTION' AND state='ACTIVE' AND revoked IS NULL
    AND activated IS NOT NULL AND activated=starts AND starts<expires
    AND starts<=checked AND checked<expires,false);
$$;

CREATE FUNCTION public.subscription_candidates(customer uuid, key_id uuid, requested_model text)
RETURNS TABLE(customer_id uuid, api_key_id uuid, entitlement_id uuid,
  plan_version_id uuid, product_id uuid, service_tier_id uuid, product_model_id uuid,
  public_model_id text, expires_at timestamptz, created_at timestamptz, preferred boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH identity AS (
    SELECT k.* FROM public.api_keys k JOIN public.clients c ON c.id=k.client_id
    WHERE c.id=customer AND k.id=key_id AND c.active AND k.active
      AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>statement_timestamp())
      AND ((k.policy_type='UNIVERSAL' AND (k.auto_switch OR k.preferred_entitlement_id IS NOT NULL))
        OR (k.policy_type='RESTRICTED' AND NOT k.auto_switch AND k.preferred_entitlement_id IS NOT NULL))
      AND (k.preferred_entitlement_id IS NULL OR EXISTS (
        SELECT 1 FROM public.entitlements pref WHERE pref.id=k.preferred_entitlement_id AND pref.client_id=c.id))
  )
  SELECT i.client_id AS customer_id,i.id AS api_key_id,e.id AS entitlement_id,
    v.id AS plan_version_id,v.product_id,v.service_tier_id,m.id AS product_model_id,m.public_model_id,
    e.expires_at,e.created_at,coalesce(e.id=i.preferred_entitlement_id,false) AS preferred
  FROM identity i JOIN public.entitlements e ON e.client_id=i.client_id
  JOIN public.plan_versions v ON v.id=e.plan_version_id AND v.commercial_kind='SUBSCRIPTION'
    AND v.publication_status IN ('PUBLISHED','RETIRED')
  JOIN public.plan_version_models r ON r.plan_version_id=v.id AND r.product_id=v.product_id
    AND r.commercial_kind='SUBSCRIPTION'
  JOIN public.product_models m ON m.id=r.product_model_id AND m.product_id=v.product_id
    AND m.status='ACTIVE' AND m.protocol='OPENAI_RESPONSES' AND m.public_model_id=requested_model
  JOIN public.products p ON p.id=v.product_id AND p.status='ACTIVE'
  WHERE public.subscription_interval_eligible(e.commercial_kind,e.status,e.activated_at,e.starts_at,
      e.expires_at,e.revoked_at,statement_timestamp())
    AND ((i.policy_type='UNIVERSAL' AND i.auto_switch) OR e.id=i.preferred_entitlement_id)
  ORDER BY coalesce(e.id=i.preferred_entitlement_id,false) DESC,e.expires_at,e.created_at,e.id;
$$;
REVOKE ALL ON FUNCTION public.subscription_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz),
  public.subscription_candidates(uuid,uuid,text) FROM PUBLIC;
