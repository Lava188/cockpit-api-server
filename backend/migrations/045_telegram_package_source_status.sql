-- Read-only Source status. Existing ownership, Gateway checks and function ACLs stay in force.
CREATE OR REPLACE FUNCTION public.telegram_customer_packages(bot bigint,buyer bigint,realm text,package_id uuid,
  lifecycle text,page_offset integer,gateway_mode text,approved text[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF package_id IS NOT NULL THEN PERFORM public.commerce_lock(); END IF;
  RETURN (SELECT coalesce(jsonb_agg(q.info ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb)
  FROM (
    SELECT e.id,e.created_at,jsonb_build_object('packageId',e.id,'reference',t.customer_reference,
      'product',coalesce(t.product_label,product.name),'tier',v.tier_snapshot->>'name','plan',coalesce(t.plan_label,plan.name),
      'historicalLabels',t.plan_label IS NULL,'duration',v.duration_seconds,
      'startsAt',e.starts_at,'expiresAt',e.expires_at,'state',state.value,'test',coalesce(o.telegram_test,false),
      'internal',coalesce(o.internal_grant,false),
      'key',CASE WHEN package_id IS NOT NULL AND k.id IS NOT NULL THEN jsonb_build_object(
        'masked',right(k.id::text,8),'state',public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,statement_timestamp()),
        'issuedAt',k.created_at,'generation',dk.generation) END,
      'sourceAvailable',CASE WHEN package_id IS NOT NULL THEN (
        SELECT bool_or(CASE WHEN a.ended_at IS NOT NULL OR s.status<>'ACTIVE' THEN false
          ELSE s.expires_at>statement_timestamp() END)
        FROM public.source_assignments a JOIN public.sources s ON s.id=a.source_id
        WHERE a.client_id=c.id AND (
          f.id IS NOT NULL AND (a.id,a.source_id)=(f.assignment_id,f.source_id)
          OR f.id IS NULL AND NOT EXISTS (SELECT 1 FROM public.commerce_fulfillments other
            WHERE other.assignment_id=a.id) AND (
            -- Historical usage records preserve the exact Entitlement and assignment.
            EXISTS (SELECT 1 FROM public.request_billing b
              WHERE (b.client_id,b.entitlement_id,b.plan_version_id,b.assignment_id,b.source_id)=
                    (c.id,e.id,e.plan_version_id,a.id,a.source_id))
            -- The profile can identify a manual package only if the same version
            -- does not also belong to another receiptless package for this customer.
            OR EXISTS (SELECT 1 FROM public.source_readiness r
              JOIN public.source_capability_profiles profile ON (profile.source_id,profile.id,profile.credential_revision_id)=
                (r.source_id,r.current_profile_id,r.credential_revision_id)
              JOIN public.source_profile_plans plan_scope ON plan_scope.profile_id=profile.id
              WHERE r.source_id=a.source_id AND profile.sealed AND profile.product_id=v.product_id
                AND profile.valid_until>statement_timestamp() AND plan_scope.plan_version_id=e.plan_version_id
                AND EXISTS (SELECT 1 FROM public.source_profile_reviews review WHERE review.profile_id=profile.id
                  AND review.verdict IN ('APPROVED','SCOPE_REVIEWED'))
                AND NOT EXISTS (SELECT 1 FROM public.source_profile_reviews review WHERE review.profile_id=profile.id
                  AND review.verdict='REJECTED')
                AND NOT EXISTS (SELECT 1 FROM public.entitlements other
                  WHERE (other.client_id,other.plan_version_id)=(c.id,e.plan_version_id) AND other.id<>e.id
                    AND NOT EXISTS (SELECT 1 FROM public.commerce_fulfillments receipt WHERE receipt.entitlement_id=other.id)))
          )
        )
      ) END,
      'access',CASE WHEN package_id IS NOT NULL THEN public.admin_effective_access(c.id,k.id,e.id,gateway_mode,approved)->>'reason' END,
      'recovery',CASE WHEN package_id IS NOT NULL AND t.order_id IS NOT NULL
        THEN public.telegram_recovery_status(bot,o.id) END,'generation',dk.generation) AS info
    FROM public.telegram_customer_identities i JOIN public.clients c ON c.id=i.customer_id AND c.active
    JOIN public.entitlements e ON e.client_id=c.id JOIN public.plan_versions v ON v.id=e.plan_version_id
    JOIN public.plans plan ON plan.id=v.plan_id JOIN public.products product ON product.id=v.product_id
    LEFT JOIN public.commerce_fulfillments f ON f.entitlement_id=e.id AND f.customer_id=c.id
    LEFT JOIN public.commerce_orders o ON o.id=f.order_id
    LEFT JOIN public.telegram_checkouts t ON t.order_id=o.id
    LEFT JOIN LATERAL (SELECT key_id,generation FROM public.commerce_delivery_keys
      WHERE order_id=o.id ORDER BY generation DESC LIMIT 1) dk ON package_id IS NOT NULL
    LEFT JOIN LATERAL (SELECT id,active,revoked_at,expires_at,created_at FROM public.api_keys
      WHERE package_id IS NOT NULL AND client_id=c.id AND policy_type='RESTRICTED'
        AND (id=dk.key_id OR dk.key_id IS NULL AND preferred_entitlement_id=e.id)
      ORDER BY created_at DESC,id DESC LIMIT 1) k ON true
    CROSS JOIN LATERAL (SELECT public.admin_subscription_lifecycle(e.status,e.revoked_at,e.expires_at,
      false,statement_timestamp()) AS value) state
    WHERE i.telegram_user_id=buyer AND (package_id IS NULL OR e.id=package_id)
      AND (lifecycle IS NULL OR state.value=lifecycle)
      AND (t.order_id IS NULL AND NOT coalesce(o.synthetic AND NOT o.internal_grant,false)
        OR t.order_id IN (SELECT order_id FROM public.telegram_owned_orders(bot,buyer,realm)))
    ORDER BY e.created_at DESC,e.id DESC LIMIT 5 OFFSET greatest(0,page_offset)
  ) q);
END $$;
