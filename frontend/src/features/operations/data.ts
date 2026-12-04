import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";

export const operationsKey = "operations";
export function useOperationsRead<T>(path: string, enabled = true) {
  return useQuery({
    queryKey: [operationsKey, api.sessionRevision(), path],
    enabled,
    queryFn: ({ signal }) => api.request<T>(path, { signal }),
  });
}

export function operationParams(fields: Record<string, string | undefined>) {
  return new URLSearchParams(Object.entries(fields).filter((entry): entry is [string, string] => Boolean(entry[1])));
}

export interface UsageCounts {
  attempts: number;
  dispatched: number;
  completed: number;
  failed: number;
  cancelled: number;
  pending: number;
  unsuccessful: number;
  measured: number;
  tokens: string | null;
  input: string | null;
  output: string | null;
  cached: string | null;
  cached_measured: number;
  reasoning: string | null;
  reasoning_measured: number;
}
export type UsageBucket = UsageCounts & { bucket: string };
export interface Analytics {
  summary: UsageCounts;
  series: UsageBucket[];
  protocols: UsageBucket[];
  provenance: UsageBucket[];
}

export interface ExecutionRow {
  execution_id: string;
  usage_id: string;
  customer_id: string;
  customer_name: string;
  subscription_id: string;
  product_name: string;
  source_id: string;
  source_name: string;
  requested_model: string;
  protocol: string;
  status: string;
  total_tokens: string | null;
  duration_ms: number | null;
  admitted_at: string;
  provenance: string;
}
export interface ExecutionDetail extends ExecutionRow {
  allocation_id: string;
  assignment_id: string;
  credential_revision_id: string;
  key_id: string;
  order_id: string;
  product_id: string;
  plan_version_id: string;
  tier_name: string | null;
  public_model: string;
  upstream_model: string;
  reported_model: string | null;
  intent_committed: boolean;
  dispatched_at: string | null;
  completed_at: string | null;
  persistence_state: string;
  usage_state: string | null;
  upstream_http_status: number | null;
  outcome_reason: string | null;
  protocol_issue: string | null;
  late_evidence: boolean;
  observation_at: string | null;
  observed_status: string | null;
  observed_usage_state: string | null;
  observed_upstream_http_status: number | null;
  observed_reason: string | null;
  observed_issue: string | null;
  input_tokens: string | null;
  output_tokens: string | null;
  cached_input_tokens: string | null;
  reasoning_output_tokens: string | null;
  financial_applicable: boolean;
}

export interface AuditEvent {
  id: string;
  admin_id: string;
  actor_name: string;
  action: string;
  target_type: string;
  target_id: string;
  created_at: string;
  outcome: string | null;
  reason: string | null;
  metadata: Record<string, boolean | number | string>;
}

export interface Runtime {
  mode: string;
  backend: string;
  database: string;
  readiness: string;
}
