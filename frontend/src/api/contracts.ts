export type Status = "ACTIVE" | "DISABLED";
export interface Category {
  id: string;
  code: string | null;
  name: string;
  description: string | null;
  status: Status;
  created_at: string;
  updated_at: string;
}
export interface Product extends Category {
  category_id: string | null;
}
export interface Page<T> {
  data: T[];
  limit: number;
  offset: number;
  total?: number;
}
export interface TierRequirements {
  requiredCapabilities?: string[];
  usageAllowanceRef?: string;
  resetPolicyRef?: string;
}
export interface ServiceTier extends Category {
  product_id: string;
  requirements: TierRequirements;
}
export interface ProductModel {
  id: string;
  product_id: string;
  public_model_id: string;
  protocol: "OPENAI_RESPONSES";
  status: Status;
  created_at: string;
  updated_at: string;
}
export interface Plan {
  id: string;
  product_id: string;
  service_tier_id: string | null;
  code: string;
  name: string;
  status: "ACTIVE" | "RETIRED";
  commercial_kind: "SUBSCRIPTION" | "LEGACY_CREDIT";
  duration_seconds: number | null;
  current_version_id?: string | null;
  published_version_id?: string | null;
  published_version?: number | null;
  published_currency?: string | null;
}
export interface PlanVersion {
  id: string;
  version: number;
  plan_id: string;
  price_amount: string;
  currency: string;
  duration_seconds: number;
  publication_status: "PUBLISHED" | "RETIRED";
  created_at: string;
  published_at: string | null;
  tier_snapshot: Pick<ServiceTier, "name" | "code" | "description" | "requirements"> | null;
  model_access_policy: "INHERIT_SOURCE" | "EXPLICIT_MODEL_RIGHTS";
  model_rights: { productModelId: string; publicModelId: string }[];
}
export interface PlanPublication {
  serviceTierId: string;
  durationSeconds: number;
  priceAmount: string;
  currency: "XTR";
}
export interface PlanInventory {
  planId: string;
  planVersionId: string | null;
  stockQuantity: number;
  stockScope: "PUBLIC";
  evaluatedAt: string;
  checkoutPolicyRevision: number;
  holdSeconds: number;
  purchaseEnabled: boolean;
  unavailableReason: "COMMERCE_MAINTENANCE" | "CATALOG_NOT_FOR_NEW_SALE";
}
export interface Identity {
  id: string;
  login: string;
  display_name: string;
  role: string;
}
export interface Session {
  token: string;
  tokenType: "Bearer";
  expiresAt: string;
}
export interface CategoryInput {
  code?: string;
  name: string;
  description: string | null;
  status: Status;
}
