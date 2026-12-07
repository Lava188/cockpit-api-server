import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Page } from "../../api/contracts";
import { PAGE_SIZE } from "../../providers/data";
import { catalogKey } from "../catalog/queries";
import { operationsKey } from "../operations/data";
import { sourceKey } from "../sources/data";

export const commerceKey = "admin-commerce";
export const customerPath = (id: string) => `/admin/customers/${encodeURIComponent(id)}`;
export const subscriptionPath = (customer: string, id: string) =>
  `${customerPath(customer)}/entitlements/${encodeURIComponent(id)}`;
export const subscriptionLink = (customer: string, id: string) => `/subscriptions/${customer}/${id}`;
export const keyLink = (customer: string, id: string) => `/keys/${customer}/${id}`;

export function useCommerceRead<T>(path: string, enabled = true, refetchInterval: number | false = false) {
  return useQuery({
    queryKey: [commerceKey, api.sessionRevision(), path],
    enabled,
    refetchInterval,
    queryFn: ({ signal }) => api.request<T>(path, { signal }),
  });
}

export function useCommercePage<T>(path: string, page: number, filters: Record<string, string | undefined> = {}, enabled = true,
  refetchInterval: number | false = false) {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
  for (const [name, value] of Object.entries(filters)) if (value) query.set(name, value);
  return useCommerceRead<Page<T>>(`${path}?${query}`, enabled, refetchInterval);
}

export function useCommerceRefresh() {
  const client = useQueryClient();
  const revision = api.sessionRevision();
  return () => Promise.all([
    client.invalidateQueries({ queryKey: [commerceKey, revision] }),
    client.invalidateQueries({ queryKey: [sourceKey, revision] }),
    client.invalidateQueries({ queryKey: [operationsKey, revision] }),
    client.invalidateQueries({ queryKey: [catalogKey, revision, "inventory"] }),
  ]);
}

export interface Customer {
  id: string;
  name: string;
  active: boolean;
  lifecycle_condition?: "ACTIVE" | "DISABLED";
  created_at: string;
  updated_at: string;
}

export interface Subscription {
  id: string;
  client_id: string;
  customer_name: string;
  customer_active: boolean;
  commercial_kind: "SUBSCRIPTION" | "LEGACY_CREDIT";
  lifecycle_condition: string;
  product_id: string;
  product_name: string;
  plan_id: string;
  plan_name: string;
  plan_version_id: string;
  version: number;
  price_amount: string;
  currency: string;
  duration_seconds: number;
  tier_name: string | null;
  starts_at: string | null;
  activated_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  model_access_policy: "INHERIT_SOURCE" | "EXPLICIT_MODEL_RIGHTS";
  allocation: SubscriptionAllocation | null;
}

export interface KeyRecord {
  id: string;
  client_id: string;
  customer_name: string;
  customer_active: boolean;
  label: string | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  lifecycle_condition: string;
  package_key: boolean;
  policy_type: "UNIVERSAL" | "RESTRICTED";
  preferred_entitlement_id: string | null;
  auto_switch: boolean;
  gateway_mode: string;
  live_gateway_policy_enforced: boolean;
}

export interface Fulfillment {
  allocationId: string;
  grantOrigin?: "COMPLIMENTARY";
  keyLifecycle?: string;
  subscriptionLifecycle?: string;
  customerId: string;
  orderId: string;
  paymentId: string | null;
  entitlementId: string;
  keyId: string;
  fulfilledAt: string;
  generation: number;
  delivery: "ACKNOWLEDGED" | "UNCERTAIN" | "REQUIRED";
  telegramDeliveryState?: string;
}

export interface Allocation extends Fulfillment {
  planVersionId: string;
  customerName: string;
  sourceName: string;
  sourceId: string;
  allowanceId: string | null;
  assignmentId: string;
  internalGrant: boolean;
  syntheticOnly: boolean;
}

export interface SubscriptionAllocation extends Omit<Allocation, "planVersionId" | "customerName"> {
  sourceName: string;
  sourceStatus: string;
  sourceExpiresAt: string | null;
  assignmentEndedAt: string | null;
  claimState: string;
}

export interface Order {
  orderId: string;
  customerId: string;
  customerName: string;
  planName: string;
  version: number;
  productId: string;
  tierId: string;
  planId: string;
  planVersionId: string;
  priceAmount: string;
  currency: string;
  durationSeconds: number;
  createdAt: string;
  paymentDeadline: string;
  sourceId: string;
  allowanceId: string | null;
  status: string;
  claimState: string;
  paymentExposure: string;
  paymentClosedAt: string | null;
  paymentFactCount: number;
  outstandingPaymentCount: number;
  fulfillment: Fulfillment | null;
  reason: string | null;
  reviewRequired: boolean;
  internalGrant: boolean;
  syntheticOnly: boolean;
}

export interface Payment {
  paymentId: string;
  orderId: string;
  customerId: string;
  customerName: string;
  provider: string;
  merchantRealm: string;
  amount: string;
  currency: string;
  succeededAt: string;
  receivedAt: string;
  verifiedAt: string;
  verificationMethod: string;
  fulfillment: "FULFILLED" | "REVIEW" | "OUTSTANDING";
  exception: string | null;
  reason: string | null;
  nextRetryAt: string | null;
  syntheticOnly: boolean;
}
