// Shared Catalog publication predicate. The published-version join supplies pv.
export const currentSubscriptionVersion = `p.commercial_kind='SUBSCRIPTION' AND p.status='ACTIVE'
  AND product.status='ACTIVE' AND category.status='ACTIVE' AND tier.status='ACTIVE'
  AND public.subscription_models_available(pv.id,p.product_id)`;
