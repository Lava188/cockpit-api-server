import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { catalogKey } from "../catalog/queries";

export const sourceKey = "admin-sources";

export interface SourceRow {
  id: string;
  name: string;
  base_url: string;
  source_type: "MANUAL" | "EXTERNAL_PURCHASED";
  status: string;
  expires_at: string | null;
  allocation_state: string;
  customer_id?: string | null;
  customer_name: string | null;
  importValidation?: { testedModel: string; validatedAt: string } | null;
  executionHealth?: ExecutionHealth | null;
  inventory: {
    productId: string | null;
    productName: string | null;
    tierId: string | null;
    tierName: string | null;
    supplierReference: string | null;
    profileId: string | null;
    allowanceId: string | null;
    reviewRequired: boolean;
    internalOnly: boolean;
    publicEligible: boolean;
    claim: { state: string; sourceId: string; entitlementId: string | null; expiresAt: string | null; revokedAt: string | null } | null;
    discovery: Discovery;
  };
}

export interface ExecutionHealth {
  state: "UNOBSERVED" | "STALE" | "RECENT_SUCCESS" | "RECENT_PROBLEM";
  latestAt: string | null;
  latestStatus: string | null;
  latestSignal: string | null;
  lastSuccess: string | null;
  lastFailure: string | null;
  recentRequests: number;
  recentSuccesses: number;
  recentFailures: number;
  authentication: number;
  authorization: number;
  rateLimit: number;
  quotaExhaustion: number;
  connectionProblems: number;
  timeouts: number;
  serviceFailures: number;
}

export interface Discovery {
  status: string;
  observedAt: string | null;
  successAt: string | null;
  modelCount: number | null;
  models: string[] | null;
}

export function label(value: string) {
  const words = value.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function useSourceRead<T>(path: string, enabled = true, staleTime?: number) {
  return useQuery({ queryKey: [sourceKey, api.sessionRevision(), path], enabled, staleTime,
    queryFn: ({ signal }) => api.request<T>(path, { signal }) });
}

export function useSourceProfiles<T>(path: string, page = 1, enabled = true) {
  return useSourceRead<T>(`${path}/profiles?limit=20&offset=${(page - 1) * 20}`, enabled, 30_000);
}

export function useSourceRefresh() {
  const client = useQueryClient();
  const revision = api.sessionRevision();
  return () => Promise.all([
    client.invalidateQueries({ queryKey: [sourceKey, revision] }),
    client.invalidateQueries({ queryKey: [catalogKey, revision, "inventory"] }),
  ]);
}
